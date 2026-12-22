/**
 * One-time/source-driven usableIn and travelKm for expressway JSON.
 * node scripts/apply-usable-in.mjs && node scripts/sync-expressway-directions.mjs
 */
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const dataDir = join(dirname(fileURLToPath(import.meta.url)), "..", "data", "expressways");

/** @type {Record<string, { travelKm: Record<string, string>, restricted?: Record<string, string[]>, tie?: Record<string, number> }>} */
const CONFIG = {
  MCE: {
    travelKm: { towards_aye: "decreasing", towards_kpe: "increasing" },
    restricted: {
      "1": ["towards_aye"],
      "2": ["towards_kpe"],
      "3": ["towards_aye"],
      "5": ["towards_kpe"],
    },
  },
  BKE: {
    travelKm: { towards_woodlands: "increasing", towards_pie: "decreasing" },
    restricted: {
      "10A": ["towards_woodlands"],
      "10B": ["towards_woodlands"],
    },
  },
  KJE: {
    travelKm: { towards_pie: "increasing", towards_bke: "decreasing" },
    restricted: {
      "2": ["towards_bke"],
      "3": ["towards_pie"],
      "4": ["towards_bke"],
    },
  },
  KPE: {
    travelKm: { towards_tpe: "increasing", towards_mce: "decreasing" },
    restricted: {
      "1": ["towards_mce"],
      "2B": ["towards_tpe"],
      "2C": ["towards_mce"],
      "5": ["towards_tpe"],
      "6": ["towards_tpe"],
      "6S": ["towards_mce"],
      "9B": ["towards_tpe"],
    },
    tie: { "6": 1, "6S": 2 },
  },
  SLE: {
    travelKm: { towards_bke: "increasing", towards_cte: "decreasing" },
    restricted: {
      "1": ["towards_bke"],
      "1A": ["towards_cte"],
      "8A": ["towards_bke"],
      "8B": ["towards_cte"],
    },
    tie: { "1B": 1, "1C": 2 },
  },
  CTE: {
    travelKm: { towards_sle: "increasing", towards_aye: "decreasing" },
    restricted: {
      "1A": ["towards_aye"],
      "4": ["towards_aye"],
      "5": ["towards_aye"],
      "6": ["towards_aye"],
      "7A": ["towards_sle"],
      "7B": ["towards_sle"],
      "7C": ["towards_aye"],
      "7D": ["towards_aye"],
      "8A": ["towards_aye"],
      "12A": ["towards_sle"],
      "12B": ["towards_sle"],
      "14": ["towards_aye"],
      "15": ["towards_sle"],
      "16": ["towards_sle"],
    },
  },
  TPE: {
    travelKm: { towards_sle: "increasing", towards_changi: "decreasing" },
    restricted: {
      "1": ["towards_changi"],
      "1A": ["towards_changi"],
      "2A": ["towards_changi"],
      "3A": ["towards_sle"],
      "3B": ["towards_sle"],
      "3C": ["towards_changi"],
      "6": ["towards_sle"],
      "7": ["towards_changi"],
      "7A": ["towards_changi"],
      "13": ["towards_sle"],
      "14": ["towards_sle"],
    },
  },
  ECP: {
    travelKm: { towards_city: "increasing", towards_changi: "decreasing" },
    restricted: {
      "6": ["towards_changi"],
      "2B": ["towards_changi"],
      "8A": ["towards_changi"],
      "8B": ["towards_changi"],
      "13": ["towards_city"],
      "14": ["towards_city"],
      "14A": ["towards_city"],
      "14B": ["towards_city"],
    },
  },
  AYE: {
    travelKm: { towards_tuas: "increasing", towards_mce: "decreasing" },
    restricted: {
      "1A": ["towards_tuas"],
      "2A": ["towards_tuas"],
      "2B": ["towards_mce"],
      "2C": ["towards_mce"],
      "3": ["towards_mce"],
      "6": ["towards_mce"],
      "10A": ["towards_tuas"],
      "10B": ["towards_mce"],
      "14": ["towards_tuas"],
      "15A": ["towards_tuas"],
      "15B": ["towards_mce"],
      "17": ["towards_tuas"],
      "24": ["towards_tuas"],
      "26A": ["towards_mce"],
    },
    tie: { "7A": 1, "7B": 2, "15A": 1, "15B": 2 },
  },
  PIE: {
    travelKm: { towards_tuas: "increasing", towards_changi: "decreasing" },
    restricted: {
      "3A": ["towards_tuas"],
      "3B": ["towards_changi"],
      "4A": ["towards_changi"],
      "8A": ["towards_changi"],
      "12": ["towards_tuas"],
      "13": ["towards_changi"],
      "15": ["towards_changi"],
      "15A": ["towards_tuas"],
      "15B": ["towards_tuas"],
      "16": ["towards_tuas"],
      "16A": ["towards_changi"],
      "17": ["towards_tuas"],
      "17B": ["towards_tuas"],
      "17C": ["towards_tuas"],
      "17D": ["towards_changi"],
      "18": ["towards_changi"],
      "20A": ["towards_tuas"],
      "20B": ["towards_changi"],
      "26A": ["towards_tuas"],
      "26B": ["towards_changi"],
      "27": ["towards_tuas"],
      "28": ["towards_changi"],
    },
  },
};

for (const [code, cfg] of Object.entries(CONFIG)) {
  const path = join(dataDir, `${code.toLowerCase()}.json`);
  const doc = JSON.parse(readFileSync(path, "utf8"));
  const allDirs = Object.keys(doc.directions);

  for (const [dirKey, travelKm] of Object.entries(cfg.travelKm)) {
    doc.directions[dirKey].travelKm = travelKm;
  }

  for (const [id, ex] of Object.entries(doc.exits)) {
    ex.usableIn = cfg.restricted?.[id] ?? [...allDirs];
    if (cfg.tie?.[id] !== undefined) ex.tie = cfg.tie[id];
  }

  writeFileSync(path, `${JSON.stringify(doc, null, 2)}\n`);
  console.log(`Applied usableIn ${code}`);
}