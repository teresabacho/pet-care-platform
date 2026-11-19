import { haversineM } from './geo';

/**
 * Track cleaning, ported from tools/walks-analysis/walks_analysis/clean.py (task G):
 * 1. sanity — drop fixes the device marks invalid, impossible coordinates, repeated timestamps and
 *    fixes with a reported accuracy worse than `maxAccuracyM` (0 / null = unknown, kept);
 * 2. speed filter — drop a fix when reaching it from the last accepted fix needs more than
 *    `vMaxKmh` (people run with dogs, hence 20 km/h).
 */
export interface AnalysisPoint {
    // Fix time, epoch seconds.
    t: number;
    lat: number;
    lon: number;
    valid?: boolean;
    accuracyM?: number | null;
}

export interface CleanParams {
    vMaxKmh: number;
    maxConsecutiveDrops: number;
    maxAccuracyM: number;
}

export const DEFAULT_CLEAN_PARAMS: CleanParams = { vMaxKmh: 20, maxConsecutiveDrops: 3, maxAccuracyM: 50 };

export interface CleanResult<P extends AnalysisPoint> {
    cleaned: P[];
    removedSanity: number;
    removedSpeed: number;
}

function speedKmh(a: AnalysisPoint, b: AnalysisPoint): number {
    const dt = b.t - a.t;
    if (dt <= 0) return Infinity;
    return (haversineM(a.lat, a.lon, b.lat, b.lon) / dt) * 3.6;
}

export function isSane(p: AnalysisPoint, maxAccuracyM: number): boolean {
    if (p.valid === false) return false;
    if (!Number.isFinite(p.lat) || !Number.isFinite(p.lon)) return false;
    if (Math.abs(p.lat) > 90 || Math.abs(p.lon) > 180 || (p.lat === 0 && p.lon === 0)) return false;
    const acc = p.accuracyM;
    return !(acc !== null && acc !== undefined && Number.isFinite(acc) && acc > 0 && acc > maxAccuracyM);
}

/**
 * Keep-mask of the speed filter. Compares with the last *accepted* fix, so one wild jump costs one
 * point; after more than `maxConsecutiveDrops` rejections in a row the movement is taken as real and
 * the filter re-anchors. A bad first fix is caught by checking it against the next two.
 */
export function speedFilter(track: AnalysisPoint[], vMaxKmh: number, maxConsecutiveDrops = 3): boolean[] {
    const n = track.length;
    const keep = new Array<boolean>(n).fill(false);
    if (!n) return keep;
    let anchor = 0;
    if (
        n >= 3 &&
        speedKmh(track[0], track[1]) > vMaxKmh &&
        speedKmh(track[0], track[2]) > vMaxKmh &&
        speedKmh(track[1], track[2]) <= vMaxKmh
    ) {
        anchor = 1;
    }
    keep[anchor] = true;
    let drops = 0;
    for (let i = anchor + 1; i < n; i++) {
        if (speedKmh(track[anchor], track[i]) <= vMaxKmh) {
            keep[i] = true;
            anchor = i;
            drops = 0;
        } else {
            drops += 1;
            if (drops > maxConsecutiveDrops) {
                keep[i] = true;
                anchor = i;
                drops = 0;
            }
        }
    }
    return keep;
}

/** Full pipeline; the input may be in any order (it is sorted by time, stable). */
export function cleanTrack<P extends AnalysisPoint>(points: P[], params: CleanParams = DEFAULT_CLEAN_PARAMS): CleanResult<P> {
    const sorted = points.map((p, i) => ({ p, i })).sort((a, b) => a.p.t - b.p.t || a.i - b.i).map((x) => x.p);
    const sane: P[] = [];
    let lastT: number | null = null;
    for (const p of sorted) {
        if (!isSane(p, params.maxAccuracyM)) continue;
        if (lastT !== null && p.t <= lastT) continue; // same timestamp: the first one wins
        lastT = p.t;
        sane.push(p);
    }
    const keep = speedFilter(sane, params.vMaxKmh, params.maxConsecutiveDrops);
    const cleaned = sane.filter((_, i) => keep[i]);
    return { cleaned, removedSanity: points.length - sane.length, removedSpeed: sane.length - cleaned.length };
}
