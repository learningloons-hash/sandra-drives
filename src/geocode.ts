import type { AppConfig } from "./config.js";
import { BoundedTtlCache } from "./cache.js";
import { normalizePlaceKey, parseLatLng } from "./geo.js";
import { resolvePlace } from "./places.js";

const ONEMAP_SEARCH_URL =
  "https://www.onemap.gov.sg/api/common/elastic/search";
const ONEMAP_CACHE_TTL_SECONDS = 3600;
const ONEMAP_CACHE_MAX = 400;

const oneMapPlaceCache = new BoundedTtlCache<ResolvedPlace>(
  ONEMAP_CACHE_TTL_SECONDS,
  ONEMAP_CACHE_MAX,
);

/** Six-digit Singapore postal code (0–8xxxxx per SingPost ranges). */
export function parseSingaporePostalCode(input: string): string | null {
  const t = input.trim();
  const bare = t.match(/^(\d{6})$/);
  if (bare?.[1] && /^[0-8]\d{5}$/.test(bare[1])) return bare[1];
  const withCountry = t.match(/^singapore\s+(\d{6})$/i);
  if (withCountry?.[1] && /^[0-8]\d{5}$/.test(withCountry[1])) return withCountry[1];
  return null;
}

export interface ResolvedPlace {
  lat: number;
  lng: number;
  label: string;
  /** When set, Google Routes should use this address string. */
  googleAddress?: string;
}

export type OneMapSearchFailure =
  | { kind: "unreachable"; detail: string }
  | { kind: "no_match"; detail: string }
  | { kind: "unauthorized"; detail: string };

interface OneMapSearchResult {
  found?: number;
  results?: Array<{
    SEARCHVAL?: string;
    ADDRESS?: string;
    LATITUDE?: string;
    LONGITUDE?: string;
    BUILDINGNAME?: string;
    BUILDING?: string;
  }>;
}

interface OneMapRevgeocodeResult {
  GeocodeInfo?: Array<{
    BLOCK?: string;
    ROAD?: string;
    BUILDINGNAME?: string;
    POSTALCODE?: string;
  }>;
}

function oneMapHeaders(token: string): Record<string, string> {
  if (!token) return {};
  return { Authorization: token.startsWith("Bearer ") ? token : `Bearer ${token}` };
}

function placeFromOneMapRow(
  row: NonNullable<OneMapSearchResult["results"]>[number],
  searchVal: string,
): ResolvedPlace | null {
  if (!row?.LATITUDE || !row?.LONGITUDE) return null;
  const lat = Number(row.LATITUDE);
  const lng = Number(row.LONGITUDE);
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return null;
  const building =
    row.BUILDINGNAME?.trim() || row.BUILDING?.trim() || undefined;
  const label =
    building || row.ADDRESS?.trim() || row.SEARCHVAL?.trim() || searchVal;
  return { lat, lng, label };
}

/** Build OneMap search variants (MRT station suffix, punctuation, postal forms). */
export function oneMapSearchVariants(input: string): string[] {
  const trimmed = input.trim().replace(/\s+/g, " ");
  if (!trimmed) return [];

  const seen = new Set<string>();
  const out: string[] = [];
  const add = (s: string) => {
    const t = s.trim().replace(/\s+/g, " ");
    if (!t || seen.has(t.toLowerCase())) return;
    seen.add(t.toLowerCase());
    out.push(t);
  };

  add(trimmed);

  const noPunct = trimmed.replace(/[.'’]/g, "").replace(/\s+/g, " ");
  add(noPunct);

  const postal = parseSingaporePostalCode(trimmed);
  if (postal) {
    add(postal);
    add(`Singapore ${postal}`);
  }

  if (/\bmrt\b/i.test(trimmed) && !/\bstation\b/i.test(trimmed)) {
    add(`${trimmed} Station`);
    add(trimmed.replace(/\bmrt\b/i, "MRT Station"));
  }

  if (/\bstation\b/i.test(trimmed) && !/\bmrt\b/i.test(trimmed)) {
    add(trimmed.replace(/\bstation\b/i, "MRT Station"));
  }

  return out;
}

async function fetchOneMapSearchRaw(
  searchVal: string,
  token: string,
  fetchImpl: typeof fetch,
): Promise<{ ok: boolean; status: number; data?: OneMapSearchResult; detail?: string }> {
  const url = new URL(ONEMAP_SEARCH_URL);
  url.searchParams.set("searchVal", searchVal);
  url.searchParams.set("returnGeom", "Y");
  url.searchParams.set("getAddrDetails", "Y");
  url.searchParams.set("pageNum", "1");

  const tryFetch = async (headers: Record<string, string>) => {
    const res = await fetchImpl(url.toString(), { headers });
    let data: OneMapSearchResult | undefined;
    try {
      data = (await res.json()) as OneMapSearchResult;
    } catch {
      return { ok: false, status: res.status, detail: "invalid JSON from OneMap" };
    }
    if (!res.ok) {
      const msg =
        (data as { message?: string })?.message ??
        `HTTP ${res.status}`;
      return { ok: false, status: res.status, detail: String(msg) };
    }
    return { ok: true, status: res.status, data };
  };

  const noAuth = await tryFetch({});
  if (noAuth.ok) return noAuth;

  if (noAuth.status === 401 && token) {
    return tryFetch(oneMapHeaders(token));
  }

  return noAuth;
}

export async function oneMapElasticSearch(
  searchVal: string,
  fetchImpl: typeof fetch,
  token = process.env.ONEMAP_TOKEN?.trim() ?? "",
): Promise<
  | { ok: true; place: ResolvedPlace; cacheKey: string }
  | { ok: false; failure: OneMapSearchFailure }
> {
  const cacheKey = normalizePlaceKey(searchVal);
  const cached = oneMapPlaceCache.get(cacheKey);
  if (cached) return { ok: true, place: cached, cacheKey };

  const raw = await fetchOneMapSearchRaw(searchVal, token, fetchImpl);
  if (!raw.ok) {
    if (raw.status === 401) {
      return {
        ok: false,
        failure: {
          kind: "unauthorized",
          detail: token
            ? "OneMap rejected the configured ONEMAP_TOKEN"
            : "OneMap search requires ONEMAP_TOKEN (see onemap.gov.sg/apidocs) or use lat,lng or a built-in landmark",
        },
      };
    }
    return {
      ok: false,
      failure: {
        kind: "unreachable",
        detail: raw.detail ?? `OneMap HTTP ${raw.status}`,
      },
    };
  }

  const row = raw.data?.results?.[0];
  const place = row ? placeFromOneMapRow(row, searchVal) : null;
  if (!place) {
    return {
      ok: false,
      failure: {
        kind: "no_match",
        detail: `No OneMap match for "${searchVal}"`,
      },
    };
  }

  oneMapPlaceCache.set(cacheKey, place);
  return { ok: true, place, cacheKey };
}

export async function resolveViaOneMap(
  input: string,
  fetchImpl: typeof fetch,
): Promise<
  | { ok: true; place: ResolvedPlace }
  | { ok: false; failure: OneMapSearchFailure }
> {
  const variants = oneMapSearchVariants(input);
  let lastFailure: OneMapSearchFailure = {
    kind: "no_match",
    detail: `No OneMap match for "${input.trim()}"`,
  };

  for (const variant of variants) {
    const hit = await oneMapElasticSearch(variant, fetchImpl);
    if (hit.ok) return { ok: true, place: hit.place };
    lastFailure = hit.failure;
    if (hit.failure.kind === "unreachable" || hit.failure.kind === "unauthorized") {
      return { ok: false, failure: hit.failure };
    }
  }

  return { ok: false, failure: lastFailure };
}

export function clearOneMapPlaceCache(): void {
  oneMapPlaceCache.clear();
}

export function oneMapCacheSizeForTests(): number {
  return oneMapPlaceCache.size();
}

export async function reverseGeocodeLabel(
  lat: number,
  lng: number,
  config: AppConfig,
  fetchImpl: typeof fetch,
): Promise<string | null> {
  const token = process.env.ONEMAP_TOKEN?.trim() ?? "";
  if (!token) return null;
  const url = new URL("https://www.onemap.gov.sg/api/public/revgeocode");
  url.searchParams.set("location", `${lat},${lng}`);
  url.searchParams.set("buffer", "40");
  url.searchParams.set("addressType", "All");
  url.searchParams.set("otherFeatures", "N");
  const res = await fetchImpl(url.toString(), { headers: oneMapHeaders(token) });
  if (!res.ok) return null;
  const data = (await res.json()) as OneMapRevgeocodeResult;
  const info = data.GeocodeInfo?.[0];
  if (!info) return null;
  const road = info.ROAD?.trim();
  const building = info.BUILDINGNAME?.trim();
  if (building && road) return `${building}, ${road}`;
  if (road) return road;
  if (building) return building;
  if (info.POSTALCODE) return `Singapore ${info.POSTALCODE}`;
  return null;
}

/**
 * Resolve a user place string to coordinates and a speakable label.
 * Landmarks in data/places.json are checked before OneMap.
 */
export async function resolvePlaceQuery(
  input: string,
  config: AppConfig,
  fetchImpl: typeof fetch = fetch,
): Promise<ResolvedPlace | null> {
  const trimmed = input.trim();
  const coords = parseLatLng(trimmed);
  if (coords) {
    const rev =
      (await reverseGeocodeLabel(coords.lat, coords.lng, config, fetchImpl)) ??
      undefined;
    return {
      lat: coords.lat,
      lng: coords.lng,
      label: rev ?? formatCoordLabel(coords.lat, coords.lng),
    };
  }

  const staticHit = resolvePlace(trimmed);
  if (staticHit) return staticHit;

  const postal = parseSingaporePostalCode(trimmed);
  const onemap = await resolveViaOneMap(trimmed, fetchImpl);
  if (onemap.ok) {
    if (postal) {
      return { ...onemap.place, googleAddress: `Singapore ${postal}` };
    }
    return onemap.place;
  }

  const key = normalizePlaceKey(trimmed);
  const fuzzy = resolvePlace(key);
  if (fuzzy) return fuzzy;

  return null;
}

export function placeResolutionErrorMessage(
  input: string,
  failure?: OneMapSearchFailure,
): string {
  const trimmed = input.trim();
  const postal = parseSingaporePostalCode(trimmed);
  const shown = postal ? `Singapore ${postal}` : trimmed;

  if (failure?.kind === "unauthorized") {
    return `${shown}: ${failure.detail}`;
  }
  if (failure?.kind === "unreachable") {
    return `${shown}: OneMap place lookup failed (${failure.detail}). Use lat,lng or a known landmark.`;
  }
  if (failure?.kind === "no_match") {
    return `${shown}: no match in OneMap or the built-in landmark list. Try a 6-digit postal code, lat,lng, or a clearer place name.`;
  }
  return `${shown}: unknown place. Use lat,lng, a 6-digit postal code, or a known landmark.`;
}

/** @deprecated Use placeResolutionErrorMessage after resolveViaOneMap. */
export function postalNeedsCoordinatesMessage(input: string): string {
  return placeResolutionErrorMessage(input, {
    kind: "unauthorized",
    detail:
      "postal and place-name lookup uses OneMap (set ONEMAP_TOKEN if OneMap requires a token) or pass coordinates",
  });
}

export function isPostalOnlyPlaceInput(input: string): boolean {
  return parseSingaporePostalCode(input.trim()) !== null;
}

export function hasOneMapToken(): boolean {
  return Boolean(process.env.ONEMAP_TOKEN?.trim());
}

export function googleAddressFromInput(input: string): string | undefined {
  const postal = parseSingaporePostalCode(input.trim());
  if (postal) return `Singapore ${postal}`;
  return undefined;
}

export function formatCoordLabel(lat: number, lng: number): string {
  return `${lat.toFixed(4)}, ${lng.toFixed(4)}`;
}

function ensureSingaporeAddress(place: string): string {
  if (/\bsingapore\b/i.test(place)) return place;
  return `${place}, Singapore`;
}

/** Google Routes intermediate address for a resolved via waypoint. */
export function googleAddressForVia(
  viaInput: string,
  resolved: ResolvedPlace,
): string | undefined {
  if (resolved.googleAddress) return resolved.googleAddress;
  if (parseLatLng(viaInput.trim())) return undefined;
  return ensureSingaporeAddress(resolved.label);
}

/** Prefer human origin/destination label instead of raw coordinates. */
export async function humanizeRouteEndpoint(
  raw: string,
  config: AppConfig,
  fetchImpl: typeof fetch,
  firstRoadFromSteps?: string,
): Promise<string> {
  const trimmed = raw.trim();
  if (!parseLatLng(trimmed)) return trimmed;
  const resolved = await resolvePlaceQuery(trimmed, config, fetchImpl);
  if (resolved && !parseLatLng(resolved.label)) return resolved.label;
  if (firstRoadFromSteps) return firstRoadFromSteps;
  return resolved?.label ?? trimmed;
}

/** Resolve optional route via waypoint to a Google Routes intermediate. */
export async function resolveViaWaypoint(
  via: string,
  config: AppConfig,
  fetchImpl: typeof fetch,
): Promise<
  | { lat: number; lng: number; label: string; googleAddress?: string }
  | null
> {
  const resolved = await resolvePlaceQuery(via, config, fetchImpl);
  if (!resolved) return null;
  return resolved;
}