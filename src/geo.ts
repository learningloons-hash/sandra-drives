const EARTH_RADIUS_M = 6_371_000;

export function haversineMeters(
  lat1: number,
  lon1: number,
  lat2: number,
  lon2: number,
): number {
  const toRad = (d: number) => (d * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(lon2 - lon1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) ** 2;
  return 2 * EARTH_RADIUS_M * Math.asin(Math.sqrt(a));
}

export function formatDistance(meters: number): string {
  if (meters < 1000) return `${Math.round(meters / 50) * 50}m`;
  const km = meters / 1000;
  if (km < 10) return `${km.toFixed(1)} km`;
  return `${Math.round(km)} km`;
}

export function formatKmDelta(fromKm: number, toKm: number): string {
  const deltaM = Math.abs(toKm - fromKm) * 1000;
  if (deltaM < 200) return "just ahead";
  return `in ${formatDistance(deltaM)}`;
}

/** Parse "1.303,103.874" or "@1.303,103.874" */
export function parseLatLng(input: string): { lat: number; lng: number } | null {
  const trimmed = input.trim().replace(/^@/, "");
  const m = trimmed.match(/^(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)$/);
  if (!m) return null;
  const lat = Number(m[1]);
  const lng = Number(m[2]);
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return null;
  if (lat < 0.5 || lat > 1.6 || lng < 103 || lng > 105) return null;
  return { lat, lng };
}

export function normalizePlaceKey(name: string): string {
  return name.trim().toLowerCase().replace(/\s+/g, " ");
}

export function collapseWhitespace(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}