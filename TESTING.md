# sandra-drives — test checklist

We tested sandra-drives on Singapore roads and continue to test it on Singapore roads.

`npm test` uses **mocked** upstream APIs only. **Claude Code (independent tester)** should add/own expanded unit and integration tests; items below name what to verify beyond the existing fixture suite.

## Automated (this repo today)

- [ ] `npm run build` — no errors
- [ ] `npm test` — all tests pass

## Independent tester — recommended coverage

### Auth (fail closed)

- [ ] `HOST=0.0.0.0` without `MCP_AUTH_TOKEN` — process **refuses to start**
- [ ] `HOST=127.0.0.1` without `MCP_AUTH_TOKEN` — starts; `/mcp` works without Bearer
- [ ] `MCP_AUTH_TOKEN` set — `/mcp` returns **401** without Bearer, **403** with wrong token, **200** with correct token
- [ ] Behaviour does **not** depend on `NODE_ENV`

### `eta` cache

- [ ] Repeated identical `from`/`to` within TTL hits cache (mock `fetch` called once)
- [ ] Normalised keys (`lat,lng` spacing / case) share one cache entry
- [ ] TTL defaults ~3 minutes (`CACHE_TTL_ETA`, default 180)
- [ ] `route_summary` with same `from`/`to` within TTL does **not** call Google again (shares cache with `eta`)

### `route_summary` (independent tester — suggested new tests)

- [ ] Default mock fixture: PIE **toward Tuas**, exit **17D** → `matchedExitDataset` **false** in `detail.events` (17D is changi-direction only); spoken mentions exit without dataset destinations
- [ ] Synthetic mock: PIE toward **Changi** then exit **17D** → `matchedExitDataset` **true** with destinations from `data/expressways/pie.json`
- [ ] Spoken text must **not** quote Google steps (no “turn left”, “head northwest”, “keep right”, or full instruction strings)
- [ ] Response includes disclaimer “not turn-by-turn” and JSON `detail.events` array
- [ ] Empty/missing `routes.legs.steps` yields speakable “no step detail” without throwing
- [ ] `eta` output unchanged when steps present in API response (duration/distance only in tool text)
- [ ] Field mask uses `routes.legs.steps.navigationInstruction` (no second computeRoutes call)
- [ ] Partial geocode caveat forwarded like `eta`
- [ ] “Pass exit 5 on your left” does **not** create an exit_expressway event
- [ ] KPE toward TPE, pass exit 5, then take exit **9A** → one exit event on **KPE**; spoken leaves at 9A (active EW kept through pass-by)
- [ ] Spoken text never includes **“your left”** or other direction-only “street” fragments
- [ ] Direction phrases capitalised (**toward Tuas**, **toward TPE**, not lowercase `tuas` / `tpe`)
- [ ] Matched exit speakable includes “per our exit list; confirm on signs”
- [ ] Spoken output is a few broad sentences; full steps only in `detail.steps` JSON
- [ ] Instructions with newline **`Toll road`** note → speakable street names never include “Toll road”
- [ ] With known travel direction, spoken exit destinations name only the matching slice (**Changi Airport** on PIE exit 1 eastbound), not both westbound/eastbound text
- [ ] `route_summary` tool text starts with the overview disclaimer (no `From … to …:` prefix)
- [ ] Matched exits omit repeated “per our exit list; confirm on signs” (disclaimer covers signs once)
- [ ] **CTE→SLE continuation**: after **Continue onto Seletar Expy**, exits use **SLE** numbering (never **CTE exit 1** at the SLE terminus)
- [ ] Arterial **exit toward …/CTE** does **not** emit `join_expressway` CTE
- [ ] Unmatched exits: spoken text hedged (no invented exit numbers); `detail.events[].matchedExitDataset` honest
- [ ] `detail.expresswayLegs[]` lists **next 3–5 exits** per join with `afterExit` when known
- [ ] `detail.incidentsOnRoute` populated on live `route_summary` (uses cached route steps; no extra Google call)

### `incidents_near`

- [ ] `1.303,103.875` geo search returns incidents with **valid** LTA coordinates only (ignores 0,0-style pins)
- [ ] `route_from` + `route_to` filters to corridor (cached `computeDrivingRoute`; no extra Google call)
- [ ] Empty or whitespace `area_or_route` without route pair → `isError`, does not return full incident list
- [ ] Coordinate search geo-filters **TrafficIncidents**
- [ ] When `RoadWorks` records have lat/lng, geo-filter within `radius_km`
- [ ] When feed has **no** road-work coordinates (current LTA schema), output **states** geo-filter is unavailable (not silent empty)
- [ ] Expressway code `KPE` matches LTA text (`KALLANG PAYA LEBAR EXPRESSWAY`, `KALLANG PAYA LEBAR TUNNEL`, etc.)
- [ ] **No duplicate** road works / incidents with same message or same road+dates in one response
- [ ] `PIE` does **not** include `BKE (towards PIE)`-style incidents (on-road segment only)
- [ ] `Tuas` uses **map radius** for known places; does **not** match `AYE (towards Tuas)` text alone
- [ ] Road-works geo note appears **only** when zero road works matched; wording is short
- [ ] Long-running road projects rank below recent / soon-ending works for expressway queries
- [ ] `eta` echoes `from`/`to` with collapsed internal whitespace
- [ ] Road works: **past `EndDate`** and **future `StartDate`** excluded; at most **3** spoken results
- [ ] RoadWorks pagination: full live feed (~19×500) ingested (no silent truncation at 20 pages)

### `next_exits` (chainage & data)

- [ ] **KPE southbound** (`towards_mce` after exit `10`): distance to `9A` is ~2 km, not “just ahead”
- [ ] Southbound list omits **5** and **9B** with documented one-way rationale in `data/expressways/kpe.json`

### `eta` geocoding

- [ ] Nonsense address → `partialMatch` or non-OK `geocoderStatus` adds spoken caveat (not silent confident route)
- [ ] Trimmed `from`/`to` in tool output (no leading/trailing whitespace echoed)

### `carpark_availability`

- [ ] Carparks with **AvailableLots > 0** listed first; zero-lot only when all nearby are full
- [ ] `sengkang`, `punggol`, `tampines`, etc. resolve via `data/places.json`

### Tool errors

- [ ] Missing `GOOGLE_ROUTES_API_KEY` → speakable `isError` on `eta`
- [ ] Missing `LTA_DATAMALL_ACCOUNT_KEY` → speakable `isError` on LTA tools
- [ ] Upstream 5xx mocked → short speakable `isError`, no stack trace in tool text

### Expressway exit datasets

- [ ] Every code in `data/expressways/index.json` returns exits for at least one direction (not “dataset missing”)
- [ ] `PIE` westbound starts 1 → 2; `CTE` northbound includes 11; **MCE** has no `partialDataset` warning; **PIE/CTE/ECP/AYE** speak partial warning when `partialDataset` is set
- [ ] Compass aliases: `westbound`/`eastbound`/`northbound`/`southbound` (and NB/SB/EB/WB) resolve on PIE, AYE, ECP, TPE, CTE, SLE, KJE, MCE, KPE, BKE
- [ ] Each exit has `usableIn` direction keys; `exitOrder` matches `computeDirectionExitOrder` (see `tests/expressway-directions.test.ts`)
- [ ] One-way exits appear **only** in directions where Wikipedia marks that exit/entrance (e.g. PIE 18 eastbound-only; CTE 1A southbound-only; TPE eastbound omits 13/14; MCE eastbound first listed exit 2 — exit 1 is entrance-only)
- [ ] Directional-only exits documented in per-file `gaps` (spoken output includes **all** gap strings, not only the first); no invented IDs (e.g. no fake exit numbers)
- [ ] KJE exit 1 destinations use commas, not semicolons (voice-friendly)
- [ ] `SOURCES.md` matches committed JSON files

### `incidents_near` (road-work note)

- [ ] Geo note **suppressed** when `Roadwork` incidents already listed
- [ ] Road works **deduped before** top-3 cap (no duplicate tunnel lines in output)

### `next_exits` (general)

- [ ] No trailing “Datasets loaded” line
- [ ] **KPE** after `2A` northbound includes exit `5`

### Process / deploy docs

- [ ] `SIGTERM` closes HTTP server and exits (no hung container)
- [ ] README: Railway must use **Dockerfile** and **set `MCP_AUTH_TOKEN`**

## Manual / live (your own API keys)

- [ ] Live `eta` — reasonable driving time; Google console shows **Compute Routes** only
- [ ] Live LTA — incidents and carparks return current data
- [ ] Voice: combined short answer (exits + ETA + incidents + carpark)

## Security

- [ ] No secrets in git

## Out of scope

- Turn-by-turn navigation, live GPS exit distance, automated Railway deploy
