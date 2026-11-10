import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Cron, CronExpression } from '@nestjs/schedule';
import { DeviceImportService } from './device-import.service';
import { DevicePositionsRepository } from '../device-positions.repository';

const FIRST_RUN_LOOKBACK_MS = 2 * 24 * 3600 * 1000;
const OVERLAP_MS = 10 * 60 * 1000;

/**
 * Optional hourly pull from the Traccar API (TRACCAR_AUTO_IMPORT=1 and TRACCAR_TOKEN set).
 * Each run continues from the device's latest stored fix with a 10-minute overlap;
 * the unique (device, fix time) key makes the overlap free of duplicates.
 */
@Injectable()
export class DeviceImportScheduler {
    private readonly logger = new Logger(DeviceImportScheduler.name);
    private running = false;

    constructor(
        private readonly importer: DeviceImportService,
        private readonly positions: DevicePositionsRepository,
        private readonly config: ConfigService,
    ) {}

    @Cron(CronExpression.EVERY_HOUR)
    async run(): Promise<void> {
        if (this.config.get<string>('TRACCAR_AUTO_IMPORT', '0') !== '1') return;
        if (!this.config.get<string>('TRACCAR_TOKEN')) return;
        if (this.running) return;
        this.running = true;
        try {
            const now = new Date();
            for (const device of await this.importer.resolveDevices()) {
                const latest = await this.positions.latestFixTime(device.id);
                const from = latest
                    ? new Date(new Date(latest).getTime() - OVERLAP_MS)
                    : new Date(now.getTime() - FIRST_RUN_LOOKBACK_MS);
                await this.importer.importFromApi(device, from, now).catch((err: Error) => {
                    this.logger.warn(`Traccar auto-import failed for ${device.name}: ${err.message}`);
                });
            }
        } finally {
            this.running = false;
        }
    }
}
