import { evaluateRoute } from './evaluate-route';
import {
  ROUTING_SCHEMA_VERSION,
  RoutingInstance,
  RoutingSolution,
} from './routing.types';

export const GREEDY_SOLVER_VERSION = '1.0.0';

/**
 * How the greedy heuristic ranks the feasible candidates:
 * - `nearest`  — shortest travel time from the current position (classic nearest neighbour);
 * - `earliest` — earliest possible service start (travel + waiting), ties by travel time.
 *   It avoids driving to a close client whose window opens hours later.
 */
export type GreedyCriterion = 'nearest' | 'earliest';

export interface GreedyOptions {
  criterion?: GreedyCriterion;
}

/**
 * Greedy VRPTW baseline for one sitter.
 *
 * At each step, from the current position and time:
 * 1. a client is feasible if the sitter can arrive no later than its window end;
 * 2. among feasible clients pick the best by `criterion`;
 * 3. if none is feasible, pick the one with the smallest lateness (ties: travel time) —
 *    the violation is counted, the client is still served;
 * 4. arriving early means waiting until the window opens.
 * Ties are broken by matrix index, so the result is deterministic.
 */
export function solveGreedy(
  instance: RoutingInstance,
  options: GreedyOptions = {},
): RoutingSolution {
  const criterion = options.criterion ?? 'nearest';
  const startedAt = process.hrtime.bigint();
  const order = greedyOrder(instance, criterion);
  const evaluation = evaluateRoute(instance, order);
  const computeTimeMs = Number(process.hrtime.bigint() - startedAt) / 1e6;

  return {
    schemaVersion: ROUTING_SCHEMA_VERSION,
    instanceId: instance.id,
    solver: {
      name: `greedy-${criterion}`,
      version: GREEDY_SOLVER_VERSION,
      params: { criterion },
    },
    order: order.map((i) => instance.clients[i - 1].id),
    stops: evaluation.stops,
    returnArrival: evaluation.returnArrival,
    metrics: evaluation.metrics,
    computeTimeMs,
  };
}

/** Visit order as matrix indices (1..n). */
export function greedyOrder(
  instance: RoutingInstance,
  criterion: GreedyCriterion,
): number[] {
  const { durations, distances } = instance.matrix;
  const unvisited = new Set(instance.clients.map((_, i) => i + 1));
  const order: number[] = [];
  let current = 0;
  let time = instance.depot.shift.start;

  while (unvisited.size > 0) {
    let best: Candidate | null = null;
    let bestLate: Candidate | null = null;

    for (const index of unvisited) {
      const client = instance.clients[index - 1];
      const travel = durations[current][index];
      const arrival = time + travel;
      const candidate: Candidate = {
        index,
        travel,
        distance: distances[current][index],
        serviceStart: Math.max(arrival, client.timeWindow.start),
        lateness: Math.max(0, arrival - client.timeWindow.end),
      };
      if (candidate.lateness === 0) {
        if (!best || isBetter(candidate, best, criterion)) best = candidate;
      } else if (!bestLate || isLessLate(candidate, bestLate)) {
        bestLate = candidate;
      }
    }

    const chosen = (best ?? bestLate) as Candidate;
    order.push(chosen.index);
    unvisited.delete(chosen.index);
    time =
      chosen.serviceStart + instance.clients[chosen.index - 1].serviceDuration;
    current = chosen.index;
  }
  return order;
}

interface Candidate {
  index: number;
  travel: number;
  distance: number;
  serviceStart: number;
  lateness: number;
}

function isBetter(
  a: Candidate,
  b: Candidate,
  criterion: GreedyCriterion,
): boolean {
  const keysA =
    criterion === 'nearest'
      ? [a.travel, a.distance, a.index]
      : [a.serviceStart, a.travel, a.index];
  const keysB =
    criterion === 'nearest'
      ? [b.travel, b.distance, b.index]
      : [b.serviceStart, b.travel, b.index];
  return lexLess(keysA, keysB);
}

function isLessLate(a: Candidate, b: Candidate): boolean {
  return lexLess(
    [a.lateness, a.travel, a.index],
    [b.lateness, b.travel, b.index],
  );
}

function lexLess(a: number[], b: number[]): boolean {
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return a[i] < b[i];
  }
  return false;
}
