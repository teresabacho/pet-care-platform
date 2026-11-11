import { Injectable, Logger } from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { PositionSource } from '@pet-care/shared';
import { DevicesService } from '../devices.service';
import { DevicePositionsRepository } from '../device-positions.repository';
import { cleanPositions, CleaningStats, findWaitingForFix, RawPosition } from '../import/raw-position';
import { DeviceStatusService } from '../control/device-status.service';
import { DeviceCommandsService } from '../control/device-commands.service';
import { DecodedMessage, maskId, ProtocolAdapter } from './adapter';

export const POSITIONS_RECEIVED_EVENT = 'devices.positions-received';

/** Payload of POSITIONS_RECEIVED_EVENT (ids and counts only, never coordinates). */
export interface PositionsReceivedEvent {
    deviceId: string;
    inserted: number;
}

export type IngestResult =
    | { status: 'unknown-device' }
    | { status: 'inactive-device' }
    | { status: 'stored'; deviceId: string; inserted: number; stats: CleaningStats };

/** Shared tail of every adapter: device lookup → cleanPositions → device_positions. */
@Injectable()
export class ReceiverService {
    private readonly logger = new Logger(ReceiverService.name);

    constructor(
        private readonly devices: DevicesService,
        private readonly positions: DevicePositionsRepository,
        private readonly events: EventEmitter2,
        private readonly status: DeviceStatusService,
        private readonly commands: DeviceCommandsService,
    ) {}

    async ingest(adapter: ProtocolAdapter, message: DecodedMessage): Promise<IngestResult> {
        const tag = `${adapter.protocol} ${maskId(message.externalId)}`;
        const device = await this.devices.findByExternalId(message.externalId, adapter.protocol);
        if (!device) {
            this.logger.warn(`${tag}: unknown device, ${message.positions.length} row(s) dropped`);
            return { status: 'unknown-device' };
        }
        if (!device.isActive) {
            this.logger.warn(`${tag}: device is inactive, ${message.positions.length} row(s) dropped`);
            return { status: 'inactive-device' };
        }

        const { positions, stats } = cleanPositions(message.positions);
        const inserted = positions.length
            ? await this.positions.insertMany(device.id, PositionSource.RECEIVER, positions)
            : 0;
        this.logger.log(
            `${tag}: rows=${stats.input} kept=${stats.kept} inserted=${inserted} ` +
                `noFix=${stats.noFix} badTime=${stats.badTime} duplicate=${stats.duplicateFixTime}`,
        );
        await this.status.recordMessage(device.id, {
            receivedAt: message.positions[0]?.serverTime ?? new Date(),
            newFix: inserted > 0,
            // Rows came but none brought a new fix: no-fix rows (MT710 "V", 1980) or a repeated old fix.
            noFix:
                message.positions.length > 0 &&
                inserted === 0 &&
                (stats.noFix + stats.badTime > 0 || findWaitingForFix(message.positions).length > 0),
            ...latestBattery(message.positions),
        });
        if (message.reply !== undefined) {
            const matched = await this.commands.acknowledge(device.id, message.reply, new Date());
            this.logger.log(`${tag}: command reply (${matched ? 'matched' : 'no matching command'})`);
        }
        if (inserted > 0) {
            const event: PositionsReceivedEvent = { deviceId: device.id, inserted };
            this.events.emit(POSITIONS_RECEIVED_EVENT, event);
        }
        return { status: 'stored', deviceId: device.id, inserted, stats };
    }
}

/** Battery of the newest row that reports it (no-fix rows carry battery too). */
function latestBattery(rows: RawPosition[]): { batteryVoltage: number | null; batteryLevel: number | null } {
    let batteryVoltage: number | null = null;
    let batteryLevel: number | null = null;
    for (const r of rows) {
        if (r.batteryVoltage !== null) batteryVoltage = r.batteryVoltage;
        if (r.batteryLevel !== null) batteryLevel = r.batteryLevel;
    }
    return { batteryVoltage, batteryLevel };
}
