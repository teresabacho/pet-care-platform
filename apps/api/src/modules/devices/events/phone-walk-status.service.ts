import { ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { DataSource, In, IsNull, Repository } from 'typeorm';
import {
    DeviceEventType,
    DeviceType,
    PhoneLinkDto,
    PhoneLinkState,
    PhoneWalkStatusDto,
    TrackingSessionStatus,
    WalkSegmentStatus,
} from '@pet-care/shared';
import { Device } from '../entities/device.entity';
import { DeviceState } from '../entities/device-state.entity';
import { Booking } from '../../bookings/entities/booking.entity';
import { DEVICE_ACCESS_BOOKING_STATUSES } from '../access/device-access.policy';
import { ONLINE_WINDOW_MS } from '../control/device-status.service';
import { DeviceEvent } from './device-event.entity';
import { DeviceEventsService } from './device-events.service';
import { evaluateDeviceConditions } from './device-event.rules';

interface RunningWalk {
    bookingId: string;
    startedAt: Date;
}

/**
 * "Does the caretaker's phone send points?" ([M]) for the caretaker's device page and for both
 * sides of a booking. Times only — never coordinates. The silent-phone warning is the same rule
 * the minute check uses for PHONE_SILENT_DURING_WALK (evaluateDeviceConditions), evaluated live
 * here so the page does not wait for the scheduler; the open event's start is added when it exists.
 *
 * Privacy: the pet owner sees the caretaker's phones only while a walk of their booking runs
 * (same rule as BOOKING_OWNER device access); outside a walk they get no phones at all.
 */
@Injectable()
export class PhoneWalkStatusService {
    constructor(
        @InjectRepository(Device) private readonly devices: Repository<Device>,
        @InjectRepository(DeviceState) private readonly states: Repository<DeviceState>,
        @InjectRepository(DeviceEvent) private readonly events: Repository<DeviceEvent>,
        @InjectRepository(Booking) private readonly bookings: Repository<Booking>,
        private readonly dataSource: DataSource,
        private readonly deviceEvents: DeviceEventsService,
    ) {}

    /** Booking page: the caretaker or the pet owner of `bookingId`. */
    async forBooking(bookingId: string, userId: string, now = new Date()): Promise<PhoneWalkStatusDto> {
        const booking = await this.bookings.findOne({
            where: { id: bookingId },
            select: { id: true, ownerId: true, caretakerId: true },
        });
        if (!booking) throw new NotFoundException('Замовлення не знайдено');
        const isCaretaker = booking.caretakerId === userId;
        if (!isCaretaker && booking.ownerId !== userId) {
            throw new ForbiddenException('Ви не є учасником цього замовлення');
        }
        const walk = await this.runningWalk(booking.caretakerId, bookingId);
        if (!isCaretaker && !walk) return this.empty(bookingId);
        return this.build(booking.caretakerId, walk, bookingId, isCaretaker, now);
    }

    /** Caretaker's own phone page: their running walk (any booking), limited to `deviceId`. */
    async forOwnPhone(device: Device, now = new Date()): Promise<PhoneWalkStatusDto> {
        if (device.type !== DeviceType.PHONE || !device.userId) return this.empty(null);
        const walk = await this.runningWalk(device.userId, null);
        return this.build(device.userId, walk, walk?.bookingId ?? null, true, now, [device.id]);
    }

    private async build(
        caretakerId: string,
        walk: RunningWalk | null,
        bookingId: string | null,
        withIds: boolean,
        now: Date,
        onlyDeviceIds?: string[],
    ): Promise<PhoneWalkStatusDto> {
        const threshold = this.deviceEvents.thresholds();
        const phones = await this.devices.find({
            where: {
                userId: caretakerId,
                type: DeviceType.PHONE,
                isActive: true,
                ...(onlyDeviceIds && { id: In(onlyDeviceIds) }),
            },
            select: { id: true, name: true },
            order: { createdAt: 'ASC' },
        });
        const ids = phones.map((p) => p.id);
        const [states, openEvents] = await Promise.all([
            ids.length ? this.states.find({ where: { deviceId: In(ids) } }) : Promise.resolve([]),
            ids.length && walk
                ? this.events.find({
                      where: {
                          deviceId: In(ids),
                          type: DeviceEventType.PHONE_SILENT_DURING_WALK,
                          resolvedAt: IsNull(),
                      },
                  })
                : Promise.resolve([]),
        ]);
        const stateOf = new Map(states.map((s) => [s.deviceId, s]));

        const links: PhoneLinkDto[] = phones.map((p) => {
            const s = stateOf.get(p.id);
            const lastSeen = s?.lastSeenAt ?? null;
            return {
                deviceId: withIds ? p.id : null,
                name: p.name,
                state: linkState(lastSeen, now),
                lastMessageAt: iso(lastSeen),
                lastPointAt: iso(s?.lastFixReceivedAt ?? null),
            };
        });

        // Silent = every phone meets the PHONE_SILENT_DURING_WALK rule (one phone sending is enough).
        let silentMinutes: number | null = null;
        if (walk) {
            const perPhone = phones.map((p) => {
                const s = stateOf.get(p.id);
                const c = evaluateDeviceConditions(
                    {
                        type: DeviceType.PHONE,
                        connected: false,
                        lastSeenAt: s?.lastSeenAt ?? null,
                        lastFixReceivedAt: s?.lastFixReceivedAt ?? null,
                        lastNoFixAt: s?.lastNoFixAt ?? null,
                        batteryLevel: null,
                        activeWalk: walk,
                    },
                    now,
                    threshold,
                ).find((x) => x.type === DeviceEventType.PHONE_SILENT_DURING_WALK);
                return c ? Number(c.details.minutesSilent) : null;
            });
            if (phones.length === 0) {
                const m = Math.floor((now.getTime() - walk.startedAt.getTime()) / 60_000);
                silentMinutes = m > threshold.phoneSilentMinutes ? m : null;
            } else if (perPhone.every((m) => m !== null)) {
                silentMinutes = Math.min(...(perPhone as number[]));
            }
        }
        const silentEvent = openEvents
            .filter((e) => !walk || e.bookingId === walk.bookingId)
            .sort((a, b) => a.startedAt.getTime() - b.startedAt.getTime())[0];

        const newest = (key: 'lastMessageAt' | 'lastPointAt') =>
            links.map((l) => l[key]).filter((x): x is string => !!x).sort().pop() ?? null;
        return {
            bookingId,
            walkStartedAt: walk ? walk.startedAt.toISOString() : null,
            state: aggregate(links),
            lastMessageAt: newest('lastMessageAt'),
            lastPointAt: newest('lastPointAt'),
            phones: links,
            silentDuringWalk: silentMinutes !== null,
            silentMinutes,
            thresholdMinutes: threshold.phoneSilentMinutes,
            silentEventSince: silentMinutes !== null && silentEvent ? silentEvent.startedAt.toISOString() : null,
        };
    }

    private empty(bookingId: string | null): PhoneWalkStatusDto {
        return {
            bookingId,
            walkStartedAt: null,
            state: PhoneLinkState.NO_PHONE,
            lastMessageAt: null,
            lastPointAt: null,
            phones: [],
            silentDuringWalk: false,
            silentMinutes: null,
            thresholdMinutes: this.deviceEvents.thresholds().phoneSilentMinutes,
            silentEventSince: null,
        };
    }

    /** The caretaker's running walk (ACTIVE segment, ACTIVE session, active booking), newest first. */
    private async runningWalk(caretakerId: string, bookingId: string | null): Promise<RunningWalk | null> {
        const params: unknown[] = [
            WalkSegmentStatus.ACTIVE,
            TrackingSessionStatus.ACTIVE,
            [...DEVICE_ACCESS_BOOKING_STATUSES],
            caretakerId,
        ];
        if (bookingId) params.push(bookingId);
        const [row] = await this.dataSource.query<Array<{ bookingId: string; startedAt: Date }>>(
            `SELECT b.id AS "bookingId", ws.started_at AS "startedAt"
               FROM walk_segments ws
               JOIN tracking_sessions s ON s.id = ws.session_id
               JOIN bookings b ON b.id = s.booking_id
              WHERE ws.status = $1 AND s.status = $2 AND b.status::text = ANY($3::text[])
                AND b.caretaker_id = $4 ${bookingId ? 'AND b.id = $5' : ''}
              ORDER BY ws.started_at DESC
              LIMIT 1`,
            params,
        );
        return row ? { bookingId: row.bookingId, startedAt: new Date(row.startedAt) } : null;
    }
}

function linkState(lastSeen: Date | null, now: Date): PhoneLinkState {
    if (!lastSeen) return PhoneLinkState.NEVER;
    return now.getTime() - lastSeen.getTime() <= ONLINE_WINDOW_MS ? PhoneLinkState.SENDING : PhoneLinkState.NOT_SENDING;
}

function aggregate(links: PhoneLinkDto[]): PhoneLinkState {
    if (!links.length) return PhoneLinkState.NO_PHONE;
    for (const s of [PhoneLinkState.SENDING, PhoneLinkState.NOT_SENDING]) {
        if (links.some((l) => l.state === s)) return s;
    }
    return PhoneLinkState.NEVER;
}

function iso(d: Date | null): string | null {
    return d ? d.toISOString() : null;
}
