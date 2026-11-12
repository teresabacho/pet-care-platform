import { Injectable } from '@nestjs/common';
import Redis from 'ioredis';
import { InjectRedis } from '../../../common/decorators/inject-redis.decorator';
import { DEVICE_FEED_TTL_SECONDS, DeviceSource } from './device-walk.policy';

// tracking:device-feed:{sessionId}  STR  'TRACKER' | 'PHONE', expires DEVICE_FEED_TTL_SECONDS after the last device point
export const deviceFeedKey = (sessionId: string) => `tracking:device-feed:${sessionId}`;

// Atomic "take the session if my source is at least as good as the current one".
// Ranks match mayFeed() in device-walk.policy.ts: TRACKER 3 > PHONE 2.
const CLAIM_SCRIPT = `
local rank = { TRACKER = 3, PHONE = 2 }
local cur = redis.call('GET', KEYS[1])
if cur and (rank[cur] or 0) > (rank[ARGV[1]] or 0) then return 0 end
redis.call('SET', KEYS[1], ARGV[1], 'EX', tonumber(ARGV[2]))
return 1
`;

/**
 * Which device currently feeds a session, so one walk is not drawn twice
 * (pet's tracker + caretaker's phone + emulator in the browser).
 * The marker expires on its own: when a device goes silent, the next source takes over.
 */
@Injectable()
export class DeviceFeedService {
    constructor(@InjectRedis() private readonly redis: Redis) {}

    /** true = `source` now feeds the session (marker refreshed); false = a better device does. */
    async claim(sessionId: string, source: DeviceSource): Promise<boolean> {
        const ok = await this.redis.eval(CLAIM_SCRIPT, 1, deviceFeedKey(sessionId), source, DEVICE_FEED_TTL_SECONDS);
        return Number(ok) === 1;
    }

    /** The device feeding the session right now, or null. */
    async current(sessionId: string): Promise<DeviceSource | null> {
        const v = await this.redis.get(deviceFeedKey(sessionId));
        return v === 'TRACKER' || v === 'PHONE' ? v : null;
    }
}
