import type { AppConfig } from "../config.js";
import { TtlCache } from "../cache.js";
import { haversineMeters } from "../geo.js";
import {
  isPlausibleSingaporeCoord,
  minDistanceToRouteM,
  type LatLng,
} from "../route-corridor.js";
import type { RouteLegStep } from "./google-routes.js";
import {
  dedupeIncidentsByMessage,
  dedupeRoadWorksByRoadAndDates,
  extractIncidentTowards,
  incidentMatchesExpresswayQuery,
  incidentMatchesPlaceOnRoad,
  isExpresswayCode,
  roadWorkMatchesExpresswayTerms,
} from "../lta-text-match.js";
import { loadExpressway } from "../expressways.js";

export interface RouteEwDirection {
  code: string;
  directionKey?: string;
}

function directionKeysOnRoute(
  routeEw: RouteEwDirection[],
  code: string,
): string[] {
  return [
    ...new Set(
      routeEw
        .filter((r) => r.code === code && r.directionKey)
        .map((r) => r.directionKey!),
    ),
  ];
}

function incidentTowardsMatchesRoute(
  message: string,
  code: string,
  directionKeys: string[],
): boolean {
  const towards = extractIncidentTowards(message);
  if (!towards) return true;
  if (directionKeys.length === 0) return false;
  const t = towards.toLowerCase();
  const data = loadExpressway(code);
  if (!data) return false;
  for (const dk of directionKeys) {
    const dir = data.directions[dk];
    if (!dir) continue;
    const label = dir.label.toLowerCase();
    const terminus = (dir.terminus ?? "").toLowerCase();
    if (label.includes(t) || t.includes(terminus)) return true;
    const slug = dk.replace(/^towards_/, "").replace(/_/g, " ");
    if (t.includes(slug) || slug.includes(t)) return true;
  }
  return false;
}

export interface TrafficIncident {
  Type: string;
  Latitude: number;
  Longitude: number;
  Message: string;
}

/** LTA may return strings; some rows appear lat/lng swapped or (0,0). */
export function incidentLatLng(
  inc: TrafficIncident,
): { lat: number; lng: number } | null {
  let lat = Number(inc.Latitude);
  let lng = Number(inc.Longitude);
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return null;
  if (lat > 20 && lng < 20) {
    const swap = lat;
    lat = lng;
    lng = swap;
  }
  if (!isPlausibleSingaporeCoord(lat, lng)) return null;
  return { lat, lng };
}

export interface RoadWork {
  EventID: string;
  StartDate: string;
  EndDate: string;
  SvcDept: string;
  RoadName: string;
  Other: string;
  Latitude?: number;
  Longitude?: number;
}

export interface CarparkLot {
  CarParkID: string;
  Area: string;
  Development: string;
  Location: string;
  AvailableLots: number;
  LotType: string;
  Agency: string;
}

const incidentsCache = new TtlCache<TrafficIncident[]>(90);
const roadworksCache = new TtlCache<RoadWork[]>(300);
const carparkCache = new TtlCache<CarparkLot[]>(60);

/** LTA RoadWorks ~19 pages × 500; allow headroom until empty batch. */
const MAX_LTA_PAGES = 50;

export const ROAD_WORKS_SPEAK_LIMIT = 3;

async function ltaGet<T>(
  config: AppConfig,
  path: string,
  fetchImpl: typeof fetch = fetch,
): Promise<T> {
  if (!config.ltaAccountKey) {
    throw new Error("LTA_DATAMALL_ACCOUNT_KEY is not set");
  }
  const url = `${config.ltaBaseUrl}/${path}`;
  const res = await fetchImpl(url, {
    headers: {
      AccountKey: config.ltaAccountKey,
      accept: "application/json",
    },
  });
  if (!res.ok) {
    const text = await res.text();
    throw new Error(`LTA DataMall ${path} error ${res.status}: ${text.slice(0, 200)}`);
  }
  return res.json() as Promise<T>;
}

async function fetchAllPages<T>(
  config: AppConfig,
  path: string,
  fetchImpl: typeof fetch,
): Promise<T[]> {
  const out: T[] = [];
  let skip = 0;
  for (let page = 0; page < MAX_LTA_PAGES; page++) {
    const suffix = skip === 0 ? path : `${path}?$skip=${skip}`;
    const data = await ltaGet<{ value?: T[] }>(config, suffix, fetchImpl);
    const batch = data.value ?? [];
    if (batch.length === 0) break;
    out.push(...batch);
    skip += batch.length;
    if (batch.length < 500) break;
  }
  return out;
}

function normalizeIncidentRow(raw: TrafficIncident): TrafficIncident {
  const pos = incidentLatLng(raw);
  if (!pos) return raw;
  return { ...raw, Latitude: pos.lat, Longitude: pos.lng };
}

export async function getTrafficIncidents(
  config: AppConfig,
  fetchImpl?: typeof fetch,
): Promise<TrafficIncident[]> {
  const cached = incidentsCache.get("all");
  if (cached) return cached;
  const rows = (
    await fetchAllPages<TrafficIncident>(
      config,
      "TrafficIncidents",
      fetchImpl ?? fetch,
    )
  ).map(normalizeIncidentRow);
  incidentsCache.set("all", rows, config.cacheTtl.incidents);
  return rows;
}

export async function getRoadWorks(
  config: AppConfig,
  fetchImpl?: typeof fetch,
): Promise<RoadWork[]> {
  const cached = roadworksCache.get("all");
  if (cached) return cached;
  const rows = await fetchAllPages<RoadWork>(config, "RoadWorks", fetchImpl ?? fetch);
  roadworksCache.set("all", rows, config.cacheTtl.roadworks);
  return rows;
}

export async function getCarparkAvailability(
  config: AppConfig,
  fetchImpl?: typeof fetch,
): Promise<CarparkLot[]> {
  const cached = carparkCache.get("all");
  if (cached) return cached;
  const rows = await fetchAllPages<CarparkLot>(
    config,
    "CarParkAvailabilityv2",
    fetchImpl ?? fetch,
  );
  carparkCache.set("all", rows, config.cacheTtl.carparks);
  return rows;
}

export function parseCarparkLocation(loc: string): { lat: number; lng: number } | null {
  const parts = loc.trim().split(/\s+/);
  if (parts.length < 2) return null;
  const lat = Number(parts[0]);
  const lng = Number(parts[1]);
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return null;
  return { lat, lng };
}

export type IncidentSearchKind =
  | "expressway"
  | "place_with_anchor"
  | "geo_only"
  | "free_text";

export type IncidentNearMatch = TrafficIncident & { distanceM?: number };

export function filterIncidentsNear(
  incidents: TrafficIncident[],
  query: string,
  anchor?: { lat: number; lng: number },
  radiusM = 5000,
  kind: IncidentSearchKind = "free_text",
): IncidentNearMatch[] {
  const q = query.trim();
  if (!q && !anchor) return [];

  type Scored = IncidentNearMatch & { _score: number };

  const scoreRow = (inc: TrafficIncident): Scored | null => {
    const pos = incidentLatLng(inc);
    const incCoordValid = pos !== null;
    const distanceM =
      anchor && incCoordValid
        ? haversineMeters(anchor.lat, anchor.lng, pos!.lat, pos!.lng)
        : undefined;

    if (kind === "expressway" && q) {
      return incidentMatchesExpresswayQuery(inc.Message, q)
        ? { ...inc, distanceM, _score: 100 }
        : null;
    }
    if (kind === "place_with_anchor" && anchor) {
      if (!incCoordValid || distanceM === undefined || distanceM > radiusM) {
        return null;
      }
      return { ...inc, distanceM, _score: 80 };
    }
    if (kind === "geo_only" && anchor) {
      if (!incCoordValid || distanceM === undefined || distanceM > radiusM) {
        return null;
      }
      return { ...inc, distanceM, _score: 70 };
    }
    if (kind === "free_text" && q) {
      if (incidentMatchesPlaceOnRoad(inc.Message, q)) {
        return { ...inc, distanceM, _score: 60 };
      }
    }
    if (anchor && kind === "free_text") {
      if (!incCoordValid) {
        return incidentMatchesPlaceOnRoad(inc.Message, q)
          ? { ...inc, distanceM, _score: 50 }
          : null;
      }
      if (distanceM !== undefined && distanceM <= radiusM) {
        return { ...inc, distanceM, _score: 40 };
      }
    }
    return null;
  };

  let matched = incidents
    .map(scoreRow)
    .filter((x): x is Scored => x !== null);

  if (
    kind === "geo_only" &&
    anchor &&
    matched.length === 0 &&
    q
  ) {
    matched = incidents
      .map((inc) => {
        if (!incidentMatchesPlaceOnRoad(inc.Message, q)) return null;
        const pos = incidentLatLng(inc);
        const distanceM =
          pos !== null
            ? haversineMeters(anchor.lat, anchor.lng, pos.lat, pos.lng)
            : undefined;
        return { ...inc, distanceM, _score: 30 } as Scored;
      })
      .filter((x): x is Scored => x !== null);
  }

  matched.sort(
    (a, b) =>
      (a.distanceM ?? Number.POSITIVE_INFINITY) -
        (b.distanceM ?? Number.POSITIVE_INFINITY) ||
      b._score - a._score,
  );

  const deduped = dedupeIncidentsByMessage(matched);
  return deduped.map(({ _score: _, ...rest }) => rest);
}

export function getRoadWorkCoordinates(
  work: RoadWork,
): { lat: number; lng: number } | null {
  let lat = Number(work.Latitude);
  let lng = Number(work.Longitude);
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return null;
  if (lat > 20 && lng < 20) {
    const swap = lat;
    lat = lng;
    lng = swap;
  }
  if (!isPlausibleSingaporeCoord(lat, lng)) return null;
  return { lat, lng };
}

export function roadWorksHaveGeoCoordinates(works: RoadWork[]): boolean {
  return works.some((w) => getRoadWorkCoordinates(w) !== null);
}

function parseLtaDate(isoDate: string): Date | null {
  if (!isoDate?.trim()) return null;
  const d = new Date(`${isoDate.slice(0, 10)}T00:00:00Z`);
  return Number.isNaN(d.getTime()) ? null : d;
}

function startOfUtcDay(d: Date): Date {
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
}

/** Active when today is within StartDate–EndDate if those fields exist. */
export function isRoadWorkActive(
  work: RoadWork,
  reference = new Date(),
): boolean {
  const today = startOfUtcDay(reference).getTime();
  const start = parseLtaDate(work.StartDate);
  const end = parseLtaDate(work.EndDate);
  if (start && today < start.getTime()) return false;
  if (end && today > end.getTime()) return false;
  return true;
}

function roadWorkTextScore(
  work: RoadWork,
  expresswayCode?: string,
  placePhrase?: string,
): number {
  const name = work.RoadName.toUpperCase();
  if (expresswayCode) {
    return roadWorkMatchesExpresswayTerms(work.RoadName, expresswayCode) ? 100 : 0;
  }
  if (placePhrase) {
    return name.includes(placePhrase.toUpperCase()) ? 50 : 0;
  }
  return 0;
}

/** Prefer shorter / recently started / soon-ending works over multi-year projects. */
function roadWorkTemporalBoost(
  work: RoadWork,
  reference = new Date(),
): number {
  const start = parseLtaDate(work.StartDate);
  const end = parseLtaDate(work.EndDate);
  const today = startOfUtcDay(reference).getTime();
  let boost = 0;

  if (start && end) {
    const durationDays = (end.getTime() - start.getTime()) / 86_400_000;
    if (durationDays > 365) boost -= 40;
    else if (durationDays > 180) boost -= 15;

    const daysToEnd = (end.getTime() - today) / 86_400_000;
    if (daysToEnd >= 0 && daysToEnd <= 30) boost += 25;

    const daysSinceStart = (today - start.getTime()) / 86_400_000;
    if (daysSinceStart >= 0 && daysSinceStart <= 14) boost += 15;
  }

  return boost;
}

function roadWorkMatchesQuery(
  work: RoadWork,
  query: string,
  kind: IncidentSearchKind,
): boolean {
  const q = query.trim();
  if (kind === "expressway" && q) {
    return roadWorkMatchesExpresswayTerms(work.RoadName, q);
  }
  if (kind === "place_with_anchor" || kind === "free_text") {
    if (!q) return false;
    return work.RoadName.toUpperCase().includes(q.toUpperCase());
  }
  return false;
}

export interface RoadWorksFilterResult {
  matches: RoadWork[];
  geoAvailableInFeed: boolean;
  usedGeoFilter: boolean;
}

export function filterRoadWorksNear(
  works: RoadWork[],
  query: string,
  anchor?: { lat: number; lng: number },
  radiusM = 5000,
  maxResults = ROAD_WORKS_SPEAK_LIMIT,
  kind: IncidentSearchKind = "free_text",
): RoadWorksFilterResult {
  const active = works.filter((w) => isRoadWorkActive(w));
  const geoAvailableInFeed = roadWorksHaveGeoCoordinates(active);
  const q = query.trim();
  const expresswayCode =
    kind === "expressway" && isExpresswayCode(q) ? q.toUpperCase() : undefined;

  type Scored = { work: RoadWork; score: number; distanceM?: number };

  let scored: Scored[] = [];

  if (anchor) {
    if (geoAvailableInFeed) {
      for (const w of active) {
        const pos = getRoadWorkCoordinates(w);
        if (!pos) continue;
        const distanceM = haversineMeters(anchor.lat, anchor.lng, pos.lat, pos.lng);
        if (distanceM > radiusM) continue;
        scored.push({
          work: w,
          score:
            roadWorkTextScore(w, expresswayCode, kind === "place_with_anchor" ? q : undefined) +
            roadWorkTemporalBoost(w),
          distanceM,
        });
      }
      scored.sort(
        (a, b) =>
          (a.distanceM ?? 0) - (b.distanceM ?? 0) || b.score - a.score,
      );
      let deduped = dedupeRoadWorksByRoadAndDates(scored.map((s) => s.work));
      if (q && kind !== "geo_only" && kind !== "expressway") {
        const textOnly = active.filter((w) =>
          roadWorkMatchesQuery(w, q, "free_text"),
        );
        deduped = dedupeRoadWorksByRoadAndDates([...deduped, ...textOnly]);
      }
      return {
        matches: deduped.slice(0, maxResults),
        geoAvailableInFeed: true,
        usedGeoFilter: true,
      };
    }
    if (q && (kind === "expressway" || kind === "place_with_anchor" || kind === "free_text")) {
      scored = active
        .filter((w) => roadWorkMatchesQuery(w, q, kind))
        .map((w) => ({
          work: w,
          score:
            roadWorkTextScore(w, expresswayCode, kind === "place_with_anchor" ? q : undefined) +
            roadWorkTemporalBoost(w),
        }));
    }
    scored.sort((a, b) => b.score - a.score);
    const dedupedAnchor = dedupeRoadWorksByRoadAndDates(scored.map((s) => s.work));
    return {
      matches: dedupedAnchor.slice(0, maxResults),
      geoAvailableInFeed: false,
      usedGeoFilter: false,
    };
  }

  if (!q) {
    return { matches: [], geoAvailableInFeed, usedGeoFilter: false };
  }

  scored = active
    .filter((w) => roadWorkMatchesQuery(w, q, kind))
    .map((w) => ({
      work: w,
      score:
        roadWorkTextScore(w, expresswayCode, undefined) + roadWorkTemporalBoost(w),
    }));
  scored.sort((a, b) => b.score - a.score);

  const deduped = dedupeRoadWorksByRoadAndDates(scored.map((s) => s.work));
  return {
    matches: deduped.slice(0, maxResults),
    geoAvailableInFeed,
    usedGeoFilter: false,
  };
}

export interface NearestCarparkResult {
  carparks: Array<CarparkLot & { distanceM: number }>;
  /** True when every nearby option has zero lots available. */
  onlyFullNearby: boolean;
}

export function nearestCarparks(
  lots: CarparkLot[],
  lat: number,
  lng: number,
  limit = 5,
  lotType?: string,
): NearestCarparkResult {
  const withDist = lots
    .map((lot) => {
      const pos = parseCarparkLocation(lot.Location);
      if (!pos) return null;
      if (lotType && lot.LotType.toUpperCase() !== lotType.toUpperCase()) return null;
      return {
        ...lot,
        distanceM: haversineMeters(lat, lng, pos.lat, pos.lng),
      };
    })
    .filter((x): x is CarparkLot & { distanceM: number } => x !== null);

  withDist.sort((a, b) => a.distanceM - b.distanceM);

  const withLots = withDist.filter((c) => c.AvailableLots > 0);
  if (withLots.length > 0) {
    return {
      carparks: withLots.slice(0, limit),
      onlyFullNearby: false,
    };
  }

  return {
    carparks: withDist.slice(0, Math.min(limit, 2)),
    onlyFullNearby: withDist.length > 0,
  };
}

export function filterIncidentsAlongRoute(
  incidents: TrafficIncident[],
  routePoints: LatLng[],
  corridorM = 800,
  expresswayCodes: string[] = [],
  routeEwDirections: RouteEwDirection[] = [],
): TrafficIncident[] {
  if (routePoints.length === 0 && expresswayCodes.length === 0) return [];

  const matched = incidents.filter((inc) => {
    const onEw = expresswayCodes.filter((code) =>
      incidentMatchesExpresswayQuery(inc.Message, code),
    );
    if (onEw.length > 0) {
      const directionOk = onEw.some((code) =>
        incidentTowardsMatchesRoute(
          inc.Message,
          code,
          directionKeysOnRoute(routeEwDirections, code),
        ),
      );
      if (!directionOk) return false;
      const incPos = incidentLatLng(inc);
      if (incPos) {
        const d = minDistanceToRouteM(incPos, routePoints);
        if (routePoints.length === 0) return true;
        return d <= corridorM;
      }
      return routePoints.length === 0;
    }
    const incPos = incidentLatLng(inc);
    if (!incPos) return false;
    return minDistanceToRouteM(incPos, routePoints) <= corridorM;
  });
  return dedupeIncidentsByMessage(matched);
}

export function filterRoadWorksAlongRoute(
  works: RoadWork[],
  routePoints: LatLng[],
  corridorM = 800,
  expresswayCodes: string[] = [],
): RoadWork[] {
  const active = works.filter((w) => isRoadWorkActive(w));
  const geoAvailable = roadWorksHaveGeoCoordinates(active);

  const matched = active.filter((w) => {
    const onEw =
      expresswayCodes.length > 0 &&
      expresswayCodes.some((code) =>
        roadWorkMatchesExpresswayTerms(w.RoadName, code),
      );
    const pos = getRoadWorkCoordinates(w);
    if (pos) {
      const d = minDistanceToRouteM(pos, routePoints);
      if (d <= corridorM) return true;
      if (onEw && routePoints.length === 0) return true;
      return false;
    }
    return onEw && !geoAvailable;
  });
  const deduped = dedupeRoadWorksByRoadAndDates(matched);
  return deduped;
}

/** Keep only the latest end date per road name (spoken display only). */
export function mergeRoadWorksByRoadName(works: RoadWork[]): RoadWork[] {
  const byRoad = new Map<string, RoadWork[]>();
  for (const w of works) {
    const key = w.RoadName.replace(/\s+/g, " ").trim().toUpperCase();
    const list = byRoad.get(key) ?? [];
    list.push(w);
    byRoad.set(key, list);
  }
  const merged: RoadWork[] = [];
  for (const list of byRoad.values()) {
    list.sort((a, b) => b.EndDate.localeCompare(a.EndDate));
    merged.push(list[0]!);
  }
  return merged;
}

/** Cap road works for spoken summaries (route diff uses the uncapped list). */
export function limitRoadWorksForRouteSpeak(
  works: RoadWork[],
  maxResults = ROAD_WORKS_SPEAK_LIMIT,
): RoadWork[] {
  return works.slice(0, maxResults);
}

export function formatIncidentForRoute(inc: TrafficIncident): string {
  const short = inc.Message.replace(/^\(\d+\/\d+\)\d{1,2}:\d{2}\s*/, "");
  const parts = [inc.Type, short];
  return parts.filter(Boolean).join(": ");
}

export function formatRoadWorkForRoute(work: RoadWork): string {
  const extra = work.Other?.trim();
  return extra
    ? `Road works on ${work.RoadName} until ${work.EndDate}. ${extra}`
    : `Road works on ${work.RoadName} until ${work.EndDate}.`;
}

/** Test helper */
export function clearLtaCaches(): void {
  incidentsCache.clear();
  roadworksCache.clear();
  carparkCache.clear();
}