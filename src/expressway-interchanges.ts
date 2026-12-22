import { loadExpressway } from "./expressways.js";

/** Join position on road B after entering from road A at a numbered exit. */
export interface InterchangeAfterEntry {
  fromExpressway: string;
  fromExitId: string;
  fromDirectionKey?: string;
  toExpressway: string;
  toDirectionKey: string;
  afterExitOnTo: string;
  source: string;
}

/** When Google omits a numbered exit but merges onto the next expressway (Wikipedia interchange table). */
export interface ImplicitMergeFromExit {
  fromExpressway: string;
  fromDirectionKey: string;
  toExpressway: string;
  toDirectionKey: string;
  fromExitId: string;
  source: string;
}

export const IMPLICIT_MERGE_FROM_EXIT: ImplicitMergeFromExit[] = [
  {
    fromExpressway: "TPE",
    fromDirectionKey: "towards_sle",
    toExpressway: "KPE",
    toDirectionKey: "towards_mce",
    fromExitId: "6",
    source:
      "Wikipedia «Tampines Expressway» exit 6 KPE (towards ECP); cross-check 2026-12-12",
  },
  {
    fromExpressway: "TPE",
    fromDirectionKey: "towards_changi",
    toExpressway: "KPE",
    toDirectionKey: "towards_mce",
    fromExitId: "7A",
    source:
      "Wikipedia «Tampines Expressway» exit 7A KPE; cross-check 2026-12-12",
  },
  {
    fromExpressway: "KPE",
    fromDirectionKey: "towards_tpe",
    toExpressway: "TPE",
    toDirectionKey: "towards_sle",
    fromExitId: "9C",
    source:
      "Wikipedia «Kallang–Paya Lebar Expressway» exit 9C TPE; cross-check 2026-12-12",
  },
  {
    fromExpressway: "KPE",
    fromDirectionKey: "towards_mce",
    toExpressway: "TPE",
    toDirectionKey: "towards_changi",
    fromExitId: "9C",
    source:
      "Wikipedia KPE exit 9C TPE interchange; cross-check 2026-12-12",
  },
  {
    fromExpressway: "TPE",
    fromDirectionKey: "towards_sle",
    toExpressway: "KPE",
    toDirectionKey: "towards_tpe",
    fromExitId: "10",
    source:
      "Wikipedia TPE exits 9–10 / KPE exit 9C northbound (same interchange node as TPE↔KPE); confirm on signs 2026-12-12",
  },
];

export const INTERCHANGE_AFTER_ENTRIES: InterchangeAfterEntry[] = [
  {
    fromExpressway: "CTE",
    fromExitId: "8B",
    toExpressway: "PIE",
    toDirectionKey: "towards_changi",
    afterExitOnTo: "15",
    source:
      "Wikipedia «Central Expressway» exit 8B PIE (towards Changi); cross-check 2026-12-12",
  },
  {
    fromExpressway: "PIE",
    fromExitId: "15",
    toExpressway: "CTE",
    toDirectionKey: "towards_sle",
    afterExitOnTo: "8B",
    source:
      "Wikipedia «Pan Island Expressway» exit 15 CTE (towards SLE); cross-check 2026-12-12",
  },
  {
    fromExpressway: "CTE",
    fromExitId: "16",
    fromDirectionKey: "towards_sle",
    toExpressway: "TPE",
    toDirectionKey: "towards_changi",
    afterExitOnTo: "13",
    source:
      "Wikipedia CTE north end / TPE Jalan Kayu–Sengkang link; confirm on signs 2026-12-13",
  },
  {
    fromExpressway: "TPE",
    fromExitId: "6",
    fromDirectionKey: "towards_sle",
    toExpressway: "KPE",
    toDirectionKey: "towards_mce",
    afterExitOnTo: "9C",
    source:
      "Wikipedia «Tampines Expressway» exit 6 KPE (towards ECP); cross-check 2026-12-12",
  },
  {
    fromExpressway: "TPE",
    fromExitId: "7A",
    fromDirectionKey: "towards_changi",
    toExpressway: "KPE",
    toDirectionKey: "towards_mce",
    afterExitOnTo: "9C",
    source:
      "Wikipedia «Tampines Expressway» exit 7A KPE; cross-check 2026-12-12",
  },
  {
    fromExpressway: "KPE",
    fromExitId: "9C",
    fromDirectionKey: "towards_tpe",
    toExpressway: "TPE",
    toDirectionKey: "towards_sle",
    afterExitOnTo: "6",
    source:
      "Wikipedia «Kallang–Paya Lebar Expressway» exit 9C TPE (towards CTE/SLE side); cross-check 2026-12-12",
  },
  {
    fromExpressway: "KPE",
    fromExitId: "9C",
    fromDirectionKey: "towards_mce",
    toExpressway: "TPE",
    toDirectionKey: "towards_changi",
    afterExitOnTo: "7A",
    source:
      "Wikipedia KPE exit 9C TPE interchange (eastbound TPE via 7A); cross-check 2026-12-12",
  },
  {
    fromExpressway: "SLE",
    fromExitId: "1B",
    toExpressway: "TPE",
    toDirectionKey: "towards_changi",
    afterExitOnTo: "12",
    source:
      "Wikipedia «Seletar Expressway» exit 1B TPE (towards PIE/Changi); cross-check 2026-12-12",
  },
  {
    fromExpressway: "SLE",
    fromExitId: "1",
    toExpressway: "TPE",
    toDirectionKey: "towards_sle",
    afterExitOnTo: "12",
    source:
      "Wikipedia SLE exit 1 TPE (towards PIE) / TPE exit 12 Jalan Kayu; cross-check 2026-12-12",
  },
  {
    fromExpressway: "SLE",
    fromExitId: "1",
    toExpressway: "TPE",
    toDirectionKey: "towards_changi",
    afterExitOnTo: "12",
    source:
      "Wikipedia SLE exit 1 TPE connection; TPE exit 12 Jalan Kayu; cross-check 2026-12-12",
  },
];

export function resolveImplicitMergeFromExit(
  fromExpressway: string,
  fromDirectionKey: string | undefined,
  toExpressway: string,
  toDirectionKey: string | undefined,
): ImplicitMergeFromExit | undefined {
  if (!fromDirectionKey || !toDirectionKey) return undefined;
  return IMPLICIT_MERGE_FROM_EXIT.find(
    (row) =>
      row.fromExpressway === fromExpressway &&
      row.fromDirectionKey === fromDirectionKey &&
      row.toExpressway === toExpressway &&
      row.toDirectionKey === toDirectionKey,
  );
}

function normalizeExitId(id: string): string {
  return id.toUpperCase().replace(/\s/g, "");
}

function parseEwTowardsFromPriorDestinations(
  destinations: string,
  toExpressway: string,
): { towardsHint: string } | undefined {
  const ew = toExpressway.toUpperCase();
  const m = destinations.match(
    new RegExp(`\\b${ew}\\s*\\(\\s*towards?\\s+([^)/]+)`, "i"),
  );
  if (!m?.[1]) return undefined;
  return { towardsHint: m[1].trim() };
}

/**
 * Resolve where the driver lands on `toExpressway` after leaving `priorLegExit`
 * on the previous road. Uses curated interchange rows, then dataset exits whose
 * destinations name the source expressway as an interchange (never word overlap).
 */
export function resolveInterchangeAfterOnTarget(
  priorLegExit:
    | {
        expressway: string;
        exitId: string;
        destinations?: string;
        directionKey?: string;
      }
    | undefined,
  toExpressway: string,
  toDirectionKey: string | undefined,
): string | undefined {
  if (!priorLegExit || !toDirectionKey) return undefined;

  const curated = INTERCHANGE_AFTER_ENTRIES.find((row) => {
    if (row.fromExpressway !== priorLegExit.expressway) return false;
    if (normalizeExitId(row.fromExitId) !== normalizeExitId(priorLegExit.exitId)) {
      return false;
    }
    if (
      row.fromDirectionKey &&
      priorLegExit.directionKey &&
      row.fromDirectionKey !== priorLegExit.directionKey
    ) {
      return false;
    }
    if (row.toExpressway !== toExpressway || row.toDirectionKey !== toDirectionKey) {
      return false;
    }
    return true;
  });
  if (curated) return curated.afterExitOnTo;

  const toData = loadExpressway(toExpressway);
  if (!toData || !priorLegExit.destinations) return undefined;
  const dir = toData.directions[toDirectionKey];
  if (!dir) return undefined;

  const fromCode = priorLegExit.expressway.toUpperCase();
  const towardsOnPrior = parseEwTowardsFromPriorDestinations(
    priorLegExit.destinations,
    toExpressway,
  );

  for (const exitId of dir.exitOrder) {
    const ex = toData.exits[exitId];
    if (!ex?.usableIn?.includes(toDirectionKey)) continue;
    const dest = ex.destinations;
    if (!new RegExp(`\\b${fromCode}\\s*\\(`, "i").test(dest)) continue;
    if (towardsOnPrior) {
      const hint = towardsOnPrior.towardsHint.toLowerCase();
      const destLower = dest.toLowerCase();
      const hintTokens = hint.split(/[/,]/).map((t) => t.trim());
      const anyToken = hintTokens.some(
        (t) => t.length > 2 && destLower.includes(t),
      );
      if (!anyToken) continue;
    }
    return exitId;
  }
  return undefined;
}