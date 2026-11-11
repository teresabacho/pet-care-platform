/**
 * Solver-agnostic VRPTW model for a single pet sitter's day.
 *
 * The same JSON is read by every solver (TypeScript greedy, Python OR-Tools), so:
 * - all times are integer seconds since 00:00 of the day;
 * - all distances are integer metres;
 * - the travel matrix is embedded in the instance, so a solver never calls OSRM and
 *   a run can be reproduced from the instance file alone.
 *
 * Matrix indexing: index 0 is the depot (the sitter's start), index i (1..n) is clients[i - 1].
 */

export const ROUTING_SCHEMA_VERSION = 1;

export interface GeoPoint {
  lat: number;
  lng: number;
}

/** Interval in seconds since 00:00. For a client it bounds the START of the service. */
export interface TimeWindow {
  start: number;
  end: number;
}

export interface RoutingDepot {
  id: string;
  location: GeoPoint;
  /** Sitter's shift: leaves no earlier than `start`, should be back by `end` (overtime otherwise). */
  shift: TimeWindow;
}

export interface RoutingClient {
  id: string;
  location: GeoPoint;
  timeWindow: TimeWindow;
  /** Walk / visit length in seconds. */
  serviceDuration: number;
  /** Free-form tags for analysis (e.g. residential area name). Solvers ignore it. */
  area?: string;
}

export type TravelMatrixSource = 'osrm' | 'manual' | 'haversine';

export interface TravelMatrix {
  /** durations[i][j] — travel time i → j in seconds. */
  durations: number[][];
  /** distances[i][j] — road distance i → j in metres. */
  distances: number[][];
  source: TravelMatrixSource;
  /** OSRM profile the matrix was built with ('car' | 'foot'), if any. */
  profile?: string;
}

export interface RoutingInstanceMeta {
  size: number;
  seed?: number;
  generator?: string;
  /** Generator scenario, e.g. 'overloaded' (default params) or 'realistic' (shorter walks). */
  scenario?: string;
  /** Map / OSRM provenance, copied into the experiment log. */
  dataset?: Record<string, string>;
  createdAt?: string;
}

export interface RoutingInstance {
  schemaVersion: number;
  id: string;
  meta: RoutingInstanceMeta;
  depot: RoutingDepot;
  clients: RoutingClient[];
  /** Whether the route ends back at the depot (counted in distance / time). */
  returnToDepot: boolean;
  matrix: TravelMatrix;
}

export interface RouteStop {
  clientId: string;
  /** Matrix index of the client (1..n). */
  index: number;
  arrival: number;
  serviceStart: number;
  serviceEnd: number;
  wait: number;
  /** Seconds the service started after the window end (0 when on time). */
  lateness: number;
  travelTimeFromPrev: number;
  distanceFromPrev: number;
}

export interface RouteMetrics {
  /** Total road distance in metres (including the return leg if `returnToDepot`). */
  totalDistance: number;
  /** Total driving / walking time in seconds. */
  totalTravelTime: number;
  totalWait: number;
  totalService: number;
  /** Number of clients whose service started after the window end. */
  violatedWindows: number;
  /** Sum of lateness over all clients, seconds. */
  totalLateness: number;
  maxLateness: number;
  departure: number;
  /** End of the day: arrival back at the depot, or end of the last service. */
  routeEnd: number;
  /** Seconds after the shift end. */
  overtime: number;
}

export interface SolverInfo {
  name: string;
  version: string;
  params?: Record<string, unknown>;
}

export interface RoutingSolution {
  schemaVersion: number;
  instanceId: string;
  solver: SolverInfo;
  /** Visit order as client ids. Every client appears exactly once. */
  order: string[];
  stops: RouteStop[];
  /** Arrival back at the depot, or null when `returnToDepot` is false. */
  returnArrival: number | null;
  metrics: RouteMetrics;
  /** Wall-clock solve time in milliseconds (excludes reading files / OSRM). */
  computeTimeMs: number;
}
