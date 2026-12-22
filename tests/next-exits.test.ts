import { describe, expect, it } from "vitest";
import {
  getNextExits,
  loadExpressway,
  listExpresswayCodes,
  resolveDirectionKey,
} from "../src/expressways.js";

describe("next_exits data", () => {
  it("lists exits after KPE 2A northbound", () => {
    const { lines, speakable } = getNextExits("KPE", "towards_tpe", "2A", 3);
    expect(lines[0]?.exit).toBe("2B");
    expect(lines[1]?.exit).toBe("3");
    expect(speakable).toContain("KPE");
    expect(speakable).toContain("Exit 2B");
  });

  it("southbound KPE uses chainage distance when km decreases", () => {
    const { lines } = getNextExits("KPE", "towards_mce", "10", 1);
    expect(lines[0]?.exit).toBe("9A");
    expect(lines[0]?.distanceHint).toMatch(/^in /);
    expect(lines[0]?.distanceHint).not.toBe("just ahead");
  });

  it("loads PIE westbound exits", () => {
    const { lines } = getNextExits("PIE", "towards_tuas", undefined, 2);
    expect(lines[0]?.exit).toBe("1");
    expect(lines[1]?.exit).toBe("2");
  });

  it("reports missing expressway dataset", () => {
    const { speakable } = getNextExits("NSC", "north", undefined, 3);
    expect(speakable).toMatch(/No exit dataset/);
  });

  it("accepts compass direction phrases per expressway", () => {
    expect(resolveDirectionKey(loadExpressway("PIE")!, "westbound")).toBe(
      "towards_tuas",
    );
    expect(resolveDirectionKey(loadExpressway("AYE")!, "eastbound")).toBe(
      "towards_mce",
    );
    expect(resolveDirectionKey(loadExpressway("CTE")!, "southbound")).toBe(
      "towards_aye",
    );
    expect(resolveDirectionKey(loadExpressway("SLE")!, "northbound")).toBe(
      "towards_bke",
    );
    expect(resolveDirectionKey(loadExpressway("KJE")!, "westbound")).toBe(
      "towards_pie",
    );
    expect(getNextExits("MCE", "westbound", undefined, 1).lines[0]?.exit).toBe(
      "3",
    );
    expect(resolveDirectionKey(loadExpressway("KJE")!, "southbound")).toBe(
      "towards_pie",
    );
    expect(resolveDirectionKey(loadExpressway("MCE")!, "changi")).toBe(
      "towards_kpe",
    );
    expect(resolveDirectionKey(loadExpressway("KPE")!, "towards Tampines")).toBe(
      "towards_tpe",
    );
    expect(getNextExits("MCE", "eastbound", undefined, 1).lines[0]?.exit).toBe(
      "2",
    );
  });

  it("partial datasets speak a warning", () => {
    const { speakable } = getNextExits("PIE", "westbound", undefined, 1);
    expect(speakable).toMatch(/partial/i);
  });

  it("does not duplicate gap notes when no further exits", () => {
    const { speakable, meta } = getNextExits("AYE", "westbound", "24", 3);
    expect(speakable).toMatch(/No further exits/);
    expect(speakable).toMatch(/Note:/);
    expect(meta).not.toMatch(/Note:/);
    const joined = [speakable, meta].filter(Boolean).join(" ");
    const noteCount = (joined.match(/Note:/g) ?? []).length;
    expect(noteCount).toBe((speakable.match(/Note:/g) ?? []).length);
  });

  it("omits direction-restricted exits from opposite lists", () => {
    const pieWb = loadExpressway("PIE")!.directions.towards_tuas.exitOrder;
    expect(pieWb).not.toContain("4A");
    expect(pieWb).not.toContain("18");
    expect(pieWb).toContain("12");

    const pieEb = loadExpressway("PIE")!.directions.towards_changi.exitOrder;
    expect(pieEb).not.toContain("12");
    expect(pieEb).toContain("18");

    const cteNb = loadExpressway("CTE")!.directions.towards_sle.exitOrder;
    expect(cteNb).not.toContain("1A");
    expect(cteNb).toContain("12A");

    const cteSb = loadExpressway("CTE")!.directions.towards_aye.exitOrder;
    expect(cteSb).not.toContain("12A");
    expect(cteSb).toContain("1A");
  });

});