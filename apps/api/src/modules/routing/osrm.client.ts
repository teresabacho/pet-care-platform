import { GeoPoint, TravelMatrix } from './routing.types';

export type FetchLike = (
  url: string,
) => Promise<{ ok: boolean; status: number; json(): Promise<unknown> }>;

export interface OsrmClientOptions {
  /** e.g. http://localhost:5000 (car) or http://localhost:5001 (foot). */
  baseUrl: string;
  /** Label stored in the matrix ('car' | 'foot'). The OSRM server itself serves one graph. */
  profile?: string;
  fetch?: FetchLike;
}

export interface SnappedPoint {
  location: GeoPoint;
  /** Distance from the requested point to the snapped one, metres. */
  distance: number;
  name: string;
}

export interface RouteGeometry {
  distance: number;
  duration: number;
  /** [lng, lat] pairs (GeoJSON order). */
  coordinates: [number, number][];
}

interface OsrmResponse {
  code: string;
  message?: string;
}

interface OsrmTableResponse extends OsrmResponse {
  durations?: (number | null)[][];
  distances?: (number | null)[][];
}

interface OsrmNearestResponse extends OsrmResponse {
  waypoints?: { location: [number, number]; distance: number; name: string }[];
}

interface OsrmRouteResponse extends OsrmResponse {
  routes?: {
    distance: number;
    duration: number;
    geometry: { coordinates: [number, number][] };
  }[];
}

/**
 * Minimal client for the OSRM HTTP API v1 (`/table`, `/route`, `/nearest`).
 * Coordinates go to OSRM as `lng,lat` (longitude first, same as PostGIS ST_MakePoint).
 */
export class OsrmClient {
  private readonly baseUrl: string;
  private readonly profile: string;
  private readonly fetchFn: FetchLike;

  constructor(options: OsrmClientOptions) {
    this.baseUrl = options.baseUrl.replace(/\/+$/, '');
    this.profile = options.profile ?? 'car';
    this.fetchFn = options.fetch ?? ((url) => fetch(url));
  }

  /** Full N×N matrix, rounded to integer seconds and metres. Throws if any pair is unreachable. */
  async table(points: GeoPoint[]): Promise<TravelMatrix> {
    if (points.length < 2)
      throw new Error('OSRM table needs at least 2 points');
    const body = await this.request<OsrmTableResponse>(
      `/table/v1/driving/${encodeCoords(points)}?annotations=duration,distance`,
    );
    return {
      durations: toIntMatrix(body.durations, 'durations'),
      distances: toIntMatrix(body.distances, 'distances'),
      source: 'osrm',
      profile: this.profile,
    };
  }

  /** Road geometry through the points in the given order (for maps / charts). */
  async route(points: GeoPoint[]): Promise<RouteGeometry> {
    if (points.length < 2)
      throw new Error('OSRM route needs at least 2 points');
    const body = await this.request<OsrmRouteResponse>(
      `/route/v1/driving/${encodeCoords(points)}?overview=full&geometries=geojson`,
    );
    const route = body.routes?.[0];
    if (!route) throw new Error('OSRM returned no route');
    return {
      distance: route.distance,
      duration: route.duration,
      coordinates: route.geometry.coordinates,
    };
  }

  /** Snaps a point to the nearest routable road segment. */
  async nearest(point: GeoPoint): Promise<SnappedPoint> {
    const body = await this.request<OsrmNearestResponse>(
      `/nearest/v1/driving/${encodeCoords([point])}?number=1`,
    );
    const waypoint = body.waypoints?.[0];
    if (!waypoint) throw new Error('OSRM returned no nearest waypoint');
    const [lng, lat] = waypoint.location;
    return {
      location: { lat, lng },
      distance: waypoint.distance,
      name: waypoint.name,
    };
  }

  private async request<T extends OsrmResponse>(path: string): Promise<T> {
    const url = `${this.baseUrl}${path}`;
    const response = await this.fetchFn(url);
    const body = (await response.json()) as T;
    if (!response.ok || body.code !== 'Ok') {
      throw new Error(
        `OSRM ${response.status} ${body.code}: ${body.message ?? url}`,
      );
    }
    return body;
  }
}

function encodeCoords(points: GeoPoint[]): string {
  return points.map((p) => `${p.lng.toFixed(6)},${p.lat.toFixed(6)}`).join(';');
}

function toIntMatrix(
  matrix: (number | null)[][] | undefined,
  name: string,
): number[][] {
  if (!matrix) throw new Error(`OSRM response has no ${name}`);
  return matrix.map((row, i) =>
    row.map((value, j) => {
      if (value === null)
        throw new Error(`OSRM: no route between points ${i} and ${j}`);
      return Math.round(value);
    }),
  );
}
