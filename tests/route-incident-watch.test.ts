import { afterEach, describe, expect, it } from "vitest";
import {
  clearRouteIncidentWatches,
  defaultRouteWatchKey,
  diffRouteIncidentsForWatch,
  incidentLineId,
  watchStoreSizeForTests,
} from "../src/route-incident-watch.js";

describe("route incident diff watch", () => {
  afterEach(() => {
    clearRouteIncidentWatches();
  });

  const key = defaultRouteWatchKey("Hougang", "Changi", 800, "watch-1");

  it("baseline records state with zero new items", () => {
    const r = diffRouteIncidentsForWatch(
      key,
      [{ id: incidentLineId("Accident on PIE"), text: "Accident on PIE" }],
      [],
    );
    expect(r.meta.mode).toBe("baseline");
    expect(r.newIncidents).toHaveLength(0);
    expect(r.meta.totalActive).toBe(1);
  });

  it("unchanged diff returns zero new", () => {
    diffRouteIncidentsForWatch(
      key,
      [{ id: "a", text: "Accident on PIE" }],
      [],
    );
    const r = diffRouteIncidentsForWatch(
      key,
      [{ id: "a", text: "Accident on PIE" }],
      [],
    );
    expect(r.meta.mode).toBe("diff");
    expect(r.newIncidents).toHaveLength(0);
  });

  it("reports a new incident once then silent on repeat", () => {
    diffRouteIncidentsForWatch(key, [{ id: "a", text: "A" }], []);
    const first = diffRouteIncidentsForWatch(
      key,
      [
        { id: "a", text: "A" },
        { id: "b", text: "B" },
      ],
      [],
    );
    expect(first.newIncidents).toEqual(["B"]);
    const second = diffRouteIncidentsForWatch(
      key,
      [
        { id: "a", text: "A" },
        { id: "b", text: "B" },
      ],
      [],
    );
    expect(second.newIncidents).toHaveLength(0);
  });

  it("cleared incident does not re-trigger when it reappears", () => {
    diffRouteIncidentsForWatch(key, [{ id: "a", text: "A" }], []);
    diffRouteIncidentsForWatch(key, [{ id: "a", text: "A" }], []);
    diffRouteIncidentsForWatch(key, [], []);
    const again = diffRouteIncidentsForWatch(key, [{ id: "a", text: "A" }], []);
    expect(again.newIncidents).toHaveLength(0);
  });

  it("caps watch entries (bounded store)", () => {
    clearRouteIncidentWatches();
    for (let i = 0; i < 250; i++) {
      diffRouteIncidentsForWatch(`k-${i}`, [{ id: `i-${i}`, text: "x" }], []);
    }
    expect(watchStoreSizeForTests()).toBeLessThanOrEqual(200);
  });
});