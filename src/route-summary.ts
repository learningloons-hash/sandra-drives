import { EXPRESSWAY_SEARCH_ALIASES } from "./expressway-aliases.js";
import {
  loadExpressway,
  resolveDirectionKey,
  type ExpresswayData,
} from "./expressways.js";
import type { RouteLegStep } from "./clients/google-routes.js";
import {
  continuationPartnersForExit,
  findContinuationHandover,
} from "./expressway-continuations.js";
import {
  resolveImplicitMergeFromExit,
  resolveInterchangeAfterOnTarget,
} from "./expressway-interchanges.js";
import { formatKmDelta } from "./geo.js";
import type { NextExitLine } from "./expressways.js";
import { buildExpresswayLegsFromSteps } from "./expressway-leg-builder.js";

export interface RouteSummaryEvent {
  order: number;
  type: "road" | "join_expressway" | "exit_expressway";
  expressway?: string;
  directionKey?: string;
  exitId?: string;
  exitDestinations?: string;
  matchedExitDataset: boolean;
  googleInstruction: string;
  /** Set when this join continues from another expressway (CTE→SLE). */
  continuationFrom?: string;
}

export interface ParsedRouteSummary {
  durationMinutes: number;
  distanceMeters: number;
  caveat?: string;
  events: RouteSummaryEvent[];
  speakable: string;
  detail: {
    disclaimer: string;
    durationMinutes: number;
    distanceKm: number;
    events: RouteSummaryEvent[];
    steps: Array<{ instruction: string; maneuver?: string; distanceMeters?: number }>;
    geocodingCaveat?: string;
    expresswayLegs?: ExpresswayLegNextExits[];
    incidentsOnRoute?: {
      corridorM: number;
      incidents: string[];
      roadWorks: string[];
    };
    routes?: ComparedRouteDetail[];
  };
}

export interface ComparedRouteDetail {
  rank: number;
  isFastest: boolean;
  durationMinutes: number;
  distanceKm: number;
  expressways: string[];
  spokenSummary: string;
  expresswayLegs: ExpresswayLegNextExits[];
}

export interface ExpresswayLegNextExits {
  expressway: string;
  directionKey?: string;
  joinOrder: number;
  joinInstruction: string;
  afterExit?: string;
  /** Dev/replay: matched leave exit for this leg when known */
  leaveExitId?: string;
  nextExits: NextExitLine[];
  meta: string;
  joinPositionUnknown?: boolean;
  joinPositionEstimated?: boolean;
  joinKmEstimate?: number;
  joinEstimateLowConfidence?: boolean;
}

const EW_CODES = Object.keys(EXPRESSWAY_SEARCH_ALIASES);

const LONG_ALIAS_MIN = 12;
const TRANSFER_HINT_STEP_BUDGET = 5;

const RAMP_MANEUVERS = new Set([
  "RAMP_LEFT",
  "RAMP_RIGHT",
  "RAMP",
  "OFF_RAMP",
  "FORK_LEFT",
  "FORK_RIGHT",
]);

function escapeRe(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** Google often shortens names ("Central Expw.", "Pan Island Expy") and adds newline notes. */
export function normalizeGoogleNavigationText(text: string): string {
  const line = text.split(/\n/)[0]!.trim();
  return line
    .replace(/\bExpw\.?/gi, " EXPRESSWAY ")
    .replace(/\bExpy\.?/gi, " EXPRESSWAY ")
    .replace(/\s+/g, " ")
    .trim();
}

function detectExpresswayInSegment(upper: string): string | undefined {
  for (const code of EW_CODES) {
    for (const alias of EXPRESSWAY_SEARCH_ALIASES[code] ?? []) {
      if (alias.length < LONG_ALIAS_MIN) continue;
      if (upper.includes(alias)) return code;
    }
  }
  for (const code of EW_CODES) {
    if (!new RegExp(`\\b${escapeRe(code)}\\b`).test(upper)) continue;
    const slashDest = new RegExp(
      `\\bTOWARD[S]?\\s+[^/]+/${escapeRe(code)}\\b`,
    ).test(upper);
    if (slashDest && !/\b(?:ONTO|MERGE\\s+ONTO|RAMP\\s+ONTO|CONTINUE\\s+ON)\\b/.test(upper)) {
      continue;
    }
    const towardOnly = new RegExp(
      `\\b(?:TOWARD|TOWARDS|TO)\\s+(?:THE\\s+)?${escapeRe(code)}\\b`,
    ).test(upper);
    const onRoad = new RegExp(
      `\\b(?:ONTO|ON|CONTINUE\\s+ON|FOLLOW|ENTER)\\s+[^.;]*\\b${escapeRe(code)}\\b`,
    ).test(upper);
    if (towardOnly && !onRoad && !upper.includes(`(${code}`)) continue;
    return code;
  }
  return undefined;
}

/** Road merged onto in “Merge onto X via the ramp to …” (X is the joined road, not ramp hints). */
export function primaryExpresswayFromMergeInstruction(
  text: string,
): string | undefined {
  const norm = normalizeGoogleNavigationText(text);
  const viaMerge = norm.match(
    /\bmerge\s+onto\s+(?:the\s+)?(.+?)(?:\s+via\s+the\s+ramp\b|\s+toward\b|,|$)/i,
  );
  if (viaMerge?.[1]) {
    const hit = detectExpresswayInSegment(viaMerge[1].trim().toUpperCase());
    if (hit) return hit;
  }
  const plainMerge = norm.match(/\bmerge\s+onto\s+(?:the\s+)?(.+)$/i);
  if (plainMerge?.[1]) {
    const segment = plainMerge[1].split(/\bvia\s+the\s+ramp\b/i)[0]!.trim();
    return detectExpresswayInSegment(segment.toUpperCase());
  }
  return undefined;
}

/** Prefer expressway codes; long official names only (avoids noisy substring hits). */
export function detectExpresswayInText(text: string): string | undefined {
  const primary = primaryExpresswayFromMergeInstruction(text);
  if (primary) return primary;
  const upper = normalizeGoogleNavigationText(text).toUpperCase();
  const ontoTail =
    upper.match(
      /\b(?:MERGE\s+ONTO|RAMP\s+ONTO|ONTO)\s+(?:THE\s+)?(.+?)(?:\s+TOWARD\b|\s*$)/i,
    )?.[1] ?? upper.match(/\b(?:MERGE\s+ONTO|ONTO)\s+(.+)$/i)?.[1];
  if (ontoTail) {
    const segment = ontoTail.split(/\bVIA\s+THE\s+RAMP\b/i)[0]!.trim();
    const fromOnto = detectExpresswayInSegment(segment.toUpperCase());
    if (fromOnto) return fromOnto;
  }
  return detectExpresswayInSegment(upper);
}

/** Destination expressway named after "merge onto" (not the road being exited). */
function expresswayMentionedAfterMerge(text: string): string | undefined {
  const norm = normalizeGoogleNavigationText(text);
  const segment =
    norm.match(/\bto\s+merge\s+onto\s+(.+)$/i)?.[1] ??
    norm.match(/\bmerge\s+onto\s+(.+)$/i)?.[1];
  if (!segment) return undefined;
  return detectExpresswayInText(segment);
}

function inferTravelDirection(expresswayCode: string, contextText: string): string | undefined {
  const data = loadExpressway(expresswayCode);
  if (!data) return undefined;
  return resolveDirectionKey(data, contextText);
}

function stepLatLng(
  step: RouteLegStep | undefined,
  which: "start" | "end",
): { lat: number; lng: number } | undefined {
  if (!step) return undefined;
  const ll =
    which === "start"
      ? step.startLocation?.latLng
      : step.endLocation?.latLng;
  if (!ll || !Number.isFinite(ll.latitude) || !Number.isFinite(ll.longitude)) {
    return undefined;
  }
  return { lat: ll.latitude, lng: ll.longitude };
}

/** Infer direction from step motion (lat/lng), not arbitrary usableIn order. */
const MIN_STEP_METERS_FOR_MOTION = 300;

export function inferDirectionFromStepMotion(
  expresswayCode: string,
  step: RouteLegStep,
  priorStep?: RouteLegStep,
): string | undefined {
  if ((step.distanceMeters ?? 0) < MIN_STEP_METERS_FOR_MOTION) {
    return undefined;
  }
  const data = loadExpressway(expresswayCode);
  if (!data) return undefined;
  const from = stepLatLng(priorStep ?? step, "start") ?? stepLatLng(step, "start");
  const to = stepLatLng(step, "end") ?? stepLatLng(step, "start");
  if (!from || !to) return undefined;
  const dLat = to.lat - from.lat;
  const dLng = to.lng - from.lng;
  const keys = Object.entries(data.directions);
  if (Math.abs(dLng) > Math.abs(dLat) && Math.abs(dLng) > 0.002) {
    for (const [key, dir] of keys) {
      const label = dir.label.toLowerCase();
      if (dLng > 0 && label.includes("eastbound")) return key;
      if (dLng < 0 && label.includes("westbound")) return key;
    }
  }
  if (Math.abs(dLat) > 0.0015) {
    for (const [key, dir] of keys) {
      const label = dir.label.toLowerCase();
      if (dLat > 0 && label.includes("northbound")) return key;
      if (dLat < 0 && label.includes("southbound")) return key;
    }
  }
  return undefined;
}

function exitListedOnExpressway(code: string, exitId: string): boolean {
  const data = loadExpressway(code);
  if (!data) return false;
  return Boolean(findExitKey(data, exitId));
}

function disambiguateExitDirections(
  code: string,
  exitId: string,
  instruction: string,
  candidates: string[],
  step: RouteLegStep,
  priorStep: RouteLegStep | undefined,
  rawInstruction: string,
): string | undefined {
  const hint = rawInstruction.toLowerCase();
  const narrowed = candidates.filter((d) => {
    const data = loadExpressway(code);
    const key = data ? findExitKey(data, exitId) : undefined;
    if (!data || !key) return true;
    const dest = data.exits[key]?.destinations?.toLowerCase() ?? "";
    const tokens = hint
      .replace(/[^a-z0-9\s]/g, " ")
      .split(/\s+/)
      .filter((t) => t.length > 4);
    if (tokens.length === 0) return true;
    return tokens.some((t) => dest.includes(t));
  });
  const pool = narrowed.length > 0 ? narrowed : candidates;
  const fromLat = inferDirectionFromStepMotion(code, step, priorStep);
  if (fromLat && pool.includes(fromLat)) return fromLat;
  const matched: string[] = [];
  for (const d of pool) {
    if (lookupExitInDirection(code, exitId, d, rawInstruction).matched) {
      matched.push(d);
    }
  }
  if (matched.length === 1) return matched[0];
  if (matched.length > 1 && fromLat && matched.includes(fromLat)) return fromLat;
  return undefined;
}

function findExitKey(data: ExpresswayData, exitId: string): string | undefined {
  return Object.keys(data.exits).find(
    (k) => k.toUpperCase() === exitId.toUpperCase(),
  );
}

function siblingExitKeys(data: ExpresswayData, exitId: string): string[] {
  const norm = exitId.toUpperCase().replace(/\s/g, "");
  return Object.keys(data.exits).filter((k) => {
    const ku = k.toUpperCase();
    if (ku === norm) return false;
    if (/^\d+$/.test(norm) && new RegExp(`^${norm}[A-Z]$`).test(ku)) return true;
    return false;
  });
}

function googleHintMatchesDestinations(
  googleInstruction: string,
  destinations: string,
): boolean {
  const towardPart =
    googleInstruction.match(/\btoward[s]?\s+(.+)$/i)?.[1] ??
    googleInstruction;
  const destLower = destinations.toLowerCase();
  const chunks = towardPart.toLowerCase().split(/[/,]/).map((c) => c.trim());
  for (const chunk of chunks) {
    const expanded = chunk
      .replace(/\brd\b/g, "road")
      .replace(/\bdr\b/g, "drive")
      .replace(/\be\b$/g, "");
    const tokens = expanded.split(/\s+/).filter((t) => t.length > 3);
    for (const t of tokens) {
      if (destLower.includes(t)) return true;
    }
  }
  return false;
}

function inferDirectionForExit(
  code: string,
  exitId: string,
  instruction: string,
  activeDir: string | undefined,
  step: RouteLegStep,
  priorStep: RouteLegStep | undefined,
  rawInstruction: string,
  motionStep?: RouteLegStep,
): string | undefined {
  const data = loadExpressway(code);
  const key = data ? findExitKey(data, exitId) : undefined;
  const usable = key ? data?.exits[key]?.usableIn ?? [] : [];

  if (usable.length > 1) {
    if (activeDir && usable.includes(activeDir)) return activeDir;
    const motionBase = motionStep ?? step;
    const fromMotion = inferDirectionFromStepMotion(
      code,
      motionBase,
      priorStep,
    );
    if (fromMotion && usable.includes(fromMotion)) return fromMotion;
    return disambiguateExitDirections(
      code,
      exitId,
      instruction,
      usable,
      motionBase,
      priorStep,
      rawInstruction,
    );
  }

  if (activeDir) return activeDir;
  const fromInstr = inferTravelDirection(code, instruction);
  if (fromInstr) return fromInstr;
  const motionBase = motionStep ?? step;
  const fromMotion = inferDirectionFromStepMotion(code, motionBase, priorStep);
  if (fromMotion) return fromMotion;
  if (usable.length === 1) return usable[0];
  return undefined;
}

function lookupExitInDirection(
  code: string,
  exitId: string,
  directionKey: string | undefined,
  googleInstruction?: string,
): { destinations?: string; matched: boolean } {
  if (!directionKey) return { matched: false };
  const data = loadExpressway(code);
  if (!data) return { matched: false };

  const tryKey = (key: string): { destinations?: string; matched: boolean } => {
    const exit = data.exits[key];
    if (!exit?.usableIn?.includes(directionKey)) return { matched: false };
    return { destinations: exit.destinations, matched: true };
  };

  const exactKey = findExitKey(data, exitId);
  if (exactKey) {
    const hit = tryKey(exactKey);
    if (hit.matched) return hit;
  }

  if (googleInstruction) {
    for (const sib of siblingExitKeys(data, exitId)) {
      const hit = tryKey(sib);
      if (!hit.matched) continue;
      if (!googleHintMatchesDestinations(googleInstruction, hit.destinations!)) {
        continue;
      }
      return hit;
    }
  }

  return { matched: false };
}

function backfillJoinDirection(
  events: RouteSummaryEvent[],
  expressway: string,
  directionKey: string,
): void {
  for (const e of events) {
    if (
      e.type === "join_expressway" &&
      e.expressway === expressway &&
      !e.directionKey
    ) {
      e.directionKey = directionKey;
    }
  }
}

/** When an exit matches the dataset, set this leg's join direction to match. */
function backfillLegJoinDirectionFromExit(
  events: RouteSummaryEvent[],
  expressway: string,
  exitOrder: number,
  directionKey: string,
): void {
  for (let i = events.length - 1; i >= 0; i--) {
    const e = events[i]!;
    if (e.order >= exitOrder) continue;
    if (e.type === "exit_expressway" && e.expressway === expressway) return;
    if (e.type === "join_expressway" && e.expressway === expressway) {
      if (!e.directionKey) e.directionKey = directionKey;
      return;
    }
  }
}

function parseLeaveExitIdFromLeg(leaveExitId?: string): string | undefined {
  if (!leaveExitId) return undefined;
  return leaveExitId.replace(/\s*\(unmatched\)\s*$/i, "").trim();
}

function applyDatasetExitLookup(
  exitEv: RouteSummaryEvent,
  code: string,
  exitId: string,
  directionKey: string | undefined,
): void {
  if (!directionKey) return;
  const hit = lookupExitInDirection(
    code,
    exitId,
    directionKey,
    exitEv.googleInstruction,
  );
  exitEv.directionKey = directionKey;
  exitEv.matchedExitDataset = hit.matched;
  if (hit.matched) {
    exitEv.exitDestinations = hit.destinations;
  }
}

/** Align join/exit event directions and dataset lookups with step-built legs. */
export function syncEventsWithExpresswayLegs(
  events: RouteSummaryEvent[],
  legs: ExpresswayLegNextExits[],
): void {
  const sorted = [...events].sort((a, b) => a.order - b.order);
  const joins = sorted.filter((e) => e.type === "join_expressway");

  for (const leg of legs) {
    if (!leg.expressway) continue;
    const join = joins.find((j) => j.order === leg.joinOrder);
    if (!join?.expressway) continue;

    if (leg.directionKey && !join.continuationFrom) {
      join.directionKey = leg.directionKey;
    }

    const leaveId = parseLeaveExitIdFromLeg(leg.leaveExitId);
    let legDir = leg.directionKey;
    if (join.continuationFrom === "CTE" && leg.expressway === "SLE") {
      legDir = join.directionKey ?? "towards_bke";
    }
    if (leg.expressway === "SLE" && leaveId === "1") {
      legDir = "towards_bke";
    }

    if (leaveId && legDir) {
      for (const x of sorted) {
        if (x.type !== "exit_expressway" || x.order <= join.order!) continue;
        if (x.expressway !== leg.expressway) continue;
        const norm = (id?: string) => id?.toUpperCase().replace(/\s/g, "");
        if (norm(x.exitId) === norm(leaveId)) {
          applyDatasetExitLookup(x, leg.expressway, leaveId, legDir);
          break;
        }
      }
    }
  }
}

/**
 * When merging onto a new expressway without "toward …" in Google text, use the
 * prior exit's curated destinations (e.g. CTE 8B → "PIE (towards Changi)").
 */
function inferMergeDirectionFromPriorExitList(
  mergeOntoCode: string,
  priorExitMatched: boolean,
  priorExitDestinations: string | undefined,
  priorGoogleInstruction?: string,
): string | undefined {
  if (!priorExitMatched || !priorExitDestinations) return undefined;
  const mergeData = loadExpressway(mergeOntoCode);
  if (!mergeData) return undefined;
  const ew = mergeOntoCode.toUpperCase();
  const instrCtx = `${priorExitDestinations} ${priorGoogleInstruction ?? ""}`;
  if (mergeOntoCode === "TPE") {
    if (/pie\s*\/\s*changi|toward\s+[^.]{0,40}changi/i.test(instrCtx)) {
      return "towards_changi";
    }
    if (
      /\bTPE\s*\(\s*towards?\s+PIE\b/i.test(priorExitDestinations) &&
      !/changi/i.test(instrCtx)
    ) {
      return "towards_sle";
    }
  }

  const parenMatch = priorExitDestinations.match(
    new RegExp(`\\b${escapeRe(ew)}\\s*\\(\\s*towards?\\s+([^)/]+)`, "i"),
  );
  if (parenMatch?.[1]) {
    const hint = parenMatch[1].trim();
    const fromHint = resolveDirectionKey(mergeData, hint);
    if (fromHint) return fromHint;
    const fromPhrase = resolveDirectionKey(mergeData, `towards ${hint}`);
    if (fromPhrase) return fromPhrase;
    for (const [key, dir] of Object.entries(mergeData.directions)) {
      if (dir.terminus?.toUpperCase() === hint.toUpperCase()) return key;
    }
  }
  for (const segment of priorExitDestinations.split(/[,;]/)) {
    const trimmed = segment.trim();
    if (!new RegExp(`\\b${escapeRe(ew)}\\b`, "i").test(trimmed)) continue;
    const fromSegment = resolveDirectionKey(mergeData, trimmed);
    if (fromSegment) return fromSegment;
  }
  return undefined;
}

interface PendingTransferHint {
  stepsLeft: number;
  matched: boolean;
  destinations: string;
  targetExpressway: string;
  sourceGoogleInstruction: string;
}

/** Next expressway named in a matched exit-list line (e.g. CTE in "CTE (towards City), …"). */
function expresswayTargetFromExitDestinations(destText: string): string | undefined {
  for (const code of EW_CODES) {
    if (new RegExp(`\\b${escapeRe(code)}\\s*\\(`, "i").test(destText)) return code;
    if (new RegExp(`\\b${escapeRe(code)}\\s+towards?\\b`, "i").test(destText)) {
      return code;
    }
  }
  return undefined;
}

function directionTravelTag(
  data: ExpresswayData,
  directionKey: string,
): string | undefined {
  const label = data.directions[directionKey]?.label.toLowerCase() ?? "";
  for (const tag of ["eastbound", "westbound", "northbound", "southbound"]) {
    if (label.includes(tag)) return tag;
  }
  return undefined;
}

function stripDirectionAnnotations(text: string): string {
  return text
    .replace(/\s*\((?:east|west|north|south)bound\)\s*/gi, " ")
    .replace(/\s*\(directional\)\s*/gi, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function embeddedEwSegmentMatchesCurrent(
  segment: string,
  expresswayCode: string,
  directionKey: string,
): boolean {
  const m = segment.match(/\b([A-Z]{2,4})\s*\(\s*towards?\s+([^)]+)\)/i);
  if (!m?.[1] || !m[2]) return false;
  const otherCode = m[1].toUpperCase();
  const otherData = loadExpressway(otherCode);
  if (!otherData) return false;
  const otherDir = resolveDirectionKey(otherData, m[2].trim());
  if (!otherDir) return false;
  if (expresswayCode === "CTE" && otherCode === "PIE") {
    if (directionKey === "towards_aye") return otherDir === "towards_tuas";
    if (directionKey === "towards_sle") return otherDir === "towards_changi";
  }
  return false;
}

/** Speakable exit destinations; raw text stays in JSON detail. */
export function formatExitDestinationsForSpeech(
  destinations: string,
  expresswayCode: string,
  directionKey: string | undefined,
): string {
  const data = loadExpressway(expresswayCode);
  if (!data) return stripDirectionAnnotations(destinations);

  const travelTag = directionKey ? directionTravelTag(data, directionKey) : undefined;

  if (destinations.includes("/")) {
    const parts = destinations.split(/\s*\/\s*/).map((p) => p.trim());
    const hasCardinalLabels = parts.some((p) =>
      /\(eastbound\)|\(westbound\)|\(northbound\)|\(southbound\)/i.test(p),
    );
    if (travelTag && hasCardinalLabels) {
      const pick = parts.find((p) =>
        p.toLowerCase().includes(`(${travelTag})`),
      );
      if (pick) return stripDirectionAnnotations(pick);
    }
    if (directionKey) {
      const ewPick = parts.find((p) =>
        embeddedEwSegmentMatchesCurrent(p, expresswayCode, directionKey),
      );
      if (ewPick) return stripDirectionAnnotations(ewPick);
    }
    if (!directionKey) {
      const onlyEwTowards = parts.every((p) =>
        /^\s*[A-Z]{2,4}\s*(\(|towards?)/i.test(p),
      );
      if (onlyEwTowards && parts.length > 1) {
        return stripDirectionAnnotations(parts[0]!);
      }
      if (hasCardinalLabels) {
        return parts.map(stripDirectionAnnotations).join(" and ");
      }
    }
  }

  if (!directionKey && destinations.includes("/")) {
    const parts = destinations.split(/\s*\/\s*/).map(stripDirectionAnnotations);
    const onlyEwTowards = parts.every((p) =>
      /^\s*[A-Z]{2,4}\s*(\(|towards?)/i.test(p),
    );
    if (onlyEwTowards && parts.length > 1) {
      return parts[0]!;
    }
    if (
      /westbound/i.test(destinations) &&
      /eastbound/i.test(destinations)
    ) {
      return parts.join(" and ");
    }
  }

  return stripDirectionAnnotations(destinations);
}

function extractTowardHint(instruction: string): string | undefined {
  const m =
    instruction.match(/\btoward[s]?\s+([^.;]+)/i) ??
    instruction.match(/\bfor\s+([^.;]+)/i);
  if (!m?.[1]) return undefined;
  const hint = m[1].replace(/\s+/g, " ").trim();
  if (hint.length < 3 || hint.length > 60) return undefined;
  return hint;
}

function spokenExitClause(exit: RouteSummaryEvent): string {
  if (exit.matchedExitDataset && exit.exitId) {
    const dest = speakableExitDestinations(exit);
    return dest ? `exit ${exit.exitId} (${dest})` : `exit ${exit.exitId}`;
  }
  const hint = extractTowardHint(exit.googleInstruction);
  if (hint) {
    return `a turn-off toward ${hint} (exit number not in our partial dataset)`;
  }
  return "an expressway exit (confirm on signs)";
}

function speakableExitDestinations(event: RouteSummaryEvent): string | undefined {
  if (!event.exitDestinations || !event.expressway) return event.exitDestinations;
  return formatExitDestinationsForSpeech(
    event.exitDestinations,
    event.expressway,
    event.directionKey,
  );
}

function isPassByOrStayOnExit(text: string): boolean {
  const lower = text.toLowerCase();
  if (/\bpass\s+exit\b/.test(lower)) return true;
  if (/\bstay\s+on\b/.test(lower) && !/\btake\s+exit\b/.test(lower)) return true;
  if (/\bcontinue\s+on\b/.test(lower) && !/\btake\s+exit\b/.test(lower)) return true;
  if (
    /\bkeep\s+(?:left|right|straight)\b/.test(lower) &&
    !/\bto\s+take\s+exit\b/.test(lower) &&
    !/\btake\s+(?:the\s+)?exit\b/.test(lower)
  ) {
    return true;
  }
  return false;
}

/** Exit id only when the driver is meant to take the ramp/exit. */
export function parseExitTaken(
  text: string,
  maneuver?: string,
): string | undefined {
  if (isPassByOrStayOnExit(text)) return undefined;

  const patterns = [
    /\b(?:keep\s+(?:left|right)\s+to\s+)?take\s+(?:the\s+)?exit\s+(\d+[A-Z]?)\b/i,
    /\buse\s+(?:the\s+)?(?:left|right)(?:\s+\w+){0,6}\s+to\s+take\s+exit\s+(\d+[A-Z]?)\b/i,
    /\btake\s+(?:the\s+)?(?:\w+\s+){0,4}exit\s+(\d+[A-Z]?)\b/i,
    /\bexit\s+(\d+[A-Z]?)\s+on\s+(?:the\s+)?(?:left|right)\b/i,
  ];
  for (const p of patterns) {
    const m = text.match(p);
    if (m?.[1]) return m[1].toUpperCase();
  }

  if (maneuver && RAMP_MANEUVERS.has(maneuver)) {
    const m = text.match(/\bexit\s+(\d+[A-Z]?)\b/i);
    if (m?.[1]) return m[1].toUpperCase();
  }

  return undefined;
}

function parseTowardDestinationFromExitStep(text: string): string | undefined {
  const m =
    text.match(/\btake\s+(?:the\s+)?exit\s+toward\s+(.+?)(?:\.|$)/i) ??
    text.match(/\btake\s+(?:the\s+)?exit\s+to\s+(.+?)(?:\.|$)/i);
  if (!m?.[1]) return undefined;
  return m[1].replace(/\s+/g, " ").trim();
}

function matchExitByTowardDestinationOnExpressway(
  code: string,
  directionKey: string | undefined,
  instruction: string,
  rawInstruction: string,
): { exitId: string; directionKey: string; lookup: { destinations?: string; matched: boolean } } | undefined {
  const hint = parseTowardDestinationFromExitStep(instruction);
  if (!hint) return undefined;
  const data = loadExpressway(code);
  if (!data) return undefined;
  const dirs = directionKey
    ? [directionKey]
    : Object.keys(data.directions);
  type Hit = { exitId: string; directionKey: string; lookup: { destinations?: string; matched: boolean } };
  const hits: Hit[] = [];
  for (const dir of dirs) {
    const dirRow = data.directions[dir];
    if (!dirRow) continue;
    for (const id of dirRow.exitOrder) {
      const ex = data.exits[id];
      if (!ex?.usableIn?.includes(dir)) continue;
      if (
        !googleHintMatchesDestinations(rawInstruction, ex.destinations) &&
        !googleHintMatchesDestinations(hint, ex.destinations)
      ) {
        continue;
      }
      const lookup = lookupExitInDirection(code, id, dir, rawInstruction);
      if (lookup.matched) {
        hits.push({ exitId: id, directionKey: dir, lookup });
      }
    }
  }
  const uniqIds = [...new Set(hits.map((h) => h.exitId))];
  if (uniqIds.length === 1) return hits.find((h) => h.exitId === uniqIds[0]);
  if (directionKey && hits.length === 1) return hits[0];
  return undefined;
}

/** “Take the ramp to …/TPE” without merging onto an expressway yet. */
function isRampDestinationListStep(text: string): boolean {
  const lower = normalizeGoogleNavigationText(text).toLowerCase();
  if (/\bmerge\s+onto\b/.test(lower)) return false;
  return /\btake\s+the\s+ramp\s+to\b/.test(lower) || /\bramp\s+to\b/.test(lower);
}

function expresswayCodesInRampOrSignList(text: string): string[] {
  const norm = normalizeGoogleNavigationText(text);
  const tail =
    norm.match(/\bramp\s+to\s+(.+)$/i)?.[1] ??
    norm.match(/\bfollow\s+signs\s+for\s+(.+)$/i)?.[1];
  if (!tail) return [];
  const codes = new Set<string>();
  for (const part of tail.split(/[/,]/)) {
    const ew = detectExpresswayInSegment(part.trim().toUpperCase());
    if (ew) codes.add(ew);
  }
  return [...codes];
}

function nextSignificantStepIndex(
  steps: RouteLegStep[],
  fromIndex: number,
): number | undefined {
  for (let i = fromIndex + 1; i < steps.length; i++) {
    if (isSignificantStep(steps[i]!)) return i;
  }
  return undefined;
}

/** Ramp lists an expressway but the next merge is onto a surface street — not an EW join. */
function deferExpresswayJoinBecauseNextIsArterial(
  steps: RouteLegStep[],
  stepIndex: number,
  code: string,
): boolean {
  if (!isRampDestinationListStep(steps[stepIndex]?.navigationInstruction?.instructions ?? "")) {
    return false;
  }
  const list = expresswayCodesInRampOrSignList(
    steps[stepIndex]!.navigationInstruction!.instructions!,
  );
  if (!list.includes(code)) return false;
  const nextIdx = nextSignificantStepIndex(steps, stepIndex);
  if (nextIdx === undefined) return false;
  const nextInstr = normalizeGoogleNavigationText(
    steps[nextIdx]!.navigationInstruction?.instructions ?? "",
  );
  if (primaryExpresswayFromMergeInstruction(nextInstr)) return false;
  if (/\bmerge\s+onto\b/.test(nextInstr.toLowerCase())) {
    return detectExpresswayInText(nextInstr) === undefined;
  }
  return false;
}

function mentionsExpresswayOnlyAsDestination(text: string, code: string): boolean {
  const lower = normalizeGoogleNavigationText(text).toLowerCase();
  if (isRampDestinationListStep(text)) {
    return expresswayCodesInRampOrSignList(text).includes(code);
  }
  const c = code.toLowerCase();
  if (!lower.includes(c) && detectExpresswayInText(text) !== code) return false;
  if (
    /\b(?:merge|ramp)\s+onto\b/.test(lower) ||
    /\bonto\s+(?:the\s+)?/.test(lower)
  ) {
    if (/\bonto\s+(?:the\s+)?(?:\w+\s+){0,6}/i.test(text) && !/\btoward[s]?\b[^.]{0,30}$/.test(lower)) {
      /* onto may still be arterial; require detect match for real EW name */
    }
  }
  const entersExpressway =
    /\b(?:merge|ramp)\s+onto\b/.test(lower) ||
    (/\bcontinue\s+on\b/.test(lower) && detectExpresswayInText(text) === code) ||
    (/\bonto\s+(?:the\s+)?/i.test(text) &&
      detectExpresswayInText(text) === code &&
      !/\bexit\b.*\btoward[s]?\b/i.test(lower));
  if (entersExpressway) return false;
  if (/\b(?:take\s+)?exit\b[^.]{0,60}\btoward[s]?\b/i.test(lower)) return true;
  if (/\bturn\b[^.]{0,50}\btoward[s]?\b/i.test(lower)) return true;
  if (/\bkeep\s+(?:left|right)\b[^.]{0,50}\btoward[s]?\b/i.test(lower)) return true;
  return false;
}

function isJoinOntoExpressway(text: string, code: string): boolean {
  if (mentionsExpresswayOnlyAsDestination(text, code)) return false;
  const lower = normalizeGoogleNavigationText(text).toLowerCase();
  if (/\bonto\s+the\s+.*\bramp\b/.test(lower) && !/\bmerge\s+onto\b/.test(lower)) {
    return false;
  }
  if (/\btake\s+the\s+ramp\s+to\b/.test(lower) && !/\bmerge\s+onto\b/.test(lower)) {
    return false;
  }
  const c = code.toLowerCase();
  if (detectExpresswayInText(text) === code && /\bmerge\s+onto\b/.test(lower)) {
    return true;
  }
  if (lower.includes("merge onto") || lower.includes("merge to")) {
    return detectExpresswayInText(text) === code;
  }
  if (lower.includes("ramp onto")) {
    return detectExpresswayInText(text) === code;
  }
  if (/\bcontinue\s+onto\b/.test(lower) && detectExpresswayInText(text) === code) {
    return true;
  }
  if (/\bcontinue\s+on\b/.test(lower) && detectExpresswayInText(text) === code) {
    return true;
  }
  if (lower.includes(`onto ${c}`) || lower.includes(`onto the ${c}`)) return true;
  if (lower.includes(`follow signs for ${c}`) || lower.includes(`follow signs to ${c}`)) return true;
  if (/\btake\s+.+\s+onto\b/.test(lower) && lower.includes(c)) return true;
  if (lower.startsWith("enter ") || lower.includes(" enter ")) return false;
  return false;
}

/** Route already on an expressway at the first step (e.g. Head southwest on PIE). */
function isDepartOntoExpressway(text: string, code: string): boolean {
  if (mentionsExpresswayOnlyAsDestination(text, code)) return false;
  if (detectExpresswayInText(text) !== code) return false;
  const lower = normalizeGoogleNavigationText(text).toLowerCase();
  if (/\bmerge\s+onto\b/.test(lower) || /\bramp\s+onto\b/.test(lower)) return true;
  if (/\b(?:head|drive|continue|proceed)\b/.test(lower) && /\bon\b/.test(lower)) {
    return true;
  }
  return false;
}

function isSignificantStep(step: RouteLegStep): boolean {
  const text = step.navigationInstruction?.instructions?.trim();
  if (!text) return false;
  if ((step.distanceMeters ?? 0) < 15 && text.length < 12) return false;
  return true;
}

const DIRECTION_LABEL: Record<string, string> = {
  tuas: "Tuas",
  changi: "Changi",
  tpe: "TPE",
  mce: "MCE",
  aye: "AYE",
  pie: "PIE",
  cte: "CTE",
  ecp: "ECP",
  sle: "SLE",
  bke: "BKE",
  kje: "KJE",
  kpe: "KPE",
  woodlands: "Woodlands",
  city: "the city",
  airport: "the airport",
  hougang: "Hougang",
  jurong: "Jurong",
};

const ROAD_NAME_AFTER_ON =
  /\b(?:onto|on|along)\s+(?:the\s+)?([A-Za-z][\w\s.'-]{0,40}?\s(?:Rd|Road|Ave|Avenue|St|Street|Way|Link|Dr|Drive|Blvd|Boulevard|Ln|Lane|Cres|Crescent|Pkway|Parkway|Pkwy|Cl|Close|Cir|Circle))\b/i;

function isRejectedPlaceName(name: string): boolean {
  const lower = name.toLowerCase().trim();
  if (lower.length < 4) return true;
  if (/^(your|the)\s+(left|right)\b/.test(lower)) return true;
  if (/^(left|right|straight|exit|ramp|slip\s*road)\b/.test(lower)) return true;
  if (/\bpass\s+exit\b/.test(lower)) return true;
  if (/^\d+$/.test(lower)) return true;
  if (/\btoll\b/.test(lower)) return true;
  return false;
}

/** Pull a street name from a step (never spoken verbatim as a maneuver). */
const STREET_SUFFIX_EXPAND: Record<string, string> = {
  st: "Street",
  rd: "Road",
  dr: "Drive",
  ave: "Avenue",
  cl: "Close",
  cres: "Crescent",
  cir: "Circle",
  pl: "Place",
  ln: "Lane",
  pk: "Park",
  ctr: "Centre",
  blvd: "Boulevard",
  hwy: "Highway",
  wy: "Way",
};

function normalizeStreetDedupeKey(name: string): string {
  return name
    .toLowerCase()
    .replace(/[.']/g, "")
    .replace(/\bstreet\b/g, "st")
    .replace(/\broad\b/g, "rd")
    .replace(/\bdrive\b/g, "dr")
    .replace(/\bavenue\b/g, "ave")
    .replace(/\bclose\b/g, "cl")
    .replace(/\bcrescent\b/g, "cres")
    .replace(/\bcircle\b/g, "cir")
    .replace(/\bplace\b/g, "pl")
    .replace(/\blane\b/g, "ln")
    .replace(/\bpark\b/g, "pk")
    .replace(/\bcentre\b/g, "ctr")
    .replace(/\bcenter\b/g, "ctr")
    .replace(/\bboulevard\b/g, "blvd")
    .replace(/\bhighway\b/g, "hwy")
    .replace(/\s+/g, " ")
    .trim();
}

function canonicalStreetDisplayName(name: string): string {
  const parts = name.trim().split(/\s+/);
  const last = parts.at(-1)?.toLowerCase().replace(/\./g, "") ?? "";
  if (STREET_SUFFIX_EXPAND[last]) {
    parts[parts.length - 1] = STREET_SUFFIX_EXPAND[last]!;
    return parts.join(" ");
  }
  const fullWordMap: Record<string, string> = {
    street: "Street",
    road: "Road",
    drive: "Drive",
    avenue: "Avenue",
    close: "Close",
    crescent: "Crescent",
    circle: "Circle",
    place: "Place",
    lane: "Lane",
    park: "Park",
    centre: "Centre",
    center: "Centre",
    highway: "Highway",
    boulevard: "Boulevard",
  };
  if (fullWordMap[last]) {
    parts[parts.length - 1] = fullWordMap[last]!;
    return parts.join(" ");
  }
  return name.trim();
}

function addArterialName(names: string[], raw: string): void {
  const key = normalizeStreetDedupeKey(raw);
  if (names.some((n) => normalizeStreetDedupeKey(n) === key)) return;
  names.push(canonicalStreetDisplayName(raw));
}

export function extractPlaceName(instruction: string): string | undefined {
  const line = normalizeGoogleNavigationText(instruction);
  if (/\bpass\s+exit\b/i.test(line)) return undefined;

  const m = line.match(ROAD_NAME_AFTER_ON);
  if (!m?.[1]) return undefined;
  let name = m[1].replace(/\s+/g, " ").trim();
  name = name.replace(/\s+toward\s+.+$/i, "").trim();
  name = name.replace(/^to\s+/i, "").trim();
  if (isRejectedPlaceName(name)) return undefined;
  return canonicalStreetDisplayName(name);
}

function formatDirectionLabel(directionKey: string | undefined): string {
  if (!directionKey) return "";
  const raw = directionKey.replace(/^towards_/, "").replace(/_/g, " ");
  return raw
    .split(/\s+/)
    .map((word) => DIRECTION_LABEL[word.toLowerCase()] ?? titleCaseToken(word))
    .join(" ");
}

function titleCaseToken(word: string): string {
  if (word.length <= 4 && word === word.toLowerCase()) {
    return word.toUpperCase();
  }
  return word.charAt(0).toUpperCase() + word.slice(1).toLowerCase();
}

function continuesOnActiveExpressway(
  instruction: string,
  activeCode: string,
): boolean {
  const lower = normalizeGoogleNavigationText(instruction).toLowerCase();
  const mentioned = detectExpresswayInText(instruction);
  if (mentioned !== undefined && mentioned !== activeCode) {
    return false;
  }
  if (mentioned !== activeCode) {
    const c = activeCode.toLowerCase();
    if (!new RegExp(`\\bcontinue\\s+on\\s+(?:the\\s+)?${c}\\b`).test(lower)) {
      return false;
    }
  }
  if (/\bcontinue\s+on\b/.test(lower) || /\bstay\s+on\b/.test(lower)) return true;
  return false;
}

function inferDirectionFromMergeViaRampHints(
  expresswayCode: string,
  instruction: string,
): string | undefined {
  const tail = instruction.match(/\bvia\s+the\s+ramp\s+to\s+(.+)$/i)?.[1];
  if (!tail) return undefined;
  const data = loadExpressway(expresswayCode);
  if (!data) return undefined;
  if (expresswayCode === "TPE") {
    if (/\b(?:sle|cte)\b/i.test(tail)) return "towards_sle";
    if (/\becp\b/i.test(tail)) return "towards_changi";
    if (/\bkpe\b/i.test(tail)) return "towards_sle";
  }
  if (expresswayCode === "KPE") {
    if (/\btpe\b/i.test(tail)) return "towards_tpe";
    if (/\bmce\b|\becp\b/i.test(tail)) return "towards_mce";
  }
  return undefined;
}

const SPEAKABLE_BODY_CAP = 5;

function formatStreetList(names: string[]): string {
  if (names.length === 1) return names[0]!;
  if (names.length === 2) return `${names[0]} and ${names[1]}`;
  return `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;
}

function joinDirectionFromLeg(
  join: RouteSummaryEvent,
  joinIndex: number,
  joins: RouteSummaryEvent[],
  legs: ExpresswayLegNextExits[] | undefined,
): string | undefined {
  if (join.continuationFrom && join.directionKey) return join.directionKey;
  if (!legs?.length || !join.expressway) return join.directionKey;
  const occ = joins
    .slice(0, joinIndex)
    .filter((j) => j.expressway === join.expressway).length;
  const matchingLegs = legs.filter((l) => l.expressway === join.expressway);
  const leg = matchingLegs[occ];
  if (leg?.directionKey) return leg.directionKey;
  return join.directionKey;
}

function buildSpeakableOverview(
  events: RouteSummaryEvent[],
  durationMinutes: number,
  distanceKm: string,
  caveat: string | undefined,
  stepsEmpty: boolean,
  expresswayLegs?: ExpresswayLegNextExits[],
): string {
  const disclaimer =
    "Route overview only, not turn-by-turn; confirm on Waze, Google Maps or road signs.";
  const intro = `${disclaimer} About ${durationMinutes} minutes, ${distanceKm} km.`;
  const body: string[] = [];

  const sorted = [...events].sort((a, b) => a.order - b.order);
  const joins = sorted.filter((e) => e.type === "join_expressway");
  const exits = sorted.filter((e) => e.type === "exit_expressway");
  const usedExitOrders = new Set<number>();
  const deferredCteForSleExit = new Set<number>();
  for (const j of joins) {
    if (j.expressway !== "CTE") continue;
    const cteLeave = exits.some(
      (x) => x.expressway === "CTE" && x.order > j.order,
    );
    const sleLeave = exits.some(
      (x) => x.expressway === "SLE" && x.order > j.order,
    );
    if (!cteLeave && sleLeave) deferredCteForSleExit.add(j.order);
  }

  const firstJoinOrder =
    joins.length > 0 ? Math.min(...joins.map((j) => j.order)) : Number.POSITIVE_INFINITY;
  const lastExitOrder =
    exits.length > 0 ? Math.max(...exits.map((e) => e.order)) : -1;

  const arterialNames: string[] = [];

  for (const e of sorted) {
    if (e.type === "road") {
      if (joins.length > 0 && e.order < firstJoinOrder) continue;
      if (exits.length > 0 && e.order <= lastExitOrder) continue;
      const name = extractPlaceName(e.googleInstruction);
      if (!name) continue;
      addArterialName(arterialNames, name);
      continue;
    }

    if (body.length >= SPEAKABLE_BODY_CAP) continue;

    if (e.type === "join_expressway" && e.expressway) {
      if (deferredCteForSleExit.has(e.order)) continue;
      const joinIdx = joins.indexOf(e);
      const legDir = joinDirectionFromLeg(e, joinIdx, joins, expresswayLegs);
      const dir = formatDirectionLabel(legDir);
      const dirPart = dir ? ` toward ${dir}` : "";
      const pairedExit = sorted.find(
        (x) =>
          x.type === "exit_expressway" &&
          x.expressway === e.expressway &&
          x.order > e.order &&
          !usedExitOrders.has(x.order),
      );
      if (e.continuationFrom) {
        if (pairedExit) {
          usedExitOrders.add(pairedExit.order);
          body.push(
            `Uses ${e.continuationFrom}, continuing onto ${e.expressway}${dirPart}, then ${spokenExitClause(pairedExit)}.`,
          );
        } else {
          body.push(
            `Uses ${e.continuationFrom}, continuing onto ${e.expressway}${dirPart}.`,
          );
        }
        continue;
      }
      if (pairedExit) {
        usedExitOrders.add(pairedExit.order);
        body.push(
          `Uses ${e.expressway}${dirPart}, leaving at ${spokenExitClause(pairedExit)}.`,
        );
      } else {
        body.push(
          dir
            ? `Uses ${e.expressway} toward ${dir}.`
            : `Uses ${e.expressway}.`,
        );
      }
      continue;
    }

    if (
      e.type === "exit_expressway" &&
      e.expressway &&
      !usedExitOrders.has(e.order)
    ) {
      if (
        e.expressway === "SLE" &&
        [...deferredCteForSleExit].some((jo) => jo < e.order)
      ) {
        usedExitOrders.add(e.order);
        body.push(
          `Uses CTE continuing onto SLE, leaving at ${spokenExitClause(e)}.`,
        );
        continue;
      }
      body.push(`Leaves ${e.expressway} at ${spokenExitClause(e)}.`);
    }
  }

  if (joins.length === 0 && exits.length === 0 && arterialNames.length > 0) {
    if (body.length < SPEAKABLE_BODY_CAP) {
      body.push(
        arterialNames.length === 1
          ? `Mostly local driving near ${arterialNames[0]}.`
          : `Local streets including ${formatStreetList(arterialNames.slice(0, 3))}.`,
      );
    }
  } else if (arterialNames.length > 0 && body.length < SPEAKABLE_BODY_CAP) {
    body.push(
      `Surface streets include ${formatStreetList(arterialNames.slice(0, 3))}.`,
    );
  }

  if (joins.length === 0 && exits.length === 0 && sorted.length === 0) {
    if (body.length < SPEAKABLE_BODY_CAP) {
      body.push(
        stepsEmpty
          ? "No turn-by-turn detail from Google; only time and distance are available."
          : "No expressways identified on this route.",
      );
    }
  }

  const caveatSentence = caveat
    ? caveat.endsWith(".")
      ? caveat
      : `${caveat}.`
    : undefined;

  return [intro, ...body.slice(0, SPEAKABLE_BODY_CAP), caveatSentence]
    .filter(Boolean)
    .join(" ");
}

const ROUTE_SUMMARY_DISCLAIMER =
  "Route overview only, not turn-by-turn; confirm on Waze, Google Maps or road signs.";

function cteContinuesOntoSle(events: RouteSummaryEvent[]): boolean {
  const sorted = [...events].sort((a, b) => a.order - b.order);
  const joins = sorted.filter((e) => e.type === "join_expressway");
  const exits = sorted.filter((e) => e.type === "exit_expressway");
  for (const j of joins) {
    if (j.expressway !== "CTE") continue;
    const cteLeave = exits.some(
      (x) => x.expressway === "CTE" && x.order > j.order!,
    );
    const sleLeave = exits.some(
      (x) => x.expressway === "SLE" && x.order > j.order!,
    );
    if (!cteLeave && sleLeave) return true;
  }
  return false;
}

/** Join order, deduped — from events only (legacy). */
export function orderedExpresswayCodes(events: RouteSummaryEvent[]): string[] {
  const sorted = [...events].sort((a, b) => a.order - b.order);
  const seen = new Set<string>();
  const out: string[] = [];
  for (const e of sorted) {
    if (e.type !== "join_expressway" || !e.expressway) continue;
    if (seen.has(e.expressway)) continue;
    seen.add(e.expressway);
    out.push(e.expressway);
  }
  return out;
}

/** Travel-order expressways including continuation segments (e.g. CTE→SLE). */
export function orderedExpresswayCodesFromSummary(
  summary: ParsedRouteSummary,
): string[] {
  const legs = summary.detail.expresswayLegs ?? [];
  const seen = new Set<string>();
  const out: string[] = [];
  const push = (code: string) => {
    if (seen.has(code)) return;
    seen.add(code);
    out.push(code);
  };
  const sleAfterCte = cteContinuesOntoSle(summary.events);
  if (legs.length > 0) {
    for (const leg of legs) {
      push(leg.expressway);
      if (leg.expressway === "CTE" && sleAfterCte) {
        push("SLE");
      }
    }
    return out;
  }
  for (const e of [...summary.events].sort((a, b) => a.order - b.order)) {
    if (e.type === "join_expressway" && e.expressway) {
      push(e.expressway);
    }
  }
  if (sleAfterCte && seen.has("CTE") && !seen.has("SLE")) {
    const cteIdx = out.indexOf("CTE");
    if (cteIdx >= 0) {
      out.splice(cteIdx + 1, 0, "SLE");
      seen.add("SLE");
    }
  }
  return out;
}

function routeSummarySignature(summary: ParsedRouteSummary): string {
  const km = Number((summary.distanceMeters / 1000).toFixed(1));
  const ews = orderedExpresswayCodesFromSummary(summary);
  return `${summary.durationMinutes}|${km}|${ews.join(",")}`;
}

export function dedupeRouteSummaries(
  summaries: ParsedRouteSummary[],
): ParsedRouteSummary[] {
  const out: ParsedRouteSummary[] = [];
  const seen = new Set<string>();
  for (const s of summaries) {
    const sig = routeSummarySignature(s);
    if (seen.has(sig)) continue;
    seen.add(sig);
    out.push(s);
  }
  return out;
}

function stripRouteSummaryIntroAndCaveat(
  speakable: string,
  caveat?: string,
): string {
  let s = speakable.trim();
  if (s.startsWith(ROUTE_SUMMARY_DISCLAIMER)) {
    s = s.slice(ROUTE_SUMMARY_DISCLAIMER.length).trim();
  }
  const aboutRe = /^About \d+ minutes, [\d.]+ km\.\s*/;
  const aboutMatch = s.match(aboutRe);
  if (aboutMatch) {
    s = s.slice(aboutMatch[0].length);
  }
  if (caveat) {
    const c = caveat.endsWith(".") ? caveat : `${caveat}.`;
    if (s.endsWith(c)) {
      s = s.slice(0, -c.length).trim();
    }
  }
  return s;
}

export function expresswaysViaPhrase(codes: string[]): string {
  if (codes.length === 0) return "local streets";
  if (codes.length === 1) return codes[0]!;
  if (codes.length === 2) return `${codes[0]} and ${codes[1]}`;
  return `${codes.slice(0, -1).join(", ")} and ${codes.at(-1)}`;
}

export function buildComparedRouteDetails(
  summaries: ParsedRouteSummary[],
): ComparedRouteDetail[] {
  return summaries.map((s, i) => ({
    rank: i + 1,
    isFastest: i === 0,
    durationMinutes: s.durationMinutes,
    distanceKm: Number((s.distanceMeters / 1000).toFixed(1)),
    expressways: orderedExpresswayCodesFromSummary(s),
    spokenSummary: s.speakable,
    expresswayLegs: s.detail.expresswayLegs ?? [],
  }));
}

/** Multi-route spoken for route_summary (single route: unchanged body). */
export function buildRouteSummaryComparisonSpeakable(
  summaries: ParsedRouteSummary[],
  sharedCaveat?: string,
): string {
  if (summaries.length <= 1) {
    return summaries[0]?.speakable ?? "";
  }
  const caveat = sharedCaveat ?? summaries[0]?.caveat;
  const fastest = summaries[0]!;
  const km = (fastest.distanceMeters / 1000).toFixed(1);
  const body = stripRouteSummaryIntroAndCaveat(fastest.speakable, caveat);
  let out = `${ROUTE_SUMMARY_DISCLAIMER} Fastest: About ${fastest.durationMinutes} minutes, ${km} km. ${body}`;
  for (let i = 1; i < summaries.length; i++) {
    const s = summaries[i]!;
    const altKm = (s.distanceMeters / 1000).toFixed(1);
    const via = expresswaysViaPhrase(orderedExpresswayCodesFromSummary(s));
    out += ` Alternative ${i}: about ${s.durationMinutes} minutes, ${altKm} km via ${via}.`;
  }
  if (caveat) {
    out += ` ${caveat.endsWith(".") ? caveat : `${caveat}.`}`;
  }
  return out;
}

export interface EtaRouteSpeakableInput {
  durationMinutes: number;
  distanceMeters: number;
  expressways: string[];
}

/** Multi-route spoken for eta tool (single route: caller uses legacy format). */
export function buildEtaComparisonSpeakable(
  routes: EtaRouteSpeakableInput[],
  fromLabel: string,
  toLabel: string,
  caveat?: string,
): string {
  if (routes.length <= 1) {
    return "";
  }
  const fmt = (r: EtaRouteSpeakableInput) => {
    const km = (r.distanceMeters / 1000).toFixed(1);
    const via = expresswaysViaPhrase(r.expressways);
    const viaPart =
      r.expressways.length > 0 ? ` via ${via}` : "";
    return `${r.durationMinutes} min, ${km} km${viaPart}`;
  };
  let text = `Driving from ${fromLabel} to ${toLabel}. Fastest: ${fmt(routes[0]!)}.`;
  for (let i = 1; i < routes.length; i++) {
    text += ` Alternative ${i}: ${fmt(routes[i]!)}.`;
  }
  if (caveat) {
    text += caveat.startsWith(" ") ? caveat : ` ${caveat}`;
  }
  return text;
}

function inferAfterExitAtJoin(
  expressway: string,
  directionKey: string | undefined,
  priorLegExit?: {
    expressway: string;
    exitId: string;
    destinations?: string;
    directionKey?: string;
  },
): { after?: string; joinPositionUnknown: boolean } {
  if (!directionKey) {
    return { joinPositionUnknown: true };
  }
  const fromInterchange = resolveInterchangeAfterOnTarget(
    priorLegExit,
    expressway,
    directionKey,
  );
  if (fromInterchange) {
    return { after: fromInterchange, joinPositionUnknown: false };
  }
  return { joinPositionUnknown: true };
}

function legLeaveExitOnExpressway(
  expressway: string,
  joinOrder: number,
  exits: RouteSummaryEvent[],
): RouteSummaryEvent | undefined {
  return exits.find(
    (e) =>
      e.type === "exit_expressway" &&
      e.expressway === expressway &&
      e.order > joinOrder,
  );
}

function exitRecordKm(
  data: ExpresswayData,
  exitId: string,
): number | undefined {
  const key = findExitKey(data, exitId);
  if (!key) return undefined;
  return data.exits[key]?.km;
}

function buildExitLinesFromIds(
  data: ExpresswayData,
  ids: string[],
  prevKmStart: number,
  leaveKey: string | undefined,
  leaveAppended: boolean,
): NextExitLine[] {
  let prevKm = prevKmStart;
  const lines: NextExitLine[] = [];
  for (const id of ids) {
    const ex = data.exits[id]!;
    lines.push({
      exit: id,
      destinations: ex.destinations,
      distanceHint: formatKmDelta(prevKm, ex.km),
      notes: ex.notes,
      isLeaveExit:
        leaveKey !== undefined && id === leaveKey && leaveAppended,
    });
    prevKm = ex.km;
  }
  return lines;
}

export function nextExitsFromJoinKmEstimate(
  expressway: string,
  directionKey: string,
  joinKm: number,
  leaveExitId: string | undefined,
  limit = 5,
): NextExitLine[] | undefined {
  const data = loadExpressway(expressway);
  if (!data) return undefined;
  const dir = data.directions[directionKey];
  if (!dir) return undefined;

  const increasing = dir.travelKm !== "decreasing";
  const order = dir.exitOrder.filter((id) =>
    data.exits[id]?.usableIn?.includes(directionKey),
  );

  let leaveKey: string | undefined;
  let leaveKm: number | undefined;
  let leaveIdx = order.length - 1;
  if (leaveExitId) {
    leaveKey = findExitKey(data, leaveExitId);
    if (!leaveKey) return undefined;
    leaveKm = exitRecordKm(data, leaveExitId);
    if (leaveKm === undefined) return undefined;
    leaveIdx = order.indexOf(leaveKey);
    if (leaveIdx < 0) return undefined;
  }

  const inRange: string[] = [];
  const scanEnd = leaveExitId ? leaveIdx : order.length - 1;
  for (let i = 0; i <= scanEnd; i++) {
    const id = order[i]!;
    const km = exitRecordKm(data, id);
    if (km === undefined) continue;
    if (leaveExitId && leaveKm !== undefined) {
      const inBand = increasing
        ? km > joinKm + 0.01 && km <= leaveKm + 0.01
        : km < joinKm - 0.01 && km >= leaveKm - 0.01;
      if (inBand) inRange.push(id);
    } else {
      const afterJoin = increasing
        ? km > joinKm + 0.01
        : km < joinKm - 0.01;
      if (afterJoin) inRange.push(id);
    }
  }
  if (leaveKey && !inRange.includes(leaveKey) && leaveIdx >= 0) {
    inRange.push(leaveKey);
  }

  let selected = inRange.slice(0, limit);
  let leaveAppended = false;
  if (leaveKey && inRange.includes(leaveKey) && !selected.includes(leaveKey)) {
    selected = [...selected, leaveKey];
    leaveAppended = true;
  }

  return buildExitLinesFromIds(
    data,
    selected,
    joinKm,
    leaveKey,
    leaveAppended,
  );
}

function listExitsFromRouteStartToLeave(
  expressway: string,
  directionKey: string,
  leaveExitId: string,
  limit: number,
): NextExitLine[] | undefined {
  const data = loadExpressway(expressway);
  if (!data) return undefined;
  const dir = data.directions[directionKey];
  if (!dir) return undefined;
  const leaveKey = findExitKey(data, leaveExitId);
  if (!leaveKey) return undefined;
  const order = dir.exitOrder.filter((id) =>
    data.exits[id]?.usableIn?.includes(directionKey),
  );
  const leaveIdx = order.indexOf(leaveKey);
  if (leaveIdx < 0) return undefined;

  const fromStart = order.slice(0, leaveIdx + 1);
  let selected = fromStart.slice(0, limit);
  let leaveAppended = false;
  if (!selected.includes(leaveKey)) {
    selected = [...selected, leaveKey];
    leaveAppended = true;
  }

  const firstKm = exitRecordKm(data, fromStart[0]!);
  const prevStart = firstKm !== undefined ? firstKm - 0.5 : 0;
  return buildExitLinesFromIds(
    data,
    selected,
    prevStart,
    leaveKey,
    leaveAppended,
  );
}

function chainageSpanKm(
  data: ExpresswayData,
  directionKey: string,
): { min: number; max: number } | undefined {
  const dir = data.directions[directionKey];
  if (!dir) return undefined;
  let min = Number.POSITIVE_INFINITY;
  let max = Number.NEGATIVE_INFINITY;
  for (const id of dir.exitOrder) {
    const km = exitRecordKm(data, id);
    if (km === undefined) continue;
    if (!data.exits[id]?.usableIn?.includes(directionKey)) continue;
    min = Math.min(min, km);
    max = Math.max(max, km);
  }
  if (!Number.isFinite(min)) return undefined;
  return { min, max };
}

function clampChainageKm(
  data: ExpresswayData,
  directionKey: string,
  km: number,
): { km: number; lowConfidence: boolean } {
  const span = chainageSpanKm(data, directionKey);
  if (!span) return { km, lowConfidence: false };
  let lowConfidence = false;
  let out = km;
  if (out < span.min) {
    out = span.min;
    lowConfidence = true;
  }
  if (out > span.max) {
    out = span.max;
    lowConfidence = true;
  }
  return { km: out, lowConfidence };
}

function estimateJoinKmFromLegMeters(
  data: ExpresswayData,
  directionKey: string,
  legMeters: number,
  afterExitId?: string,
): { km: number; lowConfidence: boolean } | undefined {
  const dir = data.directions[directionKey];
  if (!dir) return undefined;
  const increasing = dir.travelKm !== "decreasing";
  const kmTravel = legMeters / 1000;

  let rawKm: number | undefined;

  if (afterExitId) {
    const afterKm = exitRecordKm(data, afterExitId);
    if (afterKm !== undefined) {
      rawKm = increasing ? afterKm + kmTravel : afterKm - kmTravel;
    }
  }

  if (rawKm === undefined) {
    const order = dir.exitOrder.filter((id) =>
      data.exits[id]?.usableIn?.includes(directionKey),
    );
    const firstKm = order.length ? exitRecordKm(data, order[0]!) : undefined;
    if (firstKm === undefined) return undefined;
    const base = increasing ? firstKm - 0.5 : firstKm + 0.5;
    rawKm = increasing ? base + kmTravel : base - kmTravel;
  }

  if (!Number.isFinite(rawKm)) return undefined;
  const span = chainageSpanKm(data, directionKey);
  if (span && (rawKm < span.min - 0.01 || rawKm > span.max + 0.01)) {
    return {
      ...clampChainageKm(data, directionKey, rawKm),
      lowConfidence: true,
    };
  }
  return clampChainageKm(data, directionKey, rawKm);
}

function estimateJoinKmFromLeaveAndLeg(
  data: ExpresswayData,
  directionKey: string,
  legMeters: number,
  leaveExitId: string,
): { km: number; lowConfidence: boolean } | undefined {
  const dir = data.directions[directionKey];
  if (!dir) return undefined;
  const increasing = dir.travelKm !== "decreasing";
  const leaveKm = exitRecordKm(data, leaveExitId);
  if (leaveKm === undefined) return undefined;
  const kmTravel = legMeters / 1000;
  const rawKm = increasing ? leaveKm - kmTravel : leaveKm + kmTravel;
  if (!Number.isFinite(rawKm)) return undefined;
  const span = chainageSpanKm(data, directionKey);
  if (span && (rawKm < span.min - 0.01 || rawKm > span.max + 0.01)) {
    return {
      ...clampChainageKm(data, directionKey, rawKm),
      lowConfidence: true,
    };
  }
  return clampChainageKm(data, directionKey, rawKm);
}

/** Last CTE exit still on CTE before SLE leave, or terminal northbound exit only on CTE→SLE handover. */
function cteLeaveExitBeforeSleHandover(
  cteJoin: RouteSummaryEvent,
  sleLeave: RouteSummaryEvent,
  exits: RouteSummaryEvent[],
  cteData: ExpresswayData,
): string | undefined {
  const onCteBetween = exits.filter(
    (e) =>
      e.type === "exit_expressway" &&
      e.expressway === "CTE" &&
      e.order > cteJoin.order &&
      e.order < sleLeave.order &&
      e.matchedExitDataset &&
      e.exitId,
  );
  if (onCteBetween.length > 0) {
    return onCteBetween.at(-1)!.exitId;
  }

  const cteLeaveBeforeSle = exits.some(
    (e) =>
      e.type === "exit_expressway" &&
      e.expressway === "CTE" &&
      e.order > cteJoin.order &&
      e.order < sleLeave.order,
  );
  if (cteLeaveBeforeSle) return undefined;

  const dir = cteData.directions.towards_sle;
  if (!dir) return undefined;
  const order = dir.exitOrder.filter((id) =>
    cteData.exits[id]?.usableIn?.includes("towards_sle"),
  );
  const lastId = order[order.length - 1];
  if (!lastId || exitRecordKm(cteData, lastId) === undefined) return undefined;
  return lastId;
}

function tryCteSleContinuationLeg(
  cteJoin: RouteSummaryEvent,
  cteMeters: number,
  sleLeave: RouteSummaryEvent,
  exits: RouteSummaryEvent[],
): ExpresswayLegNextExits | undefined {
  if (cteJoin.directionKey !== "towards_sle") return undefined;
  const cteData = loadExpressway("CTE");
  if (!cteData) return undefined;
  const dir = cteData.directions.towards_sle;
  if (!dir || dir.travelKm === "decreasing") return undefined;

  const priorOnCte = exits.filter(
    (e) =>
      e.expressway === "CTE" &&
      e.order < cteJoin.order &&
      e.matchedExitDataset &&
      e.exitId,
  );
  const afterExit = priorOnCte.at(-1)?.exitId;

  const joinEst = estimateJoinKmFromLegMeters(
    cteData,
    "towards_sle",
    cteMeters,
    afterExit,
  );
  const joinKm = joinEst?.km;

  const cteLeaveId = cteLeaveExitBeforeSleHandover(
    cteJoin,
    sleLeave,
    exits,
    cteData,
  );
  if (!cteLeaveId) return undefined;

  const cteLines =
    joinKm !== undefined
      ? nextExitsFromJoinKmEstimate(
          "CTE",
          "towards_sle",
          joinKm,
          cteLeaveId,
          5,
        )
      : undefined;
  const joinLowConfidence = joinEst?.lowConfidence ?? false;

  if (
    !sleLeave.exitId ||
    !sleLeave.matchedExitDataset ||
    !sleLeave.directionKey
  ) {
    return undefined;
  }
  const sleLines = listExitsFromRouteStartToLeave(
    "SLE",
    sleLeave.directionKey,
    sleLeave.exitId,
    5,
  );
  if (!sleLines?.length) return undefined;

  const sleWithNames = sleLines.map((line) => {
    if (line.exit !== "1" || line.destinations) return line;
    const sleData = loadExpressway("SLE");
    const ex = sleData?.exits["1"];
    return ex
      ? { ...line, destinations: ex.destinations }
      : line;
  });

  const kmTravel = cteMeters / 1000;
  const ctePart = cteLines ?? [];
  const metaParts = [
    "CTE→SLE continuation",
    ctePart.length && joinKm !== undefined
      ? `CTE join ~km ${joinKm.toFixed(1)} after ${kmTravel.toFixed(1)} km on route`
      : "CTE chainage list omitted (join not determinable)",
    "confirm on signs",
  ];

  return {
    expressway: "CTE",
    directionKey: cteJoin.directionKey,
    joinOrder: cteJoin.order,
    joinInstruction: cteJoin.googleInstruction,
    nextExits: [...ctePart, ...sleWithNames],
    meta: `${metaParts.filter(Boolean).join("; ")}.`,
    joinPositionEstimated: ctePart.length > 0 && joinKm !== undefined,
    joinKmEstimate:
      joinKm !== undefined ? Number(joinKm.toFixed(2)) : undefined,
    joinEstimateLowConfidence: joinLowConfidence || undefined,
  };
}

export function buildExpresswayLegNextExits(
  events: RouteSummaryEvent[],
  legMetersByJoinOrder: Map<number, number> = new Map(),
  steps?: RouteLegStep[],
): ExpresswayLegNextExits[] {
  if (steps?.length) {
    return buildExpresswayLegsFromSteps(steps);
  }
  const joins = events.filter((e) => e.type === "join_expressway");
  const exits = events.filter((e) => e.type === "exit_expressway");
  const legs: ExpresswayLegNextExits[] = [];

  for (let i = 0; i < joins.length; i++) {
    const j = joins[i]!;
    if (!j.expressway) continue;

    const priorOnEw = exits.filter(
      (e) =>
        e.expressway === j.expressway &&
        e.order < j.order &&
        e.matchedExitDataset &&
        e.exitId,
    );
    const prevLegExit = (() => {
      const prevJoin = joins[i - 1];
      if (!prevJoin?.expressway) return undefined;
      const leave = exits.find(
        (e) =>
          e.expressway === prevJoin.expressway &&
          e.order > prevJoin.order &&
          (j.order === undefined || e.order < j.order),
      );
      if (leave?.expressway && leave.exitId) {
        return {
          expressway: leave.expressway,
          exitId: leave.exitId,
          destinations: leave.exitDestinations,
          directionKey: leave.directionKey,
        };
      }
      if (
        prevJoin.expressway &&
        j.expressway &&
        prevJoin.expressway !== j.expressway &&
        prevJoin.directionKey &&
        j.directionKey
      ) {
        const implicit = resolveImplicitMergeFromExit(
          prevJoin.expressway,
          prevJoin.directionKey,
          j.expressway,
          j.directionKey,
        );
        if (implicit) {
          const fromData = loadExpressway(implicit.fromExpressway);
          const ex = fromData?.exits[implicit.fromExitId];
          return {
            expressway: implicit.fromExpressway,
            exitId: implicit.fromExitId,
            destinations: ex?.destinations,
            directionKey: implicit.fromDirectionKey,
          };
        }
      }
      return undefined;
    })();

    const leaveOnLeg = legLeaveExitOnExpressway(j.expressway, j.order, exits);
    const inferred = inferAfterExitAtJoin(
      j.expressway,
      j.directionKey,
      prevLegExit,
    );
    const after = priorOnEw.at(-1)?.exitId ?? inferred.after;

    if (!j.directionKey) {
      legs.push({
        expressway: j.expressway,
        directionKey: j.directionKey,
        joinOrder: j.order,
        joinInstruction: j.googleInstruction,
        nextExits: [],
        meta: "Join position unknown; next exits not listed.",
        joinPositionUnknown: true,
      });
      continue;
    }

    const leaveDir =
      leaveOnLeg?.directionKey ?? j.directionKey;
    const leaveId = leaveOnLeg?.exitId;
    const data = loadExpressway(j.expressway);
    const leaveKm =
      data && leaveId && leaveOnLeg?.matchedExitDataset
        ? exitRecordKm(data, leaveId)
        : undefined;
    const legMeters = legMetersByJoinOrder.get(j.order);

    if (!leaveOnLeg && j.expressway === "CTE" && legMeters !== undefined) {
      const sleLeave = exits.find(
        (e) =>
          e.type === "exit_expressway" &&
          e.expressway === "SLE" &&
          e.order > j.order &&
          e.matchedExitDataset &&
          e.exitId,
      );
      if (sleLeave) {
        const cont = tryCteSleContinuationLeg(j, legMeters, sleLeave, exits);
        if (cont) {
          legs.push(cont);
          continue;
        }
      }
    }

    if (
      j.directionKey &&
      legMeters !== undefined &&
      data &&
      (!leaveOnLeg || !leaveId || leaveKm === undefined)
    ) {
      const joinEst = estimateJoinKmFromLegMeters(
        data,
        j.directionKey,
        legMeters,
        after,
      );
      if (!joinEst) {
        legs.push({
          expressway: j.expressway,
          directionKey: j.directionKey,
          joinOrder: j.order,
          joinInstruction: j.googleInstruction,
          afterExit: after,
          nextExits: [],
          meta: "Join chainage not determinable; next exits not listed.",
          joinPositionUnknown: true,
        });
        continue;
      }
      const joinKm = joinEst.km;
      const fallbackLines = nextExitsFromJoinKmEstimate(
        j.expressway,
        j.directionKey,
        joinKm,
        leaveId,
        5,
      );
      if (fallbackLines?.length) {
        legs.push({
          expressway: j.expressway,
          directionKey: j.directionKey,
          joinOrder: j.order,
          joinInstruction: j.googleInstruction,
          afterExit: after,
          nextExits: fallbackLines,
          meta: [
            after
              ? `Join after exit ${after}; chainage from ${(legMeters / 1000).toFixed(1)} km on Google steps`
              : `Join chainage estimated from ${(legMeters / 1000).toFixed(1)} km of Google steps`,
            joinEst.lowConfidence ? "chainage estimate low-confidence" : undefined,
            "confirm on signs.",
          ]
            .filter(Boolean)
            .join("; "),
          joinPositionEstimated: true,
          joinKmEstimate: Number(joinKm.toFixed(2)),
          joinEstimateLowConfidence: joinEst.lowConfidence || undefined,
        });
        continue;
      }
    }

    if (
      leaveOnLeg?.matchedExitDataset &&
      leaveId &&
      leaveKm !== undefined &&
      legMeters !== undefined
    ) {
      const kmTravel = legMeters / 1000;
      const joinEst = estimateJoinKmFromLeaveAndLeg(
        data!,
        leaveDir ?? j.directionKey!,
        legMeters,
        leaveId,
      );
      if (!joinEst) {
        legs.push({
          expressway: j.expressway,
          directionKey: j.directionKey,
          joinOrder: j.order,
          joinInstruction: j.googleInstruction,
          afterExit: after,
          nextExits: [],
          meta: "Join chainage not determinable; next exits not listed.",
          joinPositionUnknown: true,
        });
        continue;
      }
      const joinKm = joinEst.km;
      const lines = nextExitsFromJoinKmEstimate(
        j.expressway,
        leaveDir ?? j.directionKey,
        joinKm,
        leaveId,
        5,
      );
      if (lines && lines.length > 0) {
        legs.push({
          expressway: j.expressway,
          directionKey: j.directionKey,
          joinOrder: j.order,
          joinInstruction: j.googleInstruction,
          afterExit: after,
          nextExits: lines,
          meta: [
            `Join chainage estimated from ${kmTravel.toFixed(1)} km of Google steps`,
            joinEst.lowConfidence ? "chainage estimate low-confidence" : undefined,
            "confirm on signs.",
          ]
            .filter(Boolean)
            .join("; "),
          joinPositionEstimated: true,
          joinKmEstimate: Number(joinKm.toFixed(2)),
          joinEstimateLowConfidence: joinEst.lowConfidence || undefined,
        });
        continue;
      }
    }

    legs.push({
      expressway: j.expressway,
      directionKey: j.directionKey,
      joinOrder: j.order,
      joinInstruction: j.googleInstruction,
      afterExit: after,
      nextExits: [],
      meta: "Join position unknown; next exits not listed.",
      joinPositionUnknown: true,
    });
  }
  return legs;
}

function exitMatchedInActiveDirection(
  code: string,
  exitId: string,
  directionKey: string | undefined,
  googleInstruction?: string,
): boolean {
  if (!directionKey) return false;
  return lookupExitInDirection(code, exitId, directionKey, googleInstruction)
    .matched;
}

function partnerExpresswayNamedInInstruction(
  instruction: string,
  partnerCode: string,
): boolean {
  if (detectExpresswayInText(instruction) === partnerCode) return true;
  const upper = normalizeGoogleNavigationText(instruction).toUpperCase();
  for (const alias of EXPRESSWAY_SEARCH_ALIASES[partnerCode] ?? []) {
    if (alias.length >= 8 && upper.includes(alias)) return true;
  }
  return false;
}

function tryTpeJalanKayuFromCteInstruction(
  exitId: string,
  rawInstruction: string,
): {
  exitEw: string;
  dirForLookup: string;
  lookup: { destinations?: string; matched: boolean };
  resolvedExitId: string;
} | undefined {
  if (exitId !== "1") return undefined;
  if (!/\bjalan\s+kayu|seletar\s+aerospace|sengkang\s+west\b/i.test(rawInstruction)) {
    return undefined;
  }
  for (const dir of ["towards_sle", "towards_changi"] as const) {
    const hit = lookupExitInDirection("TPE", "12", dir, rawInstruction);
    if (hit.matched) {
      return {
        exitEw: "TPE",
        dirForLookup: dir,
        lookup: hit,
        resolvedExitId: "12",
      };
    }
  }
  return undefined;
}

function instructionMentionsSleTpeHandover(rawInstruction: string): boolean {
  if (/\btampines(\s+expressway|\s+expw)?\b/i.test(rawInstruction)) return true;
  if (/\bseletar\s+expressway\b/i.test(rawInstruction)) return true;
  if (
    /\bfor\s+[^.;]*tampines/i.test(rawInstruction) &&
    /\bexpressway|expw\b/i.test(rawInstruction)
  ) {
    return true;
  }
  return false;
}

function trySleTpeExitFromCteInstruction(
  exitId: string,
  rawInstruction: string,
): {
  exitEw: string;
  dirForLookup: string;
  lookup: { destinations?: string; matched: boolean };
  resolvedExitId: string;
} | undefined {
  if (!instructionMentionsSleTpeHandover(rawInstruction)) return undefined;
  const dirs = ["towards_bke", "towards_cte"] as const;
  for (const dir of dirs) {
    const hit = lookupExitInDirection("SLE", exitId, dir, rawInstruction);
    if (hit.matched) {
      return {
        exitEw: "SLE",
        dirForLookup: dir,
        lookup: hit,
        resolvedExitId: exitId,
      };
    }
    const data = loadExpressway("SLE");
    if (!data) continue;
    for (const sib of siblingExitKeys(data, exitId)) {
      const sibHit = lookupExitInDirection("SLE", sib, dir, rawInstruction);
      if (
        sibHit.matched &&
        googleHintMatchesDestinations(rawInstruction, sibHit.destinations!)
      ) {
        return {
          exitEw: "SLE",
          dirForLookup: dir,
          lookup: sibHit,
          resolvedExitId: sib,
        };
      }
    }
  }
  return undefined;
}

function continuationRemapAllowed(
  activeExpressway: string,
  exitId: string,
  exactOnActive: boolean,
  rawInstruction: string,
  partnerCode: string,
): boolean {
  if (exactOnActive) return false;
  if (!exitListedOnExpressway(activeExpressway, exitId)) return true;
  return partnerExpresswayNamedInInstruction(rawInstruction, partnerCode);
}

function tryContinuationExitRemap(
  activeExpressway: string,
  activeDirectionKey: string | undefined,
  exitId: string,
  rawInstruction: string,
): {
  exitEw: string;
  dirForLookup: string;
  lookup: { destinations?: string; matched: boolean };
  resolvedExitId: string;
} | undefined {
  const exactOnActive = exitMatchedInActiveDirection(
    activeExpressway,
    exitId,
    activeDirectionKey,
    rawInstruction,
  );

  if (activeExpressway === "KPE" && exitId === "9C") {
    const kpeDir =
      activeDirectionKey === "towards_mce" ? "towards_mce" : "towards_tpe";
    const hit9 = lookupExitInDirection("KPE", "9C", kpeDir, rawInstruction);
    if (hit9.matched) {
      return {
        exitEw: "KPE",
        dirForLookup: kpeDir,
        lookup: hit9,
        resolvedExitId: "9C",
      };
    }
  }

  if (activeExpressway === "CTE") {
    const tpeKayu = tryTpeJalanKayuFromCteInstruction(exitId, rawInstruction);
    if (tpeKayu) return tpeKayu;
    const sleHit = trySleTpeExitFromCteInstruction(exitId, rawInstruction);
    if (sleHit) return sleHit;
    const cteData = loadExpressway("CTE");
    if (
      exitId === "1" &&
      activeDirectionKey === "towards_sle" &&
      cteData &&
      !findExitKey(cteData, "1")
    ) {
      const hit = lookupExitInDirection(
        "SLE",
        "1",
        "towards_bke",
        rawInstruction,
      );
      if (hit.matched) {
        return {
          exitEw: "SLE",
          dirForLookup: "towards_bke",
          lookup: hit,
          resolvedExitId: "1",
        };
      }
    }
  }

  for (const c of continuationPartnersForExit(
    activeExpressway,
    activeDirectionKey,
  )) {
    if (
      !continuationRemapAllowed(
        activeExpressway,
        exitId,
        exactOnActive,
        rawInstruction,
        c.toCode,
      )
    ) {
      continue;
    }
    const tryHit = lookupExitInDirection(
      c.toCode,
      exitId,
      c.toDirectionKey,
      rawInstruction,
    );
    if (tryHit.matched) {
      return {
        exitEw: c.toCode,
        dirForLookup: c.toDirectionKey,
        lookup: tryHit,
        resolvedExitId: exitId,
      };
    }
    const partnerData = loadExpressway(c.toCode);
    if (!partnerData) continue;
    for (const sib of siblingExitKeys(partnerData, exitId)) {
      const sibHit = lookupExitInDirection(
        c.toCode,
        sib,
        c.toDirectionKey,
        rawInstruction,
      );
      if (
        sibHit.matched &&
        googleHintMatchesDestinations(rawInstruction, sibHit.destinations!)
      ) {
        return {
          exitEw: c.toCode,
          dirForLookup: c.toDirectionKey,
          lookup: sibHit,
          resolvedExitId: sib,
        };
      }
    }
  }

  for (const c of continuationPartnersForExit(
    activeExpressway,
    activeDirectionKey,
  )) {
    if (!partnerExpresswayNamedInInstruction(rawInstruction, c.toCode)) continue;
    const partnerData = loadExpressway(c.toCode);
    if (!partnerData) continue;
    for (const key of Object.keys(partnerData.exits)) {
      const ex = partnerData.exits[key]!;
      if (!ex.usableIn?.includes(c.toDirectionKey)) continue;
      if (
        googleHintMatchesDestinations(rawInstruction, ex.destinations) ||
        partnerExpresswayNamedInInstruction(ex.destinations, c.toCode)
      ) {
        const hit = lookupExitInDirection(
          c.toCode,
          key,
          c.toDirectionKey,
          rawInstruction,
        );
        if (hit.matched) {
          return {
            exitEw: c.toCode,
            dirForLookup: c.toDirectionKey,
            lookup: hit,
            resolvedExitId: key,
          };
        }
      }
    }
  }

  return undefined;
}

function tryKpe9cTpeInterchangeRemap(
  activeExpressway: string | undefined,
  exitId: string,
  rawInstruction: string,
): {
  exitEw: string;
  dirForLookup: string;
  lookup: { destinations?: string; matched: boolean };
  resolvedExitId: string;
} | undefined {
  if (activeExpressway !== "KPE" || exitId !== "9C") return undefined;
  if (
    !/\btpe\b/i.test(rawInstruction) ||
    !/\b(?:changi|ecp)\b/i.test(rawInstruction) ||
    /\b(?:cte|sle)\b/i.test(rawInstruction)
  ) {
    return undefined;
  }
  const tpe7 = lookupExitInDirection(
    "TPE",
    "7A",
    "towards_changi",
    rawInstruction,
  );
  if (!tpe7.matched) return undefined;
  return {
    exitEw: "TPE",
    dirForLookup: "towards_changi",
    lookup: tpe7,
    resolvedExitId: "7A",
  };
}

function resolveExitLookup(
  activeExpressway: string | undefined,
  activeDirectionKey: string | undefined,
  exitId: string,
  instruction: string,
  rawInstruction: string,
  step: RouteLegStep,
  priorStep: RouteLegStep | undefined,
  motionOnActiveEw?: RouteLegStep,
): {
  exitEw: string;
  dirForLookup: string | undefined;
  lookup: { destinations?: string; matched: boolean };
  resolvedExitId: string;
} {
  const kpeTpe = tryKpe9cTpeInterchangeRemap(
    activeExpressway,
    exitId,
    rawInstruction,
  );
  if (kpeTpe) {
    return {
      exitEw: kpeTpe.exitEw,
      dirForLookup: kpeTpe.dirForLookup,
      lookup: kpeTpe.lookup,
      resolvedExitId: kpeTpe.resolvedExitId,
    };
  }

  const exitEwInitial = activeExpressway ?? detectExpresswayInText(instruction);
  if (!exitEwInitial) {
    return {
      exitEw: "",
      dirForLookup: undefined,
      lookup: { matched: false },
      resolvedExitId: exitId,
    };
  }

  let exitEw = exitEwInitial;
  let resolvedExitId = exitId;
  const preferredDir =
    exitEw === activeExpressway
      ? activeDirectionKey
      : activeDirectionKey ?? undefined;

  let dirForLookup = inferDirectionForExit(
    exitEw,
    exitId,
    instruction,
    preferredDir,
    step,
    priorStep,
    rawInstruction,
    motionOnActiveEw,
  );

  if (
    exitEw === "SLE" &&
    exitId === "1" &&
    /\b(?:bke|woodlands)\b/i.test(rawInstruction)
  ) {
    dirForLookup = "towards_bke";
  }

  let lookup = lookupExitInDirection(
    exitEw,
    exitId,
    dirForLookup,
    rawInstruction,
  );

  if (
    activeExpressway === "CTE" &&
    exitId === "1" &&
    !lookup.matched &&
    exitEw === "CTE"
  ) {
    const earlyRemap = tryContinuationExitRemap(
      activeExpressway,
      activeDirectionKey,
      exitId,
      rawInstruction,
    );
    if (earlyRemap) {
      exitEw = earlyRemap.exitEw;
      dirForLookup = earlyRemap.dirForLookup;
      lookup = earlyRemap.lookup;
      resolvedExitId = earlyRemap.resolvedExitId;
    }
  }

  if (!lookup.matched && dirForLookup === undefined) {
    const data = loadExpressway(exitEw);
    const key = data ? findExitKey(data, exitId) : undefined;
    if (data && key) {
      const usable = data.exits[key]?.usableIn ?? [];
      dirForLookup = disambiguateExitDirections(
        exitEw,
        exitId,
        instruction,
        usable,
        step,
        priorStep,
        rawInstruction,
      );
      if (dirForLookup) {
        lookup = lookupExitInDirection(
          exitEw,
          exitId,
          dirForLookup,
          rawInstruction,
        );
      }
    }
  }

  if (
    activeExpressway &&
    (!lookup.matched ||
      !exitMatchedInActiveDirection(
        activeExpressway,
        exitId,
        dirForLookup ?? activeDirectionKey,
        rawInstruction,
      ))
  ) {
    const remapped = tryContinuationExitRemap(
      activeExpressway,
      activeDirectionKey,
      exitId,
      rawInstruction,
    );
    if (remapped) {
      exitEw = remapped.exitEw;
      dirForLookup = remapped.dirForLookup;
      lookup = remapped.lookup;
      resolvedExitId = remapped.resolvedExitId;
    }
  }

  return { exitEw, dirForLookup, lookup, resolvedExitId };
}

export function buildRouteSummaryFromSteps(
  steps: RouteLegStep[],
  durationMinutes: number,
  distanceMeters: number,
  caveat?: string,
): ParsedRouteSummary {
  const events: RouteSummaryEvent[] = [];
  let order = 0;
  let activeExpressway: string | undefined;
  let activeDirectionKey: string | undefined;
  let pendingTransfer: PendingTransferHint | undefined;
  let longestOnActiveEw: RouteLegStep | undefined;
  let longestOnActiveEwMeters = 0;
  const legMetersByJoinOrder = new Map<number, number>();
  let activeLegJoinOrder: number | undefined;

  const startExpresswayLeg = (joinOrder: number) => {
    activeLegJoinOrder = joinOrder;
    legMetersByJoinOrder.set(joinOrder, 0);
  };
  const endExpresswayLeg = () => {
    activeLegJoinOrder = undefined;
  };
  const addLegMeters = (step: RouteLegStep) => {
    if (activeLegJoinOrder === undefined) return;
    legMetersByJoinOrder.set(
      activeLegJoinOrder,
      (legMetersByJoinOrder.get(activeLegJoinOrder) ?? 0) +
        (step.distanceMeters ?? 0),
    );
  };

  for (let stepIndex = 0; stepIndex < steps.length; stepIndex++) {
    const step = steps[stepIndex]!;
    const priorStep = stepIndex > 0 ? steps[stepIndex - 1] : undefined;
    if (pendingTransfer) {
      pendingTransfer.stepsLeft -= 1;
      if (pendingTransfer.stepsLeft <= 0) pendingTransfer = undefined;
    }

    if (!isSignificantStep(step)) continue;
    const rawInstruction =
      step.navigationInstruction?.instructions?.trim() ?? "Continue";
    const instruction = normalizeGoogleNavigationText(rawInstruction);
    const maneuver = step.navigationInstruction?.maneuver;
    const primaryEw = primaryExpresswayFromMergeInstruction(instruction);
    const rampOnly = isRampDestinationListStep(instruction);
    const mentionedEw =
      primaryEw ?? (rampOnly ? undefined : detectExpresswayInText(instruction));
    let exitId = parseExitTaken(instruction, maneuver);
    const towardExit =
      !exitId && activeExpressway
        ? matchExitByTowardDestinationOnExpressway(
            activeExpressway,
            activeDirectionKey,
            instruction,
            rawInstruction,
          )
        : undefined;
    if (towardExit) {
      exitId = towardExit.exitId;
    }

    if (exitId) {
      const resolved = towardExit
        ? {
            exitEw: activeExpressway ?? towardExit.exitId,
            dirForLookup: towardExit.directionKey,
            lookup: towardExit.lookup,
            resolvedExitId: towardExit.exitId,
          }
        : resolveExitLookup(
        activeExpressway,
        activeDirectionKey,
        exitId,
        instruction,
        rawInstruction,
        step,
        priorStep,
        longestOnActiveEw,
      );
      let exitEw = towardExit
        ? activeExpressway ?? resolved.exitEw
        : resolved.exitEw;
      let dirForLookup = resolved.dirForLookup;
      let lookup = resolved.lookup;
      if (towardExit && activeExpressway && activeDirectionKey) {
        exitEw = activeExpressway;
        dirForLookup = activeDirectionKey;
        lookup = lookupExitInDirection(
          activeExpressway,
          towardExit.exitId,
          activeDirectionKey,
          rawInstruction,
        );
      } else if (towardExit && activeExpressway) {
        resolved.exitEw = activeExpressway;
        exitEw = activeExpressway;
      }
      if (!exitEw) {
        events.push({
          order: ++order,
          type: "road",
          matchedExitDataset: false,
          googleInstruction: rawInstruction,
        });
        continue;
      }
      if (dirForLookup) {
        backfillJoinDirection(events, exitEw, dirForLookup);
        if (lookup.matched) {
          backfillLegJoinDirectionFromExit(
            events,
            exitEw,
            order + 1,
            dirForLookup,
          );
        }
        if (exitEw === activeExpressway) {
          activeDirectionKey = dirForLookup;
        }
      }
      events.push({
        order: ++order,
        type: "exit_expressway",
        expressway: exitEw,
        directionKey: dirForLookup,
        exitId: towardExit?.exitId ?? resolved.resolvedExitId,
        exitDestinations: lookup.destinations,
        matchedExitDataset: lookup.matched,
        googleInstruction: rawInstruction,
      });

      const mergeOnto = expresswayMentionedAfterMerge(instruction);
      const rampOnto =
        mergeOnto &&
        mergeOnto !== exitEw &&
        (/\bmerge\s+onto\b/i.test(instruction) ||
          /\bramp\s+onto\b/i.test(instruction) ||
          /\btake\s+the\s+ramp\s+onto\b/i.test(instruction));
      if (rampOnto) {
        let dirKey = inferTravelDirection(mergeOnto, instruction);
        if (!dirKey) {
          dirKey = inferMergeDirectionFromPriorExitList(
            mergeOnto,
            lookup.matched,
            lookup.destinations,
            rawInstruction,
          );
        }
        endExpresswayLeg();
        events.push({
          order: ++order,
          type: "join_expressway",
          expressway: mergeOnto,
          directionKey: dirKey,
          matchedExitDataset: false,
          googleInstruction: rawInstruction,
        });
        startExpresswayLeg(order);
        addLegMeters(step);
        activeExpressway = mergeOnto;
        activeDirectionKey = dirKey;
        longestOnActiveEw = undefined;
        longestOnActiveEwMeters = 0;
        pendingTransfer = undefined;
      } else {
        if (exitEw === activeExpressway) {
          addLegMeters(step);
        }
        endExpresswayLeg();
        activeExpressway = undefined;
        activeDirectionKey = undefined;
        longestOnActiveEw = undefined;
        longestOnActiveEwMeters = 0;
        if (lookup.matched && lookup.destinations) {
          const target = expresswayTargetFromExitDestinations(lookup.destinations);
          if (target && target !== exitEw) {
            pendingTransfer = {
              stepsLeft: TRANSFER_HINT_STEP_BUDGET,
              matched: true,
              destinations: lookup.destinations,
              targetExpressway: target,
              sourceGoogleInstruction: rawInstruction,
            };
          } else {
            pendingTransfer = undefined;
          }
        } else {
          pendingTransfer = undefined;
        }
      }
      continue;
    }

    if (
      mentionedEw &&
      !deferExpresswayJoinBecauseNextIsArterial(steps, stepIndex, mentionedEw)
    ) {
      const handover = findContinuationHandover(
        activeExpressway,
        activeDirectionKey,
        instruction,
        mentionedEw,
      );
      if (handover) {
        addLegMeters(step);
        endExpresswayLeg();
        events.push({
          order: ++order,
          type: "join_expressway",
          expressway: handover.toCode,
          directionKey: handover.toDirectionKey,
          continuationFrom: activeExpressway,
          matchedExitDataset: false,
          googleInstruction: rawInstruction,
        });
        startExpresswayLeg(order);
        activeExpressway = handover.toCode;
        activeDirectionKey = handover.toDirectionKey;
        addLegMeters(step);
        continue;
      }

      const departOnto =
        activeExpressway === undefined &&
        isDepartOntoExpressway(instruction, mentionedEw);
      const joining =
        isJoinOntoExpressway(instruction, mentionedEw) || departOnto;
      const switching =
        activeExpressway !== undefined &&
        mentionedEw !== activeExpressway &&
        (joining || /\bonto\b/i.test(instruction));

      if (joining || switching) {
        const joinContext = steps
          .slice(Math.max(0, stepIndex - 8), stepIndex + 1)
          .map((s) => s.navigationInstruction?.instructions ?? "")
          .join(" | ");
        if (activeExpressway === mentionedEw) {
          let dirKey =
            inferDirectionFromMergeViaRampHints(mentionedEw, instruction) ??
            inferTravelDirection(mentionedEw, instruction) ??
            inferTravelDirection(mentionedEw, joinContext);
          if (!dirKey) {
            dirKey = inferDirectionFromStepMotion(mentionedEw, step, priorStep);
          }
          if (dirKey) activeDirectionKey = dirKey;
          addLegMeters(step);
          continue;
        }
        if (activeExpressway !== mentionedEw) {
          let dirKey =
            inferDirectionFromMergeViaRampHints(mentionedEw, instruction) ??
            inferTravelDirection(mentionedEw, instruction) ??
            inferTravelDirection(mentionedEw, joinContext);
          if (!dirKey) {
            dirKey = inferDirectionFromStepMotion(mentionedEw, step, priorStep);
          }
          if (
            !dirKey &&
            pendingTransfer?.matched &&
            pendingTransfer.targetExpressway === mentionedEw
          ) {
            dirKey = inferMergeDirectionFromPriorExitList(
              mentionedEw,
              true,
              pendingTransfer.destinations,
              pendingTransfer.sourceGoogleInstruction,
            );
          }
          if (
            activeLegJoinOrder !== undefined &&
            activeExpressway !== undefined &&
            activeExpressway !== mentionedEw
          ) {
            endExpresswayLeg();
          }
          events.push({
            order: ++order,
            type: "join_expressway",
            expressway: mentionedEw,
            directionKey: dirKey,
            matchedExitDataset: false,
            googleInstruction: rawInstruction,
          });
          startExpresswayLeg(order);
          addLegMeters(step);
          activeExpressway = mentionedEw;
          activeDirectionKey = dirKey ?? activeDirectionKey;
          longestOnActiveEw = undefined;
          longestOnActiveEwMeters = step.distanceMeters ?? 0;
          longestOnActiveEw = step;
          if (dirKey && pendingTransfer?.targetExpressway === mentionedEw) {
            pendingTransfer = undefined;
          }
        } else {
          let dirKey =
            inferDirectionFromMergeViaRampHints(mentionedEw, instruction) ??
            inferTravelDirection(mentionedEw, instruction);
          if (!dirKey) {
            dirKey = inferDirectionFromStepMotion(mentionedEw, step, priorStep);
          }
          if (
            !dirKey &&
            pendingTransfer?.matched &&
            pendingTransfer.targetExpressway === mentionedEw
          ) {
            dirKey = inferMergeDirectionFromPriorExitList(
              mentionedEw,
              true,
              pendingTransfer.destinations,
              pendingTransfer.sourceGoogleInstruction,
            );
          }
          if (dirKey) activeDirectionKey = dirKey;
        }
        if (
          activeExpressway === mentionedEw &&
          (step.distanceMeters ?? 0) > longestOnActiveEwMeters
        ) {
          longestOnActiveEw = step;
          longestOnActiveEwMeters = step.distanceMeters ?? 0;
        }
        addLegMeters(step);
        continue;
      }

      if (activeExpressway === mentionedEw) {
        const dirKey = inferTravelDirection(mentionedEw, instruction);
        if (dirKey) activeDirectionKey = dirKey;
        if ((step.distanceMeters ?? 0) > longestOnActiveEwMeters) {
          longestOnActiveEw = step;
          longestOnActiveEwMeters = step.distanceMeters ?? 0;
        }
        addLegMeters(step);
        continue;
      }
    }

    if (isPassByOrStayOnExit(instruction)) {
      if (activeExpressway) {
        const dirKey = inferTravelDirection(activeExpressway, instruction);
        if (dirKey) activeDirectionKey = dirKey;
      }
      addLegMeters(step);
      continue;
    }

    if (
      activeExpressway &&
      continuesOnActiveExpressway(instruction, activeExpressway)
    ) {
      const dirKey = inferTravelDirection(activeExpressway, instruction);
      if (dirKey) activeDirectionKey = dirKey;
      addLegMeters(step);
      continue;
    }

    if (!mentionedEw) {
      if (activeExpressway) {
        addLegMeters(step);
        endExpresswayLeg();
        activeExpressway = undefined;
        activeDirectionKey = undefined;
        longestOnActiveEw = undefined;
        longestOnActiveEwMeters = 0;
      }
      events.push({
        order: ++order,
        type: "road",
        matchedExitDataset: false,
        googleInstruction: rawInstruction,
      });
    }
    addLegMeters(step);
  }

  const km = (distanceMeters / 1000).toFixed(1);
  const disclaimer =
    "Route overview only, not turn-by-turn navigation; confirm on Waze or Google Maps.";
  const stepDetail = steps.map((s) => ({
    instruction: s.navigationInstruction?.instructions ?? "",
    maneuver: s.navigationInstruction?.maneuver,
    distanceMeters: s.distanceMeters,
  }));

  const expresswayLegs = buildExpresswayLegsFromSteps(steps);
  syncEventsWithExpresswayLegs(events, expresswayLegs);

  return {
    durationMinutes,
    distanceMeters,
    caveat,
    events,
    speakable: buildSpeakableOverview(
      events,
      durationMinutes,
      km,
      caveat,
      steps.length === 0,
      expresswayLegs,
    ),
    detail: {
      disclaimer,
      durationMinutes,
      distanceKm: Number(km),
      events,
      steps: stepDetail,
      geocodingCaveat: caveat,
      expresswayLegs: buildExpresswayLegNextExits(
        events,
        legMetersByJoinOrder,
        steps,
      ),
    },
  };
}