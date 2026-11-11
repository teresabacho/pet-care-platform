import { Injectable, NotFoundException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { DataSource, Repository } from 'typeorm';
import { DeviceAccessLogAction, DeviceLastPositionDto, DeviceTrackDto, DeviceTrackPointDto } from '@pet-care/shared';
import { DeviceAccessLog } from '../entities/device-access-log.entity';
import { DeviceAccess, DeviceActor } from './device-access.service';
import { TimeWindow } from './device-access.policy';

export const DEFAULT_TRACK_MAX_POINTS = 2000;
export const TRACK_MAX_POINTS_LIMIT = 10000;
export const TRACK_MAX_RANGE_MS = 7 * 24 * 3600 * 1000;

interface Interval {
    from: Date;
    to: Date;
}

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

function intervalSql(intervals: Interval[], firstParam: number): { where: string; params: Date[] } {
    const params: Date[] = [];
    const parts = intervals.map((i) => {
        params.push(i.from, i.to);
        const a = firstParam + params.length - 2;
        return `(fix_time >= $${a} AND fix_time <= $${a + 1})`;
    });
    return { where: parts.join(' OR '), params };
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
