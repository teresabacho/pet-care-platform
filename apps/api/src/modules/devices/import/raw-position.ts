// One normalized position from any source (Traccar API, Traccar export file,
// later our own TCP receiver). Coordinates are WGS 84 degrees.
export interface RawPosition {
    fixTime: Date;
    deviceTime: Date | null;
    serverTime: Date | null;
    latitude: number;
    longitude: number;
    valid: boolean;
    speedKnots: number | null;
    course: number | null;
    altitude: number | null;
    accuracy: number | null;
    batteryVoltage: number | null;
    batteryLevel: number | null;
    alarm: string | null;
    motion: boolean | null;
    sourcePositionId: string | null;
}

export interface CleaningStats {
    input: number;
    kept: number;
    // lat/lng missing, out of range, or 0,0 (MT710 without a GPS fix)
    noFix: number;
    // fix time missing or before 2000 (MT710 reports 1980 without a fix)
    badTime: number;
    // same fix time seen twice in this batch (MT710 repeats the last fix after a downlink command)
    duplicateFixTime: number;
}

const MIN_FIX_TIME = Date.UTC(2000, 0, 1);

/**
 * Drop positions that carry no usable fix and collapse repeats of the same fix time.
 * The first occurrence wins (exports and the API are ordered by fix/server time).
 */
export function cleanPositions(input: RawPosition[]): { positions: RawPosition[]; stats: CleaningStats } {
    const stats: CleaningStats = { input: input.length, kept: 0, noFix: 0, badTime: 0, duplicateFixTime: 0 };
    const seen = new Set<number>();
    const positions: RawPosition[] = [];
    for (const p of input) {
        if (
            !Number.isFinite(p.latitude) ||
            !Number.isFinite(p.longitude) ||
            Math.abs(p.latitude) > 90 ||
            Math.abs(p.longitude) > 180 ||
            (p.latitude === 0 && p.longitude === 0)
        ) {
            stats.noFix += 1;
            continue;
        }
        const t = p.fixTime?.getTime();
        if (t === undefined || Number.isNaN(t) || t < MIN_FIX_TIME) {
            stats.badTime += 1;
            continue;
        }
        if (seen.has(t)) {
            stats.duplicateFixTime += 1;
            continue;
        }
        seen.add(t);
        positions.push(p);
    }
    stats.kept = positions.length;
    return { positions, stats };
}

/** A stretch where the device was online but had no new GPS fix (times only). */
export interface FixWait {
    // server time of the first / last such row
    from: string;
    to: string;
    rows: number;
    // the stale fix time the device kept repeating
    staleFix: string;
}

// Server time this far after the fix time means the row repeats an old fix.
const STALE_LAG_MS = 60_000;
// A pause longer than this between such rows starts a new stretch.
const WAIT_GAP_MS = 10 * 60_000;

/**
 * Rows the device sent while it still had no new GPS fix: Traccar marks them invalid or
 * repeats the last known fix time (MT710 after power-on / waking up). Grouped into stretches
 * by server time, so the report shows how long the device waited for a fix.
 */
export function findWaitingForFix(input: RawPosition[]): FixWait[] {
    const seen = new Set<number>();
    const rows: { server: number; fix: number }[] = [];
    for (const p of input) {
        const fix = p.fixTime?.getTime();
        const server = p.serverTime?.getTime();
        if (fix === undefined || Number.isNaN(fix)) continue;
        const repeated = seen.has(fix);
        seen.add(fix);
        if (server === undefined || Number.isNaN(server)) continue;
        if (server - fix > STALE_LAG_MS && (repeated || !p.valid)) rows.push({ server, fix });
    }
    rows.sort((a, b) => a.server - b.server);
    const waits: FixWait[] = [];
    let cur: { from: number; to: number; rows: number; fix: number } | null = null;
    for (const r of rows) {
        if (cur && r.server - cur.to <= WAIT_GAP_MS) {
            cur.to = r.server;
            cur.rows += 1;
            cur.fix = Math.max(cur.fix, r.fix);
            continue;
        }
        if (cur) waits.push(toWait(cur));
        cur = { from: r.server, to: r.server, rows: 1, fix: r.fix };
    }
    if (cur) waits.push(toWait(cur));
    return waits;
}

function toWait(c: { from: number; to: number; rows: number; fix: number }): FixWait {
    return {
        from: new Date(c.from).toISOString(),
        to: new Date(c.to).toISOString(),
        rows: c.rows,
        staleFix: new Date(c.fix).toISOString(),
    };
}
