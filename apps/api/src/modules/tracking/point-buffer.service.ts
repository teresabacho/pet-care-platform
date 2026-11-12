import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { randomUUID } from 'crypto';
import Redis from 'ioredis';
import { TrackPointSource } from '@pet-care/shared';
import { InjectRedis } from '../../common/decorators/inject-redis.decorator';
import { BufferedPoint, TrackingRepository, TrackPointInsert } from './tracking.repository';

// Redis layout (sessionId = TrackingSession.id):
//   tracking:buffer:{sessionId}        LIST  incoming points (RPUSH)
//   tracking:buffer-sessions           SET   sessions that may have buffered data (replaces KEYS)
//   tracking:flushing:{sessionId}      LIST  batch claimed by a flush, deleted only after INSERT
//   tracking:flush-lock:{sessionId}    STR   one flusher per session at a time
export const BUFFER_SESSIONS_KEY = 'tracking:buffer-sessions';
export const bufferKey = (sessionId: string) => `tracking:buffer:${sessionId}`;
export const flushingKey = (sessionId: string) => `tracking:flushing:${sessionId}`;
const lockKey = (sessionId: string) => `tracking:flush-lock:${sessionId}`;

const LOCK_TTL_MS = 30_000;
const LOCK_WAIT_MS = 15_000;
const LOCK_RETRY_MS = 25;

// Atomically take the next batch for a session.
// 1 = a batch is in the flushing key (a leftover from a failed flush, or freshly renamed).
// 0 = nothing to flush; the session is removed from the active set.
// Running in Lua means RPUSH+SADD from bufferPoint can't interleave with it.
const CLAIM_SCRIPT = `
if redis.call('EXISTS', KEYS[2]) == 1 then return 1 end
if redis.call('EXISTS', KEYS[1]) == 0 then
  redis.call('SREM', KEYS[3], ARGV[1])
  return 0
end
redis.call('RENAME', KEYS[1], KEYS[2])
return 1
`;

const RELEASE_SCRIPT = `
if redis.call('GET', KEYS[1]) == ARGV[1] then return redis.call('DEL', KEYS[1]) end
return 0
`;

/**
 * Redis buffer for GPS points with a lossless, duplicate-free flush to PostGIS.
 *
 * - Every point gets a UUID when buffered; INSERT uses it as the primary key with
 *   ON CONFLICT DO NOTHING, so a retried batch never creates duplicates.
 * - A batch is moved to `tracking:flushing:*` with RENAME (atomic), inserted, and only
 *   then deleted. If the INSERT fails, the batch stays in Redis and the next flush retries it.
 * - A per-session lock serialises flushers (the 10 s interval and completeWalkSegment /
 *   completeSession), so a waiting caller returns only after all earlier points are in Postgres.
 */
@Injectable()
export class PointBufferService implements OnModuleInit {
    private readonly logger = new Logger(PointBufferService.name);

    constructor(
        private readonly trackingRepository: TrackingRepository,
        @InjectRedis() private readonly redis: Redis,
    ) {}

    // Buffers written before the active-session set existed are not in the set.
    // Register them once at start-up (SCAN, non-blocking) so they are not orphaned.
    async onModuleInit(): Promise<void> {
        try {
            const found = new Set<string>();
            for (const pattern of ['tracking:buffer:*', 'tracking:flushing:*']) {
                let cursor = '0';
                do {
                    const [next, keys] = await this.redis.scan(cursor, 'MATCH', pattern, 'COUNT', 200);
                    cursor = next;
                    for (const key of keys) {
                        const sessionId = key.slice(key.lastIndexOf(':') + 1);
                        if (sessionId) found.add(sessionId);
                    }
                } while (cursor !== '0');
            }
            if (found.size > 0) await this.redis.sadd(BUFFER_SESSIONS_KEY, ...found);
        } catch (err) {
            this.logger.warn(`Buffer key scan failed: ${(err as Error).message}`);
        }
    }

    // `id` may be given by the caller (device points use a stable id, so a repeat is dropped on INSERT).
    // `source` defaults to BROWSER (the WebSocket / emulator path).
    async push(point: Omit<BufferedPoint, 'id' | 'source'> & { id?: string; source?: TrackPointSource }): Promise<void> {
        const entry: BufferedPoint = { ...point, id: point.id ?? randomUUID(), source: point.source ?? TrackPointSource.BROWSER };
        await this.redis
            .multi()
            .rpush(bufferKey(point.sessionId), JSON.stringify(entry))
            .sadd(BUFFER_SESSIONS_KEY, point.sessionId)
            .exec();
    }

    /**
     * Flush every session with buffered points. Sessions locked by another flusher are skipped
     * (they are being flushed right now). Errors are logged per session, the data stays in Redis.
     */
    async flushAll(): Promise<void> {
        let cursor = '0';
        do {
            const [next, sessionIds] = await this.redis.sscan(BUFFER_SESSIONS_KEY, cursor, 'COUNT', 100);
            cursor = next;
            for (const sessionId of sessionIds) {
                try {
                    await this.flushSession(sessionId, { wait: false });
                } catch (err) {
                    this.logger.error(
                        `Flush failed for session ${sessionId}, points kept in Redis: ${(err as Error).message}`,
                    );
                }
            }
        } while (cursor !== '0');
    }

    /**
     * Flush one session. With `wait: true` (default) it waits for a running flush of the same
     * session and then flushes whatever is left, so after it resolves every point buffered
     * before the call is in Postgres. Throws if the INSERT fails (points stay in Redis).
     */
    async flushSession(sessionId: string, opts: { wait?: boolean } = {}): Promise<void> {
        const wait = opts.wait ?? true;
        const token = randomUUID();
        const acquired = await this.acquireLock(sessionId, token, wait);
        if (!acquired) {
            if (wait) throw new Error(`Timed out waiting for flush lock of session ${sessionId}`);
            return;
        }
        try {
            // Loop: a leftover batch first, then the current buffer.
            // Bounded so a constant stream of points can't keep us here forever.
            for (let i = 0; i < 10; i++) {
                const claimed = await this.redis.eval(
                    CLAIM_SCRIPT, 3,
                    bufferKey(sessionId), flushingKey(sessionId), BUFFER_SESSIONS_KEY,
                    sessionId,
                );
                if (Number(claimed) === 0) return;

                const raw = await this.redis.lrange(flushingKey(sessionId), 0, -1);
                const points = raw.map((r) => this.parse(r));
                await this.trackingRepository.insertPoints(points);
                await this.redis.del(flushingKey(sessionId));
            }
        } finally {
            await this.redis.eval(RELEASE_SCRIPT, 1, lockKey(sessionId), token).catch(() => undefined);
        }
    }

    private async acquireLock(sessionId: string, token: string, wait: boolean): Promise<boolean> {
        const deadline = Date.now() + LOCK_WAIT_MS;
        for (;;) {
            const ok = await this.redis.set(lockKey(sessionId), token, 'PX', LOCK_TTL_MS, 'NX');
            if (ok === 'OK') return true;
            if (!wait || Date.now() > deadline) return false;
            await new Promise((resolve) => setTimeout(resolve, LOCK_RETRY_MS));
        }
    }

    private parse(raw: string): TrackPointInsert {
        const p = JSON.parse(raw) as Omit<BufferedPoint, 'id' | 'source'> & { id?: string; source?: TrackPointSource };
        // Entries buffered before ids existed get one now. A retry of such a batch could
        // duplicate them, but this only affects data written by the old code version.
        // Entries buffered before sources existed came from the browser / emulator.
        return {
            ...p,
            id: p.id ?? randomUUID(),
            source: p.source ?? TrackPointSource.BROWSER,
            timestamp: new Date(p.timestamp),
        };
    }
}
