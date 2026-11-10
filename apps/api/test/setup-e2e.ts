import { resolveTestEnv } from './utils/test-env';

// Runs before every e2e suite (jest-e2e.json → setupFiles). Runtime env wins over
// .env in ConfigModule, so these overrides reach the Nest app under test.
const env = resolveTestEnv();

// Separate database (created by global-setup-e2e.ts) and Redis logical DB, so tests
// never read, flush or delete dev data.
process.env.DB_NAME = env.testDb;
process.env.REDIS_DB = env.testRedisDb;

// The in-app GPS emulator would otherwise start on every startWalkSegment and add
// fake points to the sessions under test.
process.env.ENABLE_GPS_EMULATOR = '0';
