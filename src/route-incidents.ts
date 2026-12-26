import type { AppConfig } from "./config.js";
import {
  filterIncidentsAlongRoute,
  filterRoadWorksAlongRoute,
  formatIncidentForRoute,
  formatRoadWorkForRoute,
  limitRoadWorksForRouteSpeak,
  mergeRoadWorksByRoadName,
  getRoadWorks,
  getTrafficIncidents,
  type RouteEwDirection,
} from "./clients/lta-datamall.js";
import type { RouteLegStep } from "./clients/google-routes.js";
import { collectRoutePoints } from "./route-corridor.js";
const DEFAULT_CORRIDOR_M = 800;

export async function buildIncidentsOnRoute(
  config: AppConfig,
  steps: RouteLegStep[],
  expresswayCodes: string[],
  routeEwDirections: RouteEwDirection[],
  fetchImpl: typeof fetch,
  corridorM = DEFAULT_CORRIDOR_M,
): Promise<{
  corridorM: number;
  incidents: string[];
  roadWorks: string[];
}> {
  const [incidents, works] = await Promise.all([
    getTrafficIncidents(config, fetchImpl),
    getRoadWorks(config, fetchImpl),
  ]);
  const routePoints = collectRoutePoints(steps);

  const alongIncidents = filterIncidentsAlongRoute(
    incidents,
    routePoints,
    corridorM,
    expresswayCodes,
    routeEwDirections,
  ).map(formatIncidentForRoute);
  const alongWorks = limitRoadWorksForRouteSpeak(
    mergeRoadWorksByRoadName(
      filterRoadWorksAlongRoute(
        works,
        routePoints,
        corridorM,
        expresswayCodes,
      ),
    ),
  ).map(formatRoadWorkForRoute);

  return {
    corridorM,
    incidents: alongIncidents,
    roadWorks: alongWorks,
  };
}