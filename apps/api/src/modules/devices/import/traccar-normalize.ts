import { RawPosition } from './raw-position';
import { parseTimestamp } from './zoned-time';

// Field names as they appear in Traccar exports: raw API keys in the CSV export
// ("fixTime", "batteryLevel") or report column titles in XLSX ("Fix Time",
// "Battery Level (%)"). Both are normalized to lowercase alphanumerics.
export function normalizeHeader(h: string): string {
    return h
        .replace(/\(.*?\)/g, '')
        .toLowerCase()
        .replace(/[^a-z0-9]/g, '');
}

const ALIASES: Record<string, string> = {
    fixtime: 'fixTime',
    devicetime: 'deviceTime',
    servertime: 'serverTime',
    latitude: 'latitude',
    longitude: 'longitude',
    valid: 'valid',
    speed: 'speed',
    course: 'course',
    altitude: 'altitude',
    accuracy: 'accuracy',
    battery: 'batteryVoltage',
    batteryvoltage: 'batteryVoltage',
    batterylevel: 'batteryLevel',
    alarm: 'alarm',
    motion: 'motion',
    protocol: 'protocol',
    id: 'id',
};

export type CanonicalRow = Partial<Record<string, unknown>>;

export function canonicalizeRow(headers: string[], cells: unknown[]): CanonicalRow {
    const row: CanonicalRow = {};
    headers.forEach((h, i) => {
        const key = ALIASES[normalizeHeader(h)];
        if (key && row[key] === undefined) row[key] = cells[i];
    });
    return row;
}

function num(v: unknown): number | null {
    if (v === null || v === undefined || v === '') return null;
    if (typeof v === 'number') return Number.isFinite(v) ? v : null;
    const m = /-?\d+(?:[.,]\d+)?/.exec(String(v));
    return m ? Number(m[0].replace(',', '.')) : null;
}

function bool(v: unknown): boolean | null {
    if (typeof v === 'boolean') return v;
    if (v === null || v === undefined || v === '') return null;
    const s = String(v).trim().toLowerCase();
    if (['true', 'yes', '1', 'так'].includes(s)) return true;
    if (['false', 'no', '0', 'ні'].includes(s)) return false;
    return null;
}

function str(v: unknown): string | null {
    if (v === null || v === undefined) return null;
    const s = String(v).trim();
    return s ? s : null;
}

/** Report speed may be formatted with a unit ("3.2 km/h"); store knots. */
function speedToKnots(v: unknown): number | null {
    const n = num(v);
    if (n === null) return null;
    const s = typeof v === 'string' ? v.toLowerCase() : '';
    if (s.includes('km/h') || s.includes('км/год')) return n / 1.852;
    if (s.includes('mph')) return n / 1.15078;
    return n;
}

/** Export row (CSV or XLSX) → RawPosition. Naive times are read in `timeZone`. */
export function rowToPosition(row: CanonicalRow, timeZone: string): RawPosition | null {
    const fixTime = parseTimestamp(row.fixTime, timeZone);
    const latitude = num(row.latitude);
    const longitude = num(row.longitude);
    if (!fixTime || latitude === null || longitude === null) return null;
    const id = num(row.id);
    return {
        fixTime,
        deviceTime: parseTimestamp(row.deviceTime, timeZone),
        serverTime: parseTimestamp(row.serverTime, timeZone),
        latitude,
        longitude,
        valid: bool(row.valid) ?? true,
        speedKnots: speedToKnots(row.speed),
        course: num(row.course),
        altitude: num(row.altitude),
        accuracy: num(row.accuracy),
        batteryVoltage: num(row.batteryVoltage),
        batteryLevel: num(row.batteryLevel),
        alarm: str(row.alarm),
        motion: bool(row.motion),
        sourcePositionId: id === null ? null : String(Math.trunc(id)),
    };
}

/** Position object from the Traccar REST API (`GET /api/positions`). */
export interface TraccarApiPosition {
    id: number;
    deviceId: number;
    protocol?: string;
    serverTime?: string | null;
    deviceTime?: string | null;
    fixTime: string;
    valid?: boolean;
    latitude: number;
    longitude: number;
    altitude?: number | null;
    speed?: number | null;
    course?: number | null;
    accuracy?: number | null;
    attributes?: Record<string, unknown>;
}

export function apiToPosition(p: TraccarApiPosition): RawPosition | null {
    const fixTime = parseTimestamp(p.fixTime, 'UTC');
    if (!fixTime) return null;
    const a = p.attributes ?? {};
    return {
        fixTime,
        deviceTime: parseTimestamp(p.deviceTime, 'UTC'),
        serverTime: parseTimestamp(p.serverTime, 'UTC'),
        latitude: p.latitude,
        longitude: p.longitude,
        valid: p.valid ?? true,
        speedKnots: p.speed ?? null,
        course: p.course ?? null,
        altitude: p.altitude ?? null,
        accuracy: p.accuracy ?? null,
        batteryVoltage: num(a.battery),
        batteryLevel: num(a.batteryLevel),
        alarm: str(a.alarm),
        motion: bool(a.motion),
        sourcePositionId: String(p.id),
    };
}
