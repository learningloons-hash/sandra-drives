import { describe, expect, it } from "vitest";
import {
  computeDirectionExitOrder,
  validateExpresswayDirections,
  type ExpresswayDataWithUsable,
} from "../src/expressway-direction-order.js";
import { listExpresswayCodes, loadExpressway } from "../src/expressways.js";

function asUsable(code: string): ExpresswayDataWithUsable {
  const data = loadExpressway(code);
  if (!data) throw new Error(`missing ${code}`);
  return data as unknown as ExpresswayDataWithUsable;
}

describe("expressway usableIn / exitOrder", () => {
  it("every dataset passes direction validation", () => {
    const allErrors: string[] = [];
    for (const code of listExpresswayCodes()) {
      allErrors.push(...validateExpresswayDirections(asUsable(code)));
    }
    expect(allErrors).toEqual([]);
  });

  it("matches reported Wikipedia fixes (spot checks)", () => {
    const pie = asUsable("PIE");
    expect(pie.directions.towards_changi.exitOrder).not.toContain("27");
    expect(pie.directions.towards_tuas.exitOrder).toContain("27");

    const aye = asUsable("AYE");
    expect(aye.directions.towards_tuas.exitOrder.slice(0, 2)).toEqual(["1A", "2A"]);
    expect(aye.directions.towards_tuas.exitOrder).not.toContain("10B");
    expect(aye.directions.towards_mce.exitOrder).not.toContain("10A");

    const sle = asUsable("SLE");
    expect(sle.directions.towards_bke.exitOrder[0]).toBe("1");
    expect(sle.directions.towards_cte.exitOrder[0]).toBe("11");

    const kpe = asUsable("KPE");
    expect(kpe.directions.towards_tpe.exitOrder).not.toContain("1");

    const bke = asUsable("BKE");
    expect(bke.directions.towards_pie.exitOrder).not.toContain("10A");

    const mce = asUsable("MCE");
    expect(mce.directions.towards_aye.exitOrder).toEqual(["3", "1"]);
    expect(mce.directions.towards_kpe.exitOrder).toEqual(["2", "5"]);

    expect(pie.directions.towards_tuas.exitOrder).toContain("3A");
    expect(pie.directions.towards_changi.exitOrder).toContain("3B");
    expect(pie.directions.towards_changi.exitOrder).not.toContain("16");
    expect(pie.directions.towards_tuas.exitOrder).not.toContain("16A");

    const tpe = asUsable("TPE");
    expect(tpe.directions.towards_sle.exitOrder).toContain("6");
    expect(tpe.directions.towards_changi.exitOrder).toContain("7A");
    expect(tpe.directions.towards_changi.exitOrder).not.toContain("6");

    expect(kpe.directions.towards_tpe.exitOrder).toContain("9B");
    expect(kpe.directions.towards_mce.exitOrder).not.toContain("9B");

    const ecp = asUsable("ECP");
    expect(ecp.directions.towards_city.exitOrder).toContain("14A");
    expect(ecp.directions.towards_changi.exitOrder).not.toContain("14A");
  });

  it("computeDirectionExitOrder agrees with stored exitOrder", () => {
    for (const code of listExpresswayCodes()) {
      const data = asUsable(code);
      for (const dirKey of Object.keys(data.directions)) {
        expect(computeDirectionExitOrder(data, dirKey)).toEqual(
          data.directions[dirKey].exitOrder,
        );
      }
    }
  });
});