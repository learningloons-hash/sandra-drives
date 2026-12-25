import { describe, expect, it } from "vitest";
import type { RouteLegStep } from "../src/clients/google-routes.js";
import {
  buildRouteSummaryFromSteps,
} from "../src/route-summary.js";
import {
  clearLtaCaches,
  filterIncidentsAlongRoute,
  type TrafficIncident,
} from "../src/clients/lta-datamall.js";
import { buildIncidentsOnRoute } from "../src/route-incidents.js";
import {
  diffRouteIncidentsForWatch,
  incidentLineId,
} from "../src/route-incident-watch.js";
import { loadConfig } from "../src/config.js";
import { afterEach } from "vitest";
import { clearRouteIncidentWatches } from "../src/route-incident-watch.js";

function step(instruction: string): RouteLegStep {
  return { distanceMeters: 900, navigationInstruction: { instructions: instruction } };
}

function routeEwDirectionsFromSummary(
  summary: ReturnType<typeof buildRouteSummaryFromSteps>,
) {
  return (summary.detail.expresswayLegs ?? [])
    .filter((leg) => leg.directionKey)
    .map((leg) => ({
      code: leg.expressway,
      directionKey: leg.directionKey!,
    }));
}

const config = { ...loadConfig(), ltaAccountKey: "test-lta" };

afterEach(() => {
  clearLtaCaches();
  clearRouteIncidentWatches();
});

describe("expressway leg directions preserve incident filtering", () => {
  it("CTE→SLE keeps CTE (towards SLE) and BKE-bound SLE incidents", () => {
    const steps = [
      step("Merge onto CTE toward SLE / Yio Chu Kang"),
      step("Continue onto Seletar Expy toward Yio Chu Kang"),
      step("Take exit 1 toward BKE / Woodlands"),
    ];
    const summary = buildRouteSummaryFromSteps(steps, 18, 11000);
    const cteJoin = summary.events.find(
      (e) => e.type === "join_expressway" && e.expressway === "CTE",
    );
    expect(cteJoin?.directionKey).toBe("towards_sle");

    const sleJoin = summary.events.find(
      (e) =>
        e.type === "join_expressway" &&
        e.expressway === "SLE" &&
        e.continuationFrom === "CTE",
    );
    expect(sleJoin?.directionKey).toBe("towards_bke");

    const ewDirs = routeEwDirectionsFromSummary(summary);
    const incidents: TrafficIncident[] = [
      {
        Type: "Accident",
        Latitude: 1.38,
        Longitude: 103.87,
        Message: "(1/1)10:00 Accident on CTE (towards SLE) after Exit 8.",
      },
      {
        Type: "Accident",
        Latitude: 1.39,
        Longitude: 103.88,
        Message: "(1/1)10:00 Accident on SLE (towards BKE) after Exit 3.",
      },
    ];
    const matched = filterIncidentsAlongRoute(
      incidents,
      [],
      800,
      ["CTE", "SLE"],
      ewDirs,
    );
    expect(matched.map((i) => i.Message)).toEqual(
      expect.arrayContaining([
        expect.stringMatching(/Accident on CTE \(towards SLE\)/),
        expect.stringMatching(/Accident on SLE \(towards BKE\)/),
      ]),
    );
  });

  it("AYE→MCE→KPE keeps Accident on AYE (towards MCE) for summary and route_diff", async () => {
    const steps = [
      step("Merge onto AYE toward MCE / City"),
      step("Continue onto MCE toward Marina Coastal"),
      step("Merge onto KPE toward ECP"),
    ];
    const summary = buildRouteSummaryFromSteps(steps, 14, 9000);
    const ayeLeg = summary.detail.expresswayLegs?.find(
      (l) => l.expressway === "AYE",
    );
    expect(ayeLeg?.directionKey).toMatch(/towards_mce|mce/i);

    const onRoute = await buildIncidentsOnRoute(
      config,
      steps,
      ["AYE", "MCE", "KPE"],
      routeEwDirectionsFromSummary(summary),
      async (input) => {
        const url = typeof input === "string" ? input : input.url;
        if (url.includes("TrafficIncidents")) {
          return new Response(
            JSON.stringify({
              value: [
                {
                  Type: "Accident",
                  Latitude: 1.29,
                  Longitude: 103.8,
                  Message:
                    "(1/1)09:00 Accident on AYE (towards MCE) before MCE interchange.",
                },
              ],
            }),
            { status: 200 },
          );
        }
        if (url.includes("RoadWorks")) {
          return new Response(JSON.stringify({ value: [] }), { status: 200 });
        }
        return new Response("not found", { status: 404 });
      },
    );
    expect(onRoute.incidents.some((t) => /AYE \(towards MCE\)/i.test(t))).toBe(
      true,
    );

    const lines = onRoute.incidents.map((text) => ({
      id: incidentLineId(text),
      text,
    }));
    const watchKey = "aye-mce-kpe-watch-round3";
    diffRouteIncidentsForWatch(watchKey, [], []);
    const diff = diffRouteIncidentsForWatch(watchKey, lines, []);
    expect(diff.newIncidents).toEqual(
      expect.arrayContaining([
        expect.stringMatching(/Accident on AYE \(towards MCE\)/i),
      ]),
    );
  });
});