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
