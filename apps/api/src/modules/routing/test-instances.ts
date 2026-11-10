import { RoutingClient, RoutingInstance, TimeWindow } from './routing.types';

export const H = 3600;
export const MIN = 60;

/**
 * Hand-made instance on a line: every point has a position (in "units");
 * travel time = |Δpos| × 10 min, distance = |Δpos| × 1 km. Index 0 = depot at `depotPos`.
 */
export function lineInstance(
  clients: { pos: number; window?: TimeWindow; service?: number }[],
  options: {
    depotPos?: number;
    shift?: TimeWindow;
    returnToDepot?: boolean;
  } = {},
): RoutingInstance {
  const positions = [options.depotPos ?? 0, ...clients.map((c) => c.pos)];
  const durations = positions.map((a) =>
    positions.map((b) => Math.abs(a - b) * 10 * MIN),
  );
  const distances = positions.map((a) =>
    positions.map((b) => Math.abs(a - b) * 1000),
  );
  return manualInstance(
    clients.map((c) => ({ window: c.window, service: c.service })),
    durations,
    distances,
    options,
  );
}

/** Instance with an explicit matrix (index 0 = depot). */
export function manualInstance(
  clients: { window?: TimeWindow; service?: number }[],
  durations: number[][],
  distances: number[][] = durations,
  options: { shift?: TimeWindow; returnToDepot?: boolean } = {},
): RoutingInstance {
  const shift = options.shift ?? { start: 8 * H, end: 20 * H };
  const routingClients: RoutingClient[] = clients.map((c, i) => ({
    id: `c${i + 1}`,
    location: { lat: 49.84, lng: 24.03 },
    timeWindow: c.window ?? shift,
    serviceDuration: c.service ?? 30 * MIN,
  }));
  return {
    schemaVersion: 1,
    id: 'test',
    meta: { size: clients.length },
    depot: { id: 'depot', location: { lat: 49.84, lng: 24.03 }, shift },
    clients: routingClients,
    returnToDepot: options.returnToDepot ?? true,
    matrix: { durations, distances, source: 'manual' },
  };
}
