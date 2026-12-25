import { beforeEach, describe, expect, it, vi } from "vitest";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { createMcpExpressApp } from "@modelcontextprotocol/sdk/server/express.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { clearLtaCaches } from "../src/clients/lta-datamall.js";
import { clearOneMapPlaceCache } from "../src/geocode.js";
import { haversineMeters } from "../src/geo.js";
import { createMcpServer } from "../src/mcp-server.js";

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

function ltaIncidentsFetch(
  incidents: Array<{
    Type: string;
    Latitude: number;
    Longitude: number;
    Message: string;
  }>,
): typeof fetch {
  return async (input) => {
    const url =
      typeof input === "string"
        ? input
        : input instanceof URL
          ? input.toString()
          : input.url;
    if (url.includes("TrafficIncidents")) {
      return new Response(JSON.stringify({ value: incidents }), { status: 200 });
    }
    if (url.includes("RoadWorks")) {
      return new Response(JSON.stringify({ value: [] }), { status: 200 });
    }
    return new Response("not found", { status: 404 });
  };
}

describe("incidents_near road name union with geocoded pin", () => {
  beforeEach(() => {
    clearLtaCaches();
    clearOneMapPlaceCache();
  });
  it("Lornie Road includes incidents far along the road and within 2 km", async () => {
    const farLat = 1.372;
    const farLng = 103.862;
    const distFar = haversineMeters(LORNIE_ROAD.lat, LORNIE_ROAD.lng, farLat, farLng);
    expect(distFar).toBeGreaterThan(2000);

    const nearLat = 1.345;
    const nearLng = 103.826;
    const distNear = haversineMeters(
      LORNIE_ROAD.lat,
      LORNIE_ROAD.lng,
      nearLat,
      nearLng,
    );
    expect(distNear).toBeLessThanOrEqual(2000);

    const fetchImpl = ltaIncidentsFetch([
      {
        Type: "Accident",
        Latitude: farLat,
        Longitude: farLng,
        Message:
          "(1/1)08:00 Accident on Lornie Road (towards Pan Island Expressway) before Thomson Road.",
      },
      {
        Type: "Vehicle breakdown",
        Latitude: nearLat,
        Longitude: nearLng,
        Message:
          "(1/1)09:00 Vehicle breakdown on Lornie Road (towards ECP) at slip road.",
      },
    ]);

    const text = await callIncidentsNear("Lornie Road", fetchImpl);
    expect(text).toMatch(/Accident on Lornie Road/i);
    expect(text).toMatch(/breakdown on Lornie Road/i);
  });

  it("Bukit Timah Road includes distant road-text matches when geocoded", async () => {
    const anchor = { lat: 1.3295, lng: 103.8075 };
    const farLat = 1.355;
    const farLng = 103.776;
    expect(
      haversineMeters(anchor.lat, anchor.lng, farLat, farLng),
    ).toBeGreaterThan(2000);

    const fetchImpl = vi.fn(async (input: RequestInfo | URL) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url.includes("nominatim")) {
        return new Response(
          JSON.stringify([
            {
              lat: String(anchor.lat),
              lon: String(anchor.lng),
              name: "Bukit Timah Road",
              display_name: "Bukit Timah Road, Singapore",
            },
          ]),
          { status: 200 },
        );
      }
      if (url.includes("onemap.gov.sg")) {
        return new Response(JSON.stringify({ results: [] }), { status: 200 });
      }
      return ltaIncidentsFetch([
        {
          Type: "Accident",
          Latitude: farLat,
          Longitude: farLng,
          Message:
            "(1/1)07:30 Accident on Bukit Timah Road (towards BKE) after Dunearn Road.",
        },
      ])(input);
    }) as typeof fetch;

    const text = await callIncidentsNear("Bukit Timah Road", fetchImpl);
    expect(text).toMatch(/Accident on Bukit Timah Road/i);
  });
});