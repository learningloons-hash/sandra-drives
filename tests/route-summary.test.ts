import { describe, expect, it } from "vitest";
import type { RouteLegStep } from "../src/clients/google-routes.js";
import {
  buildExpresswayLegNextExits,
  buildRouteSummaryFromSteps,
  inferDirectionFromStepMotion,
} from "../src/route-summary.js";
import { filterIncidentsAlongRoute } from "../src/clients/lta-datamall.js";

function step(
  instruction: string,
  start?: { latitude: number; longitude: number },
  end?: { latitude: number; longitude: number },
): RouteLegStep {
  return {
    distanceMeters: 500,
    navigationInstruction: { instructions: instruction },
    startLocation: start ? { latLng: start } : undefined,
    endLocation: end ? { latLng: end } : undefined,
  };
}

describe("route_summary speakable", () => {
  it("expresswayLegs omits next exits when join direction unknown", () => {
    const { events } = buildRouteSummaryFromSteps(
      [step("Head north on Some Rd")],
      10,
      5000,
    );
    const legs = buildExpresswayLegNextExits(events);
    expect(legs.length).toBe(0);
  });
});

describe("incidents along route (towards filter)", () => {
  it("drops opposite-carriageway CTE incident on northbound route", () => {
    const inc = {
      Type: "Roadwork",
      Latitude: 1.33,
      Longitude: 103.87,
      Message:
        "(1/1)08:00 Roadwork on CENTRAL EXPRESSWAY (towards AYE) near exit 5.",
    };
    const matched = filterIncidentsAlongRoute(
      [inc],
      [{ lat: 1.38, lng: 103.87 }],
      800,
      ["CTE"],
      [{ code: "CTE", directionKey: "towards_sle" }],
    );
    expect(matched.length).toBe(0);
  });
});