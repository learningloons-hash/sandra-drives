import { describe, expect, it } from "vitest";
import type { RouteLegStep } from "../src/clients/google-routes.js";
import { buildRouteSummaryFromSteps } from "../src/route-summary.js";

function step(instruction: string): RouteLegStep {
  return {
    distanceMeters: 800,
    navigationInstruction: { instructions: instruction },
  };
}

describe("CTE to SLE continuation direction", () => {
  it("speaks toward BKE, matches SLE exit 1, not toward CTE", () => {
    const steps = [
      step("Merge onto CTE toward SLE / Yio Chu Kang"),
      step("Continue onto Seletar Expy toward Yio Chu Kang"),
      step("Take exit 1 toward BKE / Woodlands"),
    ];
    const summary = buildRouteSummaryFromSteps(steps, 20, 12000);
    const lower = summary.speakable.toLowerCase();
    expect(lower).toContain("continuing onto sle");
    expect(lower).toMatch(/toward\s+(bke|yio chu kang)/);
    expect(lower).not.toMatch(/toward\s+cte/);

    const sleExit = summary.events.find(
      (e) => e.type === "exit_expressway" && e.expressway === "SLE",
    );
    expect(sleExit?.exitId).toBe("1");
    expect(sleExit?.directionKey).toBe("towards_bke");
    expect(sleExit?.matchedExitDataset).toBe(true);

    const sleJoin = summary.events.find(
      (e) =>
        e.type === "join_expressway" &&
        e.expressway === "SLE" &&
        e.continuationFrom === "CTE",
    );
    expect(sleJoin?.directionKey).toBe("towards_bke");
  });
});