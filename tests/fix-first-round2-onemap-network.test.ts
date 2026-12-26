import { afterEach, describe, expect, it, vi } from "vitest";
import { clearOneMapPlaceCache, resolveViaOneMap } from "../src/geocode.js";

describe("OneMap network errors fall back to Nominatim", () => {
  afterEach(() => {
    clearOneMapPlaceCache();
    vi.unstubAllGlobals();
    delete process.env.ONEMAP_TOKEN;
    delete process.env.ONEMAP_EMAIL;
    delete process.env.ONEMAP_PASSWORD;
  });

  it("rejected OneMap fetch still resolves via Nominatim", async () => {
    process.env.ONEMAP_TOKEN = "test-token";

    const fetchImpl = vi.fn(async (input: RequestInfo | URL) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url.includes("onemap.gov.sg")) {
        throw new Error("network down");
      }
      if (url.includes("nominatim")) {
        return new Response(
          JSON.stringify([
            {
              lat: "1.3400",
              lon: "103.8200",
              class: "highway",
              type: "primary",
              name: "Lornie Highway",
              display_name: "Lornie Highway, Singapore",
            },
          ]),
          { status: 200 },
        );
      }
      return new Response("[]", { status: 404 });
    }) as typeof fetch;

    const hit = await resolveViaOneMap("Lornie Highway", fetchImpl);
    expect(hit.ok).toBe(true);
    if (hit.ok) {
      expect(hit.source).toBe("nominatim");
      expect(hit.place.label.toLowerCase()).toContain("lornie");
    }
  });
});