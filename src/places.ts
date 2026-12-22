import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { normalizePlaceKey } from "./geo.js";

interface PlaceRecord {
  lat: number;
  lng: number;
  label: string;
}

let places: Record<string, PlaceRecord> | undefined;

function loadPlaces(): Record<string, PlaceRecord> {
  if (places) return places;
  const path = join(dirname(fileURLToPath(import.meta.url)), "..", "data", "places.json");
  const raw = JSON.parse(readFileSync(path, "utf8")) as Record<string, PlaceRecord | string>;
  const map: Record<string, PlaceRecord> = {};
  for (const [k, v] of Object.entries(raw)) {
    if (k.startsWith("_") || typeof v !== "object" || v === null) continue;
    map[k] = v;
  }
  places = map;
  return places;
}

export function resolvePlace(name: string): { lat: number; lng: number; label: string } | null {
  const key = normalizePlaceKey(name);
  const map = loadPlaces();
  if (map[key]) return map[key];
  for (const [k, v] of Object.entries(map)) {
    if (key.includes(k) || k.includes(key)) return v;
  }
  return null;
}