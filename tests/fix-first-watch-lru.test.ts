import { afterEach, describe, expect, it } from "vitest";
import {
  clearRouteIncidentWatches,
  diffRouteIncidentsForWatch,
  watchSeenIdCountForTests,
  watchStoreSizeForTests,
} from "../src/route-incident-watch.js";

describe("route watch LRU and seenIds cap", () => {
  afterEach(() => clearRouteIncidentWatches());

  it("caps seenIds per watch at 500", () => {
    const key = "seen-cap";
    const lines = () =>
      Array.from({ length: 510 }, (_, i) => ({
        id: `id-${i}`,
        text: `incident ${i}`,
      }));

    diffRouteIncidentsForWatch(key, lines(), []);
    expect(watchSeenIdCountForTests(key)).toBeLessThanOrEqual(500);
    expect(watchSeenIdCountForTests(key)).toBe(500);
  });

  it("retains actively polled watch when more than 200 other keys are added", () => {
    const activeKey = "active-watch";
    diffRouteIncidentsForWatch(
      activeKey,
      [{ id: "a", text: "A" }],
      [],
    );

    for (let i = 0; i < 300; i++) {
      diffRouteIncidentsForWatch(
        `filler-${i}`,
        [{ id: `f-${i}`, text: "x" }],
        [],
      );
      if (i % 8 === 0) {
        diffRouteIncidentsForWatch(activeKey, [{ id: "a", text: "A" }], []);
      }
    }

    const after = diffRouteIncidentsForWatch(
      activeKey,
      [{ id: "a", text: "A" }, { id: "b", text: "B" }],
      [],
    );
    expect(after.meta.mode).toBe("diff");
    expect(after.newIncidents).toEqual(["B"]);
    expect(watchStoreSizeForTests()).toBeLessThanOrEqual(200);
  });
});