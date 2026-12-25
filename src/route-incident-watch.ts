import { BoundedTtlCache } from "./cache.js";

const DEFAULT_WATCH_TTL_SECONDS = 7200;
const DEFAULT_MAX_WATCHES = 200;
const MAX_SEEN_IDS_PER_WATCH = 500;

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
  seenIdQueue: string[];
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

function rememberSeenId(state: WatchState, id: string): void {
  if (state.seenIds.has(id)) {
    const idx = state.seenIdQueue.indexOf(id);
    if (idx >= 0) {
      state.seenIdQueue.splice(idx, 1);
      state.seenIdQueue.push(id);
    }
    return;
  }
  state.seenIds.add(id);
  state.seenIdQueue.push(id);
  while (state.seenIdQueue.length > MAX_SEEN_IDS_PER_WATCH) {
    const drop = state.seenIdQueue.shift();
    if (drop) state.seenIds.delete(drop);
  }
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
    state = { seenIds: new Set(), seenIdQueue: [], hasBaseline: false };
  }

  const allLines = [...incidents, ...roadWorks];
  const currentIds = new Set(allLines.map((l) => l.id));
  const totalActive = currentIds.size;

  if (!state.hasBaseline) {
    for (const id of currentIds) rememberSeenId(state, id);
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

  for (const id of currentIds) rememberSeenId(state, id);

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

export function watchSeenIdCountForTests(watchKey: string): number {
  const state = watchStates.get(watchKey);
  return state?.seenIds.size ?? 0;
}

export function touchWatchForTests(watchKey: string): void {
  const state = watchStates.get(watchKey);
  if (state) watchStates.set(watchKey, state);
}