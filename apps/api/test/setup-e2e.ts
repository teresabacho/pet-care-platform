// Runs before every e2e suite (jest-e2e.json → setupFiles).
// The in-app GPS emulator would otherwise start on every startWalkSegment and add
// fake points to the sessions under test. Runtime env wins over .env in ConfigModule.
process.env.ENABLE_GPS_EMULATOR = '0';
