import { beforeEach, describe, expect, it, vi } from "vitest";
import { buildIncidentsOnRoute } from "../src/route-incidents.js";
import { clearLtaCaches, ROAD_WORKS_SPEAK_LIMIT } from "../src/clients/lta-datamall.js";

const config = {
  googleRoutesApiKey: "",
  ltaAccountKey: "test-lta",
  mcpAuthToken: "",
  host: "0.0.0.0",
  port: 8787,
  ltaBaseUrl: "https://datamall2.mytransport.sg/ltaodataservice",
  cacheTtl: { incidents: 90, roadworks: 300, carparks: 60, eta: 180 },
};

function roadWorksFetch(eightOnPie: boolean): typeof fetch {
  const works = Array.from({ length: 8 }, (_, i) => ({
    EventID: `rw-${i}`,
    StartDate: "2026-01-01",
    EndDate: "2099-06-01",
    SvcDept: "LTA",
    RoadName: `PIE segment ${i}`,
    Latitude: 1.33,
    Longitude: 103.82 + i * 0.001,
    Other: "",
  }));

  return async (input) => {
    const url = typeof input === "string" ? input : input.url;
    if (url.includes("TrafficIncidents")) {
      return new Response(JSON.stringify({ value: [] }), { status: 200 });
    }
    if (url.includes("RoadWorks") && eightOnPie) {
      return new Response(JSON.stringify({ value: works }), { status: 200 });
    }
    if (url.includes("RoadWorks")) {
      return new Response(JSON.stringify({ value: [] }), { status: 200 });
    }
    return new Response("not found", { status: 404 });
  };
}

beforeEach(() => clearLtaCaches());

describe("route_summary incidentsOnRoute road work cap", () => {
  it("caps roadWorks at 3 when 8 match the route", async () => {
    const result = await buildIncidentsOnRoute(
      config,
      [
        {
          navigationInstruction: { instructions: "Continue on PIE" },
          startLocation: { latLng: { latitude: 1.33, longitude: 103.82 } },
          endLocation: { latLng: { latitude: 1.34, longitude: 103.83 } },
        },
      ],
      ["PIE"],
      [{ code: "PIE", directionKey: "towards_tuas" }],
      roadWorksFetch(true),
    );
    expect(result.roadWorks.length).toBe(ROAD_WORKS_SPEAK_LIMIT);
  });
});