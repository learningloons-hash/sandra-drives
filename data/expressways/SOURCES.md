# Expressway exit datasets — sources

All exit numbers and km markers are transcribed from published interchange tables, primarily **Wikipedia** (citing **OneMap / SLA** and **LTA**). **Roadside LTA signage is authoritative** if it differs.

| Code | Status | Primary source | Notes |
|------|--------|----------------|-------|
| KPE | Complete | Wikipedia + prior LTA table | One-way exits in `gaps`; KPE 9C↔TPE interchange rows (2026-12-12) |
| MCE | Complete | Wikipedia (OneMap) | Exit 2/3 signing pair |
| BKE | Complete | Wikipedia (OneMap) | |
| KJE | Complete | Wikipedia (OneMap) | |
| SLE | Complete | Wikipedia (OneMap, NLB Infopedia) | Directional exits 8A/8B, 1/1A |
| TPE | Complete | Wikipedia (OneMap, LTA viaduct 2023) | Exit 2A (2023); TPE↔KPE via exits 6/7A/10 (curated `expressway-interchanges.ts`, 2026-12-12) |
| CTE | Partial caveats | Wikipedia (OneMap, NLB) | Combined Exit 2; exit 16 northbound; SLE handover; OSM Overpass deferred in agent build env |
| ECP | Partial caveats | Wikipedia (OneMap) | Unsigned park service roads omitted |
| AYE | Partial caveats | Wikipedia (OneMap) | Unsigned Jurong Hill row omitted |
| PIE | Partial caveats | Wikipedia (OneMap) | Many direction-only exits; see `gaps` |

**Not in repo:** NSC (North–South Corridor) — needs dedicated LTA exit table before voice use.

Regenerate helper outputs: `node scripts/generate-expressway-data.mjs` (MCE, BKE, KJE, SLE only; others committed from verified transcription run).

Each exit records **`usableIn`** direction keys (Wikipedia access). Rebuild orders after editing: `node scripts/apply-usable-in.mjs` then `node scripts/sync-expressway-directions.mjs`. Tests in `tests/expressway-directions.test.ts` enforce consistency.