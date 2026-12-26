import { afterEach, describe, expect, it } from "vitest";
import {
  clearRouteIncidentWatches,
  diffRouteIncidentsForWatch,
  incidentLineId,
} from "../src/route-incident-watch.js";
import {
  filterRoadWorksAlongRoute,
  limitRoadWorksForRouteSpeak,
  ROAD_WORKS_SPEAK_LIMIT,
} from "../src/clients/lta-datamall.js";
import type { RoadWork } from "../src/clients/lta-datamall.js";

function work(road: string, end = "2099-06-01"): RoadWork {
  return {
    EventID: road,
    StartDate: "2026-01-01",
    EndDate: end,
    SvcDept: "LTA",
    RoadName: road,
    Latitude: 1.3,
    Longitude: 103.85,
    Other: "",
  };
}

describe("route_diff uses uncapped road works", () => {
  afterEach(() => clearRouteIncidentWatches());

  it("filterRoadWorksAlongRoute keeps all matches; speak limit is separate", () => {
    const works = [
      work("PIE EXIT A"),
      work("PIE EXIT B"),
      work("PIE EXIT C"),
      work("PIE EXIT D"),
    ];
    const onRoute = filterRoadWorksAlongRoute(
      works,
      [],
      800,
      ["PIE"],
    );
    expect(onRoute.length).toBe(4);
    expect(limitRoadWorksForRouteSpeak(onRoute).length).toBe(
      ROAD_WORKS_SPEAK_LIMIT,
    );
  });

  it("ending work A does not report work D as new after full-list baseline", () => {
    const key = "route-diff-four-works";
    const lines = (roads: string[]) =>
      roads.map((r) => ({
        id: incidentLineId(`Road works on ${r} until 2099-06-01.`),
        text: `Road works on ${r} until 2099-06-01.`,
      }));

    diffRouteIncidentsForWatch(
      key,
      [],
      lines(["PIE EXIT A", "PIE EXIT B", "PIE EXIT C", "PIE EXIT D"]),
    );

    const afterAEnds = diffRouteIncidentsForWatch(
      key,
      [],
      lines(["PIE EXIT B", "PIE EXIT C", "PIE EXIT D"]),
    );
    expect(afterAEnds.newRoadWorks).toHaveLength(0);

    const afterEAdded = diffRouteIncidentsForWatch(
      key,
      [],
      lines([
        "PIE EXIT B",
        "PIE EXIT C",
        "PIE EXIT D",
        "PIE EXIT E",
      ]),
    );
    expect(afterEAdded.newRoadWorks).toEqual([
      "Road works on PIE EXIT E until 2099-06-01.",
    ]);
  });
});