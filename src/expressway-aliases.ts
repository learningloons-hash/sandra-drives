/**
 * LTA incident messages use full expressway names; search uses these aliases.
 * BKE listed once (user message duplicated SLE).
 */
export const EXPRESSWAY_SEARCH_ALIASES: Record<string, readonly string[]> = {
  KPE: [
    "KPE",
    "KALLANG PAYA LEBAR EXPRESSWAY",
    "KALLANG-PAYA LEBAR EXPRESSWAY",
    "KALLANG PAYA LEBAR TUNNEL",
  ],
  MCE: ["MCE", "MARINA COASTAL EXPRESSWAY", "MARINA COASTAL TUNNEL"],
  CTE: ["CTE", "CENTRAL EXPRESSWAY", "CENTRAL TUNNEL"],
  ECP: ["ECP", "EAST COAST EXPRESSWAY", "EAST COAST PARKWAY"],
  PIE: ["PIE", "PAN ISLAND EXPRESSWAY"],
  AYE: ["AYE", "AYER RAJAH EXPRESSWAY"],
  SLE: ["SLE", "SELETAR EXPRESSWAY"],
  TPE: ["TPE", "TAMPINES EXPRESSWAY"],
  BKE: ["BKE", "BUKIT TIMAH EXPRESSWAY"],
  KJE: ["KJE", "KRANJI EXPRESSWAY"],
};

/** Expand a query to uppercase search terms (expressway codes only). */
export function expandAreaSearchTerms(query: string): string[] {
  const trimmed = query.trim();
  if (!trimmed) return [];

  const code = trimmed.toUpperCase();
  const aliases = EXPRESSWAY_SEARCH_ALIASES[code];
  if (aliases) {
    const terms = new Set<string>([code, ...aliases.map((a) => a.toUpperCase())]);
    return [...terms];
  }

  return [trimmed.toUpperCase()];
}

export function messageMatchesSearchTerms(
  message: string,
  terms: string[],
): boolean {
  if (terms.length === 0) return false;
  const upper = message.toUpperCase();
  return terms.some((t) => upper.includes(t));
}