import { describe, expect, it } from "vitest";
import type { RouteLegStep } from "../src/clients/google-routes.js";
import { buildRouteSummaryFromSteps } from "../src/route-summary.js";

function step(instruction: string): RouteLegStep {
  return { distanceMeters: 700, navigationInstruction: { instructions: instruction } };
}

describe("SLE eastbound after CTE", () => {
  it('does not speak "toward BKE" for Continue onto Seletar Expy toward TPE', () => {
    const steps = [
      step("Merge onto CTE toward TPE / Changi"),
      step("Continue onto Seletar Expy toward TPE"),
    ];
    const summary = buildRouteSummaryFromSteps(steps, 16, 10000);
    expect(summary.speakable.toLowerCase()).not.toMatch(/toward\s+bke/);
    expect(summary.speakable.toLowerCase()).toMatch(/tpe|cte/i);

    const sleJoin = summary.events.find(
      (e) =>
        e.type === "join_expressway" &&
        e.expressway === "SLE" &&
        e.continuationFrom === "CTE",
    );
    expect(sleJoin?.directionKey).toBe("towards_cte");
  });
});