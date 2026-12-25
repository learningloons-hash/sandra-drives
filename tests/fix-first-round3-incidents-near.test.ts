import { describe, expect, it, vi } from "vitest";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { createMcpExpressApp } from "@modelcontextprotocol/sdk/server/express.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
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

async function callIncidentsNear(
  area: string,
  fetchImpl: typeof fetch,
): Promise<{ text: string; geoCalls: number }> {
  let geoCalls = 0;
  const trackingFetch: typeof fetch = async (input, init) => {
    const url = typeof input === "string" ? input : input.toString();
    if (url.includes("onemap.gov.sg") || url.includes("nominatim")) {
      geoCalls += 1;
      return new Response(JSON.stringify({ results: [] }), { status: 404 });
    }
    return fetchImpl(input, init);
  };

  const app = createMcpExpressApp({ host: "127.0.0.1" });
  app.post("/mcp", async (req, res) => {
    const server = createMcpServer(config, trackingFetch);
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
    arguments: { area_or_route: area },
  });
  await client.close();
  httpServer.close();

  const text =
    result.content?.[0]?.type === "text" ? result.content[0].text : "";
  return { text, geoCalls };
}

describe("incidents_near expressway and free-text fallback", () => {
  const ltaFetch: typeof fetch = async (input) => {
    const url = typeof input === "string" ? input : input.url;
    if (url.includes("TrafficIncidents")) {
      return new Response(
        JSON.stringify({
          value: [
            {
              Type: "Accident",
              Latitude: 1.31,
              Longitude: 103.88,
              Message: "(1/1)08:00 Accident on KPE (towards TPE) after Exit 3.",
            },
            {
              Type: "Accident",
              Latitude: 1.33,
              Longitude: 103.9,
              Message: "(1/1)08:00 Accident on TPE (towards Changi) after Exit 2.",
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
  };

  it("KPE returns expressway incidents without geocoder calls", async () => {
    const { text, geoCalls } = await callIncidentsNear("KPE", ltaFetch);
    expect(geoCalls).toBe(0);
    expect(text).toMatch(/Accident on KPE/i);
  });

  it("TPE returns expressway incidents without geocoder calls", async () => {
    const { text, geoCalls } = await callIncidentsNear("TPE", ltaFetch);
    expect(geoCalls).toBe(0);
    expect(text).toMatch(/Accident on TPE/i);
  });

  it("unknown road name falls through to text search when geocode misses", async () => {
    const fetchImpl = vi.fn(async (input: RequestInfo | URL) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url.includes("onemap.gov.sg") || url.includes("nominatim")) {
        return new Response(JSON.stringify({ results: [] }), { status: 200 });
      }
      return ltaFetch(input);
    }) as typeof fetch;

    const { text } = await callIncidentsNear(
      "Fictional Side Road 999",
      fetchImpl,
    );
    expect(text).toMatch(/Fictional Side Road 999|No LTA incidents/i);
  });
});