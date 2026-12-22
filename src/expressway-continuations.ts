import { loadExpressway } from "./expressways.js";

/** Curated continuations where one expressway becomes another without a numbered exit on the first road. */
export interface ExpresswayContinuation {
  fromCode: string;
  fromDirectionKey: string;
  toCode: string;
  toDirectionKey: string;
  notes: string;
}

export const EXPRESSWAY_CONTINUATIONS: ExpresswayContinuation[] = [
  {
    fromCode: "CTE",
    fromDirectionKey: "towards_sle",
    toCode: "SLE",
    toDirectionKey: "towards_bke",
    notes:
      "CTE northbound continues into SLE northbound at Yio Chu Kang (Wikipedia interchange list); exit numbering follows SLE.",
  },
  {
    fromCode: "SLE",
    fromDirectionKey: "towards_cte",
    toCode: "CTE",
    toDirectionKey: "towards_aye",
    notes: "SLE southbound continues into CTE southbound at the same junction.",
  },
  {
    fromCode: "PIE",
    fromDirectionKey: "towards_tuas",
    toCode: "KJE",
    toDirectionKey: "towards_pie",
    notes: "PIE westbound links to KJE (Wikipedia); numbering switches at the interchange.",
  },
  {
    fromCode: "KJE",
    fromDirectionKey: "towards_pie",
    toCode: "PIE",
    toDirectionKey: "towards_tuas",
    notes: "KJE continues onto PIE westbound (Wikipedia).",
  },
  {
    fromCode: "SLE",
    fromDirectionKey: "towards_bke",
    toCode: "BKE",
    toDirectionKey: "towards_woodlands",
    notes: "SLE northbound continues to BKE at Woodlands (Wikipedia).",
  },
  {
    fromCode: "BKE",
    fromDirectionKey: "towards_pie",
    toCode: "SLE",
    toDirectionKey: "towards_bke",
    notes: "BKE south from Woodlands links to SLE northbound (Wikipedia).",
  },
];

function continuationEnterStep(instructionLine: string): boolean {
  const lower = instructionLine.toLowerCase();
  if (/\bmerge\s+onto\b/.test(lower) || /\bramp\s+(?:onto|to)\b/.test(lower)) {
    return true;
  }
  if (/\bcontinue\s+(?:on|onto)\b/.test(lower)) return true;
  if (/\benter(?:ing)?\s+(?:the\s+)?/.test(lower)) return true;
  return false;
}

export function findContinuationHandover(
  activeCode: string | undefined,
  activeDirectionKey: string | undefined,
  instructionLine: string,
  mentionedEw: string | undefined,
): ExpresswayContinuation | undefined {
  if (!activeCode || !mentionedEw) return undefined;
  if (!continuationEnterStep(instructionLine)) return undefined;

  for (const c of EXPRESSWAY_CONTINUATIONS) {
    if (c.fromCode !== activeCode || c.toCode !== mentionedEw) continue;
    if (activeDirectionKey && c.fromDirectionKey !== activeDirectionKey) continue;
    return c;
  }
  return undefined;
}

export function continuationPartnersForExit(
  activeCode: string,
  activeDirectionKey: string | undefined,
): ExpresswayContinuation[] {
  return EXPRESSWAY_CONTINUATIONS.filter((c) => {
    if (c.fromCode !== activeCode) return false;
    if (activeDirectionKey && c.fromDirectionKey !== activeDirectionKey) {
      return false;
    }
    return true;
  });
}

/** Whether the curated list includes this exit id (including numeric sibling like 6S). */
export function exitIdValidOnExpressway(code: string, exitId: string): boolean {
  const data = loadExpressway(code);
  if (!data) return false;
  const norm = exitId.toUpperCase().replace(/\s/g, "");
  if (Object.keys(data.exits).some((k) => k.toUpperCase() === norm)) return true;
  if (/^\d+$/.test(norm)) {
    return Object.keys(data.exits).some((k) =>
      new RegExp(`^${norm}[A-Z]$`).test(k.toUpperCase()),
    );
  }
  return false;
}