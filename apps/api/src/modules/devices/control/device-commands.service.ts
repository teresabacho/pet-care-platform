import { BadRequestException, Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectRepository } from '@nestjs/typeorm';
import { IsNull, Repository } from 'typeorm';
import { DEVICE_COMMAND_MAX_ATTEMPTS, DeviceCommandStatus, DeviceCommandType } from '@pet-care/shared';
import { Device } from '../entities/device.entity';
import { DeviceCommand } from '../entities/device-command.entity';
import { commandAdapter, commandText } from './command-text';
import { DeviceConnection, DeviceConnections } from './device-connections';

// A queued command older than this is not sent any more (a "Start walk" from yesterday is wrong today).
const DEFAULT_TTL_HOURS = 24;
// OI-196: a SENT command without a reply after this long is written again on the next frame.
const DEFAULT_RESEND_SECONDS = 45;
// How many recent commands of a device the queue looks at when it decides what to resend.
const RESEND_WINDOW = 50;
// The device answered that the command failed (`…,FS`, `…,ERROR`, `…,FAIL`).
const DEVICE_ERROR = 'Пристрій відповів помилкою';

/**
 * Command queue: a command is stored PENDING and written to the device as soon as it has an
 * open connection — right away if it is connected now, otherwise when it next connects
 * (ReceiverServer calls flush() on every identified frame). Same behaviour as Traccar with
 * "No Queue" off. Logs carry the command type and status only, never device identifiers.
 *
 * OI-196 — resend: a write into a dead socket "succeeds" (the OS buffers it), so SENT does not
 * mean delivered. A preset command (START/STOP/60 min — idempotent MODE/LOCK) that got no reply is
 * written again when the device next shows up: at once if it was written into an older connection
 * than the current one, otherwise once `DEVICE_COMMAND_RESEND_SECONDS` (default 45) have passed.
 * At most `DEVICE_COMMAND_MAX_ATTEMPTS` writes, then FAILED «Трекер не відповів». A newer preset
 * command supersedes an unanswered older one (it is never resent after it). CUSTOM commands are
 * never resent (their effect is unknown). A failed write drops the connection and keeps the
 * command for the next one.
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
     *
     * OI-212: the official protocol answers a failure with `FS` ("MODE,FS"); FS counts only as the
     * last comma-separated token (or the whole reply). An FS/ERROR/FAIL(ED) reply makes the command
     * FAILED with the device's error: it is not resent (the device answered) and the site shows
     * «не вдалося» instead of «чекаємо відповіді».
     */
    async acknowledge(deviceId: string, reply: string, at: Date): Promise<boolean> {
        const text = reply.trim();
        // FS needs the comma (or to be the whole reply), so a keyword like "...FS" is not a failure.
        const m = /^(.*?),?\s*(OK|ERROR|FAIL(?:ED)?)$/i.exec(text) ?? /^(?:(.*?)\s*,)?\s*(FS)$/i.exec(text);
        const echoed = (m ? (m[1] ?? '') : reply).trim().toUpperCase();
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
        if (ok) {
            command.acknowledgedAt = at;
            await this.repo.save(command);
        } else {
            await this.fail(command, DEVICE_ERROR, at);
        }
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
        const recent = await this.repo.find({
            where: { deviceId },
            order: { createdAt: 'DESC' },
            take: RESEND_WINDOW,
        });
        const ttlMs = this.ttlHours() * 3600 * 1000;
        // Oldest first, so the device gets the commands in the order they were asked for.
        for (let i = recent.length - 1; i >= 0; i--) {
            const command = recent[i];
            if (command.status === DeviceCommandStatus.PENDING) {
                const now = new Date();
                if (now.getTime() - command.createdAt.getTime() > ttlMs) {
                    await this.fail(command, 'Минув час очікування в черзі', now);
                    continue;
                }
                if (!(await this.write(deviceId, connection, command))) return;
                this.logger.log(`device ${deviceId}: ${command.type} sent`);
            } else if (this.awaitsReply(command)) {
                if (!this.resendDue(command, connection)) continue;
                // `recent` is newest first: everything before index i is newer. Writing an old
                // START after a newer STOP would switch the mode back, so it is given up instead.
                // A newer command the device answered with an error still counts: the device got it.
                const newer = recent
                    .slice(0, i)
                    .some((c) => isPreset(c) && (c.status !== DeviceCommandStatus.FAILED || c.error === DEVICE_ERROR));
                if (newer) {
                    await this.fail(command, 'Замінено новішою командою', new Date());
                    continue;
                }
                if (command.attempts >= DEVICE_COMMAND_MAX_ATTEMPTS) {
                    await this.fail(command, `Трекер не відповів після ${command.attempts} спроб`, new Date());
                    continue;
                }
                if (!(await this.write(deviceId, connection, command))) return;
                this.logger.log(`device ${deviceId}: ${command.type} resent (attempt ${command.attempts})`);
            }
        }
    }

    /**
     * A SENT preset command still waiting for its reply. Rows with attempts = 0 come from before
     * resending existed and are left alone (no surprise START after a deploy).
     */
    private awaitsReply(command: DeviceCommand): boolean {
        return (
            command.status === DeviceCommandStatus.SENT &&
            !command.acknowledgedAt &&
            !command.error &&
            command.attempts > 0 &&
            isPreset(command)
        );
    }

    private resendDue(command: DeviceCommand, connection: DeviceConnection): boolean {
        if (!command.sentAt) return true;
        // Written into an older connection: the device reconnected, the old socket was probably dead.
        if (command.sentAt < connection.openedAt) return true;
        return Date.now() - command.sentAt.getTime() >= this.resendSeconds() * 1000;
    }

    /** One write; on a write error the connection is dropped and the command stays as it was. */
    private async write(deviceId: string, connection: DeviceConnection, command: DeviceCommand): Promise<boolean> {
        try {
            await connection.send(command.text);
        } catch {
            this.logger.warn(`device ${deviceId}: write failed, connection dropped; ${command.type} kept for the next one`);
            this.connections.delete(deviceId, connection);
            connection.close?.();
            return false;
        }
        command.status = DeviceCommandStatus.SENT;
        command.sentAt = new Date();
        command.attempts = (command.attempts ?? 0) + 1;
        await this.repo.save(command);
        return true;
    }

    private async fail(command: DeviceCommand, error: string, at: Date): Promise<void> {
        command.status = DeviceCommandStatus.FAILED;
        command.failedAt = at;
        command.error = error;
        await this.repo.save(command);
        this.logger.warn(`device ${command.deviceId}: ${command.type} failed`);
    }

    private resendSeconds(): number {
        const raw = Number(this.config.get<string>('DEVICE_COMMAND_RESEND_SECONDS'));
        return Number.isFinite(raw) && raw > 0 ? raw : DEFAULT_RESEND_SECONDS;
    }

    private ttlHours(): number {
        const raw = Number(this.config.get<string>('DEVICE_COMMAND_TTL_HOURS'));
        return Number.isFinite(raw) && raw > 0 ? raw : DEFAULT_TTL_HOURS;
    }
}


/** Preset commands (MODE/LOCK) are idempotent, so writing one again is harmless. */
function isPreset(command: DeviceCommand): boolean {
    return command.type !== DeviceCommandType.CUSTOM;
}

/** Command keyword: the part before the first comma, upper-cased ("MODE,0,60,1" → "MODE"). */
function commandKeyword(text: string): string {
    return text.split(',')[0].trim().toUpperCase();
}
