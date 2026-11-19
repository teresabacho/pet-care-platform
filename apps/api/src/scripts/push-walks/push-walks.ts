import { createHash } from 'crypto';
import { readFileSync } from 'fs';
import { join } from 'path';
import { trackPointIdFor } from '../../modules/tracking/devices/device-walk.policy';

/**
 * Push a tracker's real past walks from the local research DB to the server (VPS) as a
 * backdated booking: device + raw positions + toilet notes, one BOARDING booking (IN_PROGRESS,
 * handover confirmed by both), its TrackingSession, and one finished WalkSegment per walk with
 * its TrackPoints — the same rows the app would have written had the walks been recorded live.
 *
 * Everything is sent as ONE psql script over stdin (staging COPY blocks + apply.sql) and runs
 * in one transaction, so a failure leaves the server untouched. Every id is deterministic
 * (stable UUIDs, TrackPoint ids from `trackPointIdFor`) and every insert is
 * `ON CONFLICT DO NOTHING`, so a re-run adds only what is missing.
 * Coordinates, IMEIs and e-mails are never printed: the CLI prints counts and times only.
 */

/** Local, git-excluded plan file (ids of the server accounts, booking dates). */
export interface PushPlan {
    /** Local device name, e.g. "mt710_dog". */
    device: string;
    /** First fix to copy (ISO with offset). */
    positionsFrom: string;
    /** walks-analysis config with the walk windows (only `kind: walk` of `device` are used). */
    walksConfig: string;
    ownerId: string;
    petId: string;
    sitterUserId: string;
    offeringId: string;
    bookingStart: string;
    bookingEnd: string;
    /**
     * Time zone in which the API process writes `timestamp without time zone` booking columns
     * (scheduled_start/end, actual_start, created_at). The VPS containers run in UTC.
     */
    dbTimeZone: string;
}

export interface WalkWindow {
    id: string;
    start: Date;
    end: Date;
}

export interface PositionRef {
    id: string;
    fixTime: Date;
}

export interface PushIds {
    bookingId: string;
    sessionId: string;
    segmentIdFor(walk: WalkWindow): string;
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const NAME_RE = /^[A-Za-z0-9_.-]{1,100}$/;
const TZ_RE = /^[A-Za-z_]+(\/[A-Za-z_+-]+)*$/;

function parseIso(value: unknown, field: string): Date {
    if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T/.test(value)) {
        throw new Error(`plan: ${field} must be an ISO date-time with offset`);
    }
    const d = new Date(value);
    if (Number.isNaN(d.getTime())) throw new Error(`plan: ${field} is not a valid date`);
    return d;
}

/** Validates the plan; every value that ends up in SQL text is checked here. */
export function validatePlan(raw: unknown): PushPlan {
    if (!raw || typeof raw !== 'object') throw new Error('plan: not an object');
    const p = raw as Record<string, unknown>;
    for (const f of ['ownerId', 'petId', 'sitterUserId', 'offeringId'] as const) {
        if (typeof p[f] !== 'string' || !UUID_RE.test(p[f] as string)) throw new Error(`plan: ${f} must be a lowercase UUID`);
    }
    if (typeof p.device !== 'string' || !NAME_RE.test(p.device)) throw new Error('plan: device must be a plain name');
    if (typeof p.walksConfig !== 'string' || !p.walksConfig) throw new Error('plan: walksConfig is required');
    if (typeof p.dbTimeZone !== 'string' || !TZ_RE.test(p.dbTimeZone)) throw new Error('plan: dbTimeZone is invalid');
    parseIso(p.positionsFrom, 'positionsFrom');
    const start = parseIso(p.bookingStart, 'bookingStart');
    const end = parseIso(p.bookingEnd, 'bookingEnd');
    if (end <= start) throw new Error('plan: bookingEnd must be after bookingStart');
    return p as unknown as PushPlan;
}

/** `kind: walk` windows of the device from the walks-analysis config, oldest first. */
export function selectWalks(config: unknown, device: string): WalkWindow[] {
    const walks = (config as { walks?: unknown })?.walks;
    if (!Array.isArray(walks)) throw new Error('walks config: no "walks" list');
    const out: WalkWindow[] = [];
    for (const w of walks as Array<Record<string, unknown>>) {
        if (w.kind !== 'walk' || w.device !== device) continue;
        const id = String(w.id);
        const start = parseIso(w.start, `walk ${id} start`);
        const end = parseIso(w.end, `walk ${id} end`);
        if (end <= start) throw new Error(`walk ${id}: end before start`);
        out.push({ id, start, end });
    }
    out.sort((a, b) => a.start.getTime() - b.start.getTime());
    for (let i = 1; i < out.length; i++) {
        if (out[i].start < out[i - 1].end) throw new Error(`walks ${out[i - 1].id} and ${out[i].id} overlap`);
    }
    return out;
}

/** Deterministic UUID (v5 layout over SHA-1), same scheme as `trackPointIdFor`. */
export function stableUuid(name: string): string {
    const h = createHash('sha1').update(name).digest();
    h[6] = (h[6] & 0x0f) | 0x50;
    h[8] = (h[8] & 0x3f) | 0x80;
    const hex = h.subarray(0, 16).toString('hex');
    return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`;
}

/** Ids of the booking, its session and the walk segments: the same plan always gives the same ids. */
export function pushIds(plan: PushPlan): PushIds {
    const bookingId = stableUuid(`push-walks:booking:${plan.petId}:${new Date(plan.bookingStart).toISOString()}`);
    const sessionId = stableUuid(`push-walks:session:${bookingId}`);
    return {
        bookingId,
        sessionId,
        segmentIdFor: (w) => stableUuid(`push-walks:segment:${sessionId}:${w.start.toISOString()}`),
    };
}

/**
 * Positions → walk points, as the live feed would have attached them: fixes taken from
 * "Start walk" to "End walk" (inclusive), TrackPoint id = trackPointIdFor(position, session).
 */
export function assignPoints(
    positions: PositionRef[],
    walks: WalkWindow[],
    ids: PushIds,
): Array<{ trackPointId: string; positionId: string; segmentId: string }> {
    const out: Array<{ trackPointId: string; positionId: string; segmentId: string }> = [];
    for (const w of walks) {
        const segmentId = ids.segmentIdFor(w);
        for (const p of positions) {
            const t = p.fixTime.getTime();
            if (t >= w.start.getTime() && t <= w.end.getTime()) {
                out.push({ trackPointId: trackPointIdFor(p.id, ids.sessionId), positionId: p.id, segmentId });
            }
        }
    }
    return out;
}

/** `id,fixTimeIso` CSV from the local COPY → refs (no coordinates involved). */
export function parsePositionRefs(csv: string): PositionRef[] {
    const out: PositionRef[] = [];
    for (const line of csv.split(/\r?\n/)) {
        if (!line.trim()) continue;
        const [id, iso] = line.split(',');
        const fixTime = new Date(iso);
        if (!UUID_RE.test(id) || Number.isNaN(fixTime.getTime())) throw new Error('unreadable position reference line');
        out.push({ id, fixTime });
    }
    return out;
}

// ── Local source queries (run by `psql -c` on the local DB; output piped, never printed) ──

const deviceFilter = (device: string): string => `(SELECT id FROM devices WHERE name = '${device}')`;

export function localDeviceCopySql(device: string): string {
    return (
        'COPY (SELECT d.id, d.type, d.protocol, d.model, d.name, d.external_id, m.name ' +
        `FROM devices d LEFT JOIN device_models m ON m.id = d.model_id WHERE d.name = '${device}') TO STDOUT`
    );
}

export const POSITION_COLUMNS =
    'id, fix_time, device_time, server_time, geog, valid, speed_knots, course, altitude, accuracy, ' +
    'battery_voltage, battery_level, alarm, motion, source, source_position_id';

export function localPositionsCopySql(device: string, from: Date): string {
    return (
        `COPY (SELECT ${POSITION_COLUMNS} FROM device_positions WHERE device_id = ${deviceFilter(device)} ` +
        `AND fix_time >= '${from.toISOString()}' ORDER BY fix_time) TO STDOUT`
    );
}

export function localPositionRefsSql(device: string, from: Date): string {
    return (
        `COPY (SELECT id, to_char(fix_time AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') ` +
        `FROM device_positions WHERE device_id = ${deviceFilter(device)} AND fix_time >= '${from.toISOString()}' ` +
        'ORDER BY fix_time) TO STDOUT WITH (FORMAT csv)'
    );
}

export const TOILET_COLUMNS = 'id, occurred_at, geog, note, source, match_delta_seconds';

export function localToiletsCopySql(device: string, from: Date): string {
    return (
        `COPY (SELECT ${TOILET_COLUMNS} FROM toilet_events WHERE device_id = ${deviceFilter(device)} ` +
        `AND occurred_at >= '${from.toISOString()}' ORDER BY occurred_at) TO STDOUT`
    );
}

// ── The psql script sent to the target ──

export interface StreamInput {
    plan: PushPlan;
    ids: PushIds;
    walks: WalkWindow[];
    points: Array<{ trackPointId: string; positionId: string; segmentId: string }>;
    /** Raw COPY text-format output of the local queries. */
    deviceCopy: Buffer;
    positionsCopy: Buffer;
    toiletsCopy: Buffer;
    /** true = run everything, print the counts, then ROLLBACK (nothing is written). */
    rollback: boolean;
}

export function applySql(): string {
    return readFileSync(join(__dirname, 'apply.sql'), 'utf8');
}

/** One psql script: staging tables + COPY blocks + apply.sql + COMMIT/ROLLBACK. */
export function buildScript(input: StreamInput, apply: string = applySql()): Buffer[] {
    const { plan, ids } = input;
    const text = (s: string): Buffer => Buffer.from(s, 'utf8');
    const copyBlock = (table: string, data: Buffer): Buffer[] => {
        const body = data.length && data[data.length - 1] !== 0x0a ? Buffer.concat([data, text('\n')]) : data;
        return [text(`COPY ${table} FROM STDIN;\n`), body, text('\\.\n')];
    };
    const walkRows = input.walks
        .map((w) => `${ids.segmentIdFor(w)}\t${w.id}\t${w.start.toISOString()}\t${w.end.toISOString()}\n`)
        .join('');
    const pointRows = input.points.map((p) => `${p.trackPointId}\t${p.positionId}\t${p.segmentId}\n`).join('');

    return [
        text(
            '\\set ON_ERROR_STOP on\n' +
                'BEGIN;\n' +
                'CREATE TEMP TABLE stage_params ON COMMIT DROP AS SELECT\n' +
                `  '${plan.ownerId}'::uuid AS owner_id, '${plan.petId}'::uuid AS pet_id,\n` +
                `  '${plan.sitterUserId}'::uuid AS sitter_user_id, '${plan.offeringId}'::uuid AS offering_id,\n` +
                `  '${ids.bookingId}'::uuid AS booking_id, '${ids.sessionId}'::uuid AS session_id,\n` +
                `  '${new Date(plan.bookingStart).toISOString()}'::timestamptz AS booking_start,\n` +
                `  '${new Date(plan.bookingEnd).toISOString()}'::timestamptz AS booking_end,\n` +
                `  '${plan.dbTimeZone}'::text AS db_time_zone;\n` +
                'CREATE TEMP TABLE stage_device ON COMMIT DROP AS\n' +
                '  SELECT id, type, protocol, model, name, external_id, NULL::varchar(100) AS model_name FROM devices WITH NO DATA;\n' +
                `CREATE TEMP TABLE stage_positions ON COMMIT DROP AS SELECT ${POSITION_COLUMNS} FROM device_positions WITH NO DATA;\n` +
                `CREATE TEMP TABLE stage_toilets ON COMMIT DROP AS SELECT ${TOILET_COLUMNS} FROM toilet_events WITH NO DATA;\n` +
                'CREATE TEMP TABLE stage_walks (segment_id uuid PRIMARY KEY, walk_key text, started_at timestamptz, ended_at timestamptz) ON COMMIT DROP;\n' +
                'CREATE TEMP TABLE stage_points (track_point_id uuid PRIMARY KEY, position_id uuid, segment_id uuid) ON COMMIT DROP;\n',
        ),
        ...copyBlock('stage_device', input.deviceCopy),
        ...copyBlock('stage_positions', input.positionsCopy),
        ...copyBlock('stage_toilets', input.toiletsCopy),
        ...copyBlock('stage_walks', text(walkRows)),
        ...copyBlock('stage_points', text(pointRows)),
        text(apply.endsWith('\n') ? apply : `${apply}\n`),
        text(input.rollback ? 'ROLLBACK;\n' : 'COMMIT;\n'),
    ];
}

// ── Shell commands ──

export const VPS_APP_DIR = '/opt/petcare';
export const VPS_PSQL = 'docker compose exec -T postgres psql -U petcare -d petcare';
export const BACKUP_TABLES = [
    'devices',
    'device_positions',
    'toilet_events',
    'bookings',
    'tracking_sessions',
    'walk_segments',
    'track_points',
    'conversations',
];

/** Remote psql reading the script from stdin; quiet, tuples only, stops at the first error. */
export function vpsApplyCommand(): string {
    return `cd ${VPS_APP_DIR} && ${VPS_PSQL} -q -At -v ON_ERROR_STOP=1 -f -`;
}

/** pg_dump of the touched tables into a file ON the server (mode 600); prints only its size. */
export function vpsBackupCommand(stamp: string): string {
    if (!/^[0-9TZ-]+$/.test(stamp)) throw new Error('bad backup stamp');
    const file = `${VPS_APP_DIR}/backups/push-walks-${stamp}.sql.gz`;
    const tables = BACKUP_TABLES.map((t) => `-t ${t}`).join(' ');
    return (
        `set -o pipefail && umask 077 && mkdir -p ${VPS_APP_DIR}/backups && cd ${VPS_APP_DIR} && ` +
        `docker compose exec -T postgres pg_dump -U petcare -d petcare ${tables} | gzip > ${file} && ` +
        `echo "backup: ${file} $(du -h ${file} | cut -f1)"`
    );
}
