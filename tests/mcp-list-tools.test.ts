import { describe, expect, it } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { createMcpExpressApp } from "@modelcontextprotocol/sdk/server/express.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { createMcpServer } from "../src/mcp-server.js";
import { createMockFetch } from "./mock-fetch.js";

describe("MCP HTTP", () => {
  it("lists five tools", async () => {
    const mockFetch = createMockFetch();
    const config = {
      googleRoutesApiKey: "k",
      ltaAccountKey: "k",
      mcpAuthToken: "",
      host: "127.0.0.1",
      port: 0,
      ltaBaseUrl: "https://datamall2.mytransport.sg/ltaodataservice",
      cacheTtl: { incidents: 90, roadworks: 300, carparks: 60, eta: 180 },
    };

    const app = createMcpExpressApp({ host: "127.0.0.1" });
    app.post("/mcp", async (req, res) => {
      const server = createMcpServer(config, mockFetch);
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
    const tools = await client.listTools();
    const names = tools.tools.map((t) => t.name).sort();
    expect(names).toEqual([
      "carpark_availability",
      "eta",
      "incidents_near",
      "next_exits",
      "route_summary",
    ]);

    await client.close();
    httpServer.close();
  });
});