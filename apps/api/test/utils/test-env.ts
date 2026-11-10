import { existsSync, readFileSync } from 'fs';
import { join } from 'path';

// Minimal .env reader for the e2e bootstrap. ConfigModule reads .env itself, but the
// test DB name must be decided before the Nest app is built, so it is resolved here.
function readDotEnv(): Record<string, string> {
    const file = join(__dirname, '..', '..', '..', '..', '.env');
    if (!existsSync(file)) return {};
    const out: Record<string, string> = {};
    for (const raw of readFileSync(file, 'utf8').split('\n')) {
        const line = raw.trim();
        if (!line || line.startsWith('#')) continue;
        const eq = line.indexOf('=');
        if (eq <= 0) continue;
        out[line.slice(0, eq).trim()] = line
            .slice(eq + 1)
            .trim()
            .replace(/^["']|["']$/g, '');
    }
    return out;
}

export interface TestDbEnv {
    host: string;
    port: number;
    user: string;
    password: string;
    devDb: string;
    testDb: string;
    testRedisDb: string;
}

export function resolveTestEnv(): TestDbEnv {
    const env = { ...readDotEnv(), ...process.env } as Record<string, string | undefined>;
    return {
        host: env.DB_HOST ?? 'localhost',
        port: Number(env.DB_PORT ?? 5432),
        user: env.DB_USERNAME ?? 'postgres',
        password: env.DB_PASSWORD ?? 'postgres',
        devDb: env.DB_NAME ?? 'petcare',
        testDb: env.DB_NAME_TEST ?? 'petcare_test',
        testRedisDb: env.REDIS_DB_TEST ?? '1',
    };
}
