import { Provider } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import Redis from 'ioredis';

export const REDIS_CLIENT = 'REDIS_CLIENT';

export const redisProvider: Provider = {
    provide: REDIS_CLIENT,
    useFactory: (config: ConfigService) =>
        new Redis({
            host: config.get<string>('REDIS_HOST', 'localhost'),
            port: config.get<number>('REDIS_PORT', 6379),
            // Logical DB index; e2e use a separate one (REDIS_DB_TEST, default 1).
            db: Number(config.get<string>('REDIS_DB', '0')),
        }),
    inject: [ConfigService],
};
