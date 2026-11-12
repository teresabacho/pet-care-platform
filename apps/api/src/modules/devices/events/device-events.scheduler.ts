import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Interval } from '@nestjs/schedule';
import { DeviceEventsService } from './device-events.service';

/**
 * Evaluates device events once a minute (DEVICE_EVENTS_ENABLED=0 turns it off; e2e tests call
 * DeviceEventsService.run directly). Only runs where ScheduleModule is loaded — the API, not the CLI.
 */
@Injectable()
export class DeviceEventsScheduler {
    private readonly logger = new Logger(DeviceEventsScheduler.name);
    private running = false;

    constructor(
        private readonly events: DeviceEventsService,
        private readonly config: ConfigService,
    ) {}

    @Interval(60_000)
    async tick(): Promise<void> {
        if (this.config.get<string>('DEVICE_EVENTS_ENABLED', '1') === '0' || this.running) return;
        this.running = true;
        try {
            await this.events.run();
        } catch (err) {
            this.logger.warn(`device events run failed: ${(err as Error).message}`);
        } finally {
            this.running = false;
        }
    }
}
