import { describe, expect, it } from "vitest";
import { loadConfig } from "../src/config.js";
import { resolvePlaceQuery } from "../src/geocode.js";

const config = loadConfig();

describe("Lornie via landmark fast path", () => {
  it('resolves via "Lornie" to Lornie Highway not a condo', async () => {
    const hit = await resolvePlaceQuery("Lornie", config, async () =>
      new Response("should not call", { status: 500 }),
    );
    expect(hit?.label).toMatch(/Lornie Highway/i);
    expect(hit?.label).not.toMatch(/Lornie 18/i);
  });
});