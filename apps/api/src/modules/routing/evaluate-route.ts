import { RouteMetrics, RouteStop, RoutingInstance } from './routing.types';

export interface RouteEvaluation {
  stops: RouteStop[];
  returnArrival: number | null;
  metrics: RouteMetrics;
}

/**
 * Simulates the sitter's day for a fixed visit order and computes all metrics.
 * Every solver's order is scored by this one function, so the comparison is fair.
 *
 * Time-window rules (soft windows):
 * - the window bounds the START of service;
 * - early arrival → the sitter waits until `timeWindow.start`;
 * - late arrival → the service still happens, lateness = start − `timeWindow.end`;
 * - the sitter leaves the depot just in time for the first client (never before the shift start),
 *   so waiting at the first stop is not counted as idle time.
 *
 * @param order matrix indices of clients (1..n), each exactly once
 */
export function evaluateRoute(
  instance: RoutingInstance,
  order: number[],
): RouteEvaluation {
  assertPermutation(instance, order);
  const { durations, distances } = instance.matrix;
  const shift = instance.depot.shift;

  let departure = shift.start;
  if (order.length > 0) {
    const first = instance.clients[order[0] - 1];
    departure = Math.max(
      shift.start,
      first.timeWindow.start - durations[0][order[0]],
    );
  }

  const stops: RouteStop[] = [];
  let time = departure;
  let prev = 0;
  for (const index of order) {
    const client = instance.clients[index - 1];
    const travel = durations[prev][index];
    const arrival = time + travel;
    const serviceStart = Math.max(arrival, client.timeWindow.start);
    const serviceEnd = serviceStart + client.serviceDuration;
    stops.push({
      clientId: client.id,
      index,
      arrival,
      serviceStart,
      serviceEnd,
      wait: serviceStart - arrival,
      lateness: Math.max(0, serviceStart - client.timeWindow.end),
      travelTimeFromPrev: travel,
      distanceFromPrev: distances[prev][index],
    });
    time = serviceEnd;
    prev = index;
  }

  let totalDistance = stops.reduce((sum, s) => sum + s.distanceFromPrev, 0);
  let totalTravelTime = stops.reduce((sum, s) => sum + s.travelTimeFromPrev, 0);
  let returnArrival: number | null = null;
  let routeEnd = time;
  if (instance.returnToDepot && order.length > 0) {
    totalDistance += distances[prev][0];
    totalTravelTime += durations[prev][0];
    returnArrival = time + durations[prev][0];
    routeEnd = returnArrival;
  }

  const late = stops.filter((s) => s.lateness > 0);
  return {
    stops,
    returnArrival,
    metrics: {
      totalDistance,
      totalTravelTime,
      totalWait: stops.reduce((sum, s) => sum + s.wait, 0),
      totalService: stops.reduce(
        (sum, s) => sum + (s.serviceEnd - s.serviceStart),
        0,
      ),
      violatedWindows: late.length,
      totalLateness: late.reduce((sum, s) => sum + s.lateness, 0),
      maxLateness: late.reduce((max, s) => Math.max(max, s.lateness), 0),
      departure,
      routeEnd,
      overtime: Math.max(0, routeEnd - shift.end),
    },
  };
}

function assertPermutation(instance: RoutingInstance, order: number[]): void {
  const n = instance.clients.length;
  const seen = new Set(order);
  const valid =
    order.length === n &&
    seen.size === n &&
    order.every((i) => Number.isInteger(i) && i >= 1 && i <= n);
  if (!valid) {
    throw new Error(
      `Route must visit each of the ${n} clients exactly once (indices 1..${n})`,
    );
  }
}
