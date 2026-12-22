import { readFileSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { formatKmDelta, parseLatLng } from "./geo.js";

const dataDir = join(dirname(fileURLToPath(import.meta.url)), "..", "data", "expressways");

export interface ExpresswayDirection {
  label: string;
  terminus: string;
  exitOrder: string[];
  travelKm?: "increasing" | "decreasing";
}

export interface ExpresswayExit {
  destinations: string;
  km: number;
  notes?: string;
  /** Direction keys where this exit can be taken (see Wikipedia / LTA access). */
  usableIn?: string[];
  tie?: number;
}

export interface ExpresswayData {
  code: string;
  name: string;
  source: string;
  verifiedThrough: string;
  partialDataset?: boolean;
  gaps?: string[];
  directions: Record<string, ExpresswayDirection>;
  exits: Record<string, ExpresswayExit>;
}

const cache = new Map<string, ExpresswayData>();

export function loadExpressway(code: string): ExpresswayData | undefined {
  return loadFile(code);
}

function loadFile(code: string): ExpresswayData | undefined {
  const upper = code.toUpperCase();
  if (cache.has(upper)) return cache.get(upper);
  const path = join(dataDir, `${upper.toLowerCase()}.json`);
  try {
    const raw = readFileSync(path, "utf8");
    const data = JSON.parse(raw) as ExpresswayData;
    cache.set(upper, data);
    return data;
  } catch {
    return undefined;
  }
}

export function listExpresswayCodes(): string[] {
  return readdirSync(dataDir)
    .filter((f) => f.endsWith(".json") && f !== "index.json")
    .map((f) => f.replace(/\.json$/i, "").toUpperCase());
}

/** Maps compass / colloquial phrases to direction keys for a given expressway code. */
function formatGapNotes(gaps: string[]): string {
  if (!gaps.length) return "";
  return gaps
    .map((g) => {
      const trimmed = g.trim().replace(/\.+$/u, "");
      return `Note: ${trimmed}.`;
    })
    .join(" ");
}

const COMPASS_DIRECTION: Record<string, Record<string, string>> = {
  PIE: {
    westbound: "towards_tuas",
    wb: "towards_tuas",
    west: "towards_tuas",
    tuas: "towards_tuas",
    jurong: "towards_tuas",
    eastbound: "towards_changi",
    eb: "towards_changi",
    east: "towards_changi",
    changi: "towards_changi",
    airport: "towards_changi",
  },
  AYE: {
    westbound: "towards_tuas",
    wb: "towards_tuas",
    west: "towards_tuas",
    tuas: "towards_tuas",
    eastbound: "towards_mce",
    eb: "towards_mce",
    east: "towards_mce",
    mce: "towards_mce",
    city: "towards_mce",
  },
  ECP: {
    westbound: "towards_city",
    wb: "towards_city",
    west: "towards_city",
    city: "towards_city",
    marina: "towards_city",
    sheares: "towards_city",
    eastbound: "towards_changi",
    eb: "towards_changi",
    east: "towards_changi",
    changi: "towards_changi",
    airport: "towards_changi",
  },
  TPE: {
    westbound: "towards_sle",
    wb: "towards_sle",
    west: "towards_sle",
    sle: "towards_sle",
    seletar: "towards_sle",
    yishun: "towards_sle",
    eastbound: "towards_changi",
    eb: "towards_changi",
    east: "towards_changi",
    changi: "towards_changi",
    pie: "towards_changi",
    pasir: "towards_changi",
  },
  CTE: {
    northbound: "towards_sle",
    nb: "towards_sle",
    north: "towards_sle",
    sle: "towards_sle",
    yio: "towards_sle",
    southbound: "towards_aye",
    sb: "towards_aye",
    south: "towards_aye",
    aye: "towards_aye",
    city: "towards_aye",
    orchard: "towards_aye",
  },
  SLE: {
    northbound: "towards_bke",
    nb: "towards_bke",
    north: "towards_bke",
    westbound: "towards_bke",
    wb: "towards_bke",
    west: "towards_bke",
    bke: "towards_bke",
    woodlands: "towards_bke",
    southbound: "towards_cte",
    sb: "towards_cte",
    south: "towards_cte",
    cte: "towards_cte",
    city: "towards_cte",
  },
  KJE: {
    southwest: "towards_pie",
    westbound: "towards_pie",
    wb: "towards_pie",
    west: "towards_pie",
    southbound: "towards_pie",
    sb: "towards_pie",
    south: "towards_pie",
    pie: "towards_pie",
    jurong: "towards_pie",
    northeast: "towards_bke",
    northbound: "towards_bke",
    nb: "towards_bke",
    north: "towards_bke",
    eastbound: "towards_bke",
    eb: "towards_bke",
    bke: "towards_bke",
    woodlands: "towards_bke",
  },
  KPE: {
    northbound: "towards_tpe",
    nb: "towards_tpe",
    north: "towards_tpe",
    tpe: "towards_tpe",
    hougang: "towards_tpe",
    tampines: "towards_tpe",
    punggol: "towards_tpe",
    sengkang: "towards_tpe",
    southbound: "towards_mce",
    sb: "towards_mce",
    south: "towards_mce",
    mce: "towards_mce",
    city: "towards_mce",
    marina: "towards_mce",
  },
  MCE: {
    westbound: "towards_aye",
    wb: "towards_aye",
    west: "towards_aye",
    aye: "towards_aye",
    tuas: "towards_aye",
    shenton: "towards_aye",
    eastbound: "towards_kpe",
    eb: "towards_kpe",
    east: "towards_kpe",
    kpe: "towards_kpe",
    changi: "towards_kpe",
    ecp: "towards_kpe",
    fort: "towards_kpe",
  },
  BKE: {
    northbound: "towards_woodlands",
    nb: "towards_woodlands",
    north: "towards_woodlands",
    woodlands: "towards_woodlands",
    checkpoint: "towards_woodlands",
    southbound: "towards_pie",
    sb: "towards_pie",
    south: "towards_pie",
    pie: "towards_pie",
  },
};

function matchCompassKey(data: ExpresswayData, direction: string): string | undefined {
  const map = COMPASS_DIRECTION[data.code.toUpperCase()];
  if (!map) return undefined;

  const tokens = direction
    .toLowerCase()
    .split(/[\s,/]+/)
    .filter(Boolean);
  const whole = direction.trim().toLowerCase();

  for (const token of [...tokens, whole]) {
    const key = map[token];
    if (key && data.directions[key]) return key;
  }

  for (const [phrase, key] of Object.entries(map)) {
    if (whole.includes(phrase) && data.directions[key]) return key;
  }
  return undefined;
}

export function resolveDirectionKey(
  data: ExpresswayData,
  direction: string,
): string | undefined {
  const d = direction.trim().toLowerCase();
  if (data.directions[d]) return d;

  const compass = matchCompassKey(data, direction);
  if (compass) return compass;

  if (d.includes("pie/changi") || d.includes("pie / changi")) {
    if (data.directions.towards_changi) return "towards_changi";
  }

  const toExpressway = d.match(/\b(?:toward|towards|to)\s+(?:the\s+)?([a-z]{2,4})\b/);
  if (toExpressway) {
    const target = toExpressway[1];
    for (const [key, dir] of Object.entries(data.directions)) {
      if (dir.terminus?.toLowerCase() === target) return key;
    }
    const byKey = Object.keys(data.directions).find((k) =>
      k.replace(/^towards_/, "").replace(/_/g, " ").includes(target),
    );
    if (byKey) return byKey;
    if (target === "ecp" && data.code === "KPE" && data.directions.towards_mce) {
      return "towards_mce";
    }
  }

  const aliases: Record<string, string[]> = {
    towards_tpe: ["tpe", "hougang", "towards hougang"],
    towards_mce: ["marina", "sheares"],
    towards_aye: ["tuas checkpoint", "city", "towards city"],
    towards_ecp: ["towards ecp"],
    towards_sle: ["yio chu kang", "towards sle"],
    towards_pie: ["towards pie"],
    towards_bke: ["towards bke"],
    towards_kpe: ["towards kpe"],
    towards_city: ["towards marina"],
    towards_woodlands: ["jb"],
    towards_cte: ["towards cte", "changi", "pie/changi", "toward pie"],
    towards_changi: ["towards airport", "pie/changi", "pasir ris"],
  };
  for (const [key, words] of Object.entries(aliases)) {
    if (data.directions[key] && words.some((w) => d.includes(w))) return key;
  }
  for (const key of Object.keys(data.directions)) {
    if (d.includes(key.replace(/_/g, " ")) || key.includes(d.replace(/\s/g, "_"))) {
      return key;
    }
  }
  return undefined;
}

export interface NextExitLine {
  exit: string;
  destinations: string;
  distanceHint: string;
  notes?: string;
  /** Set when the leave exit is appended beyond the first five after the join. */
  isLeaveExit?: boolean;
}

export function getNextExits(
  expressway: string,
  direction: string,
  after?: string,
  limit = 5,
): {
  lines: NextExitLine[];
  speakable: string;
  meta: string;
} {
  const data = loadFile(expressway);
  if (!data) {
    const available = listExpresswayCodes().join(", ");
    return {
      lines: [],
      speakable: `No exit dataset for ${expressway.toUpperCase()}. Available: ${available || "none"}.`,
      meta: `Dataset missing for ${expressway.toUpperCase()}.`,
    };
  }

  if (after?.trim()) {
    const coords = parseLatLng(after);
    if (coords) {
      return {
        lines: [],
        speakable:
          "Exit lists use chainage only (no map pins). Use route_summary detail expresswayLegs after a join, or pass a signed exit id for after.",
        meta: `Cannot resolve nearest exit from coordinates ${after}.`,
      };
    }
  }

  const dirKey = resolveDirectionKey(data, direction);
  if (!dirKey) {
    const keys = Object.keys(data.directions).join(", ");
    return {
      lines: [],
      speakable: `Unknown direction on ${data.code}. Try: ${keys}.`,
      meta: `Invalid direction "${direction}" for ${data.code}.`,
    };
  }

  const dir = data.directions[dirKey];
  let order = [...dir.exitOrder];
  const afterNorm = after?.toUpperCase().replace(/\s/g, "");
  if (afterNorm) {
    const idx = order.findIndex((id) => id.toUpperCase() === afterNorm);
    if (idx === -1) {
      return {
        lines: [],
        speakable: `Exit ${after} not found on ${data.code} ${dir.label}.`,
        meta: `Exit "${after}" not in order list.`,
      };
    }
    order = order.slice(idx + 1);
  }

  const lines: NextExitLine[] = [];
  let prevKm: number | undefined;
  if (afterNorm) {
    const afterExit =
      data.exits[afterNorm] ??
      Object.entries(data.exits).find(([k]) => k.toUpperCase() === afterNorm)?.[1];
    if (afterExit) prevKm = afterExit.km;
  }

  for (const exitId of order.slice(0, limit)) {
    const ex = data.exits[exitId];
    if (!ex) continue;
    const distanceHint =
      prevKm !== undefined
        ? formatKmDelta(prevKm, ex.km)
        : `at km ${ex.km}`;
    lines.push({
      exit: exitId,
      destinations: ex.destinations,
      distanceHint,
      notes: ex.notes,
    });
    prevKm = ex.km;
  }

  if (lines.length === 0) {
    const gapSuffix =
      data.gaps && data.gaps.length > 0 ? ` ${formatGapNotes(data.gaps)}` : "";
    return {
      lines: [],
      speakable: `No further exits listed on ${data.code} ${dir.label} after ${after ?? "start"}.${gapSuffix}`,
      meta: data.partialDataset
        ? "Partial curated dataset only; confirm exits on road signs."
        : "",
    };
  }

  const speakParts = lines.map(
    (l) => `Exit ${l.exit} ${l.distanceHint}, ${l.destinations}`,
  );
  const partialPrefix = data.partialDataset
    ? `Warning: ${data.code} exit list is partial and not verified against LTA signage. `
    : "";
  const gapNote =
    data.gaps && data.gaps.length > 0
      ? ` ${formatGapNotes(data.gaps)}`
      : "";

  return {
    lines,
    speakable: `${partialPrefix}${data.code} ${dir.label}: ${speakParts.join("; ")}.${gapNote}`,
    meta: data.partialDataset
      ? "Partial curated dataset only; confirm exits on road signs."
      : `Source: ${data.source}. Verified through ${data.verifiedThrough}.`,
  };
}