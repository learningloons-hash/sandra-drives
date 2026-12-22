import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const fixturesDir = join(dirname(fileURLToPath(import.meta.url)), "fixtures");

function load(name: string): unknown {
  return JSON.parse(readFileSync(join(fixturesDir, name), "utf8"));
}

export function createMockFetch(): typeof fetch {
  return async (input, init) => {
    const url = typeof input === "string" ? input : input.url;
  if (url.includes("routes.googleapis.com")) {
      return new Response(JSON.stringify(load("google-routes.json")), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    }
    if (url.includes("TrafficIncidents")) {
      return new Response(JSON.stringify(load("traffic-incidents.json")), {
        status: 200,
      });
    }
    if (url.includes("RoadWorks")) {
      return new Response(JSON.stringify(load("road-works.json")), { status: 200 });
    }
    if (url.includes("CarParkAvailability")) {
      return new Response(JSON.stringify(load("carparks.json")), { status: 200 });
    }
    return new Response("not found", { status: 404 });
  };
}