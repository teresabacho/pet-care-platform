import { Injectable } from '@nestjs/common';
import Redis from 'ioredis';
import { TrackPointSource } from '@pet-care/shared';
import { InjectRedis } from '../../../common/decorators/inject-redis.decorator';
import { DEVICE_FEED_TTL_SECONDS, DeviceSource } from './device-walk.policy';

// tracking:device-feed:{sessionId}  STR  last device source ('TRACKER' | 'PHONE'),
// expires DEVICE_FEED_TTL_SECONDS after that device's last point in the walk.
export const deviceFeedKey = (sessionId: string) => `tracking:device-feed:${sessionId}`;

/**
 * "A real device is reporting for this walk right now." Devices never block each other
 * (tracker and phone are both stored, each as its own line); the marker only turns off the
 * browser / emulator fallback. It expires on its own when the devices go silent.
 */
@Injectable()
export class DeviceFeedService {
    constructor(@InjectRedis() private readonly redis: Redis) {}

    async mark(sessionId: string, source: DeviceSource): Promise<void> {
        await this.redis.set(deviceFeedKey(sessionId), source, 'EX', DEVICE_FEED_TTL_SECONDS);
    }

    /** A device that reported for the session recently, or null. */
    async current(sessionId: string): Promise<DeviceSource | null> {
        const v = await this.redis.get(deviceFeedKey(sessionId));
        return v === TrackPointSource.TRACKER || v === TrackPointSource.PHONE ? v : null;
    }
}
