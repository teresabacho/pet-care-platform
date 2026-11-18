import { existsSync, readFileSync } from 'fs';
import { resolve } from 'path';
import { haversineM } from './geo';
import { AnalysisPoint } from './track-cleaning';

/**
 * Privacy zones for walk maps ([I]): real walks start and end near the family's home, so every fix
 * within `radiusM` of a private point — or of the first / last fix of a walk — is dropped from the
 * response (never shifted). Stops and toilet events inside a zone are dropped too. Coordinates of
 * the private points live only in a local, git-excluded file; nothing is hard-coded.
 *
 * File format (either shape works, so tools/walks-analysis/local/config.json can be reused):
 *   { "radius_m": 200, "hide_walk_ends": true, "points": [{ "lat": …, "lon": … }, …] }
 *   { "home": { "lat": …, "lon": …, "trim_m": 250 }, "private_points": [{ "lat": …, "lon": … }] }
 */
export interface PrivacyZones {
    radiusM: number;
    hideWalkEnds: boolean;
    points: Array<{ lat: number; lon: number }>;
}

export const DEFAULT_PRIVACY_RADIUS_M = 200;
// A pause longer than this splits a day into separate walks (each with its own start and end).
export const WALK_GAP_S = 15 * 60;

// Relative to apps/api (where the API and the CLI run); git-ignored by tools/walks-analysis/.gitignore.
export const DEFAULT_PRIVACY_FILE = '../../tools/walks-analysis/local/config.json';

type LatLon = { lat: number; lon: number };

function asPoint(v: unknown): LatLon | null {
    if (!v || typeof v !== 'object') return null;
    const o = v as Record<string, unknown>;
    const lat = Number(o.lat);
    const lon = Number(o.lon ?? o.lng);
    return Number.isFinite(lat) && Number.isFinite(lon) ? { lat, lon } : null;
}

/** Parse a zones file; unknown shapes give an empty list (but walk ends stay hidden). */
export function parsePrivacyZones(raw: unknown, radiusOverride?: number): PrivacyZones {
    const o = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
    const points: LatLon[] = [];
    const home = asPoint(o.home);
    if (home) points.push(home);
    for (const key of ['points', 'private_points']) {
        const list = o[key];
        if (Array.isArray(list)) for (const p of list) {
            const q = asPoint(p);
            if (q) points.push(q);
        }
    }
    const homeTrim = o.home && typeof o.home === 'object' ? Number((o.home as Record<string, unknown>).trim_m) : NaN;
    const fileRadius = Number(o.radius_m ?? homeTrim);
    const radiusM =
        radiusOverride && radiusOverride > 0
            ? radiusOverride
            : Number.isFinite(fileRadius) && fileRadius > 0
              ? Math.max(fileRadius, DEFAULT_PRIVACY_RADIUS_M)
              : DEFAULT_PRIVACY_RADIUS_M;
    return { radiusM, hideWalkEnds: o.hide_walk_ends !== false, points };
}

/**
 * Zones from `WALK_PRIVACY_FILE` (or the default local file). Returns null when privacy is off:
 * no file and `WALK_PRIVACY` not set to 1. `WALK_PRIVACY=0` turns it off even with a file.
 * A broken file fails closed: walk ends hidden, no data leaves without a zone check.
 */
export function loadPrivacyZones(env: { file?: string; mode?: string; radiusM?: number }, cwd = process.cwd()): PrivacyZones | null {
    if (env.mode === '0') return null;
    const path = resolve(cwd, env.file || DEFAULT_PRIVACY_FILE);
    if (!existsSync(path)) return env.mode === '1' ? parsePrivacyZones({}, env.radiusM) : null;
    try {
        return parsePrivacyZones(JSON.parse(readFileSync(path, 'utf8')) as unknown, env.radiusM);
    } catch {
        return parsePrivacyZones({}, env.radiusM);
    }
}

/** Split a time-sorted track into walks at pauses longer than `gapS`. Returns index ranges. */
export function splitWalks(track: AnalysisPoint[], gapS = WALK_GAP_S): Array<[number, number]> {
    if (!track.length) return [];
    const out: Array<[number, number]> = [];
    let start = 0;
    for (let i = 1; i < track.length; i++) {
        if (track[i].t - track[i - 1].t > gapS) {
            out.push([start, i - 1]);
            start = i;
        }
    }
    out.push([start, track.length - 1]);
    return out;
}

/** Every centre a fix must stay `radiusM` away from: private points + start/end of each walk. */
export function privateCentres(track: AnalysisPoint[], zones: PrivacyZones): LatLon[] {
    const centres: LatLon[] = [...zones.points];
    if (zones.hideWalkEnds) {
        for (const [a, b] of splitWalks(track)) {
            centres.push({ lat: track[a].lat, lon: track[a].lon }, { lat: track[b].lat, lon: track[b].lon });
        }
    }
    return centres;
}

export function isHidden(p: LatLon, centres: LatLon[], radiusM: number): boolean {
    return centres.some((c) => haversineM(p.lat, p.lon, c.lat, c.lon) <= radiusM);
}
