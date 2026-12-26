import { describe, expect, it } from "vitest";
import { pickNominatimHit } from "../src/geocode.js";

const UOB = {
  lat: "1.370628",
  lon: "103.892276",
  name: "UOB",
  class: "amenity",
  type: "bank",
  display_name: "UOB, Hougang Central",
};

const STATION = {
  lat: "1.3829",
  lon: "103.8931",
  name: "Buangkok",
  class: "railway",
  type: "station",
  display_name: "Buangkok station, Singapore",
};

describe("MRT station filter uses original query context", () => {
  it('picks station not UOB when mrtLrtContext is true for "Buangkok MRT" flow', () => {
    const hit = pickNominatimHit([UOB, STATION], true);
    expect(hit?.name).toBe("Buangkok");
    expect(hit?.class).toBe("railway");
  });

  it("returns first hit when not MRT context", () => {
    const hit = pickNominatimHit([UOB, STATION], false);
    expect(hit?.name).toBe("UOB");
  });
});