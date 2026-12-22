import type { AppConfig } from "./config.js";

/** Host bind addresses that may run without MCP_AUTH_TOKEN (local dev only). */
export function isLocalhostBind(host: string): boolean {
  const h = host.trim().toLowerCase();
  return h === "127.0.0.1" || h === "localhost" || h === "::1";
}

/**
 * Fail closed: non-localhost binds require MCP_AUTH_TOKEN or the process exits.
 */
export function assertAuthPolicyOrExit(config: AppConfig): void {
  if (config.mcpAuthToken) return;
  if (isLocalhostBind(config.host)) {
    console.warn(
      "MCP_AUTH_TOKEN is unset. /mcp is open only because HOST is localhost. Set MCP_AUTH_TOKEN before any remote bind.",
    );
    return;
  }
  console.error(
    `Refusing to start: HOST=${config.host} requires MCP_AUTH_TOKEN. Use 127.0.0.1 for local dev without a token.`,
  );
  process.exit(1);
}

export function mcpAuthRequired(config: AppConfig): boolean {
  return Boolean(config.mcpAuthToken);
}