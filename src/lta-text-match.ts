import {
  EXPRESSWAY_SEARCH_ALIASES,
  expandAreaSearchTerms,
} from "./expressway-aliases.js";

/** Strip LTA timestamp prefix from incident messages. */
export function stripIncidentTimestamp(message: string): string {
  return message.replace(/^\(\d+\/\d+\)\d{1,2}:\d{2}\s*/, "").trim();
}

/**
 * Road the incident is on — text after "on" before "(towards", " at ", or sentence end.
 * Example: "... on BKE (towards PIE) after X" → "BKE"
 */
export function extractIncidentRoadSegment(message: string): string | null {
  const msg = stripIncidentTimestamp(message);
  const match = msg.match(
    /\bon\s+(.+?)(?:\s*\(towards\b|\s+after\s+|\s+at\s+|\.(?:\s|$)|$)/i,
  );
  if (!match) return null;
  return match[1].trim();
}

/** Carriageway hint from LTA text, e.g. "BKE (towards PIE)" → "PIE". */
export function extractIncidentTowards(message: string): string | null {
  const msg = stripIncidentTimestamp(message);
  const m = msg.match(/\(towards\s+([^)]+)\)/i);
  if (!m?.[1]) return null;
  return m[1].trim();
}

export function isExpresswayCode(query: string): boolean {
  return Boolean(EXPRESSWAY_SEARCH_ALIASES[query.trim().toUpperCase()]);
}

export function roadSegmentMatchesExpresswayTerms(
  roadSegment: string,
  terms: string[],
): boolean {
  const seg = roadSegment.toUpperCase();
  for (const term of terms) {
    if (term.length <= 4) {
      if (new RegExp(`\\b${term.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`).test(seg)) {
        return true;
      }
      if (seg === term) return true;
      continue;
    }
    if (seg.includes(term)) return true;
  }
  return false;
}

export function incidentMatchesExpresswayQuery(
  message: string,
  expresswayCode: string,
): boolean {
  const road = extractIncidentRoadSegment(message);
  if (!road) return false;
  const terms = expandAreaSearchTerms(expresswayCode);
  return roadSegmentMatchesExpresswayTerms(road, terms);
}

export function incidentMatchesPlaceOnRoad(
  message: string,
  placePhrase: string,
): boolean {
  const road = extractIncidentRoadSegment(message);
  if (!road) return false;
  return road.toUpperCase().includes(placePhrase.trim().toUpperCase());
}

export function roadWorkMatchesExpresswayTerms(
  roadName: string,
  expresswayCode: string,
): boolean {
  const terms = expandAreaSearchTerms(expresswayCode);
  return roadSegmentMatchesExpresswayTerms(roadName, terms);
}

export function normalizeIncidentDedupeKey(message: string): string {
  return stripIncidentTimestamp(message).replace(/\s+/g, " ").toUpperCase();
}

export function roadWorkDedupeKey(work: {
  RoadName: string;
  StartDate: string;
  EndDate: string;
}): string {
  return `${work.RoadName}|${work.EndDate}`
    .replace(/\s+/g, " ")
    .toUpperCase();
}

export function dedupeIncidentsByMessage<T extends { Message: string }>(
  rows: T[],
): T[] {
  const seen = new Set<string>();
  const out: T[] = [];
  for (const row of rows) {
    const key = normalizeIncidentDedupeKey(row.Message);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(row);
  }
  return out;
}

export function dedupeRoadWorksByRoadAndDates<
  T extends { RoadName: string; StartDate: string; EndDate: string },
>(rows: T[]): T[] {
  const seen = new Set<string>();
  const out: T[] = [];
  for (const row of rows) {
    const key = roadWorkDedupeKey(row);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(row);
  }
  return out;
}