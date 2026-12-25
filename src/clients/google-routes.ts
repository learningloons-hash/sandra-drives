import type { AppConfig } from "../config.js";
import { TtlCache } from "../cache.js";
import { googleAddressFromInput } from "../geocode.js";

const routeCache = new TtlCache<DrivingRouteResult>(180);

const ROUTES_FIELD_MASK = [
  "routes.duration",
  "routes.distanceMeters",
  "routes.legs.steps.navigationInstruction",
  "routes.legs.steps.distanceMeters",
  "routes.legs.steps.startLocation",
  "routes.legs.steps.endLocation",
  "geocodingResults.origin.geocoderStatus",
  "geocodingResults.destination.geocoderStatus",
  "geocodingResults.origin.partialMatch",
  "geocodingResults.destination.partialMatch",
].join(",");

export interface NavigationInstruction {
  maneuver?: string;
  instructions?: string;
}

export interface LatLngLiteral {
  latitude: number;
  longitude: number;
}

export interface RouteLegStep {
  distanceMeters?: number;
  staticDuration?: string;
  navigationInstruction?: NavigationInstruction;
  startLocation?: { latLng?: LatLngLiteral };
  endLocation?: { latLng?: LatLngLiteral };
}

export interface RouteSummary {
  durationMinutes: number;
  distanceMeters: number;
  speakable: string;
  caveat?: string;
}

export interface DrivingRouteAlternative {
  durationMinutes: number;
  distanceMeters: number;
  steps: RouteLegStep[];
}

export interface DrivingRouteResult {
  durationMinutes: number;
  distanceMeters: number;
  speakable: string;
  caveat?: string;
  /** Fastest route steps (same as alternatives[0].steps). */
  steps: RouteLegStep[];
  /** Up to 3 routes, sorted fastest-first (duration, then distance). */
  alternatives: DrivingRouteAlternative[];
}

type LocationInput =
  | { address: string }
  | { lat: number; lng: number };

interface GeocodedWaypoint {
  geocoderStatus?: { code?: number; message?: string };
  partialMatch?: boolean;
}

type LocationInputKind = "address" | "coordinates";

function toWaypoint(loc: LocationInput, passThrough = false) {
  const base =
    "address" in loc
      ? { address: loc.address }
      : {
          location: {
            latLng: { latitude: loc.lat, longitude: loc.lng },
          },
        };
  if (passThrough) {
    return { ...base, via: true };
  }
  return base;
}

function ensureSingaporeAddress(place: string): string {
  if (/\bsingapore\b/i.test(place)) return place;
  return `${place}, Singapore`;
}

export function normalizeEtaRouteKey(
  from: string,
  to: string,
  via?: string,
): string {
  const norm = (s: string) => {
    const t = s.trim().toLowerCase();
    const ll = t.match(/^@?(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)$/);
    if (ll) {
      return `${Number(ll[1]).toFixed(5)},${Number(ll[2]).toFixed(5)}`;
    }
    return t.replace(/\s+/g, " ");
  };
  const base = `${norm(from)}→${norm(to)}`;
  if (!via?.trim()) return base;
  return `${base}|via:${norm(via)}`;
}

export function clearEtaCache(): void {
  routeCache.clear();
}

export function parseLocation(input: string): LocationInput {
  const trimmed = input.trim();
  const latLng = trimmed.match(/^@?(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)$/);
  if (latLng) {
    return { lat: Number(latLng[1]), lng: Number(latLng[2]) };
  }
  const postalAddress = googleAddressFromInput(trimmed);
  if (postalAddress) {
    return { address: postalAddress };
  }
  return { address: ensureSingaporeAddress(trimmed) };
}

function locationKind(input: string): LocationInputKind {
  const loc = parseLocation(input);
  return "lat" in loc ? "coordinates" : "address";
}

function geocodingCaveat(
  geocoding: { origin?: GeocodedWaypoint; destination?: GeocodedWaypoint } | undefined,
  fromKind: LocationInputKind,
  toKind: LocationInputKind,
): string | undefined {
  if (!geocoding) return undefined;

  const flags: string[] = [];

  const check = (
    label: string,
    wp: GeocodedWaypoint | undefined,
    kind: LocationInputKind,
  ) => {
    if (kind !== "address" || !wp) return;
    const code = wp.geocoderStatus?.code;
    if (code !== undefined && code !== 0) {
      flags.push(`${label} did not geocode cleanly`);
    } else if (wp.partialMatch) {
      flags.push(`${label} is only a partial address match`);
    }
  };

  check("Origin", geocoding.origin, fromKind);
  check("Destination", geocoding.destination, toKind);

  if (flags.length === 0) return undefined;
  return `${flags.join("; ")}. Confirm place names on a map.`;
}

function parseDurationSeconds(duration: string): number {
  const m = duration.match(/(\d+)s/);
  if (m) return Number(m[1]);
  return Number(duration) || 0;
}

function stepsFromRoute(route: {
  legs?: Array<{ steps?: RouteLegStep[] }>;
}): RouteLegStep[] {
  const steps: RouteLegStep[] = [];
  for (const leg of route.legs ?? []) {
    for (const step of leg.steps ?? []) {
      steps.push(step);
    }
  }
  return steps;
}

export interface RouteWaypointResolved {
  lat?: number;
  lng?: number;
  address?: string;
}

export async function computeDrivingRoute(
  config: AppConfig,
  from: string,
  to: string,
  fetchImpl: typeof fetch = fetch,
  options?: { via?: RouteWaypointResolved },
): Promise<DrivingRouteResult> {
  if (!config.googleRoutesApiKey) {
    throw new Error("GOOGLE_ROUTES_API_KEY is not set");
  }

  const fromTrim = from.trim();
  const toTrim = to.trim();
  const viaLabel = options?.via
    ? options.via.address ??
      (options.via.lat !== undefined && options.via.lng !== undefined
        ? `${options.via.lat},${options.via.lng}`
        : undefined)
    : undefined;

  const cacheKey = normalizeEtaRouteKey(fromTrim, toTrim, viaLabel);
  const cached = routeCache.get(cacheKey);
  if (cached) return cached;

  const fromKind = locationKind(fromTrim);
  const toKind = locationKind(toTrim);

  const intermediates =
    options?.via !== undefined
      ? [
          toWaypoint(
            options.via.lat !== undefined && options.via.lng !== undefined
              ? { lat: options.via.lat, lng: options.via.lng }
              : { address: options.via.address ?? "" },
            true,
          ),
        ]
      : undefined;

  const body: Record<string, unknown> = {
    origin: toWaypoint(parseLocation(fromTrim)),
    destination: toWaypoint(parseLocation(toTrim)),
    travelMode: "DRIVE",
    routingPreference: "TRAFFIC_AWARE",
    units: "METRIC",
    computeAlternativeRoutes: !intermediates,
  };
  if (intermediates?.length) {
    body.intermediates = intermediates;
  }

  const res = await fetchImpl(
    "https://routes.googleapis.com/directions/v2:computeRoutes",
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Goog-Api-Key": config.googleRoutesApiKey,
        "X-Goog-FieldMask": ROUTES_FIELD_MASK,
      },
      body: JSON.stringify(body),
    },
  );

  if (!res.ok) {
    const text = await res.text();
    throw new Error(`Google Routes API error ${res.status}: ${text.slice(0, 200)}`);
  }

  const data = (await res.json()) as {
    routes?: Array<{
      duration?: string;
      distanceMeters?: number;
      legs?: Array<{ steps?: RouteLegStep[] }>;
    }>;
    geocodingResults?: {
      origin?: GeocodedWaypoint;
      destination?: GeocodedWaypoint;
    };
  };

  const parsed = (data.routes ?? [])
    .slice(0, 3)
    .map((r) => {
      const seconds = parseDurationSeconds(r.duration ?? "0");
      return {
        seconds,
        durationMinutes: Math.max(1, Math.round(seconds / 60)),
        distanceMeters: r.distanceMeters ?? 0,
        steps: stepsFromRoute(r),
      };
    })
    .filter((r) => r.seconds > 0 && r.steps.length > 0);

  if (parsed.length === 0) {
    throw new Error("No driving route found between those places");
  }

  const displayedDistanceKm = (meters: number) =>
    Number((meters / 1000).toFixed(1));

  parsed.sort(
    (a, b) =>
      a.durationMinutes - b.durationMinutes ||
      displayedDistanceKm(a.distanceMeters) -
        displayedDistanceKm(b.distanceMeters) ||
      a.distanceMeters - b.distanceMeters ||
      a.seconds - b.seconds,
  );

  const alternatives: DrivingRouteAlternative[] = parsed.map((r) => ({
    durationMinutes: r.durationMinutes,
    distanceMeters: r.distanceMeters,
    steps: r.steps,
  }));

  const fastest = alternatives[0]!;
  const km = (fastest.distanceMeters / 1000).toFixed(1);
  const caveat = geocodingCaveat(data.geocodingResults, fromKind, toKind);

  const result: DrivingRouteResult = {
    durationMinutes: fastest.durationMinutes,
    distanceMeters: fastest.distanceMeters,
    speakable: `${fastest.durationMinutes} min, ${km} km`,
    caveat,
    steps: fastest.steps,
    alternatives,
  };
  routeCache.set(cacheKey, result, config.cacheTtl.eta);
  return result;
}

export async function computeEta(
  config: AppConfig,
  from: string,
  to: string,
  fetchImpl: typeof fetch = fetch,
): Promise<RouteSummary> {
  const route = await computeDrivingRoute(config, from, to, fetchImpl);
  return {
    durationMinutes: route.durationMinutes,
    distanceMeters: route.distanceMeters,
    speakable: route.speakable,
    caveat: route.caveat,
  };
}