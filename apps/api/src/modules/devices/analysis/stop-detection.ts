import { haversineM, median, percentile } from './geo';
import { AnalysisPoint } from './track-cleaning';

/**
 * Stop detection, ported from tools/walks-analysis/walks_analysis/stops.py (task H).
 *
 * 1. ST-DBSCAN: two fixes are neighbours only if they are within `epsM` metres AND `timeEpsS`
 *    seconds of each other. A fix with at least `minPoints` neighbours (itself included) is core.
 *    Without the time condition a place passed several times (loops, out-and-back) gets dense by
 *    itself and the walking fixes chain into one huge "stop".
 * 2. Every cluster is cut into time-ordered visits: a cut where more than `maxOutside` foreign
 *    fixes lie between two members or the time gap exceeds `maxGapS`. A visit with at least
 *    `minPoints` fixes is a stop.
 *
 * `minPoints` follows from the minimum stop duration and the sampling interval (30 s at 10 s → 4).
 * The defaults are the ones chosen in the experiment (2026-11-18-walk-stops-v2): 10 m, ≥ 30 s, 60 s.
 */
export interface StopParams {
    epsM: number;
    minStopS: number;
    // Overrides the value derived from minStopS and the sampling interval.
    minPoints?: number;
    // null = space only (plain DBSCAN; kept for comparison, not for the map).
    timeEpsS: number | null;
    maxGapS: number;
    maxOutside: number;
}

export const DEFAULT_STOP_PARAMS: StopParams = { epsM: 10, minStopS: 30, timeEpsS: 60, maxGapS: 60, maxOutside: 2 };

export const NOISE = -1;

export interface DetectedStop {
    startT: number;
    endT: number;
    nPoints: number;
    cluster: number;
    // 95th percentile of the fixes' distances to the centroid.
    radiusM: number;
    lat: number;
    lon: number;
}

/** Fixes a stop of `minStopS` seconds has at sampling `intervalS` (both ends counted), at least 3. */
export function minPointsFor(minStopS: number, intervalS: number): number {
    // Python's round() rounds halves to even; the durations and intervals used here never hit .5.
    return Math.max(3, Math.round(minStopS / intervalS) + 1);
}

/** Median time step of a time-sorted track; 10 s when there are fewer than two fixes. */
export function medianIntervalS(track: AnalysisPoint[]): number {
    if (track.length < 2) return 10;
    const d: number[] = [];
    for (let i = 1; i < track.length; i++) d.push(track[i].t - track[i - 1].t);
    return Math.max(1, median(d));
}

/**
 * DBSCAN labels (NOISE = -1) with the same expansion order as scikit-learn's implementation, so
 * border fixes shared by two clusters go to the same one. The track must be sorted by time.
 */
export function dbscanLabels(track: AnalysisPoint[], epsM: number, minPoints: number, timeEpsS: number | null): number[] {
    const n = track.length;
    const neighbours: number[][] = new Array(n);
    for (let i = 0; i < n; i++) {
        const list: number[] = [];
        // With a time condition only fixes within ±timeEpsS need checking (sorted by time).
        let lo = 0;
        let hi = n - 1;
        if (timeEpsS !== null) {
            lo = i;
            while (lo > 0 && track[i].t - track[lo - 1].t <= timeEpsS) lo--;
            hi = i;
            while (hi < n - 1 && track[hi + 1].t - track[i].t <= timeEpsS) hi++;
        }
        for (let j = lo; j <= hi; j++) {
            if (haversineM(track[i].lat, track[i].lon, track[j].lat, track[j].lon) <= epsM) list.push(j);
        }
        neighbours[i] = list;
    }
    const core = neighbours.map((l) => l.length >= minPoints);
    const labels = new Array<number>(n).fill(NOISE);
    let label = 0;
    for (let start = 0; start < n; start++) {
        if (labels[start] !== NOISE || !core[start]) continue;
        const stack: number[] = [];
        let i = start;
        for (;;) {
            if (labels[i] === NOISE) {
                labels[i] = label;
                if (core[i]) for (const v of neighbours[i]) if (labels[v] === NOISE) stack.push(v);
            }
            const next = stack.pop();
            if (next === undefined) break;
            i = next;
        }
        label++;
    }
    return labels;
}

/** Cut the sorted fix indices of one cluster into runs that are continuous in time. */
export function splitVisits(idx: number[], t: number[], maxGapS: number, maxOutside: number): number[][] {
    if (!idx.length) return [];
    const runs: number[][] = [[idx[0]]];
    for (let k = 1; k < idx.length; k++) {
        const cut = idx[k] - idx[k - 1] - 1 > maxOutside || t[idx[k]] - t[idx[k - 1]] > maxGapS;
        if (cut) runs.push([idx[k]]);
        else runs[runs.length - 1].push(idx[k]);
    }
    return runs;
}

/** Stops of a cleaned, time-sorted track, sorted by start time. */
export function detectStops(track: AnalysisPoint[], params: StopParams = DEFAULT_STOP_PARAMS): DetectedStop[] {
    const minPoints = params.minPoints ?? minPointsFor(params.minStopS, medianIntervalS(track));
    const labels = dbscanLabels(track, params.epsM, minPoints, params.timeEpsS);
    const t = track.map((p) => p.t);
    const byCluster = new Map<number, number[]>();
    labels.forEach((c, i) => {
        if (c === NOISE) return;
        const list = byCluster.get(c);
        if (list) list.push(i);
        else byCluster.set(c, [i]);
    });
    const stops: DetectedStop[] = [];
    for (const c of [...byCluster.keys()].sort((a, b) => a - b)) {
        for (const run of splitVisits(byCluster.get(c) ?? [], t, params.maxGapS, params.maxOutside)) {
            if (run.length < minPoints) continue;
            const lat = run.reduce((s, i) => s + track[i].lat, 0) / run.length;
            const lon = run.reduce((s, i) => s + track[i].lon, 0) / run.length;
            const r = run.map((i) => haversineM(track[i].lat, track[i].lon, lat, lon));
            stops.push({
                startT: t[run[0]],
                endT: t[run[run.length - 1]],
                nPoints: run.length,
                cluster: c,
                radiusM: percentile(r, 95),
                lat,
                lon,
            });
        }
    }
    // Stable sort, like Python's list.sort.
    return stops.sort((a, b) => a.startT - b.startT);
}
