import type { RouteLegStep } from "./clients/google-routes.js";
import { haversineMeters } from "./geo.js";

export interface LatLng {
  lat: number;
  lng: number;
}

function stepPoint(
  step: RouteLegStep,
  which: "start" | "end",
): LatLng | undefined {
  const loc =
    which === "start"
      ? step.startLocation?.latLng
      : step.endLocation?.latLng;
  if (!loc) return undefined;
  const lat = loc.latitude;
  const lng = loc.longitude;
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return undefined;
  return { lat, lng };
}

export function collectRoutePoints(steps: RouteLegStep[]): LatLng[] {
  const points: LatLng[] = [];
  for (const step of steps) {
    const start = stepPoint(step, "start");
    const end = stepPoint(step, "end");
    if (start) points.push(start);
    if (end) points.push(end);
  }
  return points;
}

export function isPlausibleSingaporeCoord(lat: number, lng: number): boolean {
  return lat > 1.1 && lat < 1.5 && lng > 103.5 && lng < 104.1;
}

export function minDistanceToRouteM(
  point: LatLng,
  routePoints: LatLng[],
): number {
  if (routePoints.length === 0) return Number.POSITIVE_INFINITY;
  let min = Number.POSITIVE_INFINITY;
  for (const p of routePoints) {
    const d = haversineMeters(point.lat, point.lng, p.lat, p.lng);
    if (d < min) min = d;
  }
  return min;
}

export function routeExpresswayCodesFromSteps(
  steps: RouteLegStep[],
  detectEw: (text: string) => string | undefined,
): string[] {
  const codes = new Set<string>();
  for (const step of steps) {
    const text = step.navigationInstruction?.instructions ?? "";
    const ew = detectEw(text);
    if (ew) codes.add(ew);
  }
  return [...codes];
}