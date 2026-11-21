import { BadRequestException, Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectRepository } from '@nestjs/typeorm';
import { IsNull, Repository } from 'typeorm';
import { DeviceCommandStatus, DeviceCommandType } from '@pet-care/shared';
import { Device } from '../entities/device.entity';
import { DeviceCommand } from '../entities/device-command.entity';
import { commandAdapter, commandText } from './command-text';
import { DeviceConnections } from './device-connections';

// A queued command older than this is not sent any more (a "Start walk" from yesterday is wrong today).
const DEFAULT_TTL_HOURS = 24;

/**
 * Command queue: a command is stored PENDING and written to the device as soon as it has an
 * open connection — right away if it is connected now, otherwise when it next connects
 * (ReceiverServer calls flush() on every identified frame). Same behaviour as Traccar with
 * "No Queue" off. Logs carry the command type and status only, never device identifiers.
 */
@Injectable()
export class DeviceCommandsService {
    private readonly logger = new Logger(DeviceCommandsService.name);
    // One flush at a time per device, so a command is never written twice.
    private readonly flushing = new Map<string, Promise<void>>();

    constructor(
        @InjectRepository(DeviceCommand) private readonly repo: Repository<DeviceCommand>,
        private readonly connections: DeviceConnections,
        private readonly config: ConfigService,
    ) {}

    async enqueue(
        device: Device,
        type: DeviceCommandType,
        custom: string | undefined,
        requestedBy: string | null,
        walkSegmentId: string | null = null,
    ): Promise<DeviceCommand> {
        if (!commandAdapter(device.protocol)) {
            throw new BadRequestException('Цей пристрій не приймає команд');
        }
        const text = commandText(device.protocol, type, custom);
        if (!text) {
            throw new BadRequestException(
                type === DeviceCommandType.CUSTOM
                    ? 'Команда має бути текстом латиницею, до 100 символів'
                    : 'Ця команда недоступна для цього пристрою',
            );
        }
        const command = await this.repo.save(
            this.repo.create({ deviceId: device.id, type, text, status: DeviceCommandStatus.PENDING, requestedBy, walkSegmentId }),
        );
        this.logger.log(`device ${device.id}: ${type} queued`);
        await this.flush(device.id);
        return this.repo.findOneOrFail({ where: { id: command.id } });
    }

    /** Write every pending command of the device to its open connection (no-op when not connected). */
    flush(deviceId: string): Promise<void> {
        const previous = this.flushing.get(deviceId) ?? Promise.resolve();
        const next = previous.then(() => this.flushNow(deviceId)).catch((err: unknown) => {
            this.logger.error(`device ${deviceId}: flush failed: ${err instanceof Error ? err.message : err}`);
        });
        this.flushing.set(deviceId, next);
        void next.finally(() => {
            if (this.flushing.get(deviceId) === next) this.flushing.delete(deviceId);
        });
        return next;
    }

    /**
     * A command reply from the device: mark the newest matching SENT, not yet acknowledged command.
     * The real MT710 echoes only the command keyword ("MODE,OK" for "MODE,0,60,1", "LOCK,OK",
     * "804,OK"); a full echo ("MODE,1,10,OK") is preferred when present. Matching is
     * case-insensitive. Returns whether one matched.
     */
    async acknowledge(deviceId: string, reply: string, at: Date): Promise<boolean> {
        const m = /^(.*?),?\s*(OK|ERROR|FAIL(?:ED)?)$/i.exec(reply.trim());
        const echoed = (m ? m[1] : reply).trim().toUpperCase();
        const ok = !m || m[2].toUpperCase() === 'OK';
        if (!echoed) return false;
        const sent = await this.repo.find({
            where: { deviceId, status: DeviceCommandStatus.SENT, acknowledgedAt: IsNull() },
            order: { sentAt: 'DESC', createdAt: 'DESC' },
            take: 20,
        });
        const keyword = commandKeyword(echoed);
        const command =
            sent.find((c) => c.text.trim().toUpperCase() === echoed) ??
            sent.find((c) => commandKeyword(c.text) === keyword) ??
            null;
        if (!command) return false;
        if (ok) command.acknowledgedAt = at;
        else command.error = 'Пристрій відповів помилкою';
        await this.repo.save(command);
        return true;
    }

    listForDevice(deviceId: string, limit = 20): Promise<DeviceCommand[]> {
        return this.repo.find({ where: { deviceId }, order: { createdAt: 'DESC' }, take: limit });
    }

    latest(deviceId: string): Promise<DeviceCommand | null> {
        return this.repo.findOne({ where: { deviceId }, order: { createdAt: 'DESC' } });
    }

    private async flushNow(deviceId: string): Promise<void> {
        const connection = this.connections.get(deviceId);
        if (!connection) return;
        const pending = await this.repo.find({
            where: { deviceId, status: DeviceCommandStatus.PENDING },
            order: { createdAt: 'ASC' },
        });
        const ttlMs = this.ttlHours() * 3600 * 1000;
        for (const command of pending) {
            const now = new Date();
            if (now.getTime() - command.createdAt.getTime() > ttlMs) {
                await this.fail(command, 'Минув час очікування в черзі', now);
                continue;
            }
            try {
                await connection.send(command.text);
            } catch {
                await this.fail(command, 'Не вдалося записати в з’єднання пристрою', new Date());
                // The connection is broken: the rest stays queued for the next connection.
                return;
            }
            command.status = DeviceCommandStatus.SENT;
            command.sentAt = new Date();
            await this.repo.save(command);
            this.logger.log(`device ${deviceId}: ${command.type} sent`);
        }
    }

    private async fail(command: DeviceCommand, error: string, at: Date): Promise<void> {
        command.status = DeviceCommandStatus.FAILED;
        command.failedAt = at;
        command.error = error;
        await this.repo.save(command);
        this.logger.warn(`device ${command.deviceId}: ${command.type} failed`);
    }

    private ttlHours(): number {
        const raw = Number(this.config.get<string>('DEVICE_COMMAND_TTL_HOURS'));
        return Number.isFinite(raw) && raw > 0 ? raw : DEFAULT_TTL_HOURS;
    }
}


/** Command keyword: the part before the first comma, upper-cased ("MODE,0,60,1" → "MODE"). */
function commandKeyword(text: string): string {
    return text.split(',')[0].trim().toUpperCase();
}
