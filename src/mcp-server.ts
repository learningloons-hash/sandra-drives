import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import type { AppConfig } from "./config.js";
import { getNextExits } from "./expressways.js";
import { computeDrivingRoute } from "./clients/google-routes.js";
import {
  buildComparedRouteDetails,
  buildEtaComparisonSpeakable,
  buildRouteSummaryComparisonSpeakable,
  buildRouteSummaryFromSteps,
  dedupeRouteSummaries,
  extractPlaceName,
  orderedExpresswayCodesFromSummary,
} from "./route-summary.js";
import {
  filterIncidentsNear,
  filterRoadWorksNear,
  getCarparkAvailability,
  getRoadWorks,
  getTrafficIncidents,
  nearestCarparks,
  type IncidentNearMatch,
} from "./clients/lta-datamall.js";
import {
  dedupeIncidentsByMessage,
  incidentMatchesPlaceOnRoad,
  isExpresswayCode,
  normalizeIncidentDedupeKey,
  roadWorkDedupeKey,
} from "./lta-text-match.js";
import type { RoadWork } from "./clients/lta-datamall.js";
import { parseLatLng, formatDistance, collapseWhitespace } from "./geo.js";
import { buildIncidentsOnRoute } from "./route-incidents.js";
import {
  collectRoutePoints,
  minDistanceToRouteM,
} from "./route-corridor.js";
import {
  filterIncidentsAlongRoute,
  filterRoadWorksAlongRoute,
  formatIncidentForRoute,
  formatRoadWorkForRoute,
  limitRoadWorksForRouteSpeak,
  mergeRoadWorksByRoadName,
} from "./clients/lta-datamall.js";
import { resolvePlace } from "./places.js";
import {
  googleAddressForVia,
  humanizeRouteEndpoint,
  parseSingaporePostalCode,
  placeResolutionErrorMessage,
  resolvePlaceQuery,
  resolveViaOneMap,
  resolveViaWaypoint,
} from "./geocode.js";
import {
  defaultRouteWatchKey,
  diffRouteIncidentsForWatch,
  incidentLineId,
} from "./route-incident-watch.js";
import { SERVICE_NAME } from "./service-name.js";
import { speakableToolError, toSpeakableToolError } from "./tool-errors.js";
import type { IncidentSearchKind } from "./clients/lta-datamall.js";
import type { RouteWaypointResolved } from "./clients/google-routes.js";

const INCIDENTS_NEAR_SPEAK_CAP = 8;

function incidentNearKey(inc: IncidentNearMatch): string {
  return `${inc.Type}|${normalizeIncidentDedupeKey(inc.Message)}`;
}

/** Keep far road-name text hits when a full 2 km radius bubble would crowd them out. */
function capIncidentsPreservingFarRoadText(
  byRadius: IncidentNearMatch[],
  byText: IncidentNearMatch[],
  roadQuery: string,
  radiusM: number,
  cap = INCIDENTS_NEAR_SPEAK_CAP,
): IncidentNearMatch[] {
  const dedupedRadius = dedupeIncidentsByMessage(byRadius).sort(
    (a, b) =>
      (a.distanceM ?? Number.POSITIVE_INFINITY) -
      (b.distanceM ?? Number.POSITIVE_INFINITY),
  );
  const dedupedText = dedupeIncidentsByMessage(byText);
  const radiusKeys = new Set(dedupedRadius.map(incidentNearKey));

  const farRoadText = dedupedText.filter((inc) => {
    if (!incidentMatchesPlaceOnRoad(inc.Message, roadQuery)) return false;
    if (radiusKeys.has(incidentNearKey(inc))) return false;
    const d = inc.distanceM;
    return d === undefined || d > radiusM;
  });

  return dedupeIncidentsByMessage([...farRoadText, ...dedupedRadius]).slice(
    0,
    cap,
  );
}

function unionRoadWorks(...groups: RoadWork[][]): RoadWork[] {
  const seen = new Set<string>();
  const out: RoadWork[] = [];
  for (const group of groups) {
    for (const w of group) {
      const key = roadWorkDedupeKey(w);
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(w);
    }
  }
  return out;
}

async function buildViaRouteOptions(
  via: string | undefined,
  config: AppConfig,
  fetchImpl: typeof fetch,
): Promise<{
  options?: { via?: RouteWaypointResolved };
  viaLabel?: string;
  error?: string;
}> {
  if (!via?.trim()) return {};
  const viaT = via.trim();
  const viaResolved = await resolveViaWaypoint(viaT, config, fetchImpl);
  if (!viaResolved) {
    const fail = await resolveViaOneMap(viaT, fetchImpl);
    return {
      error: placeResolutionErrorMessage(
        viaT,
        fail.ok ? undefined : fail.failure,
      ),
    };
  }
  return {
    viaLabel: viaResolved.label,
    options: {
      via: {
        lat: viaResolved.lat,
        lng: viaResolved.lng,
        address: googleAddressForVia(viaT, viaResolved),
      },
    },
  };
}

export function createMcpServer(config: AppConfig, fetchImpl: typeof fetch = fetch): McpServer {
  const server = new McpServer({
    name: SERVICE_NAME,
    version: "0.1.0",
  });

  server.registerTool(
    "next_exits",
    {
      description:
        "Upcoming exits on a Singapore expressway in direction of travel. Distances are chainage-based unless noted incomplete.",
      inputSchema: {
        expressway: z
          .string()
          .describe("Expressway code e.g. KPE, MCE, CTE"),
        direction: z
          .string()
          .describe(
            "Direction of travel e.g. towards_tpe, towards_mce, northbound, TPE",
          ),
        after: z
          .string()
          .optional()
          .describe("Last exit passed (e.g. 2A, 5). Omit for first exits ahead."),
        limit: z
          .number()
          .min(1)
          .max(10)
          .optional()
          .describe("Max exits to return (default 5)"),
      },
    },
    async ({ expressway, direction, after, limit }) => {
      try {
        const result = getNextExits(expressway, direction, after, limit ?? 5);
        const text = [result.speakable, result.meta].filter(Boolean).join(" ");
        return {
          content: [{ type: "text" as const, text }],
        };
      } catch (err) {
        return speakableToolError(toSpeakableToolError(err, "Exit lookup"));
      }
    },
  );

  server.registerTool(
    "eta",
    {
      description:
        "Live driving ETA and distance (traffic-aware) via Google Routes API. Inputs: place names or lat,lng.",
      inputSchema: {
        from: z.string().describe("Origin place name or lat,lng"),
        to: z.string().describe("Destination place name or lat,lng"),
      },
    },
    async ({ from, to }) => {
      try {
        const fromT = collapseWhitespace(from);
        const toT = collapseWhitespace(to);
        const route = await computeDrivingRoute(config, fromT, toT, fetchImpl);
        const firstRoad = route.steps
          .map((s) => extractPlaceName(s.navigationInstruction?.instructions ?? ""))
          .find(Boolean);
        const fromLabel = await humanizeRouteEndpoint(
          fromT,
          config,
          fetchImpl,
          firstRoad,
        );
        const toLabel = await humanizeRouteEndpoint(toT, config, fetchImpl);
        const etaSummaries = dedupeRouteSummaries(
          route.alternatives.map((alt) =>
            buildRouteSummaryFromSteps(
              alt.steps,
              alt.durationMinutes,
              alt.distanceMeters,
              route.caveat,
            ),
          ),
        );
        const etaRouteInputs = etaSummaries.map((summary) => ({
          durationMinutes: summary.durationMinutes,
          distanceMeters: summary.distanceMeters,
          expressways: orderedExpresswayCodesFromSummary(summary),
        }));
        let etaText: string;
        if (etaRouteInputs.length <= 1) {
          const caveat = route.caveat ? ` ${route.caveat}` : "";
          etaText = `Driving: ${route.speakable} from ${fromLabel} to ${toLabel}.${caveat}`;
        } else {
          etaText = buildEtaComparisonSpeakable(
            etaRouteInputs,
            fromLabel,
            toLabel,
            route.caveat,
          );
        }
        return {
          content: [
            {
              type: "text" as const,
              text: etaText,
            },
          ],
        };
      } catch (err) {
        return speakableToolError(toSpeakableToolError(err, "Driving time"));
      }
    },
  );

  server.registerTool(
    "route_summary",
    {
      description:
        "Traffic-aware driving route overview (not turn-by-turn): short spoken summary of expressways and key exits; full step list is in the trailing JSON for the assistant only (do not read aloud). Same computeRoutes call as eta.",
      inputSchema: {
        from: z.string().describe("Origin place name or lat,lng"),
        to: z.string().describe("Destination place name or lat,lng"),
        via: z
          .string()
          .optional()
          .describe(
            "Optional waypoint (place name or lat,lng), e.g. Lornie, to route through that road.",
          ),
      },
    },
    async ({ from, to, via }) => {
      try {
        const fromT = collapseWhitespace(from);
        const toT = collapseWhitespace(to);
        const viaBuilt = await buildViaRouteOptions(via, config, fetchImpl);
        if (viaBuilt.error) return speakableToolError(viaBuilt.error);
        const route = await computeDrivingRoute(
          config,
          fromT,
          toT,
          fetchImpl,
          viaBuilt.options,
        );
        const firstRoad = route.steps
          .map((s) => extractPlaceName(s.navigationInstruction?.instructions ?? ""))
          .find(Boolean);
        const fromLabel = await humanizeRouteEndpoint(
          fromT,
          config,
          fetchImpl,
          firstRoad,
        );
        const toLabel = await humanizeRouteEndpoint(toT, config, fetchImpl);
        const viaNote =
          via?.trim() && viaBuilt.viaLabel ? ` Via ${viaBuilt.viaLabel}.` : "";
        const summaries = dedupeRouteSummaries(
          route.alternatives.map((alt) =>
            buildRouteSummaryFromSteps(
              alt.steps,
              alt.durationMinutes,
              alt.distanceMeters,
              route.caveat,
            ),
          ),
        );
        const summary = summaries[0]!;
        const ewCodes = [
          ...new Set(
            summary.events
              .map((e) => e.expressway)
              .filter((c): c is string => Boolean(c)),
          ),
        ];
        const routeEwDirections = (() => {
          const fromLegs = (summary.detail.expresswayLegs ?? [])
            .filter((leg) => leg.directionKey)
            .map((leg) => ({
              code: leg.expressway,
              directionKey: leg.directionKey!,
            }));
          if (fromLegs.length > 0) return fromLegs;
          const byEw = new Map<string, string>();
          for (const e of summary.events) {
            if (e.expressway && e.directionKey) {
              byEw.set(e.expressway, e.directionKey);
            }
          }
          return [...byEw.entries()].map(([code, directionKey]) => ({
            code,
            directionKey,
          }));
        })();
        summary.detail.incidentsOnRoute = await buildIncidentsOnRoute(
          config,
          route.steps,
          ewCodes,
          routeEwDirections,
          fetchImpl,
        );
        summary.detail.routes = buildComparedRouteDetails(summaries);
        const speakableBody = buildRouteSummaryComparisonSpeakable(
          summaries,
          route.caveat,
        );
        const head =
          parseLatLng(fromT) || parseLatLng(toT)
            ? `From ${fromLabel} to ${toLabel}.${viaNote} `
            : viaNote
              ? `${viaNote.trim()} `
              : "";
        const detailJson = JSON.stringify({
          ...summary.detail,
          via: viaBuilt.viaLabel ?? undefined,
        });
        return {
          content: [
            {
              type: "text" as const,
              text: `${head}${speakableBody}\n\n${detailJson}`,
            },
          ],
        };
      } catch (err) {
        return speakableToolError(toSpeakableToolError(err, "Route summary"));
      }
    },
  );

  server.registerTool(
    "incidents_near",
    {
      description:
        "Current LTA traffic incidents and approved road works near an area name, expressway, or coordinates.",
      inputSchema: {
        area_or_route: z
          .string()
          .optional()
          .describe(
            "e.g. KPE, Stadium, Indoor Stadium, or 1.302,103.875. Omit when using route_from and route_to.",
          ),
        radius_km: z
          .number()
          .min(0.5)
          .max(20)
          .optional()
          .describe("When using coordinates, search radius (default 2 km)"),
        route_from: z
          .string()
          .optional()
          .describe(
            "With route_to: filter to incidents/works along that cached driving route (no extra Google call).",
          ),
        route_to: z
          .string()
          .optional()
          .describe("See route_from."),
        route_corridor_m: z
          .number()
          .min(200)
          .max(3000)
          .optional()
          .describe("Max distance from route polyline (default 800 m)."),
        route_diff: z
          .boolean()
          .optional()
          .describe(
            "With route_from and route_to: return only new incidents/road works since the last check for route_watch_key (baseline records current items with 0 new).",
          ),
        route_watch_key: z
          .string()
          .optional()
          .describe(
            "Stable id for route_diff state (default derived from route endpoints and corridor).",
          ),
      },
    },
    async ({
      area_or_route,
      radius_km,
      route_from,
      route_to,
      route_corridor_m,
      route_diff,
      route_watch_key,
    }) => {
      try {
        const area = area_or_route?.trim() ?? "";
        const corridorM = route_corridor_m ?? 800;

        if (route_from?.trim() && route_to?.trim()) {
          const fromT = collapseWhitespace(route_from);
          const toT = collapseWhitespace(route_to);
          const route = await computeDrivingRoute(config, fromT, toT, fetchImpl);
          const [incidents, roadworks] = await Promise.all([
            getTrafficIncidents(config, fetchImpl),
            getRoadWorks(config, fetchImpl),
          ]);
          const routePoints = collectRoutePoints(route.steps);
          const routeSummary = buildRouteSummaryFromSteps(
            route.steps,
            route.durationMinutes,
            route.distanceMeters,
            route.caveat,
          );
          const ewCodes = [
            ...new Set(
              routeSummary.events
                .map((e) => e.expressway)
                .filter((c): c is string => Boolean(c)),
            ),
          ];
          const routeEwDirections = (() => {
            const fromLegs = (routeSummary.detail.expresswayLegs ?? [])
              .filter((leg) => leg.directionKey)
              .map((leg) => ({
                code: leg.expressway,
                directionKey: leg.directionKey!,
              }));
            if (fromLegs.length > 0) return fromLegs;
            const byEw = new Map<string, string>();
            for (const e of routeSummary.events) {
              if (e.expressway && e.directionKey) {
                byEw.set(e.expressway, e.directionKey);
              }
            }
            return [...byEw.entries()].map(([code, directionKey]) => ({
              code,
              directionKey,
            }));
          })();
          const onRouteIncidents = filterIncidentsAlongRoute(
            incidents,
            routePoints,
            corridorM,
            ewCodes,
            routeEwDirections,
          );
          const onRouteWorks = filterRoadWorksAlongRoute(
            roadworks,
            routePoints,
            corridorM,
            ewCodes,
          );
          const incidentLines = onRouteIncidents.map((inc) => ({
            id: incidentLineId(formatIncidentForRoute(inc)),
            text: formatIncidentForRoute(inc),
          }));
          const workLines = onRouteWorks.map((w) => ({
            id: incidentLineId(formatRoadWorkForRoute(w)),
            text: formatRoadWorkForRoute(w),
          }));

          if (route_diff) {
            const watchKey = defaultRouteWatchKey(
              fromT,
              toT,
              corridorM,
              route_watch_key,
            );
            const diff = diffRouteIncidentsForWatch(
              watchKey,
              incidentLines,
              workLines,
            );
            const meta = diff.meta;
            const prefix = `Route watch (${meta.mode}): ${meta.newIncidentCount + meta.newRoadWorkCount} new (${meta.totalActive} active on route).`;
            const parts: string[] = [prefix];
            for (const t of diff.newIncidents) parts.push(t);
            for (const t of diff.newRoadWorks) parts.push(t);
            if (
              meta.mode === "diff" &&
              diff.newIncidents.length === 0 &&
              diff.newRoadWorks.length === 0
            ) {
              parts.push("No new incidents or road works since last check.");
            }
            if (routePoints.length === 0) {
              parts.push(
                "Route step map pins unavailable; used expressway text matching only.",
              );
            }
            return {
              content: [
                {
                  type: "text" as const,
                  text: `${parts.join(" ")}\n\n${JSON.stringify({ routeWatch: meta })}`,
                },
              ],
            };
          }

          const speakWorks = limitRoadWorksForRouteSpeak(
            mergeRoadWorksByRoadName(onRouteWorks),
          );
          const parts: string[] = [];
          if (onRouteIncidents.length === 0 && speakWorks.length === 0) {
            parts.push(`No LTA incidents or road works matched the route from ${fromT} to ${toT}.`);
          } else {
            for (const inc of onRouteIncidents) {
              parts.push(formatIncidentForRoute(inc));
            }
            for (const w of speakWorks) {
              parts.push(formatRoadWorkForRoute(w));
            }
          }
          if (routePoints.length === 0) {
            parts.push(
              "Route step map pins unavailable; used expressway text matching only.",
            );
          }
          return {
            content: [{ type: "text" as const, text: parts.join(" ") }],
          };
        }

        if (!area) {
          return speakableToolError(
            "Need an area name, coordinates, or route_from and route_to.",
          );
        }

        const [incidents, roadworks] = await Promise.all([
          getTrafficIncidents(config, fetchImpl),
          getRoadWorks(config, fetchImpl),
        ]);

        const radiusM = (radius_km ?? 2) * 1000;

        if (isExpresswayCode(area)) {
          const textForSearch = area.toUpperCase();
          const nearIncidents = filterIncidentsNear(
            incidents,
            textForSearch,
            undefined,
            radiusM,
            "expressway",
          ).slice(0, 8);
          const roadWorksResult = filterRoadWorksNear(
            roadworks,
            textForSearch,
            undefined,
            radiusM,
            undefined,
            "expressway",
          );
          const nearWorks = roadWorksResult.matches;
          const parts: string[] = [];
          if (nearIncidents.length === 0 && nearWorks.length === 0) {
            parts.push(`No LTA incidents or road works matched ${textForSearch}.`);
          } else {
            for (const inc of nearIncidents) {
              const short = inc.Message.replace(
                /^\(\d+\/\d+\)\d{1,2}:\d{2}\s*/,
                "",
              );
              parts.push(`${inc.Type}: ${short}`);
            }
            for (const w of nearWorks) {
              parts.push(`Road works on ${w.RoadName} until ${w.EndDate}.`);
            }
          }
          return {
            content: [{ type: "text" as const, text: parts.join(" ") }],
          };
        }

        const coords = parseLatLng(area);
        const resolved =
          coords === null
            ? await resolvePlaceQuery(area, config, fetchImpl)
            : null;
        const place =
          coords === null ? (resolved ?? resolvePlace(area)) : null;
        const anchor =
          coords ??
          (place && Number.isFinite(place.lat) && Number.isFinite(place.lng)
            ? { lat: place.lat, lng: place.lng }
            : undefined);

        if (coords === null && !anchor && parseSingaporePostalCode(area)) {
          const fail = await resolveViaOneMap(area, fetchImpl);
          return speakableToolError(
            placeResolutionErrorMessage(area, fail.ok ? undefined : fail.failure),
          );
        }

        let searchKind: IncidentSearchKind;
        let textForSearch: string;

        if (anchor && place) {
          searchKind = "place_with_anchor";
          textForSearch = place.label;
        } else if (coords) {
          searchKind = "geo_only";
          const rev = await humanizeRouteEndpoint(area, config, fetchImpl);
          textForSearch =
            rev !== area && !parseLatLng(rev) ? rev : "";
        } else {
          searchKind = "free_text";
          textForSearch = place ? place.label : area;
        }

        const areaLabel =
          coords !== null
            ? await humanizeRouteEndpoint(area, config, fetchImpl)
            : place?.label ?? area;

        let nearIncidents: IncidentNearMatch[];
        let roadWorksResult: ReturnType<typeof filterRoadWorksNear>;

        if (searchKind === "place_with_anchor" && anchor) {
          const roadQuery = area;
          const byRadiusIncidents = filterIncidentsNear(
            incidents,
            textForSearch,
            anchor,
            radiusM,
            "place_with_anchor",
          );
          const byTextIncidents = filterIncidentsNear(
            incidents,
            roadQuery,
            anchor,
            radiusM,
            "free_text",
          );
          nearIncidents = capIncidentsPreservingFarRoadText(
            byRadiusIncidents,
            byTextIncidents,
            roadQuery,
            radiusM,
          );

          const byRadiusWorks = filterRoadWorksNear(
            roadworks,
            textForSearch,
            anchor,
            radiusM,
            undefined,
            "place_with_anchor",
          );
          const byTextWorks = filterRoadWorksNear(
            roadworks,
            roadQuery,
            anchor,
            radiusM,
            undefined,
            "free_text",
          );
          const mergedWorks = unionRoadWorks(
            byRadiusWorks.matches,
            byTextWorks.matches,
          );
          roadWorksResult = {
            matches: mergedWorks,
            geoAvailableInFeed:
              byRadiusWorks.geoAvailableInFeed ||
              byTextWorks.geoAvailableInFeed,
            usedGeoFilter: byRadiusWorks.usedGeoFilter,
          };
        } else {
          nearIncidents = filterIncidentsNear(
            incidents,
            textForSearch,
            anchor ?? undefined,
            radiusM,
            searchKind,
          ).slice(0, 8);

          roadWorksResult = filterRoadWorksNear(
            roadworks,
            textForSearch,
            anchor ?? undefined,
            radiusM,
            undefined,
            searchKind,
          );
        }
        const nearWorks = roadWorksResult.matches;

        const parts: string[] = [];
        if (nearIncidents.length === 0 && nearWorks.length === 0) {
          parts.push(`No LTA incidents or road works matched ${areaLabel}.`);
        } else {
          for (const inc of nearIncidents) {
            const short = inc.Message.replace(/^\(\d+\/\d+\)\d{1,2}:\d{2}\s*/, "");
            const dist =
              inc.distanceM !== undefined
                ? ` (${formatDistance(inc.distanceM)} away)`
                : "";
            parts.push(`${inc.Type}: ${short}${dist}`);
          }
          for (const w of nearWorks) {
            parts.push(`Road works on ${w.RoadName} until ${w.EndDate}.`);
          }
        }

        const listedRoadworkIncidents = nearIncidents.some(
          (inc) => inc.Type.toLowerCase() === "roadwork",
        );
        if (
          anchor &&
          !roadWorksResult.geoAvailableInFeed &&
          nearWorks.length === 0 &&
          !listedRoadworkIncidents
        ) {
          parts.push(
            "Road-works registry has no map pins here; name an expressway or road.",
          );
        } else if (
          anchor &&
          roadWorksResult.geoAvailableInFeed &&
          roadWorksResult.usedGeoFilter &&
          nearWorks.length === 0 &&
          nearIncidents.length > 0
        ) {
          parts.push("No road works within range of that point.");
        }

        return {
          content: [{ type: "text" as const, text: parts.join(" ") }],
        };
      } catch (err) {
        return speakableToolError(toSpeakableToolError(err, "Traffic incidents"));
      }
    },
  );

  server.registerTool(
    "carpark_availability",
    {
      description:
        "Nearest LTA DataMall carparks with available lots (cars by default).",
      inputSchema: {
        near: z.string().describe("Place name, or lat,lng"),
        lot_type: z
          .enum(["C", "H", "Y"])
          .optional()
          .describe("C cars, H heavy, Y motorcycles (default C)"),
        limit: z.number().min(1).max(10).optional(),
      },
    },
    async ({ near, lot_type, limit }) => {
      try {
        const placeInput = near.trim();
        if (!placeInput) {
          return speakableToolError("Need a place name or coordinates.");
        }

        const lots = await getCarparkAvailability(config, fetchImpl);
        const coords = parseLatLng(placeInput);
        const resolved =
          coords === null
            ? await resolvePlaceQuery(placeInput, config, fetchImpl)
            : null;
        const place =
          coords === null ? (resolved ?? resolvePlace(placeInput)) : null;
        if (
          !coords &&
          (!place ||
            !Number.isFinite(place.lat) ||
            !Number.isFinite(place.lng))
        ) {
          const fail = await resolveViaOneMap(placeInput, fetchImpl);
          return speakableToolError(
            placeResolutionErrorMessage(
              placeInput,
              fail.ok ? undefined : fail.failure,
            ),
          );
        }
        const { lat, lng } = coords ?? place!;
        const { carparks: nearest, onlyFullNearby } = nearestCarparks(
          lots,
          lat,
          lng,
          limit ?? 5,
          lot_type ?? "C",
        );

        if (nearest.length === 0) {
          return {
            content: [
              {
                type: "text" as const,
                text: `No carparks with ${lot_type ?? "C"} lots found near ${placeInput}.`,
              },
            ],
          };
        }

        const speak = nearest
          .map(
            (c) =>
              `${c.Development} (${c.CarParkID}): ${c.AvailableLots} ${c.LotType} lots, ${formatDistance(c.distanceM)} away`,
          )
          .join("; ");
        const fullNote = onlyFullNearby
          ? " Nearest carparks report zero lots available."
          : "";

        return {
          content: [{ type: "text" as const, text: `${speak}${fullNote}` }],
        };
      } catch (err) {
        return speakableToolError(toSpeakableToolError(err, "Carpark lookup"));
      }
    },
  );

  return server;
}