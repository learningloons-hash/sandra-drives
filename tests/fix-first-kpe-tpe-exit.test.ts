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
  it("KPE toward TPE leaving at 9C (toward Changi) stays on KPE in speakable text", () => {
    const steps = [
      step("Merge onto KPE toward TPE"),
      step("Take exit 9C toward TPE / Changi Airport"),
    ];
    const summary = buildRouteSummaryFromSteps(steps, 12, 8000);
    expect(summary.speakable).toMatch(/Uses KPE toward TPE/i);
    expect(summary.speakable).toMatch(/leaving at exit 9C/i);
    expect(summary.speakable).not.toMatch(/Leaves TPE at exit 7A/i);

    const exit = summary.events.find((e) => e.type === "exit_expressway");
    expect(exit?.expressway).toBe("KPE");
    expect(exit?.exitId).toBe("9C");
    expect(exit?.directionKey).toBe("towards_tpe");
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

  it("TPE toward Changi leaving at exit 7A is spoken as TPE exit 7A", () => {
    const steps = [
      step("Merge onto TPE toward Changi"),
      step("Take exit 7A toward KPE / Tampines Road"),
    ];
    const summary = buildRouteSummaryFromSteps(steps, 12, 8000);
    expect(summary.speakable).toMatch(/Uses TPE toward Changi/i);
    expect(summary.speakable).toMatch(/exit 7A/i);

    const exit = summary.events.find((e) => e.type === "exit_expressway");
    expect(exit?.expressway).toBe("TPE");
    expect(exit?.exitId).toBe("7A");
    expect(exit?.directionKey).toBe("towards_changi");
  });
});