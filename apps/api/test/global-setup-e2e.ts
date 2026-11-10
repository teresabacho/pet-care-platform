import { Client } from 'pg';
import { resolveTestEnv } from './utils/test-env';

// Runs once before all e2e suites: makes sure the separate test database exists and
// has PostGIS. e2e must never touch the dev database (real walk data lives there).
export default async function globalSetup(): Promise<void> {
    const env = resolveTestEnv();
    if (env.testDb === env.devDb) {
        throw new Error(
            `DB_NAME_TEST (${env.testDb}) must differ from DB_NAME — e2e would wipe dev data`,
        );
    }
    if (!/^[a-z_][a-z0-9_]*$/.test(env.testDb)) {
        throw new Error(`Invalid test database name: ${env.testDb}`);
    }

    const base = { host: env.host, port: env.port, user: env.user, password: env.password };

    const admin = new Client({ ...base, database: 'postgres' });
    await admin.connect();
    try {
        const exists = await admin.query('SELECT 1 FROM pg_database WHERE datname = $1', [
            env.testDb,
        ]);
        if (exists.rowCount === 0) {
            await admin.query(`CREATE DATABASE "${env.testDb}"`);
        }
    } finally {
        await admin.end();
    }

    const test = new Client({ ...base, database: env.testDb });
    await test.connect();
    try {
        await test.query('CREATE EXTENSION IF NOT EXISTS postgis');
    } finally {
        await test.end();
    }
}
