import type { RouteLegStep } from "./clients/google-routes.js";
import {
  loadExpressway,
  resolveDirectionKey,
  type ExpresswayData,
} from "./expressways.js";
import type { NextExitLine } from "./expressways.js";
import {
  INTERCHANGE_AFTER_ENTRIES,
  resolveImplicitMergeFromExit,
  resolveInterchangeAfterOnTarget,
} from "./expressway-interchanges.js";
import { EXPRESSWAY_CONTINUATIONS } from "./expressway-continuations.js";
import type { ExpresswayLegNextExits } from "./route-summary.js";
import {
  detectExpresswayInText,
  inferDirectionFromStepMotion,
  normalizeGoogleNavigationText,
  parseExitTaken,
  primaryExpresswayFromMergeInstruction,
} from "./route-summary.js";

interface PriorLegExit {
  expressway: string;
  exitId: string;
  directionKey?: string;
  destinations?: string;
}

interface RawLeg {
  expressway: string;
  directionKey?: string;
  /** Frozen at join; never overwritten by ambiguous leave exits. */
  joinDirectionHint?: string;
  joinContextText?: string;
  joinStepIndex: number;
  joinInstruction: string;
  leaveStepIndex?: number;
  leaveExitId?: string;
  leaveMatched: boolean;
  leaveDestinations?: string;
  leaveInstruction?: string;
  legMeters: number;
  priorLegExit?: PriorLegExit;
  interchangeAfter?: string;
  /** CTE physical continuation onto SLE before a numbered CTE leave */
  cteSleHandover?: boolean;
  slewHandoverLeave?: { exitId: string; directionKey?: string };
}

export interface ExpresswayLegDirectionInput {
  expressway: string;
  joinInstruction: string;
  joinContextText?: string;
  joinDirectionHint?: string;
  priorLegExit?: PriorLegExit;
  leaveExitId?: string;
  leaveMatched?: boolean;
  leaveDestinations?: string;
  leaveInstruction?: string;
  leaveFromTowardHint?: boolean;
  steps?: RouteLegStep[];
  joinStepIndex?: number;
  leaveStepIndex?: number;
}

/** Single source for leg + spoken travel direction (dual-direction leave exits). */
export function resolveExpresswayLegDirection(
  input: ExpresswayLegDirectionInput,
): string | undefined {
  const data = loadExpressway(input.expressway);
  const joinText =
    input.joinContextText ?? `${input.joinInstruction}`.trim();

  let leaveUsable: string[] | undefined;
  if (input.leaveExitId && input.leaveMatched && data) {
    const key = findExitKey(data, input.leaveExitId);
    leaveUsable = key ? data.exits[key]?.usableIn : undefined;
  }

  const accepts = (dir: string | undefined): dir is string => {
    if (!dir) return false;
    if (!leaveUsable || leaveUsable.length <= 1) return true;
    return leaveUsable.includes(dir);
  };

  const pick = (...dirs: (string | undefined)[]): string | undefined => {
    for (const d of dirs) {
      if (accepts(d)) return d;
    }
    return undefined;
  };

  let interchangeDir: string | undefined;
  if (input.priorLegExit) {
    const rows = INTERCHANGE_AFTER_ENTRIES.filter(
      (row) =>
        row.fromExpressway === input.priorLegExit!.expressway &&
        normalizeExitId(row.fromExitId) ===
          normalizeExitId(input.priorLegExit!.exitId) &&
        row.toExpressway === input.expressway &&
        (!row.fromDirectionKey ||
          row.fromDirectionKey === input.priorLegExit!.directionKey),
    );
    const row =
      rows.length === 1
        ? rows[0]
        : rows.find((r) => r.toDirectionKey === input.joinDirectionHint) ??
          rows[0];
    interchangeDir = row?.toDirectionKey;
  }

  const fromJoinCtx = pick(
    inferDirectionFromMergeViaRampHints(
      input.expressway,
      input.joinInstruction,
    ),
    inferTravelDirection(input.expressway, input.joinInstruction),
    inferDirectionFromMergeViaRampHints(input.expressway, joinText),
    inferTravelDirection(input.expressway, joinText),
  );

  const fromLeaveInstr =
    input.leaveInstruction &&
    inferTravelDirection(input.expressway, input.leaveInstruction);

  const fromLeaveDest =
    input.leaveDestinations &&
    inferTravelDirection(input.expressway, input.leaveDestinations);

  const motionLeave =
    input.leaveStepIndex !== undefined && input.steps?.[input.leaveStepIndex]
      ? inferDirectionFromStepMotion(
          input.expressway,
          input.steps[input.leaveStepIndex]!,
          input.leaveStepIndex > 0
            ? input.steps[input.leaveStepIndex - 1]
            : undefined,
        )
      : undefined;

  const motionJoin =
    input.joinStepIndex !== undefined && input.steps?.[input.joinStepIndex]
      ? inferDirectionFromStepMotion(
          input.expressway,
          input.steps[input.joinStepIndex]!,
          input.joinStepIndex > 0
            ? input.steps[input.joinStepIndex - 1]
            : undefined,
        )
      : undefined;

  const resolved = pick(
    input.joinDirectionHint,
    fromJoinCtx,
    input.leaveFromTowardHint ? fromLeaveInstr : undefined,
    interchangeDir,
    fromLeaveInstr,
    fromLeaveDest,
    motionJoin,
    motionLeave,
  );
  if (resolved) return resolved;

  if (leaveUsable?.length === 1) return leaveUsable[0];
  return undefined;
}

function findExitKey(data: ExpresswayData, exitId: string): string | undefined {
  return Object.keys(data.exits).find(
    (k) => k.toUpperCase() === exitId.toUpperCase(),
  );
}

function exitRecordKm(data: ExpresswayData, exitId: string): number | undefined {
  const key = findExitKey(data, exitId);
  if (!key) return undefined;
  return data.exits[key]?.km;
}

/** Single definition: does chainage increase when travelling this direction? */
export function travelKmIncreases(
  data: ExpresswayData,
  directionKey: string,
): boolean {
  const dir = data.directions[directionKey];
  if (!dir) return true;
  if (dir.travelKm === "increasing") return true;
  if (dir.travelKm === "decreasing") return false;
  const order = dir.exitOrder.filter((id) =>
    data.exits[id]?.usableIn?.includes(directionKey),
  );
  if (order.length < 2) return true;
  const first = exitRecordKm(data, order[0]!);
  const last = exitRecordKm(data, order.at(-1)!);
  if (first === undefined || last === undefined) return true;
  return last > first;
}

function chainageSpan(
  data: ExpresswayData,
  directionKey: string,
): { min: number; max: number } | undefined {
  const dir = data.directions[directionKey];
  if (!dir) return undefined;
  let min = Number.POSITIVE_INFINITY;
  let max = Number.NEGATIVE_INFINITY;
  for (const id of dir.exitOrder) {
    if (!data.exits[id]?.usableIn?.includes(directionKey)) continue;
    const km = exitRecordKm(data, id);
    if (km === undefined) continue;
    min = Math.min(min, km);
    max = Math.max(max, km);
  }
  if (!Number.isFinite(min)) return undefined;
  return { min, max };
}

function isSignificantStep(step: RouteLegStep): boolean {
  const text = step.navigationInstruction?.instructions?.trim();
  if (!text) return false;
  if ((step.distanceMeters ?? 0) < 15 && text.length < 12) return false;
  return true;
}

function isRampDestinationListStep(text: string): boolean {
  const lower = normalizeGoogleNavigationText(text).toLowerCase();
  if (/\bmerge\s+onto\b/.test(lower)) return false;
  return /\btake\s+the\s+ramp\s+to\b/.test(lower);
}

function nextSignificantIndex(
  steps: RouteLegStep[],
  from: number,
): number | undefined {
  for (let i = from + 1; i < steps.length; i++) {
    if (isSignificantStep(steps[i]!)) return i;
  }
  return undefined;
}

function expresswayJoinStartIndex(
  steps: RouteLegStep[],
  mergeIndex: number,
  expresswayCode: string,
): number {
  if (mergeIndex === 0) return mergeIndex;
  const raw = steps[mergeIndex - 1]?.navigationInstruction?.instructions ?? "";
  if (!/\bramp\b/i.test(raw)) return mergeIndex;
  if (detectExpresswayInText(raw) === expresswayCode) return mergeIndex - 1;
  if (expresswayCode === "SLE" && /\bsle|seletar\b/i.test(raw)) {
    return mergeIndex - 1;
  }
  return mergeIndex;
}

function upcomingMergeOntoExpressway(
  steps: RouteLegStep[],
  fromIndex: number,
  code: string,
  within = 4,
): boolean {
  let seen = 0;
  for (let j = fromIndex + 1; j < steps.length && seen < within; j++) {
    if (!isSignificantStep(steps[j]!)) continue;
    seen++;
    const norm = normalizeGoogleNavigationText(
      steps[j]!.navigationInstruction?.instructions ?? "",
    );
    const primary = primaryExpresswayFromMergeInstruction(norm);
    if (primary === code) return true;
    if (
      /\bmerge\s+onto\b/i.test(norm) &&
      detectExpresswayInText(norm) === code
    ) {
      return true;
    }
    if (
      /\bonto\b/i.test(norm) &&
      detectExpresswayInText(norm) === code &&
      /\bramp\b/i.test(norm)
    ) {
      return true;
    }
  }
  return false;
}

function deferJoinBecauseNextIsArterial(
  steps: RouteLegStep[],
  stepIndex: number,
): boolean {
  const raw = steps[stepIndex]?.navigationInstruction?.instructions ?? "";
  if (!isRampDestinationListStep(raw)) return false;
  const nextIdx = nextSignificantIndex(steps, stepIndex);
  if (nextIdx === undefined) return false;
  const next = normalizeGoogleNavigationText(
    steps[nextIdx]!.navigationInstruction?.instructions ?? "",
  );
  if (primaryExpresswayFromMergeInstruction(next)) return false;
  return (
    /\bmerge\s+onto\b/i.test(next.toLowerCase()) &&
    detectExpresswayInText(next) === undefined
  );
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
    if (/\b(?:sle|cte|kpe)\b/i.test(tail)) return "towards_sle";
    if (/\becp\b/i.test(tail)) return "towards_changi";
  }
  return undefined;
}

function inferTravelDirection(
  expresswayCode: string,
  contextText: string,
): string | undefined {
  const data = loadExpressway(expresswayCode);
  if (!data) return undefined;
  if (expresswayCode === "CTE" && /\bto\s+city\b/i.test(contextText)) {
    const city = resolveDirectionKey(data, "towards AYE");
    if (city) return city;
  }
  if (
    expresswayCode === "CTE" &&
    /\bramp\s+to\s+central\b/i.test(contextText) &&
    !/\bsle\b/i.test(contextText)
  ) {
    const aye = resolveDirectionKey(data, "towards AYE");
    if (aye) return aye;
  }
  if (expresswayCode === "CTE" && /\bsle\b/i.test(contextText)) {
    const sle = resolveDirectionKey(data, "towards SLE");
    if (sle) return sle;
  }
  if (
    expresswayCode === "SLE" &&
    /\blentor\b/i.test(contextText) &&
    !/\bbke\b|\bwoodlands\b/i.test(contextText)
  ) {
    const cte = resolveDirectionKey(data, "towards CTE");
    if (cte) return cte;
  }
  if (expresswayCode === "AYE" && /\bkeppel\b/i.test(contextText)) {
    const mce = resolveDirectionKey(data, "towards MCE");
    if (mce) return mce;
  }
  return resolveDirectionKey(data, contextText);
}

function normalizeExitId(id: string): string {
  return id.toUpperCase().replace(/\s/g, "");
}

function inferMergeOntoFromExitInstruction(
  raw: string,
): string | undefined {
  const forEw = raw.match(/\bfor\s+([A-Z][A-Za-z\s]{2,}?)(?:\s+toward|\s*$|\.)/i);
  if (forEw?.[1]) {
    const ew = detectExpresswayInText(forEw[1]);
    if (ew) return ew;
  }
  const towardEw = raw.match(/\bonto\s+([A-Za-z\s]+Expw\.?)/i);
  if (towardEw?.[1]) {
    const ew = detectExpresswayInText(towardEw[1]);
    if (ew) return ew;
  }
  return undefined;
}

function applyCuratedJoinHints(leg: RawLeg): void {
  if (!leg.priorLegExit) return;
  const rows = INTERCHANGE_AFTER_ENTRIES.filter(
    (row) =>
      row.fromExpressway === leg.priorLegExit!.expressway &&
      normalizeExitId(row.fromExitId) ===
        normalizeExitId(leg.priorLegExit!.exitId) &&
      row.toExpressway === leg.expressway &&
      (!row.fromDirectionKey ||
        row.fromDirectionKey === leg.priorLegExit!.directionKey),
  );
  const row =
    rows.length === 1
      ? rows[0]
      : rows.find((r) => r.toDirectionKey === leg.directionKey) ?? rows[0];
  if (row) {
    leg.directionKey = row.toDirectionKey;
  }
  if (leg.directionKey) {
    leg.interchangeAfter = resolveInterchangeAfterOnTarget(
      leg.priorLegExit,
      leg.expressway,
      leg.directionKey,
    );
  }
}

function expresswayMentionedAfterMerge(text: string): string | undefined {
  const norm = normalizeGoogleNavigationText(text);
  const segment =
    norm.match(/\bto\s+merge\s+onto\s+(.+)$/i)?.[1] ??
    norm.match(/\bmerge\s+onto\s+(.+)$/i)?.[1];
  if (!segment) return undefined;
  return detectExpresswayInText(segment);
}

function googleHintMatchesDestinations(
  googleInstruction: string,
  destinations: string,
): boolean {
  const towardPart =
    googleInstruction.match(/\btoward[s]?\s+(.+)$/i)?.[1] ?? googleInstruction;
  const destLower = destinations.toLowerCase();
  const chunks = towardPart.toLowerCase().split(/[/,]/).map((c) => c.trim());
  for (const chunk of chunks) {
    const expanded = chunk
      .replace(/\brd\b/g, "road")
      .replace(/\bdr\b/g, "drive")
      .replace(/\bwy\b/g, "way")
      .replace(/\bw\b/g, "west")
      .replace(/\be\b$/g, "")
      .replace(/[.]+$/g, "")
      .trim();
  const phrase = expanded.replace(/\s+/g, " ");
    if (phrase.length >= 10 && destLower.includes(phrase)) return true;
    const tokens = phrase.split(/\s+/).filter((t) => t.length > 2);
    if (tokens.length >= 2) {
      if (phrase.includes("drive") && !/\bdrive\b/.test(destLower)) continue;
      const hits = tokens.filter((t) => destLower.includes(t));
      if (hits.length >= 2) return true;
    }
  }
  return false;
}

function parseTowardExitHint(text: string): string | undefined {
  const m =
    text.match(/\btake\s+(?:the\s+)?exit\s+toward\s+(.+?)(?:\.|$)/i) ??
    text.match(/\btake\s+(?:the\s+)?exit\s+to\s+(.+?)(?:\.|$)/i);
  return m?.[1]?.replace(/\s+/g, " ").trim();
}

function matchTowardExitOnExpressway(
  code: string,
  directionKey: string | undefined,
  rawInstruction: string,
): { exitId: string; directionKey: string; destinations: string } | undefined {
  if (!parseTowardExitHint(rawInstruction)) return undefined;
  const data = loadExpressway(code);
  if (!data) return undefined;
  const dirs = directionKey ? [directionKey] : Object.keys(data.directions);
  const hits: { exitId: string; directionKey: string; destinations: string }[] =
    [];
  for (const dir of dirs) {
    const row = data.directions[dir];
    if (!row) continue;
    for (const id of row.exitOrder) {
      const ex = data.exits[id];
      if (!ex?.usableIn?.includes(dir)) continue;
      if (!googleHintMatchesDestinations(rawInstruction, ex.destinations)) {
        continue;
      }
      hits.push({ exitId: id, directionKey: dir, destinations: ex.destinations });
    }
  }
  const uniq = [...new Set(hits.map((h) => h.exitId))];
  if (uniq.length === 1) return hits.find((h) => h.exitId === uniq[0]);
  if (directionKey) {
    const inDir = hits.filter((h) => h.directionKey === directionKey);
    const dirUniq = [...new Set(inDir.map((h) => h.exitId))];
    if (dirUniq.length === 1) {
      return inDir.find((h) => h.exitId === dirUniq[0]);
    }
  }
  if (hits.length === 1) return hits[0];
  return undefined;
}

function lookupExitDirection(
  code: string,
  exitId: string,
  instruction: string,
): string | undefined {
  const data = loadExpressway(code);
  if (!data) return undefined;
  const key = findExitKey(data, exitId);
  if (!key) return undefined;
  const usable = data.exits[key]?.usableIn ?? [];
  if (usable.length === 1) return usable[0];
  const fromText = inferTravelDirection(code, instruction);
  if (fromText && usable.includes(fromText)) return fromText;
  return undefined;
}

function isDepartOnExpressway(
  instruction: string,
  stepIndex: number,
  steps: RouteLegStep[],
): { expressway: string; directionKey?: string } | undefined {
  const ew = detectExpresswayInText(instruction);
  if (!ew) return undefined;
  const lower = normalizeGoogleNavigationText(instruction).toLowerCase();
  if (!/\b(?:head|drive|continue|proceed)\b/.test(lower)) return undefined;
  if (!/\bon\b/.test(lower) && !new RegExp(`\\b${ew.toLowerCase()}\\b`).test(lower)) {
    return undefined;
  }
  if (stepIndex > 0) {
    const priorEw = steps
      .slice(0, stepIndex)
      .reverse()
      .find((s) => detectExpresswayInText(s.navigationInstruction?.instructions ?? ""));
    if (priorEw) return undefined;
  }
  return {
    expressway: ew,
    directionKey:
      inferDirectionFromMergeViaRampHints(ew, instruction) ??
      inferTravelDirection(ew, instruction) ??
      inferDirectionFromStepMotion(ew, steps[stepIndex]!, steps[stepIndex - 1]),
  };
}

function detectJoinOnStep(
  instruction: string,
  _raw: string,
  step: RouteLegStep,
  priorStep: RouteLegStep | undefined,
  activeEw: string | undefined,
): { expressway: string; directionKey?: string } | undefined {
  const primary = primaryExpresswayFromMergeInstruction(instruction);
  const dirContext = priorStep
    ? `${priorStep.navigationInstruction?.instructions ?? ""} ${instruction}`
    : instruction;

  if (primary) {
    return {
      expressway: primary,
      directionKey:
        inferDirectionFromMergeViaRampHints(primary, instruction) ??
        inferTravelDirection(primary, dirContext) ??
        inferDirectionFromStepMotion(primary, step, priorStep),
    };
  }

  const norm = normalizeGoogleNavigationText(instruction);
  const lower = norm.toLowerCase();

  if (/\bcontinue\s+onto\b/.test(lower)) {
    const ew = detectExpresswayInText(instruction);
    if (ew) {
      return {
        expressway: ew,
        directionKey:
          inferTravelDirection(ew, dirContext) ??
          inferDirectionFromStepMotion(ew, step, priorStep),
      };
    }
  }

  if (/\bcontinue\s+on\b/i.test(instruction) || /\bkeep\s+(?:left|right)\s+to\s+continue\s+on\b/i.test(instruction)) {
    const ew = detectExpresswayInText(instruction);
    if (ew && ew !== activeEw) {
      return {
        expressway: ew,
        directionKey:
          inferTravelDirection(ew, dirContext) ??
          inferDirectionFromStepMotion(ew, step, priorStep),
      };
    }
  }

  if (
    /\b(?:take)\s+the\s+.*\bramp\b/i.test(lower) &&
    detectExpresswayInText(instruction) &&
    !isRampDestinationListStep(instruction) &&
    !/\bonto\s+the\s+.*\bramp\b/i.test(lower)
  ) {
    const ew = detectExpresswayInText(instruction)!;
    if (/\b(?:cte|pie|aye|tpe|kpe|sle|mce)\s+ramp\b/i.test(lower)) {
      return {
        expressway: ew,
        directionKey:
          inferTravelDirection(ew, instruction) ??
          inferDirectionFromStepMotion(ew, step, priorStep),
      };
    }
  }

  return undefined;
}

function parseLeaveOnStep(
  activeEw: string,
  activeDir: string | undefined,
  instruction: string,
  raw: string,
  maneuver?: string,
): {
  exitId: string;
  matched: boolean;
  destinations?: string;
  directionKey?: string;
  mergeOnto?: string;
  towardHintMatched?: boolean;
} | undefined {
  let exitId = parseExitTaken(instruction, maneuver);
  let directionKey = activeDir;
  let matched = false;
  let destinations: string | undefined;
  let towardHintMatched = false;

  const toward = matchTowardExitOnExpressway(activeEw, activeDir, raw);
  if (toward) {
    exitId = toward.exitId;
    directionKey = toward.directionKey;
    matched = true;
    destinations = toward.destinations;
    towardHintMatched = true;
  } else if (exitId) {
    directionKey = lookupExitDirection(activeEw, exitId, instruction);
    const data = loadExpressway(activeEw);
    let key = data ? findExitKey(data, exitId) : undefined;
    if (
      data &&
      activeEw === "CTE" &&
      exitId === "1" &&
      key === undefined &&
      /\btpe|tampines\b/i.test(raw)
    ) {
      const north = findExitKey(data, "16") ?? findExitKey(data, "1B");
      if (north) {
        exitId = north;
        key = north;
        directionKey = directionKey ?? lookupExitDirection(activeEw, north, instruction);
      }
    }
    if (data && key && directionKey) {
      const ex = data.exits[key];
      if (ex?.usableIn?.includes(directionKey)) {
        matched = true;
        destinations = ex.destinations;
      }
    }
  } else {
    return undefined;
  }

  const mergeOnto =
    expresswayMentionedAfterMerge(instruction) ??
    inferMergeOntoFromExitInstruction(raw);
  return {
    exitId,
    matched,
    destinations,
    directionKey,
    towardHintMatched,
    mergeOnto:
      mergeOnto && mergeOnto !== activeEw ? mergeOnto : undefined,
  };
}

function sumStepMeters(
  steps: RouteLegStep[],
  fromInclusive: number,
  toExclusive: number,
): number {
  let sum = 0;
  for (let i = fromInclusive; i < toExclusive; i++) {
    sum += steps[i]?.distanceMeters ?? 0;
  }
  return sum;
}

function terminalExitId(
  data: ExpresswayData,
  directionKey: string,
): string | undefined {
  const dir = data.directions[directionKey];
  if (!dir) return undefined;
  const order = dir.exitOrder.filter((id) =>
    data.exits[id]?.usableIn?.includes(directionKey),
  );
  const increasing = travelKmIncreases(data, directionKey);
  return increasing ? order.at(-1) : order[order.length - 1];
}

function sleDirectionAfterCteHandover(leg: RawLeg): string | undefined {
  if (leg.expressway !== "SLE") return undefined;
  const fromCte =
    leg.priorLegExit?.expressway === "CTE" ||
    leg.cteSleHandover ||
    /\bcte\b/i.test(leg.joinContextText ?? "");
  if (!fromCte) return undefined;
  const text = `${leg.joinInstruction} ${leg.joinContextText ?? ""}`;
  if (/\btpe\b|\bchangi\b|\btampines\b/i.test(text)) {
    return "towards_cte";
  }
  if (/\bbke\b|\bwoodlands\b|\byio\s+chu\s+kang\b/i.test(text)) {
    return "towards_bke";
  }
  return undefined;
}

function resolveLegDirection(
  leg: RawLeg,
  steps?: RouteLegStep[],
): string | undefined {
  const sleFromCte = sleDirectionAfterCteHandover(leg);
  if (sleFromCte) return sleFromCte;
  return resolveExpresswayLegDirection({
    expressway: leg.expressway,
    joinInstruction: leg.joinInstruction,
    joinContextText: leg.joinContextText,
    joinDirectionHint: leg.joinDirectionHint ?? leg.directionKey,
    priorLegExit: leg.priorLegExit,
    leaveExitId: leg.leaveExitId,
    leaveMatched: leg.leaveMatched,
    leaveDestinations: leg.leaveDestinations,
    leaveInstruction: leg.leaveInstruction,
    leaveFromTowardHint: undefined,
    steps,
    joinStepIndex: leg.joinStepIndex,
    leaveStepIndex: leg.leaveStepIndex,
  });
}

function computeJoinKm(leg: RawLeg): {
  km?: number;
  afterExit?: string;
  lowConfidence: boolean;
} {
  const directionKey = resolveLegDirection(leg);
  if (!directionKey) return { lowConfidence: false };
  const data = loadExpressway(leg.expressway);
  if (!data) return { lowConfidence: false };

  const increasing = travelKmIncreases(data, directionKey);
  const kmTravel = leg.legMeters / 1000;

  if (leg.interchangeAfter) {
    const km = exitRecordKm(data, leg.interchangeAfter);
    if (km !== undefined) {
      return { km, afterExit: leg.interchangeAfter, lowConfidence: false };
    }
  }

  if (leg.cteSleHandover && leg.expressway === "CTE" && directionKey === "towards_sle") {
    const dir = data.directions.towards_sle;
    if (!dir) return { lowConfidence: false };
    const order = dir.exitOrder.filter((id) =>
      data.exits[id]?.usableIn?.includes("towards_sle"),
    );
    let endKm: number | undefined;
    for (let i = order.length - 1; i >= 0; i--) {
      endKm = exitRecordKm(data, order[i]!);
      if (endKm !== undefined) break;
    }
    if (endKm === undefined) return { lowConfidence: false };
    const raw = increasing ? endKm - kmTravel : endKm + kmTravel;
    return finalizeJoinKm(data, directionKey, raw);
  }

  if (leg.leaveExitId && leg.leaveMatched) {
    const leaveKm = exitRecordKm(data, leg.leaveExitId);
    if (leaveKm === undefined) return { lowConfidence: false };
    const raw = increasing ? leaveKm - kmTravel : leaveKm + kmTravel;
    return finalizeJoinKm(data, directionKey, raw);
  }

  const dir = data.directions[directionKey];
  if (dir && leg.legMeters > 0) {
    const order = dir.exitOrder.filter((id) =>
      data.exits[id]?.usableIn?.includes(directionKey),
    );
    if (order.length > 0) {
      const originKm = exitRecordKm(data, order[0]!);
      const destKm = exitRecordKm(data, order[order.length - 1]!);
      if (originKm !== undefined && destKm !== undefined) {
        const raw = increasing ? originKm + kmTravel : destKm + kmTravel;
        return finalizeJoinKm(data, directionKey, raw);
      }
    }
  }

  return { lowConfidence: false };
}

function finalizeJoinKm(
  data: ExpresswayData,
  directionKey: string,
  rawKm: number,
): { km: number; lowConfidence: boolean } {
  const span = chainageSpan(data, directionKey);
  if (!span) return { km: rawKm, lowConfidence: false };
  if (rawKm >= span.min && rawKm <= span.max) {
    return { km: rawKm, lowConfidence: false };
  }
  const clamped = Math.min(span.max, Math.max(span.min, rawKm));
  return { km: clamped, lowConfidence: true };
}

function listNextExitsForLeg(
  data: ExpresswayData,
  directionKey: string,
  joinKm: number,
  leaveExitId: string | undefined,
  limit = 5,
): NextExitLine[] {
  const increasing = travelKmIncreases(data, directionKey);
  const dir = data.directions[directionKey];
  if (!dir) return [];
  const order = dir.exitOrder.filter((id) =>
    data.exits[id]?.usableIn?.includes(directionKey),
  );

  let leaveKey: string | undefined;
  let leaveIdx = -1;
  let leaveKm: number | undefined;
  if (leaveExitId) {
    leaveKey = findExitKey(data, leaveExitId);
    if (leaveKey) {
      leaveIdx = order.indexOf(leaveKey);
      leaveKm = exitRecordKm(data, leaveKey);
    }
  }

  const ahead: string[] = [];
  for (const id of order) {
    const km = exitRecordKm(data, id);
    if (km === undefined) continue;
    const isAhead = increasing
      ? km > joinKm + 0.01 &&
        (leaveKm === undefined || km < leaveKm - 0.01)
      : km < joinKm - 0.01 &&
        (leaveKm === undefined || km > leaveKm + 0.01);
    if (isAhead) ahead.push(id);
    if (leaveKey && id === leaveKey) {
      if (!ahead.includes(leaveKey)) ahead.push(leaveKey);
      break;
    }
  }

  let selected = ahead.slice(0, limit);
  let leaveAppended = false;
  if (leaveKey && ahead.includes(leaveKey) && !selected.includes(leaveKey)) {
    selected = [...selected, leaveKey];
    leaveAppended = true;
  }

  let prevKm = joinKm;
  const lines: NextExitLine[] = [];
  for (const id of selected) {
    const ex = data.exits[id]!;
    const delta =
      ex.km !== undefined
        ? Math.abs(ex.km - prevKm) * 1000 < 200
          ? "just ahead"
          : `in ${formatKmDelta(prevKm, ex.km)}`
        : "";
    lines.push({
      exit: id,
      destinations: ex.destinations,
      distanceHint: delta || "just ahead",
      notes: ex.notes,
      isLeaveExit: leaveKey !== undefined && id === leaveKey,
    });
    prevKm = ex.km;
  }
  return lines;
}

function formatKmDelta(fromKm: number, toKm: number): string {
  const deltaM = Math.abs(toKm - fromKm) * 1000;
  if (deltaM < 1000) return `${Math.round(deltaM / 50) * 50}m`;
  return `${(deltaM / 1000).toFixed(1)} km`;
}

export function segmentExpresswayLegsFromSteps(
  steps: RouteLegStep[],
): RawLeg[] {
  const legs: RawLeg[] = [];
  let active: RawLeg | undefined;
  let activeEw: string | undefined;
  let pendingPriorExit: PriorLegExit | undefined;

  const closeLeg = (
    leaveStepIndex: number | undefined,
    leave?: {
      exitId: string;
      matched: boolean;
      destinations?: string;
      directionKey?: string;
      towardHintMatched?: boolean;
    },
    leaveInstruction?: string,
  ) => {
    if (!active) return;
    const endIdx = leaveStepIndex ?? steps.length;
    active.legMeters = sumStepMeters(steps, active.joinStepIndex, endIdx);
    if (leave) {
      active.leaveStepIndex = leaveStepIndex;
      active.leaveExitId = leave.exitId;
      active.leaveMatched = leave.matched;
      active.leaveDestinations = leave.destinations;
      if (leaveInstruction) active.leaveInstruction = leaveInstruction;
      const data = loadExpressway(active.expressway);
      const key = data ? findExitKey(data, leave.exitId) : undefined;
      const usable = key ? data?.exits[key]?.usableIn ?? [] : [];
      if (
        (leave.towardHintMatched || usable.length === 1) &&
        leave.directionKey
      ) {
        active.directionKey = leave.directionKey;
      }
    }
    if (active.priorLegExit) {
      active.interchangeAfter = resolveInterchangeAfterOnTarget(
        active.priorLegExit,
        active.expressway,
        active.directionKey,
      );
    }
    if (!active.interchangeAfter && active.priorLegExit) {
      const imp = resolveImplicitMergeFromExit(
        active.priorLegExit.expressway,
        active.priorLegExit.directionKey,
        active.expressway,
        active.directionKey ?? "",
      );
      if (imp) {
        active.priorLegExit = {
          expressway: imp.fromExpressway,
          exitId: imp.fromExitId,
          directionKey: imp.fromDirectionKey,
          destinations: active.priorLegExit.destinations,
        };
        active.interchangeAfter = resolveInterchangeAfterOnTarget(
          active.priorLegExit,
          active.expressway,
          active.directionKey,
        );
      }
    }
    legs.push(active);
    active = undefined;
    activeEw = undefined;
  };

  for (let i = 0; i < steps.length; i++) {
    const step = steps[i]!;
    if (!isSignificantStep(step)) continue;

    const raw = step.navigationInstruction?.instructions?.trim() ?? "Continue";
    const instruction = normalizeGoogleNavigationText(raw);
    const maneuver = step.navigationInstruction?.maneuver;

    if (deferJoinBecauseNextIsArterial(steps, i)) {
      continue;
    }

    const depart = isDepartOnExpressway(instruction, i, steps);
    if (depart && !activeEw) {
      active = {
        expressway: depart.expressway,
        directionKey: depart.directionKey,
        joinDirectionHint: depart.directionKey,
        joinStepIndex: i,
        joinInstruction: raw,
        leaveMatched: false,
        legMeters: 0,
      };
      activeEw = depart.expressway;
      continue;
    }

    if (activeEw) {
      const leave = parseLeaveOnStep(
        activeEw,
        active?.directionKey,
        instruction,
        raw,
        maneuver,
      );
      if (leave) {
        const priorExit: PriorLegExit = {
          expressway: activeEw,
          exitId: leave.exitId,
          directionKey:
            active?.joinDirectionHint ?? active?.directionKey ?? leave.directionKey,
          destinations: leave.destinations,
        };
        let mergeOnto = leave.mergeOnto;
        if (
          !mergeOnto &&
          activeEw === "CTE" &&
          /^(1|16|1B)$/i.test(leave.exitId) &&
          /\btampines|tpe\b/i.test(raw)
        ) {
          mergeOnto = "TPE";
        }
        const legJoinDir =
          active?.joinDirectionHint ?? active?.directionKey ?? priorExit.directionKey;
        closeLeg(i, leave, raw);
        pendingPriorExit = { ...priorExit, directionKey: legJoinDir };

        const sameStepMergeOnto =
          expresswayMentionedAfterMerge(instruction) === mergeOnto ||
          primaryExpresswayFromMergeInstruction(instruction) === mergeOnto;
        if (
          mergeOnto &&
          (sameStepMergeOnto ||
            upcomingMergeOntoExpressway(steps, i, mergeOnto))
        ) {
          const mergeCtx = [
            pendingPriorExit?.destinations,
            pendingPriorExit?.expressway && pendingPriorExit.exitId
              ? `${pendingPriorExit.expressway} exit ${pendingPriorExit.exitId}`
              : "",
            raw,
          ]
            .filter(Boolean)
            .join(" | ");
          active = {
            expressway: mergeOnto,
            directionKey:
              inferTravelDirection(mergeOnto, mergeCtx) ??
              inferDirectionFromStepMotion(mergeOnto, step, steps[i - 1]),
            joinStepIndex: i,
            joinInstruction: raw,
            priorLegExit: pendingPriorExit,
            leaveMatched: false,
            legMeters: step.distanceMeters ?? 0,
          };
          active.joinDirectionHint = active.directionKey;
          applyCuratedJoinHints(active);
          active.joinDirectionHint = active.directionKey;
          activeEw = mergeOnto;
          pendingPriorExit = undefined;
        } else if (mergeOnto) {
          pendingPriorExit = undefined;
        }
        continue;
      }
    }

    const priorStep = i > 0 ? steps[i - 1] : undefined;
    const join = detectJoinOnStep(
      instruction,
      raw,
      step,
      priorStep,
      activeEw,
    );
    if (join) {
      if (activeEw === join.expressway && active) {
        if (join.directionKey) {
          active.directionKey = join.directionKey;
          active.joinDirectionHint = join.directionKey;
        }
        continue;
      }
      if (active) {
        closeLeg(i);
      }
      const joinContext = steps
        .slice(Math.max(0, i - 8), i + 1)
        .map((s) => s.navigationInstruction?.instructions ?? "")
        .join(" | ");
      const joinIdx = expresswayJoinStartIndex(steps, i, join.expressway);
      active = {
        expressway: join.expressway,
        directionKey:
          join.directionKey ??
          inferTravelDirection(join.expressway, raw) ??
          inferTravelDirection(join.expressway, joinContext),
        joinContextText: joinContext,
        joinStepIndex: joinIdx,
        joinInstruction: raw,
        priorLegExit: pendingPriorExit,
        leaveMatched: false,
        legMeters: 0,
      };
      active.joinDirectionHint = active.directionKey;
      applyCuratedJoinHints(active);
      active.joinDirectionHint = active.directionKey;
      activeEw = join.expressway;
      pendingPriorExit = undefined;
      continue;
    }

    if (activeEw && !detectExpresswayInText(instruction)) {
      const handover = EXPRESSWAY_CONTINUATIONS.find(
        (c) =>
          c.fromCode === activeEw &&
          (!active?.directionKey || c.fromDirectionKey === active.directionKey),
      );
      if (
        handover &&
        /\bcontinue\s+on\b/i.test(instruction) &&
        detectExpresswayInText(instruction) === handover.toCode
      ) {
        // continuation handled via CTE->SLE flag when leaving SLE later
      }
    }
  }

  if (active) {
    closeLeg(undefined);
  }

  return legs;
}

export function buildExpresswayLegsFromSteps(
  steps: RouteLegStep[],
): ExpresswayLegNextExits[] {
  const rawLegs = segmentExpresswayLegsFromSteps(steps);
  const out: ExpresswayLegNextExits[] = [];

  for (let li = 0; li < rawLegs.length; li++) {
    const leg = rawLegs[li]!;
    applyCuratedJoinHints(leg);
    const directionKey = resolveLegDirection(leg, steps);
    if (!directionKey) {
      out.push({
        expressway: leg.expressway,
        joinOrder: leg.joinStepIndex,
        joinInstruction: leg.joinInstruction,
        nextExits: [],
        meta: "Join direction unknown; next exits not listed.",
        joinPositionUnknown: true,
      });
      continue;
    }
    leg.directionKey = directionKey;

    const data = loadExpressway(leg.expressway);
    if (leg.leaveExitId && data) {
      const leaveKey = findExitKey(data, leg.leaveExitId);
      if (
        leaveKey &&
        data.exits[leaveKey]?.usableIn?.includes(directionKey)
      ) {
        leg.leaveMatched = true;
      }
    }

    const joinEst = computeJoinKm(leg);
    if (joinEst.km === undefined) {
      out.push({
        expressway: leg.expressway,
        directionKey,
        joinOrder: leg.joinStepIndex,
        joinInstruction: leg.joinInstruction,
        afterExit: joinEst.afterExit,
        nextExits: [],
        meta: "Join chainage not determinable; next exits not listed.",
        joinPositionUnknown: true,
      });
      continue;
    }

    if (!data) continue;

    let lines = listNextExitsForLeg(
      data,
      directionKey,
      joinEst.km,
      leg.leaveExitId,
      5,
    );

    const nextLeg = rawLegs[li + 1];
    if (
      leg.expressway === "CTE" &&
      directionKey === "towards_sle" &&
      nextLeg?.expressway === "SLE"
    ) {
      const sleData = loadExpressway("SLE");
      const sleLeaveId = nextLeg.leaveExitId ?? "1";
      const sleKey = sleData ? findExitKey(sleData, sleLeaveId) : undefined;
      if (
        sleData &&
        sleKey &&
        lines.length < 6 &&
        !lines.some((l) => l.exit === sleKey)
      ) {
        const ex = sleData.exits[sleKey]!;
        lines = [
          ...lines,
          {
            exit: sleKey,
            destinations: ex.destinations,
            distanceHint: "continuation",
            notes: ex.notes,
            isLeaveExit: true,
          },
        ];
      }
    }

    const leaveLabel = leg.leaveExitId
      ? `${leg.leaveExitId}${leg.leaveMatched ? "" : " (unmatched)"}`
      : undefined;

    out.push({
      expressway: leg.expressway,
      directionKey,
      joinOrder: leg.joinStepIndex,
      joinInstruction: leg.joinInstruction,
      afterExit: joinEst.afterExit,
      leaveExitId: leaveLabel,
      nextExits: lines,
      meta: [
        joinEst.afterExit
          ? `Join after interchange exit ${joinEst.afterExit}`
          : `Join ~km ${joinEst.km.toFixed(1)} from ${(leg.legMeters / 1000).toFixed(1)} km on leg`,
        joinEst.lowConfidence ? "chainage estimate low-confidence" : undefined,
        "confirm on signs.",
      ]
        .filter(Boolean)
        .join("; "),
      joinPositionEstimated: true,
      joinKmEstimate: Number(joinEst.km.toFixed(2)),
      joinEstimateLowConfidence: joinEst.lowConfidence || undefined,
    });
  }

  return out;
}