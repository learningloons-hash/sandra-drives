import { describe, expect, it } from "vitest";
import {
  isNilBuildingName,
  placeFromOneMapRow,
  googleAddressForVia,
} from "../src/geocode.js";
import { normalizePlaceKey } from "../src/geo.js";
import { messageMatchesSearchTerms } from "../src/expressway-aliases.js";

describe("OneMap NIL building names", () => {
  it("does not use BUILDING NIL as label or via address", () => {
    const a = placeFromOneMapRow(
      {
        LATITUDE: "1.2802",
        LONGITUDE: "103.8503",
        BUILDING: "NIL",
        BLK_NO: "5",
        ROAD_NAME: "MANILA STREET",
        POSTAL: "058308",
      },
      "5 Manila Street",
    );
    const b = placeFromOneMapRow(
      {
        LATITUDE: "1.2810",
        LONGITUDE: "103.8510",
        BUILDING: "NIL",
        BLK_NO: "12",
        ROAD_NAME: "NORTH BRIDGE ROAD",
        POSTAL: "188655",
      },
      "12 North Bridge",
    );
    expect(a?.label).toBe("5 MANILA STREET");
    expect(b?.label).toBe("12 NORTH BRIDGE ROAD");
    expect(a?.label).not.toMatch(/^nil/i);
    expect(normalizePlaceKey(a!.label)).not.toBe(normalizePlaceKey(b!.label));
    expect(googleAddressForVia("via", a!)).toBe("5 MANILA STREET, Singapore");
    expect(isNilBuildingName("NIL")).toBe(true);
    expect(
      messageMatchesSearchTerms("ROADWORK ON MANILA STREET", ["MANILA STREET"]),
    ).toBe(true);
    expect(isNilBuildingName(a!.label)).toBe(false);
  });
});