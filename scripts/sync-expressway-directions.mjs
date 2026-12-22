/**
 * Applies usableIn + travelKm and rebuilds exitOrder from chainage rules.
 * Run after editing usableIn: node scripts/sync-expressway-directions.mjs
 */
import { readFileSync, writeFileSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const dataDir = join(dirname(fileURLToPath(import.meta.url)), "..", "data", "expressways");

function computeOrder(exits, dirKey, travelKm) {
  const increasing = travelKm === "increasing";
  const list = Object.entries(exits)
    .filter(([, ex]) => ex.usableIn?.includes(dirKey))
    .map(([id, ex]) => ({ id, km: ex.km, tie: ex.tie ?? 0 }));
  list.sort((a, b) => {
    if (a.km !== b.km) return increasing ? a.km - b.km : b.km - a.km;
    if (a.tie !== b.tie) return increasing ? a.tie - b.tie : b.tie - a.tie;
    return a.id.localeCompare(b.id, undefined, { numeric: true });
  });
  return list.map((x) => x.id);
}

for (const file of readdirSync(dataDir).filter((f) => f.endsWith(".json") && f !== "index.json")) {
  const path = join(dataDir, file);
  const doc = JSON.parse(readFileSync(path, "utf8"));
  if (!doc.directions || !doc.exits) continue;

  for (const [dirKey, dir] of Object.entries(doc.directions)) {
    if (!dir.travelKm) {
      console.warn(`${file} ${dirKey}: travelKm not set — skip order rebuild`);
      continue;
    }
    dir.exitOrder = computeOrder(doc.exits, dirKey, dir.travelKm);
  }

  writeFileSync(path, `${JSON.stringify(doc, null, 2)}\n`);
  console.log(`Synced ${file}`);
}