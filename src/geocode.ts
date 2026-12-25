import type { AppConfig } from "./config.js";
import { BoundedTtlCache } from "./cache.js";
import { normalizePlaceKey, parseLatLng } from "./geo.js";
import { resolvePlace } from "./places.js";
import {
  clearOneMapAuthCacheForTests,
  getOneMapAccessToken,
  oneMapAuthorizationHeader,
} from "./onemap-auth.js";

const ONEMAP_SEARCH_URL =
  "https://www.onemap.gov.sg/api/common/elastic/search";
const NOMINATIM_SEARCH_URL = "https://nominatim.openstreetmap.org/search";
const PLACE_CACHE_TTL_SECONDS = 3600;
const PLACE_CACHE_MAX = 400;
const NOMINATIM_USER_AGENT =
  "sandra-drives/0.1 (Singapore driving MCP; https://github.com/learningloons-hash/sandra-drives)";

const placeCache = new BoundedTtlCache<ResolvedPlace>(
  PLACE_CACHE_TTL_SECONDS,
  PLACE_CACHE_MAX,
);

const GEOCODE_FETCH_TIMEOUT_MS = 8000;
const NOMINATIM_MIN_SPACING_MS = 1000;

let nominatimMinSpacingMs = NOMINATIM_MIN_SPACING_MS;
let nominatimLastRequestAtMs = Number.NEGATIVE_INFINITY;
let nominatimNowMs: (() => number) | undefined;
let nominatimDelay: ((ms: number) => Promise<void>) | undefined;
const nominatimRequestTimestampsForTests: number[] = [];

export function setNominatimThrottleForTests(options: {
  spacingMs?: number;
  nowMs?: () => number;
  delay?: (ms: number) => Promise<void>;
}): void {
  if (options.spacingMs !== undefined) nominatimMinSpacingMs = options.spacingMs;
  nominatimNowMs = options.nowMs;
  nominatimDelay = options.delay;
}

export function resetNominatimThrottleForTests(): void {
  nominatimMinSpacingMs = NOMINATIM_MIN_SPACING_MS;
  nominatimLastRequestAtMs = Number.NEGATIVE_INFINITY;
  nominatimNowMs = undefined;
  nominatimDelay = undefined;
  nominatimRequestTimestampsForTests.length = 0;
}

export function nominatimRequestTimestamps(): readonly number[] {
  return nominatimRequestTimestampsForTests;
}

function geoFetchSignal(): AbortSignal {
  return AbortSignal.timeout(GEOCODE_FETCH_TIMEOUT_MS);
}

async function sleepMs(ms: number): Promise<void> {
  if (ms <= 0) return;
  if (nominatimDelay) {
    await nominatimDelay(ms);
    return;
  }
  await new Promise((r) => setTimeout(r, ms));
}

async function waitForNominatimSlot(): Promise<void> {
  const now = nominatimNowMs?.() ?? Date.now();
  const elapsed = now - nominatimLastRequestAtMs;
  if (elapsed < nominatimMinSpacingMs) {
    await sleepMs(nominatimMinSpacingMs - elapsed);
  }
  const stamp = nominatimNowMs?.() ?? Date.now();
  nominatimLastRequestAtMs = stamp;
  nominatimRequestTimestampsForTests.push(stamp);
}

function isNominatimRetryableStatus(status: number): boolean {
  return status === 429 || status === 629 || status >= 500;
}

export function normalizeNominatimPostcode6(
  raw: string | undefined,
): string | null {
  if (!raw) return null;
  const digits = raw.replace(/\D/g, "");
  if (digits.length < 6) return null;
  return digits.slice(-6);
}

const COARSE_NOMINATIM_ADDRESSTYPES = new Set([
  "country",
  "state",
  "city",
  "region",
]);

/** City-centre fallback Nominatim returns for unknown Singapore queries. */
const SINGAPORE_CENTRE_LAT = 1.2899;
const SINGAPORE_CENTRE_LNG = 103.8519;

export function userQueryAllowsCoarseSingapore(input: string): boolean {
  return /^\s*singapore\s*$/i.test(input.trim());
}

export function isNominatimCoarseAdministrativeHit(hit: NominatimHit): boolean {
  if (hit.class === "boundary") return true;
  if (hit.type === "country" || hit.type === "administrative") return true;
  if (hit.addresstype && COARSE_NOMINATIM_ADDRESSTYPES.has(hit.addresstype)) {
    return true;
  }
  const name = (hit.name ?? "").trim();
  const lat = Number(hit.lat);
  const lng = Number(hit.lon);
  if (
    name.toLowerCase() === "singapore" &&
    Number.isFinite(lat) &&
    Number.isFinite(lng) &&
    Math.abs(lat - SINGAPORE_CENTRE_LAT) < 0.02 &&
    Math.abs(lng - SINGAPORE_CENTRE_LNG) < 0.02
  ) {
    return true;
  }
  if (
    name.toLowerCase() === "singapore" &&
    !hit.address?.postcode &&
    hit.class === "place"
  ) {
    return true;
  }
  return false;
}

/** @deprecated Use isNominatimCoarseAdministrativeHit */
export function isNominatimCountryOrCityHit(hit: NominatimHit): boolean {
  return isNominatimCoarseAdministrativeHit(hit);
}

export function pickNominatimHitForPostal(
  results: NominatimHit[],
  requiredPostal: string,
): NominatimHit | undefined {
  for (const hit of results) {
    if (isNominatimCoarseAdministrativeHit(hit)) continue;
    const pc = normalizeNominatimPostcode6(hit.address?.postcode);
    if (pc === requiredPostal) return hit;
  }
  return undefined;
}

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

export type GeocodeSearchFailure =
  | { kind: "unreachable"; detail: string }
  | { kind: "no_match"; detail: string }
  | { kind: "unauthorized"; detail: string };

interface OneMapSearchResult {
  found?: number;
  error?: string;
  results?: Array<{
    SEARCHVAL?: string;
    ADDRESS?: string;
    LATITUDE?: string;
    LONGITUDE?: string;
    BUILDINGNAME?: string;
    BUILDING?: string;
    BLK_NO?: string;
    ROAD_NAME?: string;
    POSTAL?: string;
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

interface NominatimHit {
  lat: string;
  lon: string;
  display_name?: string;
  class?: string;
  type?: string;
  addresstype?: string;
  name?: string;
  address?: Record<string, string>;
}

export function isNilBuildingName(value: string | undefined): boolean {
  if (!value) return true;
  const t = value.trim();
  return t.length === 0 || /^nil$/i.test(t);
}

function cleanOneMapField(value: string | undefined): string | undefined {
  if (isNilBuildingName(value)) return undefined;
  return value!.trim();
}

function streetBlockLabel(
  blk?: string,
  road?: string,
  postal?: string,
): string | undefined {
  const b = cleanOneMapField(blk);
  const r = cleanOneMapField(road);
  const p = cleanOneMapField(postal);
  if (b && r) return `${b} ${r}`;
  if (r && p) return `${r}, Singapore ${p}`;
  if (r) return r;
  if (p) return `Singapore ${p}`;
  return undefined;
}

/** OneMap row → label; never use BUILDING/BUILDINGNAME "NIL". */
export function placeFromOneMapRow(
  row: NonNullable<OneMapSearchResult["results"]>[number],
  searchVal: string,
): ResolvedPlace | null {
  if (!row?.LATITUDE || !row?.LONGITUDE) return null;
  const lat = Number(row.LATITUDE);
  const lng = Number(row.LONGITUDE);
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return null;

  const building = !isNilBuildingName(row.BUILDINGNAME)
    ? row.BUILDINGNAME!.trim()
    : !isNilBuildingName(row.BUILDING)
      ? row.BUILDING!.trim()
      : undefined;

  const label =
    building ||
    streetBlockLabel(row.BLK_NO, row.ROAD_NAME, row.POSTAL) ||
    row.ADDRESS?.trim() ||
    row.SEARCHVAL?.trim() ||
    searchVal;

  return { lat, lng, label };
}

export function isMrtLrtQuery(query: string): boolean {
  return /\b(mrt|lrt)\b/i.test(query);
}

function mrtPlaceCoreName(input: string): string {
  return input
    .replace(/\s*\b(mrt|lrt)\s*station\b/gi, "")
    .replace(/\s*\b(mrt|lrt)\b/gi, "")
    .replace(/\s+/g, " ")
    .trim();
}

export function nominatimQueries(input: string): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  const add = (s: string) => {
    const t = s.trim().replace(/\s+/g, " ");
    if (!t || seen.has(t.toLowerCase())) return;
    seen.add(t.toLowerCase());
    out.push(t);
  };

  const t = input.trim();
  if (isMrtLrtQuery(t)) {
    const core = mrtPlaceCoreName(t);
    if (core) {
      add(`${core} station`);
      add(`${core} station, Singapore`);
    }
  }

  for (const v of oneMapSearchVariants(input)) add(v);

  if (parseSingaporePostalCode(t)) add(`${t}, Singapore`);
  if (!/\bsingapore\b/i.test(t)) add(`${t}, Singapore`);

  return out;
}

const NOMINATIM_STATION_TYPES = new Set([
  "station",
  "subway",
  "light_rail",
  "stop_position",
  "halt",
]);

export function isNominatimStationHit(hit: NominatimHit): boolean {
  if (
    hit.class === "railway" &&
    hit.type &&
    NOMINATIM_STATION_TYPES.has(hit.type)
  ) {
    return true;
  }
  if (hit.class === "public_transport") return true;
  const label = `${hit.name ?? ""} ${hit.display_name ?? ""}`.toUpperCase();
  return /\bMRT\b|\bLRT\b|\bSTATION\b/.test(label);
}

export function pickNominatimHit(
  results: NominatimHit[],
  mrtLrtContext: boolean,
  userInput?: string,
): NominatimHit | undefined {
  if (results.length === 0) return undefined;
  const allowCoarse =
    userInput !== undefined && userQueryAllowsCoarseSingapore(userInput);
  const candidates = allowCoarse
    ? results
    : results.filter((r) => !isNominatimCoarseAdministrativeHit(r));
  if (candidates.length === 0) return undefined;
  if (mrtLrtContext) {
    const stations = candidates.filter((r) => isNominatimStationHit(r));
    if (stations.length > 0) return stations[0];
    return undefined;
  }
  return candidates[0];
}

function isOneMapMrtStationRow(
  row: NonNullable<OneMapSearchResult["results"]>[number],
): boolean {
  const label = [
    row.BUILDINGNAME,
    row.BUILDING,
    row.SEARCHVAL,
    row.ADDRESS,
  ]
    .filter(Boolean)
    .join(" ")
    .toUpperCase();
  return /\bMRT\b|\bLRT\b|\bSTATION\b/.test(label);
}

export function pickOneMapResultRow(
  results: OneMapSearchResult["results"] | undefined,
  mrtLrtContext: boolean,
): NonNullable<OneMapSearchResult["results"]>[number] | undefined {
  const rows = results ?? [];
  if (rows.length === 0) return undefined;
  if (mrtLrtContext) {
    const station = rows.find((r) => isOneMapMrtStationRow(r));
    return station;
  }
  return rows[0];
}

function labelFromNominatim(hit: NominatimHit): string {
  const name = hit.name?.trim();
  if (name && !isNilBuildingName(name)) return name;
  const dn = hit.display_name?.trim();
  if (dn) return dn.split(",")[0]!.trim();
  return "Singapore";
}

async function nominatimSearch(
  query: string,
  fetchImpl: typeof fetch,
  mrtLrtContext: boolean,
  postalContext: string | null = null,
  geocodeUserInput?: string,
): Promise<ResolvedPlace | null> {
  const url = new URL(NOMINATIM_SEARCH_URL);
  url.searchParams.set("countrycodes", "sg");
  url.searchParams.set("format", "json");
  url.searchParams.set("addressdetails", "1");
  url.searchParams.set("limit", "5");
  url.searchParams.set("q", query);

  const doRequest = async (): Promise<Response | null> => {
    await waitForNominatimSlot();
    try {
      return await fetchImpl(url.toString(), {
        headers: { "User-Agent": NOMINATIM_USER_AGENT },
        signal: geoFetchSignal(),
      });
    } catch {
      return null;
    }
  };

  let res = await doRequest();
  if (res && isNominatimRetryableStatus(res.status)) {
    await sleepMs(nominatimMinSpacingMs);
    res = await doRequest();
  }
  if (!res || !res.ok) return null;
  const data = (await res.json()) as NominatimHit[];
  const hit = postalContext
    ? pickNominatimHitForPostal(data, postalContext)
    : pickNominatimHit(data, mrtLrtContext, geocodeUserInput);
  if (!hit) return null;
  const lat = Number(hit.lat);
  const lng = Number(hit.lon);
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return null;
  return { lat, lng, label: labelFromNominatim(hit) };
}

/** Build OneMap / geocoder search variants (MRT station suffix, punctuation, postal forms). */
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

  if (/\blrt\b/i.test(trimmed) && !/\bstation\b/i.test(trimmed)) {
    add(`${trimmed} Station`);
  }

  if (/\bstation\b/i.test(trimmed) && !/\bmrt\b/i.test(trimmed)) {
    add(trimmed.replace(/\bstation\b/i, "MRT Station"));
  }

  return out;
}

async function fetchOneMapSearchRaw(
  searchVal: string,
  fetchImpl: typeof fetch,
  token: string | undefined,
  forceRefresh = false,
): Promise<{
  ok: boolean;
  status: number;
  data?: OneMapSearchResult;
  detail?: string;
  tokenInvalid?: boolean;
}> {
  const url = new URL(ONEMAP_SEARCH_URL);
  url.searchParams.set("searchVal", searchVal);
  url.searchParams.set("returnGeom", "Y");
  url.searchParams.set("getAddrDetails", "Y");
  url.searchParams.set("pageNum", "1");

  const tryFetch = async (headers: Record<string, string>) => {
    let res: Response;
    try {
      res = await fetchImpl(url.toString(), {
        headers,
        signal: geoFetchSignal(),
      });
    } catch {
      return { ok: false, status: 0, detail: "OneMap network error" };
    }
    let data: OneMapSearchResult | undefined;
    try {
      data = (await res.json()) as OneMapSearchResult;
    } catch {
      return { ok: false, status: res.status, detail: "invalid JSON from OneMap" };
    }
    if (data?.error) {
      return {
        ok: false,
        status: res.status,
        detail: data.error,
        tokenInvalid: /token|expired|unauthor/i.test(data.error),
      };
    }
    if (!res.ok) {
      const msg =
        (data as { message?: string })?.message ?? `HTTP ${res.status}`;
      return {
        ok: false,
        status: res.status,
        detail: String(msg),
        tokenInvalid: res.status === 401,
      };
    }
    return { ok: true, status: res.status, data };
  };

  if (token) {
    const authed = await tryFetch(oneMapAuthorizationHeader(token));
    if (authed.ok) return authed;
    if (authed.tokenInvalid) return authed;
    const bearer = await tryFetch({
      Authorization: token.startsWith("Bearer ") ? token : `Bearer ${token}`,
    });
    if (bearer.ok) return bearer;
    if (bearer.tokenInvalid) return bearer;
    return bearer;
  }

  const anon = await tryFetch({});
  return anon;
}

export function hasOneMapCredentials(): boolean {
  return Boolean(
    process.env.ONEMAP_TOKEN?.trim() ||
      (process.env.ONEMAP_EMAIL?.trim() &&
        process.env.ONEMAP_PASSWORD?.trim()),
  );
}

export async function oneMapElasticSearch(
  searchVal: string,
  fetchImpl: typeof fetch,
  options?: { mrtLrtContext?: boolean },
): Promise<
  | { ok: true; place: ResolvedPlace; cacheKey: string }
  | { ok: false; failure: GeocodeSearchFailure }
> {
  const cacheKey = normalizePlaceKey(searchVal);
  const cached = placeCache.get(cacheKey);
  if (cached) return { ok: true, place: cached, cacheKey };

  const configured = hasOneMapCredentials();
  let token: string | undefined;
  if (configured) {
    try {
      token = await getOneMapAccessToken(fetchImpl);
    } catch {
      return {
        ok: false,
        failure: { kind: "unreachable", detail: "OneMap token fetch failed" },
      };
    }
  }

  let raw = await fetchOneMapSearchRaw(searchVal, fetchImpl, token);
  if (!raw.ok && raw.tokenInvalid) {
    try {
      token = await getOneMapAccessToken(fetchImpl, true);
    } catch {
      return {
        ok: false,
        failure: { kind: "unreachable", detail: "OneMap token refresh failed" },
      };
    }
    raw = await fetchOneMapSearchRaw(searchVal, fetchImpl, token);
  }

  if (!raw.ok) {
    if (raw.status === 401 || raw.tokenInvalid) {
      return {
        ok: false,
        failure: {
          kind: "unauthorized",
          detail: "OneMap unauthorized or token expired",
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

  const row = pickOneMapResultRow(
    raw.data?.results,
    options?.mrtLrtContext ?? isMrtLrtQuery(searchVal),
  );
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

  placeCache.set(cacheKey, place);
  return { ok: true, place, cacheKey };
}

async function resolveViaNominatim(
  input: string,
  fetchImpl: typeof fetch,
): Promise<{ ok: true; place: ResolvedPlace } | { ok: false }> {
  const mrtLrtContext = isMrtLrtQuery(input);
  const postalContext = parseSingaporePostalCode(input);
  for (const query of nominatimQueries(input)) {
    const cacheKey = normalizePlaceKey(`nominatim:${query}`);
    const cached = placeCache.get(cacheKey);
    if (cached) return { ok: true, place: cached };

    const queryPostal =
      postalContext ?? parseSingaporePostalCode(query);
    const place = await nominatimSearch(
      query,
      fetchImpl,
      mrtLrtContext,
      queryPostal,
      input,
    );
    if (!place) continue;
    placeCache.set(cacheKey, place);
    return { ok: true, place };
  }
  return { ok: false };
}

export async function resolveViaOneMap(
  input: string,
  fetchImpl: typeof fetch,
): Promise<
  | { ok: true; place: ResolvedPlace; source: "onemap" | "nominatim" }
  | { ok: false; failure: GeocodeSearchFailure }
> {
  const variants = oneMapSearchVariants(input);
  let lastFailure: GeocodeSearchFailure = {
    kind: "no_match",
    detail: `No match for "${input.trim()}"`,
  };

  const hasOneMapCreds = hasOneMapCredentials();
  const mrtLrtContext = isMrtLrtQuery(input);

  if (hasOneMapCreds) {
    try {
      for (const variant of variants) {
        const hit = await oneMapElasticSearch(variant, fetchImpl, {
          mrtLrtContext,
        });
        if (hit.ok) return { ok: true, place: hit.place, source: "onemap" };
        lastFailure = hit.failure;
      }
    } catch {
      lastFailure = {
        kind: "unreachable",
        detail: "OneMap lookup failed",
      };
    }
  }

  const shouldTryNominatim =
    lastFailure.kind === "unauthorized" ||
    lastFailure.kind === "unreachable" ||
    lastFailure.kind === "no_match";

  if (shouldTryNominatim) {
    try {
      const nom = await resolveViaNominatim(input, fetchImpl);
      if (nom.ok) return { ok: true, place: nom.place, source: "nominatim" };
      if (!hasOneMapCreds) {
        lastFailure = {
          kind: "no_match",
          detail: `Could not resolve "${input.trim()}"`,
        };
      }
    } catch {
      if (lastFailure.kind === "no_match" || !hasOneMapCreds) {
        lastFailure = {
          kind: "unreachable",
          detail: "Nominatim lookup failed",
        };
      }
    }
  }

  if (!hasOneMapCreds && lastFailure.kind === "unauthorized") {
    lastFailure = {
      kind: "no_match",
      detail: `Could not resolve "${input.trim()}"`,
    };
  }

  return { ok: false, failure: lastFailure };
}

export function clearOneMapPlaceCache(): void {
  placeCache.clear();
  clearOneMapAuthCacheForTests();
  resetNominatimThrottleForTests();
}

export function oneMapCacheSizeForTests(): number {
  return placeCache.size();
}

export async function reverseGeocodeLabel(
  lat: number,
  lng: number,
  config: AppConfig,
  fetchImpl: typeof fetch,
): Promise<string | null> {
  const token = await getOneMapAccessToken(fetchImpl);
  if (!token) return null;
  const url = new URL("https://www.onemap.gov.sg/api/public/revgeocode");
  url.searchParams.set("location", `${lat},${lng}`);
  url.searchParams.set("buffer", "40");
  url.searchParams.set("addressType", "All");
  url.searchParams.set("otherFeatures", "N");
  let res: Response;
  try {
    res = await fetchImpl(url.toString(), {
      headers: oneMapAuthorizationHeader(token),
      signal: geoFetchSignal(),
    });
  } catch {
    return null;
  }
  if (!res.ok) return null;
  const data = (await res.json()) as OneMapRevgeocodeResult;
  const info = data.GeocodeInfo?.[0];
  if (!info) return null;
  const road = info.ROAD?.trim();
  const building = !isNilBuildingName(info.BUILDINGNAME)
    ? info.BUILDINGNAME!.trim()
    : undefined;
  if (building && road) return `${building}, ${road}`;
  if (road) return road;
  if (building) return building;
  if (info.POSTALCODE) return `Singapore ${info.POSTALCODE}`;
  return null;
}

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
  const geo = await resolveViaOneMap(trimmed, fetchImpl);
  if (geo.ok) {
    if (postal) {
      return { ...geo.place, googleAddress: `Singapore ${postal}` };
    }
    return geo.place;
  }

  const key = normalizePlaceKey(trimmed);
  const fuzzy = resolvePlace(key);
  if (fuzzy) return fuzzy;

  return null;
}

export function placeResolutionErrorMessage(
  input: string,
  failure?: GeocodeSearchFailure,
): string {
  const trimmed = input.trim();
  const postal = parseSingaporePostalCode(trimmed);
  const shown = postal ? `Singapore ${postal}` : trimmed;

  if (failure?.kind === "unauthorized") {
    return `${shown}: ${failure.detail}. Set ONEMAP_EMAIL/ONEMAP_PASSWORD or ONEMAP_TOKEN, or pass lat,lng.`;
  }
  if (failure?.kind === "unreachable") {
    return `${shown}: place lookup failed (${failure.detail}). Use lat,lng or a known landmark.`;
  }
  if (failure?.kind === "no_match") {
    if (!hasOneMapCredentials()) {
      return `${shown}: could not be resolved (built-in landmarks, Nominatim, or lat,lng).`;
    }
    return `${shown}: no match in OneMap, Nominatim, or the built-in landmark list.`;
  }
  return `${shown}: unknown place. Use lat,lng, a 6-digit postal code, or a known landmark.`;
}

/** @deprecated Use placeResolutionErrorMessage after resolveViaOneMap. */
export function postalNeedsCoordinatesMessage(input: string): string {
  return placeResolutionErrorMessage(input);
}

export function isPostalOnlyPlaceInput(input: string): boolean {
  return parseSingaporePostalCode(input.trim()) !== null;
}

export function hasOneMapToken(): boolean {
  return hasOneMapCredentials();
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
  if (isNilBuildingName(resolved.label)) return undefined;
  return ensureSingaporeAddress(resolved.label);
}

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