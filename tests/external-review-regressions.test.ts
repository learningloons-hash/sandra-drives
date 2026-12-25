import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { createMcpExpressApp } from "@modelcontextprotocol/sdk/server/express.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import type { RouteLegStep } from "../src/clients/google-routes.js";
import {
  clearLtaCaches,
  filterRoadWorksNear,
} from "../src/clients/lta-datamall.js";
import type { RoadWork } from "../src/clients/lta-datamall.js";
import {
  clearOneMapPlaceCache,
  pickNominatimHit,
  resolveViaOneMap,
  setNominatimThrottleForTests,
} from "../src/geocode.js";
import { haversineMeters } from "../src/geo.js";
import { createMcpServer } from "../src/mcp-server.js";
import { buildRouteSummaryFromSteps } from "../src/route-summary.js";

const config = {
  googleRoutesApiKey: "k",
  ltaAccountKey: "k",
  mcpAuthToken: "",
  host: "127.0.0.1",
  port: 0,
  ltaBaseUrl: "https://datamall2.mytransport.sg/ltaodataservice",
  cacheTtl: { incidents: 90, roadworks: 300, carparks: 60, eta: 180 },
};

const LORNIE_ROAD = { lat: 1.3442, lng: 103.8251 };

function step(instruction: string): RouteLegStep {
  return {
    distanceMeters: 800,
    navigationInstruction: { instructions: instruction },
  };
}

async function callIncidentsNear(
  area: string,
  fetchImpl: typeof fetch,
): Promise<string> {
  const app = createMcpExpressApp({ host: "127.0.0.1" });
  app.post("/mcp", async (req, res) => {
    const server = createMcpServer(config, fetchImpl);
    const transport = new StreamableHTTPServerTransport({
      sessionIdGenerator: undefined,
    });
    await server.connect(transport);
    await transport.handleRequest(req, res, req.body);
  });
  const httpServer = createServer(app);
  await new Promise<void>((r) => httpServer.listen(0, "127.0.0.1", () => r()));
  const port = (httpServer.address() as AddressInfo).port;
  const transport = new StreamableHTTPClientTransport(
    new URL(`http://127.0.0.1:${port}/mcp`),
  );
  const client = new Client({ name: "test", version: "0.0.1" });
  await client.connect(transport);
  const result = await client.callTool({
    name: "incidents_near",
    arguments: { area_or_route: area, radius_km: 2 },
  });
  await client.close();
  httpServer.close();
  return result.content?.[0]?.type === "text" ? result.content[0].text : "";
}

describe("external review regressions", () => {
  beforeEach(() => {
    clearLtaCaches();
    clearOneMapPlaceCache();
    vi.unstubAllGlobals();
    delete process.env.ONEMAP_TOKEN;
  });

  it("incidents_near keeps far Lornie Road text hit when 8 incidents fill the 2 km bubble", async () => {
    const farLat = 1.372;
    const farLng = 103.862;
    expect(
      haversineMeters(LORNIE_ROAD.lat, LORNIE_ROAD.lng, farLat, farLng),
    ).toBeGreaterThan(2000);

    const nearby = Array.from({ length: 8 }, (_, i) => ({
      Type: "Accident",
      Latitude: 1.345 + i * 0.0003,
      Longitude: 103.826 + i * 0.0002,
      Message: `(1/1)08:0${i} Accident on Orchard Road (towards PI) near junction ${i}.`,
    }));
    const farLornie = {
      Type: "Accident",
      Latitude: farLat,
      Longitude: farLng,
      Message:
        "(1/1)09:30 Accident on Lornie Road (towards PIE) before Thomson Road.",
    };

    const fetchImpl: typeof fetch = async (input) => {
      const url =
        typeof input === "string"
          ? input
          : input instanceof URL
            ? input.toString()
            : input.url;
      if (url.includes("TrafficIncidents")) {
        return new Response(
          JSON.stringify({ value: [...nearby, farLornie] }),
          { status: 200 },
        );
      }
      if (url.includes("RoadWorks")) {
        return new Response(JSON.stringify({ value: [] }), { status: 200 });
      }
      return new Response("not found", { status: 404 });
    };

    const text = await callIncidentsNear("Lornie Road", fetchImpl);
    expect(text).toMatch(/Accident on Lornie Road/i);
  });

  it("filterRoadWorksNear unions geo and far road-name matches when coordinates exist", () => {
    const anchor = LORNIE_ROAD;
    const farLat = 1.372;
    const farLng = 103.862;
    const works: RoadWork[] = [
      {
        EventID: "near",
        RoadName: "ADAM ROAD",
        Latitude: 1.345,
        Longitude: 103.826,
        StartDate: "2026-01-01",
        EndDate: "2099-12-31",
        SvcDept: "LTA",
        Other: "",
      },
      {
        EventID: "far-lornie",
        RoadName: "LORNIE ROAD",
        Latitude: farLat,
        Longitude: farLng,
        StartDate: "2026-01-01",
        EndDate: "2099-12-31",
        SvcDept: "LTA",
        Other: "",
      },
    ];
    expect(
      haversineMeters(anchor.lat, anchor.lng, farLat, farLng),
    ).toBeGreaterThan(2000);

    const result = filterRoadWorksNear(
      works,
      "Lornie Road",
      anchor,
      2000,
      5,
      "free_text",
    );
    expect(result.geoAvailableInFeed).toBe(true);
    expect(result.matches.some((w) => /lornie/i.test(w.RoadName))).toBe(true);
  });

  it("incidents_near does not pin unknown places to CBD via coarse Nominatim", async () => {
    const fetchImpl = vi.fn(async (input: RequestInfo | URL) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url.includes("nominatim")) {
        return new Response(
          JSON.stringify([
            {
              lat: "1.2899",
              lon: "103.8519",
              name: "Singapore",
              class: "boundary",
              type: "administrative",
              addresstype: "country",
            },
          ]),
          { status: 200 },
        );
      }
      if (url.includes("TrafficIncidents")) {
        return new Response(
          JSON.stringify({
            value: [
              {
                Type: "Accident",
                Latitude: 1.2899,
                Longitude: 103.8519,
                Message: "(1/1)08:00 Accident on Raffles Place (towards CTE).",
              },
            ],
          }),
          { status: 200 },
        );
      }
      if (url.includes("RoadWorks")) {
        return new Response(JSON.stringify({ value: [] }), { status: 200 });
      }
      return new Response("not found", { status: 404 });
    }) as typeof fetch;

    const text = await callIncidentsNear("Totally Unknown Place XYZ", fetchImpl);
    expect(text).not.toMatch(/0\s*m away/i);
    expect(text).not.toMatch(/Raffles Place/i);
  });

  it("rejects coarse Singapore Nominatim hit for unknown place names", () => {
    const coarse = [
      {
        lat: "1.2899",
        lon: "103.8519",
        name: "Singapore",
        class: "boundary",
        type: "administrative",
        addresstype: "country",
      },
    ];
    expect(pickNominatimHit(coarse, false, "Totally Unknown Place XYZ")).toBe(
      undefined,
    );
  });

  it("CTE continuing onto SLE toward TPE speaks TPE and exit 1B", () => {
    const steps = [
      step("Merge onto CTE toward TPE / Changi"),
      step("Continue onto Seletar Expy toward TPE"),
      step("Take exit 1B toward TPE (towards PIE)"),
    ];
    const summary = buildRouteSummaryFromSteps(steps, 18, 11000);
    const speak = summary.speakable;
    expect(speak.toLowerCase()).toMatch(/toward tpe/i);
    expect(speak.toLowerCase()).not.toMatch(/toward cte/);
    expect(speak).toMatch(/exit 1B/i);

    const sleExit = summary.events.find(
      (e) =>
        e.type === "exit_expressway" &&
        e.expressway === "SLE" &&
        e.exitId === "1B",
    );
    expect(sleExit).toBeDefined();
  });
});

describe("Nominatim retry status codes", () => {
  afterEach(() => {
    clearOneMapPlaceCache();
  });

  it.each([
    [629, "629"],
    [503, "5xx"],
  ])("retries once on HTTP %s then succeeds", async (status) => {
    setNominatimThrottleForTests({ spacingMs: 0 });
    let calls = 0;
    const fetchImpl = vi.fn(async () => {
      calls += 1;
      if (calls === 1) {
        return new Response("error", { status });
      }
      return new Response(
        JSON.stringify([
          { lat: "1.35", lon: "103.85", name: "Retry OK Place" },
        ]),
        { status: 200 },
      );
    }) as typeof fetch;

    const result = await resolveViaOneMap(
      `Retry status ${status} unique place`,
      fetchImpl,
    );
    expect(calls).toBe(2);
    expect(result.ok).toBe(true);
  });
});