export function loadConfig() {
  const port = Number(process.env.PORT ?? "8787");
  const host = process.env.HOST ?? "0.0.0.0";

  return {
    host,
    port,
    mcpAuthToken: process.env.MCP_AUTH_TOKEN ?? "",
    ltaAccountKey: process.env.LTA_DATAMALL_ACCOUNT_KEY ?? "",
    googleRoutesApiKey: process.env.GOOGLE_ROUTES_API_KEY ?? "",
    ltaBaseUrl:
      process.env.LTA_DATAMALL_BASE_URL ??
      "https://datamall2.mytransport.sg/ltaodataservice",
    cacheTtl: {
      incidents: Number(process.env.CACHE_TTL_INCIDENTS ?? "90"),
      roadworks: Number(process.env.CACHE_TTL_ROADWORKS ?? "300"),
      carparks: Number(process.env.CACHE_TTL_CARPARKS ?? "60"),
      eta: Number(process.env.CACHE_TTL_ETA ?? "180"),
    },
  };
}

export type AppConfig = ReturnType<typeof loadConfig>;