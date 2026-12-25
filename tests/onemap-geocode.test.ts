import { afterEach, describe, expect, it, vi } from "vitest";
import { loadConfig } from "../src/config.js";
import {
  clearOneMapPlaceCache,
  oneMapCacheSizeForTests,
  oneMapSearchVariants,
  resolvePlaceQuery,
  resolveViaOneMap,
} from "../src/geocode.js";
import { resolvePlace } from "../src/places.js";

const config = loadConfig();

function onemapResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

describe("OneMap place resolution", () => {
  afterEach(() => {
    clearOneMapPlaceCache();
    vi.unstubAllGlobals();
    delete process.env.ONEMAP_TOKEN;
  });

  it("tries MRT Station variant for Buangkok MRT", async () => {
    const urls: string[] = [];
    const fetchImpl = vi.fn(async (input: RequestInfo | URL) => {
      const url = typeof input === "string" ? input : input.toString();
      urls.push(url);
      if (url.includes("searchVal=Buangkok+MRT+Station")) {
        return onemapResponse({
          results: [
            {
              LATITUDE: "1.3827",
              LONGITUDE: "103.8928",
              BUILDINGNAME: "BUANGKOK MRT STATION",
              ADDRESS: "999A BUANGKOK GREEN SINGAPORE",
            },
          ],
        });
      }
      if (url.includes("searchVal=Buangkok+MRT")) {
        return onemapResponse({ results: [] });
      }
      return onemapResponse({ results: [] });
    }) as typeof fetch;

    const hit = await resolveViaOneMap("Buangkok MRT", fetchImpl);
    expect(hit.ok).toBe(true);
    if (hit.ok) {
      expect(hit.place.lat).toBeCloseTo(1.3827, 3);
      expect(hit.place.label.toLowerCase()).toContain("buangkok");
    }
    expect(urls.some((u) => u.includes("Buangkok+MRT+Station"))).toBe(true);
  });

  it("resolves 6-digit postal codes", async () => {
    const fetchImpl = vi.fn(async (input: RequestInfo | URL) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url.includes("searchVal=018956") || url.includes("searchVal=Singapore+018956")) {
        return onemapResponse({
          results: [
            {
              LATITUDE: "1.2834",
              LONGITUDE: "103.8607",
              ADDRESS: "10 BAYFRONT AVENUE SINGAPORE 018956",
              BUILDINGNAME: "MARINA BAY SANDS",
            },
          ],
        });
      }
      return onemapResponse({ results: [] });
    }) as typeof fetch;

    const hit = await resolvePlaceQuery("018956", config, fetchImpl);
    expect(hit?.lat).toBeCloseTo(1.2834, 3);
    expect(hit?.googleAddress).toBe("Singapore 018956");
  });

  it("resolves The Quartz condominium name", async () => {
    const fetchImpl = vi.fn(async () =>
      onemapResponse({
        results: [
          {
            LATITUDE: "1.3875",
            LONGITUDE: "103.8921",
            BUILDINGNAME: "THE QUARTZ",
          },
        ],
      }),
    ) as typeof fetch;

    const hit = await resolvePlaceQuery("The Quartz", config, fetchImpl);
    expect(hit?.label.toUpperCase()).toContain("QUARTZ");
  });

  it("uses landmark fast path without calling OneMap", async () => {
    const fetchImpl = vi.fn(async () =>
      onemapResponse({ results: [] }),
    ) as typeof fetch;
    const staticHit = resolvePlace("Indoor Stadium");
    expect(staticHit).not.toBeNull();
    const hit = await resolvePlaceQuery("Indoor Stadium", config, fetchImpl);
    expect(hit?.label).toBe(staticHit!.label);
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("returns cache hit on second lookup", async () => {
    const fetchImpl = vi.fn(async () =>
      onemapResponse({
        results: [
          {
            LATITUDE: "1.3",
            LONGITUDE: "103.8",
            ADDRESS: "SOME PLACE",
          },
        ],
      }),
    ) as typeof fetch;

    await resolveViaOneMap("Unique Test Condo 99", fetchImpl);
    await resolveViaOneMap("Unique Test Condo 99", fetchImpl);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(oneMapCacheSizeForTests()).toBeGreaterThan(0);
  });

  it("fails cleanly on OneMap miss", async () => {
    const fetchImpl = vi.fn(async () => onemapResponse({ results: [] })) as typeof fetch;
    const fail = await resolveViaOneMap("ZZZZ Not A Place 000", fetchImpl);
    expect(fail.ok).toBe(false);
    if (!fail.ok) expect(fail.failure.kind).toBe("no_match");
  });

  it("fails cleanly when OneMap is unauthorized", async () => {
    const fetchImpl = vi.fn(async () =>
      onemapResponse({ message: "Unauthorized" }, 401),
    ) as typeof fetch;
    const fail = await resolveViaOneMap("238839", fetchImpl);
    expect(fail.ok).toBe(false);
    if (!fail.ok) expect(fail.failure.kind).toBe("unauthorized");
  });

  it("builds expected search variants", () => {
    const v = oneMapSearchVariants("Buangkok MRT");
    expect(v).toContain("Buangkok MRT");
    expect(v.some((s) => /station/i.test(s))).toBe(true);
    const p = oneMapSearchVariants("018956");
    expect(p).toContain("018956");
    expect(p).toContain("Singapore 018956");
  });
});