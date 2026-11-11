import { Injectable, NotFoundException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { DataSource, Repository } from 'typeorm';
import { DeviceCommandDto, DeviceLastPositionDto, DeviceStatusDto } from '@pet-care/shared';
import { Device } from '../entities/device.entity';
import { DeviceCommand } from '../entities/device-command.entity';
import { DeviceState } from '../entities/device-state.entity';
import { DevicePositionsRepository } from '../device-positions.repository';
import { DeviceCommandsService } from './device-commands.service';
import { DeviceConnections } from './device-connections';

// A device without an open connection counts as online this long after its last message
// (phones post every ~10 s on a walk; Traccar uses a similar timeout).
export const ONLINE_WINDOW_MS = 5 * 60 * 1000;

/** What one received message said about the device's state (no coordinates). */
export interface MessageStateUpdate {
    receivedAt: Date;
    // The message stored at least one new fix.
    newFix: boolean;
    // The message had rows but none with a new fix (findWaitingForFix / no-fix rows).
    noFix: boolean;
    batteryVoltage: number | null;
    batteryLevel: number | null;
}

@Injectable()
export class DeviceStatusService {
    constructor(
        @InjectRepository(DeviceState) private readonly states: Repository<DeviceState>,
        private readonly dataSource: DataSource,
        private readonly positions: DevicePositionsRepository,
        private readonly commands: DeviceCommandsService,
        private readonly connections: DeviceConnections,
    ) {}

    /** Upsert in SQL so concurrent messages never lose a field; battery keeps the old value when absent. */
    async recordMessage(deviceId: string, u: MessageStateUpdate): Promise<void> {
        await this.dataSource.query(
            `INSERT INTO device_states (device_id, last_seen_at, last_fix_received_at, last_no_fix_at, battery_voltage, battery_level)
             VALUES ($1, $2, CASE WHEN $3 THEN $2::timestamptz END, CASE WHEN $4 THEN $2::timestamptz END, $5, $6)
             ON CONFLICT (device_id) DO UPDATE SET
                last_seen_at = GREATEST(device_states.last_seen_at, EXCLUDED.last_seen_at),
                last_fix_received_at = COALESCE(EXCLUDED.last_fix_received_at, device_states.last_fix_received_at),
                last_no_fix_at = COALESCE(EXCLUDED.last_no_fix_at, device_states.last_no_fix_at),
                battery_voltage = COALESCE(EXCLUDED.battery_voltage, device_states.battery_voltage),
                battery_level = COALESCE(EXCLUDED.battery_level, device_states.battery_level)`,
            [deviceId, u.receivedAt, u.newFix, u.noFix, u.batteryVoltage, u.batteryLevel],
        );
    }

    async getStatus(device: Device, now = new Date()): Promise<DeviceStatusDto> {
        const [state, lastFix, lastCommand] = await Promise.all([
            this.states.findOne({ where: { deviceId: device.id } }),
            this.positions.latestFixTime(device.id),
            this.commands.latest(device.id),
        ]);
        const connected = this.connections.isConnected(device.id);
        const lastSeen = state?.lastSeenAt ?? null;
        const online = connected || (lastSeen !== null && now.getTime() - lastSeen.getTime() <= ONLINE_WINDOW_MS);
        const noFix = state?.lastNoFixAt ?? null;
        const fixReceived = state?.lastFixReceivedAt ?? null;
        return {
            deviceId: device.id,
            online,
            connected,
            lastMessageAt: iso(lastSeen),
            lastFixAt: iso(lastFix ? new Date(lastFix) : null),
            batteryLevel: state?.batteryLevel ?? null,
            batteryVoltage: state?.batteryVoltage ?? null,
            signal: null,
            waitingForGps: online && noFix !== null && (fixReceived === null || noFix > fixReceived),
            lastCommand: lastCommand ? toCommandDto(lastCommand) : null,
        };
    }

    /** Newest stored position (owner only — the controller checks ownership). */
    async getLastPosition(device: Device): Promise<DeviceLastPositionDto> {
        const [row] = (await this.dataSource.query(
            `SELECT fix_time, ST_Y(geog::geometry) AS lat, ST_X(geog::geometry) AS lng, speed_knots, course
               FROM device_positions WHERE device_id = $1 ORDER BY fix_time DESC LIMIT 1`,
            [device.id],
        )) as Array<{ fix_time: Date; lat: number; lng: number; speed_knots: number | null; course: number | null }>;
        if (!row) throw new NotFoundException('Від пристрою ще немає точок');
        return {
            deviceId: device.id,
            fixTime: new Date(row.fix_time).toISOString(),
            latitude: row.lat,
            longitude: row.lng,
            speedKnots: row.speed_knots,
            course: row.course,
        };
    }
}

export function toCommandDto(c: DeviceCommand): DeviceCommandDto {
    return {
        id: c.id,
        deviceId: c.deviceId,
        type: c.type,
        text: c.text,
        status: c.status,
        createdAt: c.createdAt.toISOString(),
        sentAt: iso(c.sentAt),
        acknowledgedAt: iso(c.acknowledgedAt),
        failedAt: iso(c.failedAt),
        error: c.error,
    };
}

function iso(d: Date | null): string | null {
    return d ? d.toISOString() : null;
}
