import { afterEach, describe, expect, it } from "vitest";
import {
  clearRouteIncidentWatches,
  diffRouteIncidentsForWatch,
  incidentLineId,
} from "../src/route-incident-watch.js";
import {
  filterRoadWorksAlongRoute,
  formatRoadWorkForRoute,
  mergeRoadWorksByRoadName,
} from "../src/clients/lta-datamall.js";
import type { RoadWork } from "../src/clients/lta-datamall.js";

function rw(
  road: string,
  end: string,
  eventId: string,
): RoadWork {
  return {
    EventID: eventId,
    StartDate: "2026-01-01",
    EndDate: end,
    SvcDept: "LTA",
    RoadName: road,
    Latitude: 1.3,
    Longitude: 103.85,
    Other: "",
  };
}

describe("route_diff uses unmerged road works by event", () => {
  afterEach(() => clearRouteIncidentWatches());

  const toLines = (works: RoadWork[]) =>
    works.map((w) => {
      const text = formatRoadWorkForRoute(w);
      return { id: incidentLineId(text), text };
    });

  it("withdrawing a later same-road entry does not surface the older one as new", () => {
    const road = "ORCHARD ROAD";
    const older = rw(road, "2099-04-01", "e1");
    const newer = rw(road, "2099-10-01", "e2");
    const key = "same-road-withdraw";

    diffRouteIncidentsForWatch(key, [], toLines([older, newer]));

    const after = diffRouteIncidentsForWatch(key, [], toLines([older]));
    expect(after.newRoadWorks).toHaveLength(0);
    expect(mergeRoadWorksByRoadName([older]).length).toBe(1);
  });

  it("adding an earlier-ending work on the same road reports one new", () => {
    const road = "BRAS BASAH ROAD";
    const long = rw(road, "2099-12-01", "e-long");
    const key = "same-road-new-short";

    diffRouteIncidentsForWatch(key, [], toLines([long]));

    const shorter = rw(road, "2099-05-01", "e-short");
    const diff = diffRouteIncidentsForWatch(key, [], toLines([long, shorter]));
    expect(diff.newRoadWorks).toHaveLength(1);
    expect(diff.newRoadWorks[0]).toContain("2099-05-01");

    const onRoute = filterRoadWorksAlongRoute(
      [long, shorter],
      [{ lat: 1.3, lng: 103.85 }],
      800,
      [],
    );
    expect(onRoute.length).toBe(2);
  });
});