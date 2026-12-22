import { describe, expect, it } from "vitest";
import { computeEta } from "../src/clients/google-routes.js";
import { createMockFetch } from "./mock-fetch.js";

describe("eta", () => {
  it("parses Google Routes response", async () => {
    const config = {
      googleRoutesApiKey: "test-key",
      ltaAccountKey: "",
      mcpAuthToken: "",
      host: "0.0.0.0",
      port: 8787,
      ltaBaseUrl: "https://example.com",
      cacheTtl: { incidents: 90, roadworks: 300, carparks: 60, eta: 180 },
    };
    const summary = await computeEta(
      config,
      "1.30,103.87",
      "Indoor Stadium",
      createMockFetch(),
    );
    expect(summary.durationMinutes).toBe(14);
    expect(summary.distanceMeters).toBe(6200);
  });
});