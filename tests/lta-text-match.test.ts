import { describe, expect, it } from "vitest";
import {
  dedupeIncidentsByMessage,
  dedupeRoadWorksByRoadAndDates,
  extractIncidentRoadSegment,
  incidentMatchesExpresswayQuery,
} from "../src/lta-text-match.js";
import { filterIncidentsNear } from "../src/clients/lta-datamall.js";

describe("LTA on-road matching", () => {
  it("extracts road before (towards", () => {
    expect(
      extractIncidentRoadSegment(
        "Vehicle Breakdown on BKE (towards PIE) after Woodlands.",
      ),
    ).toBe("BKE");
  });

  it("PIE query ignores BKE incident that only mentions PIE as direction", () => {
    const msg =
      "Vehicle Breakdown on BKE (towards PIE) after Woodlands exit.";
    expect(incidentMatchesExpresswayQuery(msg, "PIE")).toBe(false);
    expect(incidentMatchesExpresswayQuery(msg, "BKE")).toBe(true);
  });

  it("Tuas place mode does not match towards-Tuas wording on another road", () => {
    const msg = "Obstacle on AYE (towards Tuas) at Keppel Road Entrance.";
    const rows = filterIncidentsNear(
      [{ Type: "Obstacle", Latitude: 1.27, Longitude: 103.82, Message: msg }],
      "Tuas",
      { lat: 1.316, lng: 103.648 },
      5000,
      "place_with_anchor",
    );
    expect(rows.length).toBe(0);
  });

  it("dedupes identical incident messages", () => {
    const dup = {
      Type: "Roadwork",
      Latitude: 1,
      Longitude: 103,
      Message: "(1/1)12:00 Roadwork on KPE tunnel.",
    };
    expect(dedupeIncidentsByMessage([dup, dup]).length).toBe(1);
  });

  it("dedupes road works by road and dates", () => {
    const w = {
      EventID: "a",
      RoadName: "KALLANG PAYA LEBAR EXPRESSWAY TUNNEL",
      StartDate: "2026-01-01",
      EndDate: "2026-12-31",
      SvcDept: "x",
      Other: "",
    };
    const w2 = { ...w, EventID: "b" };
    expect(dedupeRoadWorksByRoadAndDates([w, w2]).length).toBe(1);
  });
});