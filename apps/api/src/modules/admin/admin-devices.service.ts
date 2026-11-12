import { Injectable, Logger, NotFoundException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { IsNull, Not, Repository } from 'typeorm';
import {
    AdminCommandPresetDto,
    AdminDeviceDto,
    AdminDeviceScope,
    DeviceAccessRelation,
    DeviceCommandDto,
    DeviceCommandType,
    DeviceStatusDto,
} from '@pet-care/shared';
import { User } from '../auth/entities/user.entity';
import { Device } from '../devices/entities/device.entity';
import { DevicesService } from '../devices/devices.service';
import { DeviceAccess, DeviceAccessService } from '../devices/access/device-access.service';
import { DeviceAction } from '../devices/access/device-access.policy';
import { DeviceTrackService } from '../devices/access/device-track.service';
import { DeviceStatusService, toCommandDto } from '../devices/control/device-status.service';
import { DeviceCommandsService } from '../devices/control/device-commands.service';
import { commandAdapter } from '../devices/control/command-text';
import { DeviceEventsService } from '../devices/events/device-events.service';
import { maskId } from '../devices/receiver/adapter';
import { CreateAdminDeviceDto } from './dto/admin.dto';

const LIST_LIMIT = 500;

/**
 * Devices in the admin panel ([L]). Own devices (the staff account is their owner) get the
 * full Traccar-like view; everyone else's go through the same access policy as anywhere else,
 * so staff see their status without coordinates unless the owner granted access.
 */
@Injectable()
export class AdminDevicesService {
    private readonly logger = new Logger(AdminDevicesService.name);

    constructor(
        @InjectRepository(Device) private readonly devices: Repository<Device>,
        private readonly registry: DevicesService,
        private readonly access: DeviceAccessService,
        private readonly track: DeviceTrackService,
        private readonly status: DeviceStatusService,
        private readonly commands: DeviceCommandsService,
        private readonly events: DeviceEventsService,
    ) {}

    async list(actor: User, scope: AdminDeviceScope): Promise<AdminDeviceDto[]> {
        const devices = await this.devices.find({
            where: scope === AdminDeviceScope.OWN ? { userId: actor.id } : { userId: Not(IsNull()) },
            relations: ['user'],
            order: { createdAt: 'ASC' },
            take: LIST_LIMIT,
        });
        const list = scope === AdminDeviceScope.OWN ? devices : devices.filter((d) => d.userId !== actor.id);
        const unread = await this.events.unreadByDevice(
            actor.id,
            list.map((d) => d.id),
        );
        const out: AdminDeviceDto[] = [];
        for (const d of list) {
            const access = await this.access.evaluate(actor, d);
            if (!access) continue;
            // The overview never reads others' coordinates (no audit noise); the device page does.
            out.push(await this.toDto(actor, access, unread.get(d.id) ?? 0, access.relation === DeviceAccessRelation.OWNER));
        }
        return out;
    }

    async get(actor: User, id: string): Promise<AdminDeviceDto> {
        const access = await this.access.require(actor, id, DeviceAction.VIEW_STATUS);
        const device = await this.devices.findOne({ where: { id }, relations: ['user'] });
        if (!device) throw new NotFoundException('Пристрій не знайдено');
        const unread = await this.events.unreadByDevice(actor.id, [id]);
        return this.toDto(actor, { ...access, device }, unread.get(id) ?? 0, true);
    }

    async addOwn(actor: User, dto: CreateAdminDeviceDto): Promise<AdminDeviceDto> {
        const device = await this.registry.create(actor.id, dto, { allowTracker: true, staff: true });
        return this.get(actor, device.id);
    }

    presets(device: Device): AdminCommandPresetDto[] {
        const presets = commandAdapter(device.protocol)?.commandPresets ?? {};
        return Object.entries(presets)
            .filter((e): e is [string, string] => typeof e[1] === 'string')
            .map(([type, text]) => ({ type, text }));
    }

    async sendCommand(actor: User, id: string, type: DeviceCommandType, text?: string): Promise<DeviceCommandDto> {
        const custom = type === DeviceCommandType.CUSTOM;
        const { device } = await this.access.require(
            actor,
            id,
            custom ? DeviceAction.SEND_CUSTOM_COMMAND : DeviceAction.SEND_COMMAND,
        );
        const command = await this.commands.enqueue(device, type, text, actor.id);
        // Audit trail: device_commands keeps who, what text and when; the log line has no identifiers.
        if (custom) this.logger.log(`custom command ${command.id} queued by staff account ${actor.id.slice(0, 8)}`);
        return toCommandDto(command);
    }

    async listCommands(actor: User, id: string): Promise<DeviceCommandDto[]> {
        const { device } = await this.access.require(actor, id, DeviceAction.VIEW_STATUS);
        return (await this.commands.listForDevice(device.id)).map(toCommandDto);
    }

    private async toDto(
        actor: User,
        access: DeviceAccess,
        unreadEvents: number,
        withLastPoint: boolean,
    ): Promise<AdminDeviceDto> {
        const d = access.device;
        const own = d.userId === actor.id;
        const canSeePositions = access.actions.has(DeviceAction.VIEW_POSITIONS);
        const status: DeviceStatusDto = await this.status.getStatus(d);
        let lastPoint: AdminDeviceDto['lastPoint'] = null;
        if (withLastPoint && canSeePositions) {
            lastPoint = await this.track
                .getLastPosition(access, actor)
                .then((p) => ({ fixTime: p.fixTime, latitude: p.latitude, longitude: p.longitude }))
                .catch((err: unknown) => {
                    if (err instanceof NotFoundException) return null;
                    throw err;
                });
        }
        return {
            id: d.id,
            type: d.type,
            protocol: d.protocol,
            model: d.model,
            name: d.name,
            externalId: own ? d.externalId : maskId(d.externalId),
            isActive: d.isActive,
            createdAt: d.createdAt.toISOString(),
            ownerEmail: own ? null : (d.user?.email ?? null),
            free: d.userId === null,
            relation: access.relation,
            canSeePositions,
            canSendCommands: access.actions.has(DeviceAction.SEND_COMMAND) && !!commandAdapter(d.protocol),
            canSendCustomCommands: access.actions.has(DeviceAction.SEND_CUSTOM_COMMAND) && !!commandAdapter(d.protocol),
            status,
            lastPoint,
            unreadEvents,
        };
    }
}
