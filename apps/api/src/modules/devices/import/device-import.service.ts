import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectRepository } from '@nestjs/typeorm';
import { In, Repository } from 'typeorm';
import { readFile } from 'fs/promises';
import { basename } from 'path';
import { DeviceProtocol, PositionSource } from '@pet-care/shared';
import { Device } from '../entities/device.entity';
import { DevicePositionsRepository } from '../device-positions.repository';
import { ToiletEventsService, ToiletImportStats } from '../toilet-events.service';
import { CleaningStats, cleanPositions, findWaitingForFix, FixWait, RawPosition } from './raw-position';
import { readExportFile } from './export-file-reader';
import { apiToPosition } from './traccar-normalize';
import { FetchLike, TraccarClient } from './traccar-client';
import { dateFromFileName, parseToiletNotes } from './toilet-notes-parser';
import { assertTimeZone } from './zoned-time';
import { parseReceiverExport } from './vps-export';
import { maskId } from '../receiver/adapter';

export interface PositionImportResult {
    device: string;
    source: PositionSource;
    cleaning: CleaningStats;
    unreadableRows: number;
    inserted: number;
    alreadyStored: number;
    // ISO range of the kept fixes (times only — never coordinates)
    firstFix: string | null;
    lastFix: string | null;
    // stretches where the device was online but still without a new GPS fix
    waitingForFix: FixWait[];
}

export interface VpsImportResult {
    results: PositionImportResult[];
    // devices present on the VPS but not registered locally (masked id, row count)
    unknown: Array<{ device: string; rows: number }>;
    unreadable: number;
}

export interface ToiletImportResult extends ToiletImportStats {
    device: string;
    undatedLines: number[];
}

export const DEFAULT_TRACCAR_URL = 'https://demo.traccar.org';

/**
 * Imports raw research positions into `device_positions` from the Traccar REST API
 * or from manual Traccar exports, plus hand-written toilet notes. Never logs coordinates.
 */
@Injectable()
export class DeviceImportService {
    private readonly logger = new Logger(DeviceImportService.name);
    private fetchFn: FetchLike | undefined;

    constructor(
        @InjectRepository(Device) private readonly deviceRepo: Repository<Device>,
        private readonly positions: DevicePositionsRepository,
        private readonly toilets: ToiletEventsService,
        private readonly config: ConfigService,
    ) {}

    /** Tests inject a fake fetch here instead of calling the real Traccar server. */
    setFetch(fetchFn: FetchLike): void {
        this.fetchFn = fetchFn;
    }

    /** Device by name or id; with no selector, every active device with a Traccar protocol. */
    async resolveDevices(selector?: string): Promise<Device[]> {
        if (selector) {
            const isUuid = /^[0-9a-f-]{36}$/i.test(selector);
            const device = await this.deviceRepo.findOne({
                where: isUuid ? { id: selector } : { name: selector },
            });
            if (!device) throw new Error(`Device "${selector}" is not registered`);
            return [device];
        }
        return this.deviceRepo.find({
            where: { isActive: true, protocol: In(Object.values(DeviceProtocol)) },
            order: { name: 'ASC' },
        });
    }

    private async store(
        device: Device,
        source: PositionSource,
        raw: RawPosition[],
        unreadableRows: number,
    ): Promise<PositionImportResult> {
        const { positions, stats } = cleanPositions(raw);
        const inserted = await this.positions.insertMany(device.id, source, positions);
        const times = positions.map((p) => p.fixTime.getTime());
        return {
            device: device.name,
            source,
            cleaning: stats,
            unreadableRows,
            inserted,
            alreadyStored: positions.length - inserted,
            firstFix: times.length ? new Date(Math.min(...times)).toISOString() : null,
            lastFix: times.length ? new Date(Math.max(...times)).toISOString() : null,
            waitingForFix: findWaitingForFix(raw),
        };
    }

    private client(): TraccarClient {
        return new TraccarClient(
            this.config.get<string>('TRACCAR_URL', DEFAULT_TRACCAR_URL),
            this.config.get<string>('TRACCAR_TOKEN', ''),
            this.fetchFn,
        );
    }

    /** Pull positions for [from, to] from the Traccar API. The device is matched by uniqueId = externalId. */
    async importFromApi(device: Device, from: Date, to: Date): Promise<PositionImportResult> {
        const client = this.client();
        const remote = await client.findDeviceByUniqueId(device.externalId);
        if (!remote) {
            throw new Error(`Device "${device.name}" was not found on the Traccar server (check its externalId)`);
        }
        const list = await client.getPositions(remote.id, from, to);
        const raw = list.map(apiToPosition);
        const ok = raw.filter((p): p is RawPosition => p !== null);
        const result = await this.store(device, PositionSource.TRACCAR_API, ok, raw.length - ok.length);
        this.logger.log(
            `Traccar API: ${device.name} received=${list.length} inserted=${result.inserted} already=${result.alreadyStored}`,
        );
        return result;
    }

    /**
     * Import a manual export. Without a device selector the device is picked by the file's
     * "protocol" column, which works while there is one registered device per protocol.
     */
    async importFromFile(path: string, timeZone: string, selector?: string): Promise<PositionImportResult> {
        assertTimeZone(timeZone);
        const parsed = await readExportFile(path, timeZone);
        let device: Device;
        if (selector) {
            [device] = await this.resolveDevices(selector);
        } else {
            if (parsed.protocols.length !== 1) {
                throw new Error(`${basename(path)}: cannot pick the device automatically, pass --device <name>`);
            }
            const candidates = await this.deviceRepo.find({
                where: { protocol: parsed.protocols[0] as DeviceProtocol, isActive: true },
            });
            if (candidates.length !== 1) {
                throw new Error(
                    `${basename(path)}: ${candidates.length} active devices use protocol "${parsed.protocols[0]}", pass --device <name>`,
                );
            }
            device = candidates[0];
        }
        return this.store(device, PositionSource.TRACCAR_FILE, parsed.positions, parsed.unreadableRows);
    }

    /**
     * Rows our own server received (VPS, PositionSource.RECEIVER) → the local database.
     * Matched by (externalId, protocol); devices not registered locally are reported by masked id.
     */
    async importReceiverExport(csv: string): Promise<VpsImportResult> {
        const { devices, unreadable } = parseReceiverExport(csv);
        const results: PositionImportResult[] = [];
        const unknown: Array<{ device: string; rows: number }> = [];
        for (const remote of devices) {
            const device = await this.deviceRepo.findOne({
                where: { externalId: remote.externalId, protocol: remote.protocol as DeviceProtocol },
            });
            if (!device) {
                unknown.push({ device: maskId(remote.externalId), rows: remote.positions.length });
                continue;
            }
            results.push(await this.store(device, PositionSource.RECEIVER, remote.positions, 0));
        }
        return { results, unknown, unreadable };
    }

    async importToiletNotes(
        path: string,
        selector: string,
        timeZone: string,
        windowSeconds: number,
    ): Promise<ToiletImportResult> {
        assertTimeZone(timeZone);
        const [device] = await this.resolveDevices(selector);
        const text = await readFile(path, 'utf8');
        const { notes, undatedLines } = parseToiletNotes(text, timeZone, dateFromFileName(basename(path)));
        const stats = await this.toilets.importNotes(device.id, notes, windowSeconds);
        return { device: device.name, ...stats, undatedLines };
    }
}
