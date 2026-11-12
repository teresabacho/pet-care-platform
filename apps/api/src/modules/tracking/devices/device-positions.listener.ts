import { Injectable, Logger } from '@nestjs/common';
import { OnEvent } from '@nestjs/event-emitter';
import { POSITIONS_RECEIVED_EVENT, PositionsReceivedEvent } from '../../devices/receiver/receiver.service';
import { TrackingGateway } from '../tracking.gateway';
import { DeviceFeedService } from './device-feed.service';
import { DeviceWalkResolver } from './device-walk.resolver';
import { KNOTS_TO_MS, sourceOf, trackPointIdFor } from './device-walk.policy';

/**
 * Receiver → live walk ([J], OI-063).
 * After the receiver stores new rows in `device_positions`, map the device to the running walk(s)
 * (DeviceWalkResolver) and push the rows through the normal tracking pipeline
 * (TrackingGateway.publishPoint → PointBufferService → TrackPoint + `tracking:live-point`).
 *
 * Only points of an ACTIVE walk segment are used, and only fixes taken after the walk started.
 * Outside a walk nothing happens: device_positions keeps the raw data for the device cabinet.
 * Logs carry ids and counts only, never coordinates.
 */
@Injectable()
export class DevicePositionsListener {
    private readonly logger = new Logger(DevicePositionsListener.name);

    constructor(
        private readonly resolver: DeviceWalkResolver,
        private readonly feed: DeviceFeedService,
        private readonly gateway: TrackingGateway,
    ) {}

    // async: the receiver does not wait for us; errors are caught here so they never reach it.
    @OnEvent(POSITIONS_RECEIVED_EVENT, { async: true })
    async onPositionsReceived(event: PositionsReceivedEvent): Promise<void> {
        try {
            await this.handle(event);
        } catch (err) {
            this.logger.error(`Live walk feed failed for device ${event.deviceId}: ${(err as Error).message}`);
        }
    }

    /** Returns how many points were published (summed over all target walks); used by tests. */
    async handle(event: PositionsReceivedEvent): Promise<number> {
        const device = await this.resolver.findDevice(event.deviceId);
        if (!device) return 0;
        const source = sourceOf(device.type);
        if (!source) return 0;

        const targets = await this.resolver.resolve(device);
        if (targets.length === 0) return 0;

        const points = await this.resolver.latestPositions(device.id, event.inserted);
        let published = 0;
        for (const walk of targets) {
            // Rows buffered by the device before "Start walk" belong to no walk.
            const inWalk = points.filter((p) => p.fixTime.getTime() >= walk.segmentStartedAt.getTime());
            if (inWalk.length === 0) continue;
            // Tracker and phone both feed the walk (separate lines); this only turns off browser points.
            await this.feed.mark(walk.sessionId, source);

            for (const p of inWalk) {
                await this.gateway.publishPoint({
                    id: trackPointIdFor(p.positionId, walk.sessionId),
                    sessionId: walk.sessionId,
                    walkSegmentId: walk.segmentId,
                    lat: p.lat,
                    lng: p.lng,
                    altitude: p.altitude ?? undefined,
                    speed: p.speedKnots === null ? undefined : p.speedKnots * KNOTS_TO_MS,
                    timestamp: p.fixTime.toISOString(),
                    source,
                });
                published++;
            }
            this.logger.log(
                `${source} ${device.id.slice(0, 8)} → session ${walk.sessionId.slice(0, 8)}: ${inWalk.length} point(s)`,
            );
        }
        return published;
    }
}
