import type { AppConfig } from "./config.js";
import { normalizePlaceKey, parseLatLng } from "./geo.js";
import { resolvePlace } from "./places.js";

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

interface OneMapSearchResult {
  found?: number;
  results?: Array<{
    SEARCHVAL?: string;
    ADDRESS?: string;
    LATITUDE?: string;
    LONGITUDE?: string;
    BUILDINGNAME?: string;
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
  return token ? { Authorization: `Bearer ${token}` } : {};
}

async function oneMapSearch(
  searchVal: string,
  token: string,
  fetchImpl: typeof fetch,
): Promise<ResolvedPlace | null> {
  if (!token) return null;
  const url = new URL("https://www.onemap.gov.sg/api/common/elastic/search");
  url.searchParams.set("searchVal", searchVal);
  url.searchParams.set("returnGeom", "Y");
  url.searchParams.set("getAddrDetails", "Y");
  url.searchParams.set("pageNum", "1");
  const res = await fetchImpl(url.toString(), { headers: oneMapHeaders(token) });
  if (!res.ok) return null;
  const data = (await res.json()) as OneMapSearchResult;
  const row = data.results?.[0];
  if (!row?.LATITUDE || !row?.LONGITUDE) return null;
  const lat = Number(row.LATITUDE);
  const lng = Number(row.LONGITUDE);
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return null;
  const label =
    row.BUILDINGNAME?.trim() ||
    row.ADDRESS?.trim() ||
    row.SEARCHVAL?.trim() ||
    searchVal;
  return { lat, lng, label };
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
 * Postal codes use exact `Singapore NNNNNN` for Google when coords are not returned.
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

  const postal = parseSingaporePostalCode(trimmed);
  if (postal) {
    const exact = `Singapore ${postal}`;
    const token = process.env.ONEMAP_TOKEN?.trim() ?? "";
    const onemap = await oneMapSearch(exact, token, fetchImpl);
    if (onemap) return { ...onemap, googleAddress: exact };
    return null;
  }

  const staticHit = resolvePlace(trimmed);
  if (staticHit) return staticHit;

  const token = process.env.ONEMAP_TOKEN?.trim() ?? "";
  const onemap = await oneMapSearch(trimmed, token, fetchImpl);
  if (onemap) return onemap;

  const key = normalizePlaceKey(trimmed);
  const fuzzy = resolvePlace(key);
  if (fuzzy) return fuzzy;

  return null;
}

/** Spoken when carpark/incidents tools get a postal without ONEMAP_TOKEN coords. */
export function postalNeedsCoordinatesMessage(input: string): string {
  const postal = parseSingaporePostalCode(input.trim());
  const shown = postal ? `Singapore ${postal}` : input.trim();
  return `${shown}: postal lookup for carpark and incidents needs ONEMAP_TOKEN configured, or pass coordinates or a place name. Driving routes still accept postals via Google Routes without extra geocoding APIs.`;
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