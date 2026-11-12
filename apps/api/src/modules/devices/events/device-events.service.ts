import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectRepository } from '@nestjs/typeorm';
import { DataSource, In, IsNull, Not, Repository } from 'typeorm';
import { DeviceEventDto, DeviceEventType, DeviceType, WalkSegmentStatus } from '@pet-care/shared';
import { Device } from '../entities/device.entity';
import { DeviceState } from '../entities/device-state.entity';
import { DeviceConnections } from '../control/device-connections';
import { DEVICE_ACCESS_BOOKING_STATUSES } from '../access/device-access.policy';
import { DeviceEvent } from './device-event.entity';
import { DeviceEventRead } from './device-event-read.entity';
import {
    DEFAULT_EVENT_THRESHOLDS,
    DeviceCondition,
    DeviceEventThresholds,
    evaluateDeviceConditions,
} from './device-event.rules';

export interface EventsRunResult {
    devices: number;
    opened: number;
    resolved: number;
}

export interface EventListOptions {
    // null = events of every device (staff "all devices" view).
    deviceIds: string[] | null;
    unreadOnly?: boolean;
    limit?: number;
}

/**
 * Turns device state into events ([L], reusable for [M]): `run(now)` evaluates every owned,
 * active device with evaluateDeviceConditions, opens an event for each new condition and
 * resolves open events whose condition is gone. Run every minute by DeviceEventsScheduler
 * and directly by tests. Logs counts only.
 */
@Injectable()
export class DeviceEventsService {
    private readonly logger = new Logger(DeviceEventsService.name);

    constructor(
        @InjectRepository(DeviceEvent) private readonly events: Repository<DeviceEvent>,
        @InjectRepository(DeviceEventRead) private readonly reads: Repository<DeviceEventRead>,
        @InjectRepository(Device) private readonly devices: Repository<Device>,
        @InjectRepository(DeviceState) private readonly states: Repository<DeviceState>,
        private readonly dataSource: DataSource,
        private readonly connections: DeviceConnections,
        private readonly config: ConfigService,
    ) {}

    thresholds(): DeviceEventThresholds {
        const n = (key: string, def: number) => {
            const v = Number(this.config.get<string>(key, String(def)));
            return Number.isFinite(v) && v > 0 ? v : def;
        };
        return {
            offlineMinutes: n('DEVICE_EVENT_OFFLINE_MINUTES', DEFAULT_EVENT_THRESHOLDS.offlineMinutes),
            lowBatteryPercent: n('DEVICE_EVENT_LOW_BATTERY_PERCENT', DEFAULT_EVENT_THRESHOLDS.lowBatteryPercent),
            noGpsMinutes: n('DEVICE_EVENT_NO_GPS_MINUTES', DEFAULT_EVENT_THRESHOLDS.noGpsMinutes),
            phoneSilentMinutes: n('DEVICE_EVENT_PHONE_SILENT_MINUTES', DEFAULT_EVENT_THRESHOLDS.phoneSilentMinutes),
        };
    }

    async run(now = new Date(), onlyDeviceIds?: string[]): Promise<EventsRunResult> {
        const t = this.thresholds();
        const where = { userId: Not(IsNull()), isActive: true, ...(onlyDeviceIds && { id: In(onlyDeviceIds) }) };
        const devices = await this.devices.find({ where, select: { id: true, type: true, userId: true } });
        const ids = devices.map((d) => d.id);
        const [states, walks, open] = await Promise.all([
            ids.length ? this.states.find({ where: { deviceId: In(ids) } }) : Promise.resolve([]),
            this.activeWalksByCaretaker(),
            this.events.find({
                where: { resolvedAt: IsNull(), ...(onlyDeviceIds && { deviceId: In(onlyDeviceIds) }) },
            }),
        ]);
        const stateOf = new Map(states.map((s) => [s.deviceId, s]));
        const openOf = new Map<string, DeviceEvent[]>();
        for (const e of open) openOf.set(e.deviceId, [...(openOf.get(e.deviceId) ?? []), e]);

        let opened = 0;
        let resolved = 0;
        const evaluated = new Set<string>();
        for (const d of devices) {
            evaluated.add(d.id);
            const s = stateOf.get(d.id);
            const conditions = evaluateDeviceConditions(
                {
                    type: d.type,
                    connected: this.connections.isConnected(d.id),
                    lastSeenAt: s?.lastSeenAt ?? null,
                    lastFixReceivedAt: s?.lastFixReceivedAt ?? null,
                    lastNoFixAt: s?.lastNoFixAt ?? null,
                    batteryLevel: s?.batteryLevel ?? null,
                    activeWalk: d.type === DeviceType.PHONE && d.userId ? (walks.get(d.userId) ?? null) : null,
                },
                now,
                t,
            );
            const current = openOf.get(d.id) ?? [];
            const want = new Map<DeviceEventType, DeviceCondition>(conditions.map((c) => [c.type, c]));
            for (const e of current) {
                if (!want.has(e.type)) {
                    await this.events.update(e.id, { resolvedAt: now });
                    resolved++;
                }
            }
            for (const c of conditions) {
                if (current.some((e) => e.type === c.type)) continue;
                const res = await this.events
                    .createQueryBuilder()
                    .insert()
                    .values({ deviceId: d.id, type: c.type, startedAt: now, bookingId: c.bookingId, details: c.details })
                    .orIgnore()
                    .execute();
                opened += res.identifiers.filter(Boolean).length;
            }
        }
        // Devices that were released, deactivated or deleted: their open events end now.
        for (const e of open) {
            if (!evaluated.has(e.deviceId)) {
                await this.events.update(e.id, { resolvedAt: now });
                resolved++;
            }
        }
        if (opened || resolved) this.logger.log(`device events: opened=${opened} resolved=${resolved}`);
        return { devices: devices.length, opened, resolved };
    }

    async list(userId: string, o: EventListOptions): Promise<DeviceEventDto[]> {
        if (o.deviceIds && !o.deviceIds.length) return [];
        const qb = this.events
            .createQueryBuilder('e')
            .innerJoin('e.device', 'd')
            .leftJoin(DeviceEventRead, 'r', 'r.event_id = e.id AND r.user_id = :userId', { userId })
            .select([
                'e.id AS id',
                'e.device_id AS "deviceId"',
                'd.name AS "deviceName"',
                'd.user_id AS "ownerId"',
                'e.type AS type',
                'e.started_at AS "startedAt"',
                'e.resolved_at AS "resolvedAt"',
                'e.booking_id AS "bookingId"',
                'e.details AS details',
                '(r.event_id IS NOT NULL) AS read',
            ])
            .orderBy('e.started_at', 'DESC')
            .limit(Math.min(o.limit ?? 100, 500));
        if (o.deviceIds) qb.where('e.device_id IN (:...ids)', { ids: o.deviceIds });
        if (o.unreadOnly) qb.andWhere('r.event_id IS NULL');
        const rows = await qb.getRawMany<{
            id: string;
            deviceId: string;
            deviceName: string;
            ownerId: string | null;
            type: DeviceEventType;
            startedAt: Date;
            resolvedAt: Date | null;
            bookingId: string | null;
            details: Record<string, number | string | null>;
            read: boolean;
        }>();
        return rows.map((r) => ({
            id: r.id,
            deviceId: r.deviceId,
            deviceName: r.deviceName,
            type: r.type,
            startedAt: new Date(r.startedAt).toISOString(),
            resolvedAt: r.resolvedAt ? new Date(r.resolvedAt).toISOString() : null,
            bookingId: r.bookingId,
            details: r.details ?? {},
            read: r.read,
            ownDevice: r.ownerId === userId,
        }));
    }

    /** Unread events per device for `userId`, limited to `deviceIds`. */
    async unreadByDevice(userId: string, deviceIds: string[]): Promise<Map<string, number>> {
        if (!deviceIds.length) return new Map();
        const rows = await this.events
            .createQueryBuilder('e')
            .leftJoin(DeviceEventRead, 'r', 'r.event_id = e.id AND r.user_id = :userId', { userId })
            .select('e.device_id', 'deviceId')
            .addSelect('COUNT(*)::int', 'n')
            .where('e.device_id IN (:...ids)', { ids: deviceIds })
            .andWhere('r.event_id IS NULL')
            .groupBy('e.device_id')
            .getRawMany<{ deviceId: string; n: number }>();
        return new Map(rows.map((r) => [r.deviceId, r.n]));
    }

    /** Marks events read; ids outside `deviceIds` (when given) are ignored. Returns how many are now read. */
    async markRead(userId: string, eventIds: string[] | 'all', deviceIds: string[] | null): Promise<number> {
        const qb = this.events.createQueryBuilder('e').select('e.id', 'id');
        if (eventIds !== 'all') {
            if (!eventIds.length) return 0;
            qb.where('e.id IN (:...eventIds)', { eventIds });
        }
        if (deviceIds) {
            if (!deviceIds.length) return 0;
            qb.andWhere('e.device_id IN (:...deviceIds)', { deviceIds });
        }
        const ids = (await qb.getRawMany<{ id: string }>()).map((r) => r.id);
        if (!ids.length) return 0;
        await this.reads
            .createQueryBuilder()
            .insert()
            .values(ids.map((eventId) => ({ eventId, userId })))
            .orIgnore()
            .execute();
        return ids.length;
    }

    /** caretakerId → running walk of an active booking (for the phone-silent rule). */
    private async activeWalksByCaretaker(): Promise<Map<string, { bookingId: string; startedAt: Date }>> {
        const rows = (await this.dataSource.query(
            `SELECT b.caretaker_id AS "caretakerId", b.id AS "bookingId", ws.started_at AS "startedAt"
               FROM walk_segments ws
               JOIN tracking_sessions s ON s.id = ws.session_id
               JOIN bookings b ON b.id = s.booking_id
              WHERE ws.status = $1 AND b.status = ANY($2)
              ORDER BY ws.started_at ASC`,
            [WalkSegmentStatus.ACTIVE, DEVICE_ACCESS_BOOKING_STATUSES],
        )) as Array<{ caretakerId: string; bookingId: string; startedAt: Date }>;
        // The newest walk wins when a caretaker somehow has two.
        return new Map(rows.map((r) => [r.caretakerId, { bookingId: r.bookingId, startedAt: new Date(r.startedAt) }]));
    }
}
