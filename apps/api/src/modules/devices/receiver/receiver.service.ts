import { Injectable, Logger } from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { PositionSource } from '@pet-care/shared';
import { DevicesService } from '../devices.service';
import { DevicePositionsRepository } from '../device-positions.repository';
import { cleanPositions, CleaningStats } from '../import/raw-position';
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
        if (inserted > 0) {
            const event: PositionsReceivedEvent = { deviceId: device.id, inserted };
            this.events.emit(POSITIONS_RECEIVED_EVENT, event);
        }
        return { status: 'stored', deviceId: device.id, inserted, stats };
    }
}
