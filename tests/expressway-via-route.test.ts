import { describe, expect, it, vi } from "vitest";
import type { RouteLegStep } from "../src/clients/google-routes.js";
import {
  normalizeEtaRouteKey,
  clearEtaCache,
} from "../src/clients/google-routes.js";
import { buildRouteSummaryFromSteps } from "../src/route-summary.js";

function step(instruction: string): RouteLegStep {
  return {
    distanceMeters: 800,
    navigationInstruction: { instructions: instruction },
  };
}

describe("expressway exit fixes and via routing", () => {
  it("CTE continuing onto SLE uses SLE exit in speakable overview", () => {
    const steps = [
      step("Merge onto CTE toward SLE / Yio Chu Kang"),
      step("Continue onto Seletar Expy toward Yio Chu Kang"),
      step("Take exit 1 toward BKE/Woodlands"),
    ];
    const summary = buildRouteSummaryFromSteps(steps, 20, 12000);
    expect(summary.speakable.toLowerCase()).toContain("continuing onto sle");
    expect(summary.speakable).not.toMatch(/CTE exit 1/i);
    const sleExit = summary.events.find(
      (e) => e.type === "exit_expressway" && e.expressway === "SLE",
    );
    expect(sleExit?.exitId).toBe("1");
  });

  it("KPE 9C toward TPE matches KPE exit dataset on northbound", () => {
    const steps = [
      step("Merge onto KPE toward TPE"),
      step("Take exit 9C toward TPE / Halus Link"),
    ];
    const summary = buildRouteSummaryFromSteps(steps, 15, 9000);
    const exit = summary.events.find((e) => e.type === "exit_expressway");
    expect(exit?.expressway).toBe("KPE");
    expect(exit?.exitId).toBe("9C");
    expect(exit?.matchedExitDataset).toBe(true);
  });

  it("normalizeEtaRouteKey includes optional via segment", () => {
    const a = normalizeEtaRouteKey("A", "B");
    const b = normalizeEtaRouteKey("A", "B", "Lornie");
    expect(a).not.toContain("via");
    expect(b).toContain("via:lornie");
  });

  it("computeDrivingRoute cache key changes when via is set", async () => {
    clearEtaCache();
    const calls: string[] = [];
    const fetchImpl = vi.fn(async () => {
      calls.push("routes");
      return new Response(
        JSON.stringify({
          routes: [
            {
              duration: "600s",
              distanceMeters: 5000,
              legs: [
                {
                  steps: [
                    {
                      navigationInstruction: { instructions: "Head north" },
                      distanceMeters: 500,
                    },
                  ],
                },
              ],
            },
          ],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    }) as typeof fetch;

    const config = {
      googleRoutesApiKey: "test-key",
      cacheTtl: { eta: 180 },
    } as import("../src/config.js").AppConfig;

    const { computeDrivingRoute } = await import("../src/clients/google-routes.js");
    await computeDrivingRoute(config, "Hougang", "Changi", fetchImpl);
    await computeDrivingRoute(config, "Hougang", "Changi", fetchImpl, {
      via: { lat: 1.34, lng: 103.82 },
    });
    expect(calls.length).toBe(2);
  });
});