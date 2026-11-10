import { Global, Inject, Module, OnApplicationShutdown } from '@nestjs/common';
import Redis from 'ioredis';
import { REDIS_CLIENT, redisProvider } from './providers/redis.provider';

@Global()
@Module({
    providers: [redisProvider],
    exports: [redisProvider],
})
export class RedisModule implements OnApplicationShutdown {
    constructor(@Inject(REDIS_CLIENT) private readonly redis: Redis) {}

    // Close the connection on app.close(), otherwise the open socket keeps
    // the process (and every e2e run) alive.
    async onApplicationShutdown(): Promise<void> {
        await this.redis.quit().catch(() => this.redis.disconnect());
    }
}
