import { BadRequestException, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectRepository } from '@nestjs/typeorm';
import { IsNull, MoreThan, Repository } from 'typeorm';
import { DeviceAccessLogEntryDto, DeviceSupportGrantDto } from '@pet-care/shared';
import { Device } from '../entities/device.entity';
import { DeviceSupportGrant } from '../entities/device-support-grant.entity';
import { DeviceAccessLog } from '../entities/device-access-log.entity';

export const DEFAULT_SUPPORT_GRANT_HOURS = 24;
export const MAX_SUPPORT_GRANT_HOURS = 72;

/** "Grant support access for 24 h": the owner's switch that lets platform staff see coordinates. */
@Injectable()
export class DeviceSupportService {
    constructor(
        @InjectRepository(DeviceSupportGrant) private readonly grants: Repository<DeviceSupportGrant>,
        @InjectRepository(DeviceAccessLog) private readonly logs: Repository<DeviceAccessLog>,
        private readonly config: ConfigService,
    ) {}

    /** DEVICE_SUPPORT_GRANT_HOURS (1..72), else 24. */
    defaultHours(): number {
        const raw = Number(this.config.get<string>('DEVICE_SUPPORT_GRANT_HOURS'));
        return Number.isFinite(raw) && raw >= 1 && raw <= MAX_SUPPORT_GRANT_HOURS ? raw : DEFAULT_SUPPORT_GRANT_HOURS;
    }

    async grant(device: Device, ownerId: string, hours?: number, now = new Date()): Promise<DeviceSupportGrantDto> {
        const h = hours ?? this.defaultHours();
        if (!(h >= 1 && h <= MAX_SUPPORT_GRANT_HOURS)) {
            throw new BadRequestException(`Тривалість доступу — від 1 до ${MAX_SUPPORT_GRANT_HOURS} год`);
        }
        // One active grant at a time: a new one replaces (revokes) the previous.
        await this.revokeAll(device.id, now);
        const saved = await this.grants.save(
            this.grants.create({
                deviceId: device.id,
                grantedBy: ownerId,
                expiresAt: new Date(now.getTime() + h * 3600 * 1000),
                revokedAt: null,
            }),
        );
        return toGrantDto(saved, now);
    }

    /** Revoke every still-active grant of the device (owner's "stop", release, transfer). */
    async revokeAll(deviceId: string, now = new Date()): Promise<number> {
        const res = await this.grants.update(
            { deviceId, revokedAt: IsNull(), expiresAt: MoreThan(now) },
            { revokedAt: now },
        );
        return res.affected ?? 0;
    }

    async list(deviceId: string, now = new Date()): Promise<DeviceSupportGrantDto[]> {
        const rows = await this.grants.find({ where: { deviceId }, order: { createdAt: 'DESC' }, take: 20 });
        return rows.map((g) => toGrantDto(g, now));
    }

    async accessLog(deviceId: string): Promise<DeviceAccessLogEntryDto[]> {
        const rows = await this.logs.find({
            where: { deviceId },
            relations: ['actor'],
            order: { createdAt: 'DESC' },
            take: 100,
        });
        return rows.map((r) => ({
            id: r.id,
            deviceId: r.deviceId,
            grantId: r.grantId,
            actorName: r.actor
                ? [r.actor.firstName, r.actor.lastName].filter(Boolean).join(' ') || r.actor.email
                : 'Видалений обліковий запис',
            action: r.action,
            rangeFrom: r.rangeFrom?.toISOString() ?? null,
            rangeTo: r.rangeTo?.toISOString() ?? null,
            points: r.points,
            createdAt: r.createdAt.toISOString(),
        }));
    }
}

export function toGrantDto(g: DeviceSupportGrant, now = new Date()): DeviceSupportGrantDto {
    return {
        id: g.id,
        deviceId: g.deviceId,
        createdAt: g.createdAt.toISOString(),
        expiresAt: g.expiresAt.toISOString(),
        revokedAt: g.revokedAt?.toISOString() ?? null,
        active: g.revokedAt === null && g.expiresAt > now,
    };
}
