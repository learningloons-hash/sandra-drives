import { afterEach, describe, expect, it, vi } from "vitest";
import {
  clearOneMapPlaceCache,
  pickOneMapResultRow,
  resolveViaOneMap,
} from "../src/geocode.js";

const UOB_ONLY = [
  {
    lat: "1.370628",
    lon: "103.892276",
    name: "UOB",
    class: "amenity",
    type: "bank",
    display_name: "UOB, 80, Hougang Central, Singapore",
  },
];

const BUANGKOK_STATION = [
  {
    lat: "1.3829",
    lon: "103.8931",
    name: "Buangkok",
    class: "railway",
    type: "station",
    display_name: "Buangkok MRT Station, Singapore",
  },
];

describe("Nominatim MRT station preference", () => {
  afterEach(() => {
    clearOneMapPlaceCache();
    vi.unstubAllGlobals();
    delete process.env.ONEMAP_TOKEN;
    delete process.env.ONEMAP_EMAIL;
    delete process.env.ONEMAP_PASSWORD;
  });

  it("Buangkok MRT tries Buangkok station and rejects UOB-only first hit", async () => {
    const fetchImpl = vi.fn(async (input: RequestInfo | URL) => {
      const url = typeof input === "string" ? input : input.toString();
      if (!url.includes("nominatim")) {
        return new Response(JSON.stringify({ message: "Unauthorized" }), {
          status: 401,
        });
      }
      const q = decodeURIComponent(new URL(url).searchParams.get("q") ?? "");
      if (/buangkok\s+station/i.test(q) && !/mrt/i.test(q)) {
        return new Response(JSON.stringify(BUANGKOK_STATION), { status: 200 });
      }
      if (/buangkok/i.test(q)) {
        return new Response(JSON.stringify(UOB_ONLY), { status: 200 });
      }
      return new Response(JSON.stringify([]), { status: 200 });
    }) as typeof fetch;

    const hit = await resolveViaOneMap("Buangkok MRT", fetchImpl);
    expect(hit.ok).toBe(true);
    if (hit.ok) {
      expect(hit.source).toBe("nominatim");
      expect(hit.place.lat).toBeCloseTo(1.3829, 3);
      expect(hit.place.lng).toBeCloseTo(103.8931, 3);
    }
    expect(
      fetchImpl.mock.calls.some((c) => /buangkok[+\s]station/i.test(String(c[0]))),
    ).toBe(true);
  });

  it("OneMap MRT search skips non-station BUILDING rows", () => {
    const row = pickOneMapResultRow(
      [
        {
          LATITUDE: "1.3706",
          LONGITUDE: "103.8922",
          BUILDINGNAME: "UOB",
          ADDRESS: "80 HOUGANG CENTRAL",
        },
        {
          LATITUDE: "1.3829",
          LONGITUDE: "103.8931",
          BUILDINGNAME: "BUANGKOK MRT STATION",
          ADDRESS: "BUANGKOK GREEN",
        },
      ],
      "Buangkok MRT",
    );
    expect(row?.BUILDINGNAME).toMatch(/MRT STATION/i);
  });
});