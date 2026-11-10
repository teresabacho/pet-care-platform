import { ResidentialArea } from './lviv-areas';
import {
  GeoPoint,
  ROUTING_SCHEMA_VERSION,
  RoutingClient,
  RoutingDepot,
  RoutingInstance,
  TimeWindow,
  TravelMatrix,
} from './routing.types';

export const DAY_GENERATOR_VERSION = '1.0.0';

const MINUTE = 60;
const HOUR = 3600;

export interface DayGeneratorConfig {
  size: number;
  seed: number;
  areas: ResidentialArea[];
  /** Sitter's shift, seconds since 00:00. Default 08:00–21:00. */
  shift?: TimeWindow;
  /** Walk lengths to choose from, minutes. Default 30 / 45 / 60. */
  serviceDurationsMin?: number[];
  /** Window widths to choose from, minutes. Default 60 / 120 / 180. */
  windowWidthsMin?: number[];
  /** Window starts are aligned to this step, minutes. Default 30. */
  windowStepMin?: number;
  returnToDepot?: boolean;
}

/** A generated day before snapping and matrix: raw sampled points. */
export interface DayDraft {
  id: string;
  seed: number;
  size: number;
  depot: RoutingDepot;
  clients: RoutingClient[];
  returnToDepot: boolean;
}

export interface SnapResult {
  location: GeoPoint;
  /** Metres between the sampled and the snapped point. */
  distance: number;
}

export interface BuildInstanceDeps {
  /** Snaps a point onto the road graph (OSRM /nearest). Identity when omitted. */
  snap?: (point: GeoPoint) => Promise<SnapResult>;
  /** Builds the full matrix for [depot, ...clients] (OSRM /table). */
  matrix: (points: GeoPoint[]) => Promise<TravelMatrix>;
  dataset?: Record<string, string>;
}

/** mulberry32 — small, fast, deterministic PRNG. Returns floats in [0, 1). */
export function createRng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Uniform point in a disc of `radius` metres around `center` (equirectangular approximation). */
export function randomPointInArea(
  rng: () => number,
  area: ResidentialArea,
): GeoPoint {
  const r = area.radius * Math.sqrt(rng());
  const theta = 2 * Math.PI * rng();
  const metresPerDegLat = 111_320;
  const metresPerDegLng = 111_320 * Math.cos((area.center.lat * Math.PI) / 180);
  return {
    lat: round6(area.center.lat + (r * Math.sin(theta)) / metresPerDegLat),
    lng: round6(area.center.lng + (r * Math.cos(theta)) / metresPerDegLng),
  };
}

/**
 * Deterministic synthetic day: the same config (incl. seed) always yields the same draft.
 *
 * - depot = sitter's home, a random point in a random area;
 * - each client: random area → random point, walk length from `serviceDurationsMin`,
 *   window width from `windowWidthsMin`, window start on a `windowStepMin` grid such that
 *   a service started at the window end still finishes before the shift end.
 */
export function generateDayDraft(config: DayGeneratorConfig): DayDraft {
  if (config.size < 1) throw new Error('size must be >= 1');
  if (config.areas.length === 0) throw new Error('areas must not be empty');

  const shift = config.shift ?? { start: 8 * HOUR, end: 21 * HOUR };
  const durations = config.serviceDurationsMin ?? [30, 45, 60];
  const widths = config.windowWidthsMin ?? [60, 120, 180];
  const step = (config.windowStepMin ?? 30) * MINUTE;
  const rng = createRng(config.seed);
  const pick = <T>(items: T[]): T => items[Math.floor(rng() * items.length)];

  const depotArea = pick(config.areas);
  const depot: RoutingDepot = {
    id: 'depot',
    location: randomPointInArea(rng, depotArea),
    shift,
  };

  const clients: RoutingClient[] = [];
  for (let i = 0; i < config.size; i++) {
    const area = pick(config.areas);
    const serviceDuration = pick(durations) * MINUTE;
    const width = pick(widths) * MINUTE;
    const latestStart = shift.end - serviceDuration - width;
    if (latestStart < shift.start)
      throw new Error('shift is too short for the window / service lengths');
    const slots = Math.floor((latestStart - shift.start) / step) + 1;
    const start = shift.start + Math.floor(rng() * slots) * step;
    clients.push({
      id: `c${String(i + 1).padStart(2, '0')}`,
      location: randomPointInArea(rng, area),
      timeWindow: { start, end: start + width },
      serviceDuration,
      area: area.name,
    });
  }

  return {
    id: `lviv-n${config.size}-s${config.seed}`,
    seed: config.seed,
    size: config.size,
    depot,
    clients,
    returnToDepot: config.returnToDepot ?? true,
  };
}

/** Snaps all points and attaches the travel matrix → a solver-ready instance. */
export async function buildInstance(
  draft: DayDraft,
  deps: BuildInstanceDeps,
): Promise<RoutingInstance> {
  const snap =
    deps.snap ?? (async (location: GeoPoint) => ({ location, distance: 0 }));
  const depotLocation = (await snap(draft.depot.location)).location;
  const clients: RoutingClient[] = [];
  for (const client of draft.clients) {
    clients.push({
      ...client,
      location: (await snap(client.location)).location,
    });
  }
  const matrix = await deps.matrix([
    depotLocation,
    ...clients.map((c) => c.location),
  ]);
  const n = clients.length + 1;
  if (matrix.durations.length !== n || matrix.distances.length !== n) {
    throw new Error(`matrix must be ${n}x${n}`);
  }

  return {
    schemaVersion: ROUTING_SCHEMA_VERSION,
    id: draft.id,
    meta: {
      size: draft.size,
      seed: draft.seed,
      generator: `day-generator@${DAY_GENERATOR_VERSION}`,
      dataset: deps.dataset,
    },
    depot: { ...draft.depot, location: depotLocation },
    clients,
    returnToDepot: draft.returnToDepot,
    matrix,
  };
}

function round6(value: number): number {
  return Math.round(value * 1e6) / 1e6;
}
