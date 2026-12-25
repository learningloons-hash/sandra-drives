import { describe, expect, it } from "vitest";
import type { RouteLegStep } from "../src/clients/google-routes.js";
import { buildRouteSummaryFromSteps } from "../src/route-summary.js";

function step(instruction: string): RouteLegStep {
  return {
    distanceMeters: 600,
    navigationInstruction: { instructions: instruction },
  };
}

describe("KPE TPE interchange exit remapping", () => {
  it("KPE southbound 9C toward Changi/ECP maps to TPE exit 7A", () => {
    const steps = [
      step("Merge onto KPE toward ECP / Marina"),
      step("Take exit 9C toward TPE / ECP / Changi"),
    ];
    const summary = buildRouteSummaryFromSteps(steps, 12, 8000);
    const exit = summary.events.find((e) => e.type === "exit_expressway");
    expect(exit?.expressway).toBe("TPE");
    expect(exit?.exitId).toBe("7A");
    expect(exit?.directionKey).toBe("towards_changi");
    expect(exit?.matchedExitDataset).toBe(true);
  });

  it("KPE northbound 9C toward CTE/SLE stays on KPE 9C", () => {
    const steps = [
      step("Merge onto KPE toward TPE"),
      step("Take exit 9C toward TPE (towards CTE/SLE)"),
    ];
    const summary = buildRouteSummaryFromSteps(steps, 12, 8000);
    const exit = summary.events.find((e) => e.type === "exit_expressway");
    expect(exit?.expressway).toBe("KPE");
    expect(exit?.exitId).toBe("9C");
    expect(exit?.directionKey).toBe("towards_tpe");
  });
});