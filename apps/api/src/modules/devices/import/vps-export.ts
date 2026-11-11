import { emptyPosition } from '../receiver/adapter';
import { RawPosition } from './raw-position';

// OI-069: points received by our own server (VPS) → the local database for experiments.
// No new secrets: the devices CLI runs `ssh <vps> docker compose exec postgres psql -c "COPY … TO STDOUT"`
// over the SSH key the user already has, and reads the CSV from stdout. Devices are matched by
// (externalId, protocol), which is the same physical device on both sides. The CSV never touches
// the disk and nothing of it is printed: output is counts and times only.

/** Column order of the COPY below. */
const COLUMNS = [
    'external_id',
    'protocol',
    'fix_time',
    'device_time',
    'server_time',
    'lat',
    'lng',
    'valid',
    'speed_knots',
    'course',
    'altitude',
    'accuracy',
    'battery_voltage',
    'battery_level',
    'alarm',
    'motion',
] as const;

/** SQL run on the VPS: RECEIVER rows with fix time ≥ since, as CSV on stdout. */
export function receiverExportSql(since: Date): string {
    // Times as ISO 8601 UTC with milliseconds, so the Mac reads them without guessing a format.
    const iso = (col: string, as: string): string =>
        `to_char(${col} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS ${as}`;
    return (
        `COPY (SELECT d.external_id, d.protocol, ${iso('p.fix_time', 'fix_time')}, ` +
        `${iso('p.device_time', 'device_time')}, ${iso('p.server_time', 'server_time')}, ` +
        'ST_Y(p.geog::geometry) AS lat, ST_X(p.geog::geometry) AS lng, p.valid, p.speed_knots, p.course, p.altitude, ' +
        'p.accuracy, p.battery_voltage, p.battery_level, p.alarm, p.motion ' +
        'FROM device_positions p JOIN devices d ON d.id = p.device_id ' +
        `WHERE p.source = 'RECEIVER' AND p.fix_time >= '${since.toISOString()}' ` +
        'ORDER BY d.external_id, p.fix_time) TO STDOUT WITH (FORMAT csv)'
    );
}

/** Remote shell command (run in /opt/petcare on the VPS). */
export function receiverExportCommand(since: Date, appDir = '/opt/petcare'): string {
    return (
        `cd ${appDir} && docker compose exec -T postgres ` +
        `psql -U petcare -d petcare -v ON_ERROR_STOP=1 -c ${shellQuote(receiverExportSql(since))}`
    );
}

export interface RemoteDeviceRows {
    externalId: string;
    protocol: string;
    positions: RawPosition[];
}

/** Parse the COPY output, grouped by device. Unreadable lines are counted, not thrown. */
export function parseReceiverExport(csv: string): { devices: RemoteDeviceRows[]; unreadable: number } {
    const groups = new Map<string, RemoteDeviceRows>();
    let unreadable = 0;
    for (const line of csv.split(/\r?\n/)) {
        if (!line.trim()) continue;
        const f = parseCsvLine(line);
        if (f.length !== COLUMNS.length) {
            unreadable += 1;
            continue;
        }
        const get = (name: (typeof COLUMNS)[number]): string => f[COLUMNS.indexOf(name)];
        const fixTime = new Date(get('fix_time'));
        const lat = Number(get('lat'));
        const lng = Number(get('lng'));
        if (Number.isNaN(fixTime.getTime()) || get('lat') === '' || !Number.isFinite(lat) || !Number.isFinite(lng)) {
            unreadable += 1;
            continue;
        }
        const p = emptyPosition(fixTime, dateOrNull(get('server_time')) ?? fixTime);
        p.deviceTime = dateOrNull(get('device_time')) ?? fixTime;
        p.latitude = lat;
        p.longitude = lng;
        p.valid = get('valid') === 't' || get('valid') === 'true';
        p.speedKnots = numOrNull(get('speed_knots'));
        p.course = numOrNull(get('course'));
        p.altitude = numOrNull(get('altitude'));
        p.accuracy = numOrNull(get('accuracy'));
        p.batteryVoltage = numOrNull(get('battery_voltage'));
        p.batteryLevel = numOrNull(get('battery_level'));
        p.alarm = get('alarm') || null;
        const motion = get('motion');
        p.motion = motion === '' ? null : motion === 't' || motion === 'true';

        const key = `${get('protocol')}\u0000${get('external_id')}`;
        const group = groups.get(key) ?? { externalId: get('external_id'), protocol: get('protocol'), positions: [] };
        group.positions.push(p);
        groups.set(key, group);
    }
    return { devices: [...groups.values()], unreadable };
}

/** PostgreSQL CSV: fields separated by commas, optionally double-quoted, "" = a quote. */
function parseCsvLine(line: string): string[] {
    const out: string[] = [];
    let cur = '';
    let quoted = false;
    for (let i = 0; i < line.length; i++) {
        const c = line[i];
        if (quoted) {
            if (c === '"' && line[i + 1] === '"') {
                cur += '"';
                i++;
            } else if (c === '"') quoted = false;
            else cur += c;
        } else if (c === '"') quoted = true;
        else if (c === ',') {
            out.push(cur);
            cur = '';
        } else cur += c;
    }
    out.push(cur);
    return out;
}

function numOrNull(s: string): number | null {
    if (s === '') return null;
    const n = Number(s);
    return Number.isFinite(n) ? n : null;
}

function dateOrNull(s: string): Date | null {
    if (!s) return null;
    const d = new Date(s);
    return Number.isNaN(d.getTime()) ? null : d;
}

/** Single-quote for a POSIX shell. */
export function shellQuote(s: string): string {
    return `'${s.replace(/'/g, `'\\''`)}'`;
}
