import type { ExpresswayData, ExpresswayExit } from "./expressways.js";

export type TravelKm = "increasing" | "decreasing";

export interface ExpresswayDirectionWithTravel {
  label: string;
  terminus: string;
  exitOrder: string[];
  travelKm: TravelKm;
}

export interface ExpresswayExitWithDirections extends ExpresswayExit {
  /** Direction keys where this exit can be taken (Wikipedia / LTA access). */
  usableIn: string[];
  /** Same-chainage ordering when km ties (lower = earlier along travel). */
  tie?: number;
}

export type ExpresswayDataWithUsable = Omit<ExpresswayData, "directions" | "exits"> & {
  directions: Record<string, ExpresswayDirectionWithTravel>;
  exits: Record<string, ExpresswayExitWithDirections>;
};

export function computeDirectionExitOrder(
  data: ExpresswayDataWithUsable,
  dirKey: string,
): string[] {
  const dir = data.directions[dirKey];
  if (!dir) return [];
  const increasing = dir.travelKm === "increasing";

  const candidates = Object.entries(data.exits)
    .filter(([, ex]) => ex.usableIn.includes(dirKey))
    .map(([id, ex]) => ({
      id,
      km: ex.km,
      tie: ex.tie ?? 0,
    }));

  candidates.sort((a, b) => {
    if (a.km !== b.km) {
      return increasing ? a.km - b.km : b.km - a.km;
    }
    if (a.tie !== b.tie) return increasing ? a.tie - b.tie : b.tie - a.tie;
    return a.id.localeCompare(b.id, undefined, { numeric: true });
  });

  return candidates.map((c) => c.id);
}

export function validateExpresswayDirections(data: ExpresswayDataWithUsable): string[] {
  const errors: string[] = [];
  const dirKeys = Object.keys(data.directions);

  for (const [id, ex] of Object.entries(data.exits)) {
    if (!ex.usableIn?.length) {
      errors.push(`${data.code} exit ${id}: missing usableIn`);
      continue;
    }
    for (const key of ex.usableIn) {
      if (!data.directions[key]) {
        errors.push(`${data.code} exit ${id}: unknown usableIn direction ${key}`);
      }
    }
  }

  for (const dirKey of dirKeys) {
    const dir = data.directions[dirKey];
    if (!dir.travelKm) {
      errors.push(`${data.code} ${dirKey}: missing travelKm`);
    }
    const expected = computeDirectionExitOrder(data, dirKey);
    const actual = dir.exitOrder;
    if (expected.length !== actual.length) {
      errors.push(
        `${data.code} ${dirKey}: length ${actual.length} vs expected ${expected.length}`,
      );
    }
    for (let i = 0; i < Math.max(expected.length, actual.length); i++) {
      if (expected[i] !== actual[i]) {
        errors.push(
          `${data.code} ${dirKey}@${i}: got ${actual[i] ?? "∅"}, expected ${expected[i] ?? "∅"}`,
        );
        break;
      }
    }

    for (const exitId of actual) {
      const ex = data.exits[exitId];
      if (!ex) {
        errors.push(`${data.code} ${dirKey}: unknown exit ${exitId}`);
        continue;
      }
      if (!ex.usableIn.includes(dirKey)) {
        errors.push(`${data.code} ${dirKey}: exit ${exitId} not usable in this direction`);
      }
    }

    for (const [exitId, ex] of Object.entries(data.exits)) {
      if (ex.usableIn.includes(dirKey) && !actual.includes(exitId)) {
        errors.push(`${data.code} ${dirKey}: missing usable exit ${exitId}`);
      }
    }
  }

  return errors;
}