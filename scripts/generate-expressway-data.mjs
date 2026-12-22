/**
 * One-off generator: Wikipedia interchange tables → data/expressways/*.json
 * Sources recorded per file. Run: node scripts/generate-expressway-data.mjs
 */
import { writeFileSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const outDir = join(dirname(fileURLToPath(import.meta.url)), "..", "data", "expressways");
mkdirSync(outDir, { recursive: true });

/** @typedef {{ id: string, dest: string, km: number, notes?: string }} ExitRow */

/**
 * @param {object} cfg
 */
function writeExpressway(cfg) {
  const exits = {};
  for (const row of cfg.rows) {
    exits[row.id] = {
      destinations: row.dest,
      km: row.km,
      ...(row.notes ? { notes: row.notes } : {}),
    };
  }
  const doc = {
    code: cfg.code,
    name: cfg.name,
    source: cfg.source,
    verifiedThrough: "2026-12-10",
    crossCheck: cfg.crossCheck,
    ...(cfg.partialDataset ? { partialDataset: true, gaps: cfg.gaps } : {}),
    directions: cfg.directions,
    exits,
  };
  writeFileSync(
    join(outDir, `${cfg.code.toLowerCase()}.json`),
    `${JSON.stringify(doc, null, 2)}\n`,
  );
}

// —— MCE (complete per Wikipedia) ——
writeExpressway({
  code: "MCE",
  name: "Marina Coastal Expressway",
  source:
    "Wikipedia «List of interchanges and exits» (refs: OneMap SLA, LTA); LTA signage authoritative",
  crossCheck:
    "MCE alignment map (LTA One.Motoring); re-run apply-usable-in.mjs after generate",
  rows: [
    { id: "1", km: 0.5, dest: "Straits Boulevard, Shenton Way, Maxwell Road", notes: "Westbound exit and eastbound entrance only" },
    { id: "2", km: 1.0, dest: "Central Boulevard, Marina Coastal Drive, Marina Gardens Drive, Rochor Road", notes: "Signed as Exit 2 eastbound and Exit 3 westbound" },
    { id: "3", km: 2.5, dest: "Marina Coastal Drive, Central Boulevard", notes: "Westbound signing (see also Exit 2 eastbound)" },
    { id: "5", km: 4.4, dest: "Fort Road, ECP (towards Changi)", notes: "Eastern end; continues as KPE tunnel" },
  ],
  directions: {
    towards_aye: {
      label: "towards AYE / Tuas (westbound)",
      terminus: "AYE",
      exitOrder: ["3", "1"],
    },
    towards_kpe: {
      label: "towards KPE / ECP (eastbound)",
      terminus: "KPE",
      exitOrder: ["2", "5"],
    },
  },
});

// —— BKE ——
writeExpressway({
  code: "BKE",
  name: "Bukit Timah Expressway",
  source: "Wikipedia interchange table (OneMap SLA km markers)",
  crossCheck: "NLB Infopedia BKE",
  rows: [
    { id: "1", km: 0.6, dest: "PIE (towards Changi)" },
    { id: "2", km: 2.2, dest: "Dairy Farm Road, Upper Bukit Timah Road" },
    { id: "3", km: 3.5, dest: "Bukit Panjang, Choa Chu Kang Road" },
    { id: "5", km: 5.0, dest: "KJE (towards PIE)" },
    { id: "7", km: 7.3, dest: "Mandai Road" },
    { id: "8", km: 8.5, dest: "SLE (towards CTE), Turf Club Avenue" },
    { id: "9", km: 9.4, dest: "SLE (towards CTE), Turf Club Avenue" },
    { id: "10A", km: 9.7, dest: "Woodlands Avenue 3", notes: "Northbound exit and southbound entrance only" },
    { id: "10B", km: 10.6, dest: "Woodlands Road, Woodlands Centre Road", notes: "Northbound exit and southbound entrance only" },
  ],
  directions: {
    towards_woodlands: {
      label: "towards Woodlands Checkpoint (northbound)",
      terminus: "Woodlands Checkpoint",
      exitOrder: ["1", "2", "3", "5", "7", "8", "9", "10A", "10B"],
    },
    towards_pie: {
      label: "towards PIE (southbound)",
      terminus: "PIE",
      exitOrder: ["10B", "10A", "9", "8", "7", "5", "3", "2", "1"],
    },
  },
});

// —— KJE ——
writeExpressway({
  code: "KJE",
  name: "Kranji Expressway",
  source: "Wikipedia interchange table (OneMap SLA)",
  crossCheck: "NAS opening ceremony record (1995)",
  rows: [
    { id: "1A", km: 0.5, dest: "Senja Road, Woodlands Road / Bukit Panjang Ring Road" },
    { id: "1", km: 1.9, dest: "Woodlands Road, Upper Bukit Timah Road, BKE (towards SLE), Mandai Road (northbound)" },
    { id: "2", km: 2.4, dest: "Woodlands Road, Upper Bukit Timah Road", notes: "Northbound entrance and exit only" },
    { id: "3", km: 2.9, dest: "Choa Chu Kang Drive, Choa Chu Kang Way", notes: "Westbound exit and northbound entrance only" },
    { id: "4", km: 4.2, dest: "Choa Chu Kang Drive, Choa Chu Kang Way", notes: "Northbound exit and westbound entrance only" },
    { id: "5", km: 4.7, dest: "Brickland Road, Sungei Tengah Road, Old Choa Chu Kang Road" },
    { id: "7", km: 7.9, dest: "PIE (towards Changi), Corporation Road" },
  ],
  directions: {
    towards_pie: {
      label: "towards PIE / Jurong (southwest)",
      terminus: "PIE",
      exitOrder: ["1A", "1", "3", "5", "7"],
    },
    towards_bke: {
      label: "towards BKE (northeast)",
      terminus: "BKE",
      exitOrder: ["7", "5", "4", "2", "1A"],
    },
  },
});

// —— SLE ——
writeExpressway({
  code: "SLE",
  name: "Seletar Expressway",
  source: "Wikipedia interchange table (OneMap SLA, Google Maps km per Wikipedia)",
  crossCheck: "NLB Infopedia SLE",
  rows: [
    { id: "1", km: 0.4, dest: "TPE (towards PIE)", notes: "Northbound exit and southbound entrance only" },
    { id: "1A", km: 1.0, dest: "Yio Chu Kang Road", notes: "Southbound exit and northbound entrance only" },
    { id: "1B", km: 1.3, dest: "TPE (towards PIE)" },
    { id: "1C", km: 1.3, dest: "Seletar West Link, Seletar Aerospace Drive" },
    { id: "3", km: 3.3, dest: "Lentor Avenue", notes: "Directional access per Wikipedia" },
    { id: "5", km: 5.1, dest: "Upper Thomson Road" },
    { id: "8B", km: 7.9, dest: "Mandai Avenue (eastbound)", notes: "Southbound exit and entrance only" },
    { id: "8A", km: 8.4, dest: "Mandai Road", notes: "Northbound exit and entrance only" },
    { id: "9", km: 9.3, dest: "Woodlands Avenue 12" },
    { id: "10", km: 10.4, dest: "Woodlands Avenue 2" },
    { id: "11", km: 11.9, dest: "BKE (towards PIE), Turf Club Avenue" },
  ],
  directions: {
    towards_bke: {
      label: "towards CTE / city (southbound, km decreasing)",
      terminus: "CTE",
      exitOrder: ["11", "10", "9", "8B", "5", "3", "1C", "1B", "1A"],
    },
    towards_cte: {
      label: "towards BKE / Woodlands (northbound, km increasing)",
      terminus: "BKE",
      exitOrder: ["1", "1B", "1C", "3", "5", "8A", "9", "10", "11"],
    },
  },
});

console.log("Generated MCE, BKE, KJE, SLE");