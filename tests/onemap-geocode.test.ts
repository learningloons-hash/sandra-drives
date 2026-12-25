import { afterEach, describe, expect, it, vi } from "vitest";
import { loadConfig } from "../src/config.js";
import {
  clearOneMapPlaceCache,
  nominatimRequestTimestamps,
  oneMapCacheSizeForTests,
  oneMapSearchVariants,
  placeResolutionErrorMessage,
  resolvePlaceQuery,
  resolveViaOneMap,
  setNominatimThrottleForTests,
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
    delete process.env.ONEMAP_EMAIL;
    delete process.env.ONEMAP_PASSWORD;
  });

  it("tries MRT Station variant for Buangkok MRT", async () => {
    process.env.ONEMAP_TOKEN = "test-token";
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
    process.env.ONEMAP_TOKEN = "test-token";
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
    process.env.ONEMAP_TOKEN = "test-token";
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
    process.env.ONEMAP_TOKEN = "test-token";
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
    process.env.ONEMAP_TOKEN = "test-token";
    const fetchImpl = vi.fn(async (input: RequestInfo | URL) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url.includes("nominatim")) {
        return new Response(JSON.stringify([]), { status: 200 });
      }
      return onemapResponse({ results: [] });
    }) as typeof fetch;
    const fail = await resolveViaOneMap("ZZZZ Not A Place 000", fetchImpl);
    expect(fail.ok).toBe(false);
    if (!fail.ok) expect(fail.failure.kind).toBe("no_match");
  });

  it("fails cleanly when OneMap is unauthorized", async () => {
    process.env.ONEMAP_TOKEN = "bad-token";
    const fetchImpl = vi.fn(async (input: RequestInfo | URL) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url.includes("nominatim")) {
        return new Response(JSON.stringify([]), { status: 200 });
      }
      return onemapResponse({ message: "Unauthorized" }, 401);
    }) as typeof fetch;
    const fail = await resolveViaOneMap("238839", fetchImpl);
    expect(fail.ok).toBe(false);
    if (!fail.ok) expect(fail.failure.kind).toBe("unauthorized");
  });

  it("without OneMap creds does not report unauthorized on miss", async () => {
    const singaporeCentre = [
      {
        lat: "1.2899",
        lon: "103.8519",
        name: "Singapore",
        class: "boundary",
        type: "administrative",
        addresstype: "country",
        display_name: "Singapore",
      },
    ];
    const fetchImpl = vi.fn(async (input: RequestInfo | URL) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url.includes("nominatim")) {
        return new Response(JSON.stringify(singaporeCentre), { status: 200 });
      }
      return onemapResponse({ results: [] });
    }) as typeof fetch;
    const fail = await resolveViaOneMap("469999", fetchImpl);
    expect(fail.ok).toBe(false);
    if (!fail.ok) {
      expect(fail.failure.kind).toBe("no_match");
      const msg = placeResolutionErrorMessage("469999", fail.failure);
      expect(msg).not.toMatch(/unauthorized|token expired/i);
      expect(msg).toMatch(/could not be resolved/i);
    }
  });

  it("rejects Nominatim country hit for unknown postal 009999", async () => {
    const singaporeCentre = [
      {
        lat: "1.2899",
        lon: "103.8519",
        name: "Singapore",
        class: "boundary",
        type: "administrative",
        addresstype: "country",
      },
    ];
    const fetchImpl = vi.fn(async () =>
      new Response(JSON.stringify(singaporeCentre), { status: 200 }),
    ) as typeof fetch;
    const fail = await resolveViaOneMap("009999", fetchImpl);
    expect(fail.ok).toBe(false);
    if (!fail.ok) expect(fail.failure.kind).toBe("no_match");
  });

  it("rejects Nominatim country hit for unknown postal 469999", async () => {
    const singaporeCentre = [
      {
        lat: "1.2899",
        lon: "103.8519",
        name: "Singapore",
        class: "boundary",
        type: "administrative",
        addresstype: "country",
      },
    ];
    const fetchImpl = vi.fn(async () =>
      new Response(JSON.stringify(singaporeCentre), { status: 200 }),
    ) as typeof fetch;
    const fail = await resolveViaOneMap("469999", fetchImpl);
    expect(fail.ok).toBe(false);
  });

  it("accepts Nominatim hit when postcode matches 018956", async () => {
    const hit = [
      {
        lat: "1.2834",
        lon: "103.8607",
        name: "Marina Bay Sands",
        address: { postcode: "018956" },
      },
    ];
    const fetchImpl = vi.fn(async () =>
      new Response(JSON.stringify(hit), { status: 200 }),
    ) as typeof fetch;
    const result = await resolveViaOneMap("018956", fetchImpl);
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.source).toBe("nominatim");
      expect(result.place.lat).toBeCloseTo(1.2834, 3);
    }
  });

  it("retries Nominatim once on 429 then succeeds", async () => {
    setNominatimThrottleForTests({ spacingMs: 0 });
    let calls = 0;
    const fetchImpl = vi.fn(async () => {
      calls += 1;
      if (calls === 1) {
        return new Response("slow down", { status: 429 });
      }
      return new Response(
        JSON.stringify([
          {
            lat: "1.35",
            lon: "103.85",
            name: "Test Road",
          },
        ]),
        { status: 200 },
      );
    }) as typeof fetch;
    const result = await resolveViaOneMap("Obscure Place 429", fetchImpl);
    expect(calls).toBe(2);
    expect(result.ok).toBe(true);
  });

  it("enforces spacing between consecutive Nominatim requests", async () => {
    let now = 0;
    setNominatimThrottleForTests({
      spacingMs: 1000,
      nowMs: () => now,
      delay: async (ms) => {
        now += ms;
      },
    });
    const fetchImpl = vi.fn(async (input: RequestInfo | URL) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url.includes("onemap")) {
        return onemapResponse({ results: [] });
      }
      return new Response(
        JSON.stringify([{ lat: "1.31", lon: "103.82", name: "A" }]),
        { status: 200 },
      );
    }) as typeof fetch;
    process.env.ONEMAP_TOKEN = "test-token";
    await resolveViaOneMap("Spacing Test Alpha", fetchImpl);
    await resolveViaOneMap("Spacing Test Beta", fetchImpl);
    const stamps = nominatimRequestTimestamps();
    expect(stamps.length).toBeGreaterThanOrEqual(2);
    const gaps = stamps.slice(1).map((t, i) => t - stamps[i]!);
    expect(Math.max(...gaps)).toBeGreaterThanOrEqual(1000);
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