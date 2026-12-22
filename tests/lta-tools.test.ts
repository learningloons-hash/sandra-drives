import { describe, expect, it, beforeEach } from "vitest";
import {
  clearLtaCaches,
  filterIncidentsNear,
  getCarparkAvailability,
  getTrafficIncidents,
  nearestCarparks,
} from "../src/clients/lta-datamall.js";
import { createMockFetch } from "./mock-fetch.js";

const config = {
  googleRoutesApiKey: "",
  ltaAccountKey: "test-lta",
  mcpAuthToken: "",
  host: "0.0.0.0",
  port: 8787,
  ltaBaseUrl: "https://datamall2.mytransport.sg/ltaodataservice",
  cacheTtl: { incidents: 90, roadworks: 300, carparks: 60, eta: 180 },
};

beforeEach(() => clearLtaCaches());

describe("LTA clients", () => {
  it("loads traffic incidents", async () => {
    const rows = await getTrafficIncidents(config, createMockFetch());
    expect(rows.some((r) => r.Message.includes("KPE"))).toBe(true);
  });

  it("matches KPE against spelled-out expressway names", () => {
    const msg =
      "Accident on KALLANG PAYA LEBAR EXPRESSWAY (towards TPE) after exit 3.";
    expect(
      filterIncidentsNear(
        [
          {
            Type: "Accident",
            Latitude: 1,
            Longitude: 103,
            Message: msg,
          },
        ],
        "KPE",
        undefined,
        5000,
        "expressway",
      ).length,
    ).toBe(1);
  });

  it("geo_only search skips invalid LTA coordinates", () => {
    const anchor = { lat: 1.303, lng: 103.875 };
    const incidents = [
      {
        Type: "Accident",
        Latitude: 1,
        Longitude: 103,
        Message: "Far away with bad pin",
      },
      {
        Type: "Accident",
        Latitude: 1.3032,
        Longitude: 103.8751,
        Message: "Near Orchard",
      },
    ];
    const near = filterIncidentsNear(
      incidents,
      "",
      anchor,
      5000,
      "geo_only",
    );
    expect(near).toHaveLength(1);
    expect(near[0]?.Message).toContain("Near Orchard");
  });

  it("does not return all incidents for blank query", () => {
    const incidents = [
      {
        Type: "Accident",
        Latitude: 1,
        Longitude: 103,
        Message: "On KPE",
      },
    ];
    expect(filterIncidentsNear(incidents, "", undefined)).toEqual([]);
  });

  it("finds nearest carpark to stadium", async () => {
    const lots = await getCarparkAvailability(config, createMockFetch());
    const { carparks: nearest } = nearestCarparks(lots, 1.3021, 103.8754, 3, "C");
    expect(nearest[0]?.CarParkID).toBe("F");
    expect(nearest[0]?.AvailableLots).toBe(40);
  });
});