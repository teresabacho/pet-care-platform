import { Injectable, Logger } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Not, Repository } from 'typeorm';
import {
    DeviceCommandType,
    DeviceType,
    TrackingSessionStatus,
    WalkSegmentStatus,
    WalkTrackerCommandDto,
} from '@pet-care/shared';
import { Device } from '../entities/device.entity';
import { DeviceCommand } from '../entities/device-command.entity';
import { WalkSegment } from '../../tracking/entities/walk-segment.entity';
import { DeviceAccessService, DeviceActor } from '../access/device-access.service';
import { DEVICE_ACCESS_BOOKING_STATUSES, DeviceAction } from '../access/device-access.policy';
import { DeviceCommandsService } from './device-commands.service';
import { commandText } from './command-text';
import { toCommandDto } from './device-status.service';

/**
 * OI-192: «Почати прогулянку» / «Завершити прогулянку» switch the pet's tracker into walk mode
 * and back, so the caretaker does not have to open «Пристрої» → «Керування».
 *
 * Rules:
 * - START_WALK goes to every active TRACKER of the booking's pet owned by the booking owner whose
 *   protocol has the preset (tlt2h), and only if the caretaker has SEND_COMMAND on it ([K2]).
 * - STOP_WALK goes only to trackers that got an automatic START_WALK for this very walk, and only
 *   if no other ACTIVE walk still uses that tracker. A walk mode the owner switched on by hand is
 *   left alone.
 * - OI-193: a walk the server closes on booking completion (`completeSession`) gets the same STOP_WALK,
 *   on behalf of the system (`requested_by` null).
 * - Nothing here ever throws: a missing tracker, missing access or a failed enqueue is logged
 *   (ids and types only) and the walk starts / ends as usual.
 */
@Injectable()
export class WalkTrackerCommandsService {
    private readonly logger = new Logger(WalkTrackerCommandsService.name);

    constructor(
        @InjectRepository(Device) private readonly devices: Repository<Device>,
        @InjectRepository(DeviceCommand) private readonly commandsRepo: Repository<DeviceCommand>,
        @InjectRepository(WalkSegment) private readonly segments: Repository<WalkSegment>,
        private readonly access: DeviceAccessService,
        private readonly commands: DeviceCommandsService,
    ) {}

    /** After a walk segment was created: START_WALK to the pet's tracker(s). Never throws. */
    async onWalkStarted(segmentId: string, actor: DeviceActor): Promise<void> {
        try {
            const segment = await this.loadSegment(segmentId);
            if (!segment) return;
            const { petId, ownerId } = segment.session.booking;
            const trackers = await this.devices.find({
                where: { type: DeviceType.TRACKER, petId, userId: ownerId, isActive: true },
                order: { createdAt: 'ASC' },
            });
            for (const device of trackers) {
                if (!commandText(device.protocol, DeviceCommandType.START_WALK)) continue;
                await this.send(device, DeviceCommandType.START_WALK, actor, segmentId);
            }
        } catch (err) {
            this.logger.warn(`walk ${segmentId}: auto START_WALK skipped: ${message(err)}`);
        }
    }

    /** After a walk segment was completed: STOP_WALK where we switched walk mode on. Never throws. */
    async onWalkEnded(segmentId: string, actor: DeviceActor): Promise<void> {
        await this.stopStarted(segmentId, actor);
    }

    /**
     * OI-193: the server closed a running walk because the booking was completed (`completeSession`).
     * The caretaker has no device access any more, so STOP_WALK goes on behalf of the system
     * (`requested_by` null, no [K2] check) — same rule as `onWalkEnded`. Never throws.
     */
    async onWalkClosedBySystem(segmentId: string): Promise<void> {
        await this.stopStarted(segmentId, null);
    }

    /** STOP_WALK to trackers that got an automatic START_WALK for this walk; `actor` null = system. */
    private async stopStarted(segmentId: string, actor: DeviceActor | null): Promise<void> {
        try {
            const started = await this.commandsRepo.find({
                where: { walkSegmentId: segmentId, type: DeviceCommandType.START_WALK },
                relations: ['device'],
            });
            const seen = new Set<string>();
            for (const { device } of started) {
                if (!device || seen.has(device.id)) continue;
                seen.add(device.id);
                if (await this.otherActiveWalkUses(device, segmentId)) {
                    this.logger.log(`walk ${segmentId}: device ${device.id}: STOP_WALK skipped, another walk runs`);
                    continue;
                }
                if (actor) {
                    await this.send(device, DeviceCommandType.STOP_WALK, actor, segmentId);
                } else if (device.isActive) {
                    await this.enqueue(device, DeviceCommandType.STOP_WALK, null, segmentId);
                }
            }
        } catch (err) {
            this.logger.warn(`walk ${segmentId}: auto STOP_WALK skipped: ${message(err)}`);
        }
    }

    /**
     * Automatic commands of one walk for its walk card, newest first. Only devices the viewer may
     * see the status of ([K2] VIEW_STATUS); the caller has already checked the booking.
     */
    async listForSegment(segmentId: string, actor: DeviceActor): Promise<WalkTrackerCommandDto[]> {
        const rows = await this.commandsRepo.find({
            where: { walkSegmentId: segmentId },
            relations: ['device'],
            order: { createdAt: 'DESC' },
            take: 20,
        });
        const allowed = new Map<string, boolean>();
        const out: WalkTrackerCommandDto[] = [];
        for (const row of rows) {
            if (!row.device) continue;
            if (!allowed.has(row.device.id)) {
                const access = await this.access.evaluate(actor, row.device);
                allowed.set(row.device.id, !!access?.actions.has(DeviceAction.VIEW_STATUS));
            }
            if (allowed.get(row.device.id)) out.push({ deviceName: row.device.name, command: toCommandDto(row) });
        }
        return out;
    }

    private async send(device: Device, type: DeviceCommandType, actor: DeviceActor, segmentId: string): Promise<void> {
        try {
            await this.access.require(actor, device.id, DeviceAction.SEND_COMMAND);
        } catch {
            this.logger.log(`walk ${segmentId}: device ${device.id}: auto ${type} skipped, no access`);
            return;
        }
        await this.enqueue(device, type, actor.id, segmentId);
    }

    private async enqueue(device: Device, type: DeviceCommandType, requestedBy: string | null, segmentId: string): Promise<void> {
        try {
            await this.commands.enqueue(device, type, undefined, requestedBy, segmentId);
        } catch (err) {
            this.logger.warn(`walk ${segmentId}: device ${device.id}: auto ${type} failed: ${message(err)}`);
        }
    }

    /** Another running walk of an active booking of this tracker's pet (a group walk may share it). */
    private async otherActiveWalkUses(device: Device, segmentId: string): Promise<boolean> {
        if (!device.petId || !device.userId) return false;
        const count = await this.segments
            .createQueryBuilder('ws')
            .innerJoin('ws.session', 's')
            .innerJoin('s.booking', 'b')
            .where('ws.id != :segmentId', { segmentId })
            .andWhere('ws.status = :active', { active: WalkSegmentStatus.ACTIVE })
            .andWhere('s.status = :sessionActive', { sessionActive: TrackingSessionStatus.ACTIVE })
            .andWhere('b.pet_id = :petId', { petId: device.petId })
            .andWhere('b.owner_id = :ownerId', { ownerId: device.userId })
            .andWhere('b.status IN (:...statuses)', { statuses: DEVICE_ACCESS_BOOKING_STATUSES })
            .getCount();
        return count > 0;
    }

    private loadSegment(segmentId: string): Promise<WalkSegment | null> {
        return this.segments.findOne({
            where: { id: segmentId, status: Not(WalkSegmentStatus.COMPLETED) },
            relations: ['session', 'session.booking'],
        });
    }
}

function message(err: unknown): string {
    return err instanceof Error ? err.message : String(err);
}
