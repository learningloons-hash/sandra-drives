# sandra-drives

**sandra-drives** is a self-hostable [Model Context Protocol (MCP)](https://modelcontextprotocol.io/) server that gives an AI assistant concise, speakable Singapore driving context, for example during a voice call. It complements Waze or Google Maps; it does **not** replace turn-by-turn navigation.

It started after a wrong turn on the KPE during marathon road closures on 4 December 2026.

## What it does

Example combined answer style: *"Exit 5 in 1.3 km, 14 min to Indoor Stadium, Stadium Blvd closed, carpark F has 40 lots."*

## Tools

| MCP tool | Purpose | Data source |
|----------|---------|-------------|
| `next_exits` | Upcoming expressway exits in the direction of travel, with km-marker based distance hints | Curated JSON in `data/expressways/` (10 expressway codes; see `data/expressways/SOURCES.md`). **Roadside LTA signage is authoritative.** |
| `eta` | Live drive time and distance, traffic-aware; compares alternatives when Google returns them | Google Routes API `computeRoutes` (`TRAFFIC_AWARE`) |
| `route_summary` | Short spoken route overview (expressways used, joins and exits, alternatives), not turn-by-turn. Optional `via` (place name or `lat,lng`) adds a driving waypoint. | Same `computeRoutes` response as `eta` (steps matched against the exit datasets), plus cached LTA incidents/road works on the route |
| `incidents_near` | Accidents, road blocks and road works near an area, expressway, coordinates, or along a route. With `route_from` + `route_to`, optional `route_diff` + `route_watch_key` return **only new** route-matched items since the last check (baseline = 0 new). | LTA DataMall `TrafficIncidents` + `RoadWorks` (cached) |
| `carpark_availability` | Nearest carparks and available lot counts | LTA DataMall `CarParkAvailabilityv2` (cached) |

Place names and **6-digit postal codes** for `carpark_availability` and `incidents_near` use the built-in landmark list (`data/places.json`) first, then [OneMap](https://www.onemap.gov.sg/apidocs/search/) elastic search when configured, else **free OpenStreetMap Nominatim** as a **best-effort** fallback (Singapore-only, cached; no Google geocoding). Nominatim is rate-limited and may block or throttle datacenter/cloud IPs, so **OneMap credentials are recommended** for reliable place and postal lookup in production. Coordinates (`lat,lng`) always work. MRT/LRT queries prefer railway station results (e.g. `Buangkok MRT` → the station, not a nearby shop).

## Data sources and accounts you need

- **LTA DataMall**: free account key from <https://datamall.lta.gov.sg/>. Used for incidents, road works and carpark availability.
- **Google Routes API**: a Google Cloud API key with the **Routes API** enabled. Used for `eta` and `route_summary`. Only `computeRoutes` is called (not Route Matrix). Google bills Routes usage under its own pricing, so set a quota or budget alert in Google Cloud.
- **OneMap** (optional but recommended): `ONEMAP_EMAIL` + `ONEMAP_PASSWORD` auto-refresh a token every ~3 days, or set `ONEMAP_TOKEN` alone. Without OneMap, Nominatim is tried as a **best-effort** zero-config fallback; it can fail or rate-limit from cloud hosts, so do not rely on it alone for production geocoding.
- Results are cached in memory for short periods (see the `CACHE_TTL_*` variables) to limit upstream calls.

## Configuration

Copy `.env.example` to `.env` (never commit `.env`). The server reads environment variables directly; it does not load `.env` by itself, so export them or let your host inject them.

| Variable | Required | Description |
|----------|----------|-------------|
| `MCP_AUTH_TOKEN` | **Required** unless `HOST` is `127.0.0.1` / `localhost` | Bearer token clients must send to `/mcp`. The server **refuses to start** on `0.0.0.0` without it. Generate one with `openssl rand -hex 32`. |
| `LTA_DATAMALL_ACCOUNT_KEY` | For live LTA tools | From LTA DataMall |
| `GOOGLE_ROUTES_API_KEY` | For `eta` and `route_summary` | Google Cloud key with Routes API enabled |
| `ONEMAP_TOKEN` | Optional | Static OneMap API token for search/revgeocode |
| `ONEMAP_EMAIL` / `ONEMAP_PASSWORD` | Optional | Auto-refresh OneMap token (~3-day expiry) |
| `HOST` / `PORT` | Optional | Default `0.0.0.0:8787`. Railway sets `PORT` automatically. |
| `CACHE_TTL_INCIDENTS`, `CACHE_TTL_ROADWORKS`, `CACHE_TTL_CARPARKS`, `CACHE_TTL_ETA` | Optional | Cache lifetimes in seconds (defaults 90, 300, 60, 180) |
| `LTA_DATAMALL_BASE_URL` | Optional | Override the LTA endpoint (mainly for testing) |

## Run locally

Requires Node.js 20 or newer.

```bash
npm install
npm run build
export HOST=127.0.0.1                # omit MCP_AUTH_TOKEN only on a localhost bind
export LTA_DATAMALL_ACCOUNT_KEY=your-lta-account-key
export GOOGLE_ROUTES_API_KEY=your-google-api-key
npm start
```

Development with reload (localhost only, no token):

```bash
HOST=127.0.0.1 npm run dev
```

- Health check: `GET /health` returns `{"ok":true,"service":"sandra-drives"}`
- MCP endpoint: `POST /mcp` (Streamable HTTP). Send `Authorization: Bearer <MCP_AUTH_TOKEN>` when a token is configured.

## Run with Docker

```bash
docker build -t sandra-drives .
docker run --rm -p 8787:8787 \
  -e MCP_AUTH_TOKEN=your-long-random-token \
  -e LTA_DATAMALL_ACCOUNT_KEY=your-lta-account-key \
  -e GOOGLE_ROUTES_API_KEY=your-google-api-key \
  sandra-drives
```

The container handles `SIGTERM` for graceful shutdown.

## Deploy on Railway

1. Create a new Railway project and add a service from your fork of this repository (GitHub) or with `railway up` from a local checkout.
2. Railway detects the included `Dockerfile` and builds it. No custom build or start command is needed.
3. In **Variables**, add:
   - `MCP_AUTH_TOKEN` = a long random secret (**required**; the container binds `0.0.0.0` and will not start without it)
   - `LTA_DATAMALL_ACCOUNT_KEY` = your LTA DataMall key
   - `GOOGLE_ROUTES_API_KEY` = your Google Routes key
   - **`ONEMAP_EMAIL` + `ONEMAP_PASSWORD`** (auto-refresh token) or **`ONEMAP_TOKEN`** — strongly recommended for reliable place and 6-digit postcode lookup; without OneMap the server falls back to OpenStreetMap Nominatim, which is **best-effort only** and often throttles cloud/datacenter IPs
   Do **not** set `PORT`; Railway provides it.
4. Under **Settings → Networking**, generate a public domain.
5. Check `https://<your-domain>/health`, then connect a client to `https://<your-domain>/mcp`.

Any other container host (Fly.io, Render, a VPS) works the same way: build the Dockerfile and set the same variables.

## Connect to Grok Bot as a custom MCP connector

1. Deploy the server somewhere reachable over HTTPS (for example Railway) with `MCP_AUTH_TOKEN` set.
2. In Grok Bot, add a **custom MCP connector** (remote / HTTP server) with:
   - **URL**: `https://<your-domain>/mcp`
   - **Header**: `Authorization: Bearer <your MCP_AUTH_TOKEN>`
3. Once connected, the five tools above appear for your bots. Ask in plain language, for example "How long to Changi Airport?" or "Any accidents on the KPE?", and the bot calls the tools.

See [Security](#security) before sharing the connector URL.

### Other MCP clients (for example Cursor)

```json
{
  "mcpServers": {
    "sandra-drives": {
      "url": "https://your-host/mcp",
      "headers": {
        "Authorization": "Bearer YOUR_MCP_AUTH_TOKEN"
      }
    }
  }
}
```

## Security

- **Keep `MCP_AUTH_TOKEN` private.** Anyone with your MCP URL and token can call your server and spend your **Google Routes**, **LTA DataMall**, and **OneMap** quotas on your keys.
- Store secrets only in environment variables (or your host’s secret store). Do not commit them to git or paste them into client configs that others can read.
- Early development commits on a since-deleted branch once included example postal codes in tests; those values have been removed from the tree. Purging that history from GitHub has been requested.

## Supply chain

Direct dependencies are pinned to exact versions (`save-exact=true` in `.npmrc`). After `npm install` at the current tree, `npm audit` reports **1 low-severity** advisory in the transitive **`hono`** dependency (AWS Lambda adapter path-confusion; [GHSA-fchq-xxfc-3c5m](https://github.com/advisories/GHSA-fchq-xxfc-3c5m)); fixing it requires a dependency bump outside this documentation pass.

## Tests

```bash
npm test
```

Tests use mocked upstream JSON in `tests/fixtures/` and need no API keys. See [TESTING.md](./TESTING.md) for manual checks that need real keys.

We tested sandra-drives on Singapore roads and continue to test it on Singapore roads.

## Exit data

See `data/expressways/SOURCES.md` and the per-file `gaps`. Distances are **km-marker deltas**, not live GPS. The exit tables are transcribed mainly from Wikipedia interchange tables (which cite OneMap / SLA and LTA).

## Safety

sandra-drives is a driving aid for spoken context. Do not read or interact with a phone while driving beyond what the law allows; let a passenger or a hands-free voice assistant use it, and always follow road signs and traffic rules.

## License

[MIT](./LICENSE)
