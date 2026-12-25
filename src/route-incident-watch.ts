import { BoundedTtlCache } from "./cache.js";

const DEFAULT_WATCH_TTL_SECONDS = 7200;
const DEFAULT_MAX_WATCHES = 200;

export interface RouteIncidentLine {
  /** Stable id for diffing (incident message or road-work line). */
  id: string;
  text: string;
}

export interface RouteIncidentDiffMeta {
  mode: "baseline" | "diff";
  watchKey: string;
  newIncidentCount: number;
  newRoadWorkCount: number;
  totalActive: number;
}

export interface RouteIncidentDiffResult {
  meta: RouteIncidentDiffMeta;
  newIncidents: string[];
  newRoadWorks: string[];
}

interface WatchState {
  seenIds: Set<string>;
  hasBaseline: boolean;
}

const watchStates = new BoundedTtlCache<WatchState>(
  DEFAULT_WATCH_TTL_SECONDS,
  DEFAULT_MAX_WATCHES,
);

export function incidentLineId(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

export function clearRouteIncidentWatches(): void {
  watchStates.clear();
}

/** Route watch id from endpoints (caller may pass a custom watch key). */
export function defaultRouteWatchKey(
  from: string,
  to: string,
  corridorM: number,
  customKey?: string,
): string {
  if (customKey?.trim()) return customKey.trim();
  const norm = (s: string) => s.trim().toLowerCase().replace(/\s+/g, " ");
  return `route:${norm(from)}→${norm(to)}@${corridorM}m`;
}

export function diffRouteIncidentsForWatch(
  watchKey: string,
  incidents: RouteIncidentLine[],
  roadWorks: RouteIncidentLine[],
  options?: { ttlSeconds?: number; maxWatches?: number },
): RouteIncidentDiffResult {
  const ttl = options?.ttlSeconds ?? DEFAULT_WATCH_TTL_SECONDS;
  let state = watchStates.get(watchKey);
  if (!state) {
    state = { seenIds: new Set(), hasBaseline: false };
  }

  const allLines = [...incidents, ...roadWorks];
  const currentIds = new Set(allLines.map((l) => l.id));
  const totalActive = currentIds.size;

  if (!state.hasBaseline) {
    for (const id of currentIds) state.seenIds.add(id);
    state.hasBaseline = true;
    watchStates.set(watchKey, state, ttl);
    return {
      meta: {
        mode: "baseline",
        watchKey,
        newIncidentCount: 0,
        newRoadWorkCount: 0,
        totalActive,
      },
      newIncidents: [],
      newRoadWorks: [],
    };
  }

  const newIncidents = incidents
    .filter((l) => !state!.seenIds.has(l.id))
    .map((l) => l.text);
  const newRoadWorks = roadWorks
    .filter((l) => !state!.seenIds.has(l.id))
    .map((l) => l.text);

  for (const id of currentIds) state.seenIds.add(id);

  watchStates.set(watchKey, state, ttl);

  return {
    meta: {
      mode: "diff",
      watchKey,
      newIncidentCount: newIncidents.length,
      newRoadWorkCount: newRoadWorks.length,
      totalActive,
    },
    newIncidents,
    newRoadWorks,
  };
}

export function watchStoreSizeForTests(): number {
  return watchStates.size();
}