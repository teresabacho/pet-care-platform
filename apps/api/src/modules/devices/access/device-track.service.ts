import { Injectable, NotFoundException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { DataSource, Repository } from 'typeorm';
import {
    AdminPositionRowDto,
    AdminPositionsPageDto,
    DeviceAccessLogAction,
    DeviceLastPositionDto,
    DeviceTrackDto,
    DeviceTrackPointDto,
} from '@pet-care/shared';
import { DeviceAccessLog } from '../entities/device-access-log.entity';
import { DeviceAccess, DeviceActor } from './device-access.service';
import { TimeWindow } from './device-access.policy';

export const DEFAULT_TRACK_MAX_POINTS = 2000;
export const TRACK_MAX_POINTS_LIMIT = 10000;
export const TRACK_MAX_RANGE_MS = 7 * 24 * 3600 * 1000;
// Admin panel ([L]): route / points table / CSV for an arbitrary period, up to this long.
export const ADMIN_RANGE_MAX_MS = 92 * 24 * 3600 * 1000;
export const POSITIONS_PAGE_MAX = 500;
const EXPORT_BATCH = 2000;
const KNOTS_TO_KMH = 1.852;

export const POSITIONS_CSV_HEADER =
    'fix_time_utc,server_time_utc,latitude,longitude,speed_kmh,course,altitude,accuracy_m,battery_percent,battery_voltage,gps_valid,alarm,source';

type FullRow = {
    fix_time: Date;
    server_time: Date | null;
    lat: number;
    lng: number;
    speed_knots: number | null;
    course: number | null;
    altitude: number | null;
    accuracy: number | null;
    battery_level: number | null;
    battery_voltage: number | null;
    valid: boolean;
    alarm: string | null;
    source: string;
};

const FULL_COLUMNS = `fix_time, server_time, ST_Y(geog::geometry) AS lat, ST_X(geog::geometry) AS lng, speed_knots,
       course, altitude, accuracy, battery_level, battery_voltage, valid, alarm, source`;

interface Interval {
    from: Date;
    to: Date;
}

export type AnalysisRow = { fix_time: Date; lat: number; lng: number; valid: boolean; accuracy: number | null; source: string };

type PositionRow = { fix_time: Date; lat: number; lng: number; speed_knots: number | null; course: number | null };

/**
 * The only REST reader of device coordinates ([K1] last position, [K2]/[K3] track history).
 * Every query is clipped to the caller's PositionScope, and every staff read under a support
 * grant is written to device_access_logs (counts and times only — never coordinates, never logged).
 */
@Injectable()
export class DeviceTrackService {
    constructor(
        private readonly dataSource: DataSource,
        @InjectRepository(DeviceAccessLog) private readonly logs: Repository<DeviceAccessLog>,
    ) {}

    async getLastPosition(access: DeviceAccess, actor: DeviceActor, now = new Date()): Promise<DeviceLastPositionDto> {
        const intervals = clip(access.scope.windows, new Date(0), now);
        let row: PositionRow | undefined;
        if (intervals.length) {
            const { where, params } = intervalSql(intervals, 2);
            [row] = (await this.dataSource.query(
                `SELECT fix_time, ST_Y(geog::geometry) AS lat, ST_X(geog::geometry) AS lng, speed_knots, course
                   FROM device_positions WHERE device_id = $1 AND (${where})
                  ORDER BY fix_time DESC LIMIT 1`,
                [access.device.id, ...params],
            )) as PositionRow[];
        }
        await this.audit(access, actor, DeviceAccessLogAction.LAST_POSITION, null, null, row ? 1 : 0);
        if (!row) throw new NotFoundException('Від пристрою ще немає точок, доступних вам');
        return { deviceId: access.device.id, ...toPoint(row) };
    }

    /**
     * Positions in [from, to] the caller may see. Large ranges are thinned to at most `maxPoints`
     * by keeping every k-th point (the first and the last are always kept).
     */
    async getTrack(
        access: DeviceAccess,
        actor: DeviceActor,
        from: Date,
        to: Date,
        maxPoints = DEFAULT_TRACK_MAX_POINTS,
    ): Promise<DeviceTrackDto> {
        const intervals = clip(access.scope.windows, from, to);
        let total = 0;
        let rows: PositionRow[] = [];
        if (intervals.length) {
            const { where, params } = intervalSql(intervals, 2);
            const base = `FROM device_positions WHERE device_id = $1 AND (${where})`;
            const [{ n }] = (await this.dataSource.query(`SELECT COUNT(*)::int AS n ${base}`, [
                access.device.id,
                ...params,
            ])) as Array<{ n: number }>;
            total = n;
            if (total) {
                const step = Math.max(1, Math.ceil(total / maxPoints));
                rows = (await this.dataSource.query(
                    `SELECT fix_time, lat, lng, speed_knots, course FROM (
                         SELECT fix_time, ST_Y(geog::geometry) AS lat, ST_X(geog::geometry) AS lng, speed_knots, course,
                                ROW_NUMBER() OVER (ORDER BY fix_time) AS rn, COUNT(*) OVER () AS cnt
                         ${base}) t
                      WHERE (rn - 1) % $${params.length + 2} = 0 OR rn = cnt
                      ORDER BY fix_time`,
                    [access.device.id, ...params, step],
                )) as PositionRow[];
            }
        }
        await this.audit(access, actor, DeviceAccessLogAction.TRACK, from, to, rows.length);
        return {
            deviceId: access.device.id,
            from: from.toISOString(),
            to: to.toISOString(),
            totalPoints: total,
            downsampled: rows.length < total,
            points: rows.map(toPoint),
        };
    }

    /**
     * Every position in [from, to] the caller may see, unthinned, with the fields track cleaning
     * needs (walk analysis [I]). Capped at `limit` rows (oldest first). Audited like the track.
     */
    async getAnalysisPoints(
        access: DeviceAccess,
        actor: DeviceActor,
        from: Date,
        to: Date,
        limit: number,
    ): Promise<AnalysisRow[]> {
        const intervals = clip(access.scope.windows, from, to);
        let rows: AnalysisRow[] = [];
        if (intervals.length) {
            const { where, params } = intervalSql(intervals, 2);
            rows = (await this.dataSource.query(
                `SELECT fix_time, ST_Y(geog::geometry) AS lat, ST_X(geog::geometry) AS lng, valid, accuracy, source
                   FROM device_positions WHERE device_id = $1 AND (${where})
                  ORDER BY fix_time LIMIT $${params.length + 2}`,
                [access.device.id, ...params, limit],
            )) as AnalysisRow[];
        }
        await this.audit(access, actor, DeviceAccessLogAction.TRACK, from, to, rows.length);
        return rows;
    }

    /** Points table (Traccar "Route" report): chronological, paged. Same scope and audit rules as the track. */
    async getPositionsPage(
        access: DeviceAccess,
        actor: DeviceActor,
        from: Date,
        to: Date,
        page: number,
        pageSize: number,
    ): Promise<AdminPositionsPageDto> {
        const size = Math.min(Math.max(1, Math.floor(pageSize)), POSITIONS_PAGE_MAX);
        const pageNo = Math.max(1, Math.floor(page));
        const intervals = clip(access.scope.windows, from, to);
        let total = 0;
        let rows: FullRow[] = [];
        if (intervals.length) {
            const { where, params } = intervalSql(intervals, 2);
            const base = `FROM device_positions WHERE device_id = $1 AND (${where})`;
            const [{ n }] = (await this.dataSource.query(`SELECT COUNT(*)::int AS n ${base}`, [
                access.device.id,
                ...params,
            ])) as Array<{ n: number }>;
            total = n;
            const offset = (pageNo - 1) * size;
            if (total > offset) {
                const p = params.length + 2;
                rows = (await this.dataSource.query(
                    `SELECT ${FULL_COLUMNS} ${base} ORDER BY fix_time LIMIT $${p} OFFSET $${p + 1}`,
                    [access.device.id, ...params, size, offset],
                )) as FullRow[];
            }
        }
        await this.audit(access, actor, DeviceAccessLogAction.POSITIONS, from, to, rows.length);
        return {
            deviceId: access.device.id,
            from: from.toISOString(),
            to: to.toISOString(),
            page: pageNo,
            pageSize: size,
            total,
            rows: rows.map(toRow),
        };
    }

    /**
     * CSV of every point in [from, to] the caller may see, written in batches (keyset on fix_time,
     * unique per device) so a long period never sits in memory. Coordinates go only into the
     * response body, never into logs. Returns the number of rows written.
     */
    async exportCsv(
        access: DeviceAccess,
        actor: DeviceActor,
        from: Date,
        to: Date,
        write: (chunk: string) => Promise<void>,
    ): Promise<number> {
        await write(POSITIONS_CSV_HEADER + '\n');
        const intervals = clip(access.scope.windows, from, to);
        let count = 0;
        if (intervals.length) {
            const { where, params } = intervalSql(intervals, 2);
            const cursor = params.length + 2;
            let last: Date | null = null;
            for (;;) {
                const batch = (await this.dataSource.query(
                    `SELECT ${FULL_COLUMNS} FROM device_positions
                      WHERE device_id = $1 AND (${where})
                        AND ($${cursor}::timestamptz IS NULL OR fix_time > $${cursor}::timestamptz)
                      ORDER BY fix_time LIMIT ${EXPORT_BATCH}`,
                    [access.device.id, ...params, last],
                )) as FullRow[];
                if (!batch.length) break;
                await write(batch.map(csvLine).join(''));
                count += batch.length;
                last = new Date(batch[batch.length - 1].fix_time);
                if (batch.length < EXPORT_BATCH) break;
            }
        }
        await this.audit(access, actor, DeviceAccessLogAction.EXPORT, from, to, count);
        return count;
    }

    private async audit(
        access: DeviceAccess,
        actor: DeviceActor,
        action: DeviceAccessLogAction,
        rangeFrom: Date | null,
        rangeTo: Date | null,
        points: number,
    ): Promise<void> {
        if (!access.auditGrantId) return;
        await this.logs.insert({
            deviceId: access.device.id,
            grantId: access.auditGrantId,
            actorUserId: actor.id,
            action,
            rangeFrom,
            rangeTo,
            points,
        });
    }
}

/** Intersect the scope windows with [from, to]; drops empty pieces. */
export function clip(windows: TimeWindow[], from: Date, to: Date): Interval[] {
    const out: Interval[] = [];
    for (const w of windows) {
        const a = w.from > from ? w.from : from;
        const b = w.to && w.to < to ? w.to : to;
        if (a <= b) out.push({ from: a, to: b });
    }
    return out;
}

export function intervalSql(intervals: Interval[], firstParam: number): { where: string; params: Date[] } {
    const params: Date[] = [];
    const parts = intervals.map((i) => {
        params.push(i.from, i.to);
        const a = firstParam + params.length - 2;
        return `(fix_time >= $${a} AND fix_time <= $${a + 1})`;
    });
    return { where: parts.join(' OR '), params };
}

function speedKmh(knots: number | null): number | null {
    return knots === null ? null : Math.round(knots * KNOTS_TO_KMH * 10) / 10;
}

function toRow(r: FullRow): AdminPositionRowDto {
    return {
        fixTime: new Date(r.fix_time).toISOString(),
        serverTime: r.server_time ? new Date(r.server_time).toISOString() : null,
        latitude: Number(r.lat),
        longitude: Number(r.lng),
        speedKmh: speedKmh(r.speed_knots),
        course: r.course,
        batteryLevel: r.battery_level,
        batteryVoltage: r.battery_voltage,
        gpsValid: r.valid,
        source: r.source,
    };
}

function csvCell(v: string | number | boolean | null): string {
    if (v === null) return '';
    if (typeof v !== 'string') return String(v);
    // Text cells: a leading = + - @ is neutralised against spreadsheet formulas, quotes when needed.
    const safe = /^[=+\-@]/.test(v) ? `'${v}` : v;
    return /[",\n\r]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
}

export function csvLine(r: FullRow): string {
    const cells: Array<string | number | boolean | null> = [
        new Date(r.fix_time).toISOString(),
        r.server_time ? new Date(r.server_time).toISOString() : null,
        Number(r.lat),
        Number(r.lng),
        speedKmh(r.speed_knots),
        r.course,
        r.altitude,
        r.accuracy,
        r.battery_level,
        r.battery_voltage,
        r.valid,
        r.alarm,
        r.source,
    ];
    return cells.map(csvCell).join(',') + '\n';
}

function toPoint(row: PositionRow): DeviceTrackPointDto {
    return {
        fixTime: new Date(row.fix_time).toISOString(),
        latitude: Number(row.lat),
        longitude: Number(row.lng),
        speedKnots: row.speed_knots,
        course: row.course,
    };
}
