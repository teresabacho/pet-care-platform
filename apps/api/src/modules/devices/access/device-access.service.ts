import { ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { In, IsNull, MoreThan, Repository } from 'typeorm';
import { DeviceAccessRelation, DeviceType, PlatformRole, UserRole, WalkSegmentStatus } from '@pet-care/shared';
import { staffRoleOf } from '../../auth/account';
import { User } from '../../auth/entities/user.entity';
import { Device } from '../entities/device.entity';
import { DeviceSupportGrant } from '../entities/device-support-grant.entity';
import { Booking } from '../../bookings/entities/booking.entity';
import { WalkSegment } from '../../tracking/entities/walk-segment.entity';
import {
    DEVICE_ACCESS_BOOKING_STATUSES,
    DeviceAccessDecision,
    DeviceAccessFacts,
    DeviceAction,
    decideDeviceAccess,
} from './device-access.policy';

/** Who is asking. Matches the authenticated User (JwtStrategy) without depending on the entity. */
export interface DeviceActor {
    id: string;
    // NULL = staff account ([L]); a member's platformRole is ignored (see auth/account.ts).
    role: UserRole | null;
    platformRole: PlatformRole | null;
}

export interface DeviceAccess extends DeviceAccessDecision {
    device: Device;
    // First name of the phone's owner (the caretaker), loaded only when the pet owner views the phone.
    caretakerFirstName?: string | null;
}

const FORBIDDEN: Record<DeviceAction, string> = {
    [DeviceAction.VIEW]: 'Доступ заборонено: це не ваш пристрій',
    [DeviceAction.VIEW_STATUS]: 'Доступ заборонено: це не ваш пристрій',
    [DeviceAction.VIEW_POSITIONS]: 'Координати пристрою недоступні: потрібен дозвіл власника',
    [DeviceAction.SEND_COMMAND]: 'Керувати трекером може лише власник або доглядальник під час замовлення',
    [DeviceAction.SEND_CUSTOM_COMMAND]: 'Довільну команду може надіслати лише адміністратор',
    [DeviceAction.MANAGE]: 'Змінювати пристрій може лише його власник',
    [DeviceAction.MANAGE_SUPPORT_ACCESS]: 'Доступом підтримки керує лише власник пристрою',
};

/**
 * Loads the facts the access matrix needs (bookings, running walks, support grants) and applies
 * decideDeviceAccess. Every device endpoint goes through `require` — there is no other way
 * to obtain a Device for a request. Bookings and walks are only read here, never changed.
 */
@Injectable()
export class DeviceAccessService {
    constructor(
        @InjectRepository(Device) private readonly devices: Repository<Device>,
        @InjectRepository(DeviceSupportGrant) private readonly grants: Repository<DeviceSupportGrant>,
        @InjectRepository(Booking) private readonly bookings: Repository<Booking>,
        @InjectRepository(WalkSegment) private readonly segments: Repository<WalkSegment>,
    ) {}

    /** The device if `actor` may perform `action` on it; 404 unknown device, 403 otherwise. */
    async require(actor: DeviceActor, deviceId: string, action: DeviceAction, now = new Date()): Promise<DeviceAccess> {
        const device = await this.devices.findOne({ where: { id: deviceId } });
        if (!device) throw new NotFoundException('Пристрій не знайдено');
        const access = await this.evaluate(actor, device, now);
        if (!access || !access.actions.has(action)) {
            // Someone with no relation to the device learns nothing beyond "forbidden".
            throw new ForbiddenException(access ? FORBIDDEN[action] : FORBIDDEN[DeviceAction.VIEW]);
        }
        return access;
    }

    async evaluate(actor: DeviceActor, device: Device, now = new Date()): Promise<DeviceAccess | null> {
        const isOwner = device.userId !== null && device.userId === actor.id;
        const staffRole = staffRoleOf({ role: actor.role, platformRole: actor.platformRole ?? null });
        const facts: DeviceAccessFacts = {
            user: { id: actor.id, platformRole: staffRole },
            device,
            caretakerBooking: isOwner ? null : await this.findCaretakerBooking(actor.id, device),
            ownerWalk: null,
            supportGrant: null,
        };
        if (!isOwner && !facts.caretakerBooking) facts.ownerWalk = await this.findOwnerWalk(actor.id, device);
        if (!isOwner && staffRole) facts.supportGrant = await this.findActiveGrant(device, now);
        const decision = decideDeviceAccess(facts);
        if (!decision) return null;
        if (decision.relation === DeviceAccessRelation.BOOKING_OWNER && device.userId) {
            // Only the first name: no surname, e-mail or phone number reach the pet owner.
            const caretaker = await this.devices.manager.findOne(User, {
                where: { id: device.userId },
                select: { id: true, firstName: true },
            });
            return { ...decision, device, caretakerFirstName: caretaker?.firstName?.trim() || null };
        }
        return { ...decision, device };
    }

    /**
     * Devices the actor may see without owning them, right now: the trackers of pets they look
     * after in an active booking, and the phones of caretakers walking their pet.
     */
    async listShared(actor: DeviceActor, now = new Date()): Promise<DeviceAccess[]> {
        const asCaretaker = await this.bookings.find({
            where: { caretakerId: actor.id, status: In([...DEVICE_ACCESS_BOOKING_STATUSES]) },
            select: { id: true, petId: true, ownerId: true },
        });
        const trackers = asCaretaker.length
            ? await this.devices.find({
                  where: asCaretaker.map((b) => ({ type: DeviceType.TRACKER, petId: b.petId, userId: b.ownerId })),
              })
            : [];

        const walks = await this.segments
            .createQueryBuilder('ws')
            .innerJoin('ws.session', 's')
            .innerJoin('s.booking', 'b')
            .select('b.caretaker_id', 'caretakerId')
            .where('b.owner_id = :userId', { userId: actor.id })
            .andWhere('b.status IN (:...statuses)', { statuses: DEVICE_ACCESS_BOOKING_STATUSES })
            .andWhere('ws.status = :active', { active: WalkSegmentStatus.ACTIVE })
            .getRawMany<{ caretakerId: string }>();
        const phones = walks.length
            ? await this.devices.find({
                  where: walks.map((w) => ({ type: DeviceType.PHONE, userId: w.caretakerId })),
              })
            : [];

        const seen = new Set<string>();
        const out: DeviceAccess[] = [];
        for (const device of [...trackers, ...phones]) {
            if (seen.has(device.id) || device.userId === actor.id) continue;
            seen.add(device.id);
            const access = await this.evaluate(actor, device, now);
            if (access) out.push(access);
        }
        return out;
    }

    /** Active booking for the pet wearing this tracker where `userId` is the caretaker. */
    private async findCaretakerBooking(
        userId: string,
        device: Device,
    ): Promise<DeviceAccessFacts['caretakerBooking']> {
        if (device.type !== DeviceType.TRACKER || !device.petId || !device.userId) return null;
        const row = await this.bookings
            .createQueryBuilder('b')
            .leftJoin('tracking_sessions', 's', 's.booking_id = b.id')
            .select('b.id', 'id')
            .addSelect('b.scheduled_start', 'scheduledStart')
            .addSelect('b.actual_start', 'actualStart')
            .addSelect('s.started_at', 'sessionStart')
            .where('b.pet_id = :petId', { petId: device.petId })
            .andWhere('b.caretaker_id = :userId', { userId })
            // The tracker's owner must be the one who booked: a re-sold tracker gives no access.
            .andWhere('b.owner_id = :ownerId', { ownerId: device.userId })
            .andWhere('b.status IN (:...statuses)', { statuses: DEVICE_ACCESS_BOOKING_STATUSES })
            .orderBy('b.scheduled_start', 'DESC')
            .limit(1)
            .getRawOne<{ id: string; scheduledStart: Date; actualStart: Date | null; sessionStart: Date | null }>();
        if (!row) return null;
        // Positions are visible from when the pet came to the caretaker: the earliest of the planned
        // start, the actual start and the tracking session (created at handover).
        const candidates = [row.scheduledStart, row.actualStart, row.sessionStart]
            .filter((d): d is Date => d !== null && d !== undefined)
            .map((d) => new Date(d));
        const startedAt = new Date(Math.min(...candidates.map((d) => d.getTime())));
        return { id: row.id, startedAt };
    }

    /** Running walk of an active booking where `userId` owns the pet and the phone's owner is the caretaker. */
    private async findOwnerWalk(userId: string, device: Device): Promise<DeviceAccessFacts['ownerWalk']> {
        if (device.type !== DeviceType.PHONE || !device.userId) return null;
        const row = await this.segments
            .createQueryBuilder('ws')
            .innerJoin('ws.session', 's')
            .innerJoin('s.booking', 'b')
            .select('b.id', 'bookingId')
            .addSelect('ws.started_at', 'startedAt')
            .where('b.owner_id = :userId', { userId })
            .andWhere('b.caretaker_id = :caretakerId', { caretakerId: device.userId })
            .andWhere('b.status IN (:...statuses)', { statuses: DEVICE_ACCESS_BOOKING_STATUSES })
            .andWhere('ws.status = :active', { active: WalkSegmentStatus.ACTIVE })
            .orderBy('ws.started_at', 'DESC')
            .limit(1)
            .getRawOne<{ bookingId: string; startedAt: Date }>();
        return row ? { bookingId: row.bookingId, startedAt: new Date(row.startedAt) } : null;
    }

    /** A grant counts only if the current owner gave it after they got the device. */
    async findActiveGrant(device: Device, now = new Date()): Promise<DeviceSupportGrant | null> {
        if (!device.userId) return null;
        const grant = await this.grants.findOne({
            where: { deviceId: device.id, grantedBy: device.userId, revokedAt: IsNull(), expiresAt: MoreThan(now) },
            order: { expiresAt: 'DESC' },
        });
        if (!grant) return null;
        if (device.ownedSince && grant.createdAt < device.ownedSince) return null;
        return grant;
    }
}
