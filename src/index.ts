import { createMcpExpressApp } from "@modelcontextprotocol/sdk/server/express.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import type { Request, Response, NextFunction } from "express";
import type { Server } from "node:http";
import { loadConfig } from "./config.js";
import { SERVICE_NAME } from "./service-name.js";
import { createMcpServer } from "./mcp-server.js";
import {
  assertAuthPolicyOrExit,
  isLocalhostBind,
  mcpAuthRequired,
} from "./auth-policy.js";

const config = loadConfig();
assertAuthPolicyOrExit(config);

const app = createMcpExpressApp({ host: config.host });

function authMiddleware(req: Request, res: Response, next: NextFunction) {
  if (!mcpAuthRequired(config)) {
    if (!isLocalhostBind(config.host)) {
      res.status(503).json({ error: "MCP authentication is not configured" });
      return;
    }
    next();
    return;
  }

  const header = req.headers.authorization;
  if (!header?.startsWith("Bearer ")) {
    res.status(401).json({ error: "Missing Bearer token" });
    return;
  }
  const token = header.slice("Bearer ".length);
  if (token !== config.mcpAuthToken) {
    res.status(403).json({ error: "Invalid token" });
    return;
  }
  next();
}

app.get("/health", (_req, res) => {
  res.json({ ok: true, service: SERVICE_NAME });
});

async function handleMcp(req: Request, res: Response) {
  const mcpServer = createMcpServer(config);
  const transport = new StreamableHTTPServerTransport({
    sessionIdGenerator: undefined,
  });
  await mcpServer.connect(transport);
  await transport.handleRequest(req, res, req.body);
  res.on("close", () => {
    void transport.close();
  });
}

app.post("/mcp", authMiddleware, (req, res) => {
  void handleMcp(req, res).catch((err) => {
    console.error(err);
    if (!res.headersSent) {
      res.status(500).json({ error: "Internal server error" });
    }
  });
});

let httpServer: Server;

function shutdown(signal: string) {
  console.log(`${signal} received, shutting down`);
  if (!httpServer) {
    process.exit(0);
    return;
  }
  httpServer.close(() => {
    process.exit(0);
  });
  setTimeout(() => process.exit(1), 10_000).unref();
}

process.on("SIGTERM", () => shutdown("SIGTERM"));
process.on("SIGINT", () => shutdown("SIGINT"));

httpServer = app.listen(config.port, config.host, () => {
  console.log(
    `${SERVICE_NAME} MCP listening on http://${config.host}:${config.port}/mcp`,
  );
});