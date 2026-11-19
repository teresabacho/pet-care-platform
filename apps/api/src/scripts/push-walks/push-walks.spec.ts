import { trackPointIdFor } from '../../modules/tracking/devices/device-walk.policy';
import {
    applySql,
    assignPoints,
    buildScript,
    parsePositionRefs,
    pushIds,
    PushPlan,
    selectWalks,
    stableUuid,
    validatePlan,
    vpsBackupCommand,
} from './push-walks';

const plan: PushPlan = {
    device: 'tracker_test',
    positionsFrom: '2026-01-10T00:00:00+01:00',
    walksConfig: 'walks.json',
    ownerId: '11111111-1111-4111-8111-111111111111',
    petId: '22222222-2222-4222-8222-222222222222',
    sitterUserId: '33333333-3333-4333-8333-333333333333',
    offeringId: '44444444-4444-4444-8444-444444444444',
    bookingStart: '2026-01-10T12:00:00+01:00',
    bookingEnd: '2026-01-20T12:00:00+01:00',
    dbTimeZone: 'UTC',
};

const config = {
    home: { note: 'ignored' },
    walks: [
        { id: 'b', device: 'tracker_test', kind: 'walk', start: '2026-01-12T20:00:00+01:00', end: '2026-01-12T20:30:00+01:00' },
        { id: 'ref', device: 'tracker_test', kind: 'reference', start: '2026-01-12T18:00:00+01:00', end: '2026-01-12T18:30:00+01:00' },
        { id: 'other', device: 'phone', kind: 'walk', start: '2026-01-11T18:00:00+01:00', end: '2026-01-11T18:30:00+01:00' },
        { id: 'a', device: 'tracker_test', kind: 'walk', start: '2026-01-11T21:00:00+01:00', end: '2026-01-11T21:40:00+01:00' },
    ],
};

describe('push-walks', () => {
    it('validates the plan and rejects values that would end up in SQL text', () => {
        expect(validatePlan(plan)).toEqual(plan);
        expect(() => validatePlan({ ...plan, ownerId: "x'; DROP TABLE users; --" })).toThrow(/ownerId/);
        expect(() => validatePlan({ ...plan, device: "a' OR '1'='1" })).toThrow(/device/);
        expect(() => validatePlan({ ...plan, dbTimeZone: "UTC'" })).toThrow(/dbTimeZone/);
        expect(() => validatePlan({ ...plan, bookingEnd: plan.bookingStart })).toThrow(/after/);
    });

    it('takes only walk windows of the device, oldest first (reference loops skipped)', () => {
        const walks = selectWalks(config, 'tracker_test');
        expect(walks.map((w) => w.id)).toEqual(['a', 'b']);
        expect(walks[0].start.toISOString()).toBe('2026-01-11T20:00:00.000Z');
    });

    it('rejects overlapping walks', () => {
        const bad = { walks: [config.walks[0], { ...config.walks[0], id: 'c' }] };
        expect(() => selectWalks(bad, 'tracker_test')).toThrow(/overlap/);
    });

    it('gives the same ids for the same plan, different ids for another booking', () => {
        const a = pushIds(plan);
        const b = pushIds(plan);
        expect(a.bookingId).toBe(b.bookingId);
        expect(a.sessionId).toBe(b.sessionId);
        expect(a.bookingId).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
        const other = pushIds({ ...plan, bookingStart: '2026-01-10T13:00:00+01:00' });
        expect(other.bookingId).not.toBe(a.bookingId);
        expect(stableUuid('x')).not.toBe(stableUuid('y'));
    });

    it('attaches fixes from start to end of each walk with the live-feed TrackPoint ids', () => {
        const ids = pushIds(plan);
        const walks = selectWalks(config, 'tracker_test');
        const refs = parsePositionRefs(
            [
                'aaaaaaaa-0000-4000-8000-000000000001,2026-01-11T19:59:59.000Z', // before walk a
                'aaaaaaaa-0000-4000-8000-000000000002,2026-01-11T20:00:00.000Z', // = start
                'aaaaaaaa-0000-4000-8000-000000000003,2026-01-11T20:40:00.000Z', // = end
                'aaaaaaaa-0000-4000-8000-000000000004,2026-01-12T17:10:00.000Z', // reference loop
                'aaaaaaaa-0000-4000-8000-000000000005,2026-01-12T19:15:00.000Z', // walk b
            ].join('\n'),
        );
        const points = assignPoints(refs, walks, ids);
        expect(points.map((p) => p.positionId.slice(-1))).toEqual(['2', '3', '5']);
        expect(points[0].segmentId).toBe(ids.segmentIdFor(walks[0]));
        expect(points[2].segmentId).toBe(ids.segmentIdFor(walks[1]));
        expect(points[0].trackPointId).toBe(trackPointIdFor(refs[1].id, ids.sessionId));
    });

    it('builds one script: staging, COPY blocks, apply step, then COMMIT or ROLLBACK', () => {
        const ids = pushIds(plan);
        const walks = selectWalks(config, 'tracker_test');
        const input = {
            plan,
            ids,
            walks,
            points: [],
            deviceCopy: Buffer.from('dev-row'),
            positionsCopy: Buffer.from('pos-row\n'),
            toiletsCopy: Buffer.alloc(0),
            rollback: false,
        };
        const text = Buffer.concat(buildScript(input, '-- APPLY')).toString('utf8');
        expect(text.startsWith('\\set ON_ERROR_STOP on\nBEGIN;\n')).toBe(true);
        expect(text).toContain('COPY stage_device FROM STDIN;\ndev-row\n\\.\n');
        expect(text).toContain('COPY stage_positions FROM STDIN;\npos-row\n\\.\n');
        expect(text).toContain('COPY stage_toilets FROM STDIN;\n\\.\n');
        expect(text).toContain(`${ids.segmentIdFor(walks[0])}\ta\t2026-01-11T20:00:00.000Z\t2026-01-11T20:40:00.000Z\n`);
        expect(text.indexOf('-- APPLY')).toBeGreaterThan(text.indexOf('COPY stage_points'));
        expect(text.endsWith('COMMIT;\n')).toBe(true);
        const check = Buffer.concat(buildScript({ ...input, rollback: true }, '-- APPLY')).toString('utf8');
        expect(check.endsWith('ROLLBACK;\n')).toBe(true);
        expect(check).not.toContain('COMMIT;');
    });

    it('ships an idempotent apply step', () => {
        const sql = applySql().replace(/--.*$/gm, ''); // code only, no comments
        const inserts = sql.match(/INSERT INTO \w+/g) ?? [];
        expect(inserts.length).toBe(8);
        // every INSERT is guarded by ON CONFLICT
        expect((sql.match(/ON CONFLICT/g) ?? []).length).toBe(inserts.length);
        expect(sql).not.toMatch(/\bDELETE\s+FROM\b|\bTRUNCATE\b|\bDROP\s+(TABLE|INDEX|SCHEMA|COLUMN)\b|\bALTER\b/i);
    });

    it('backs up to a file on the server only', () => {
        const cmd = vpsBackupCommand('2026-11-20T10-00-00Z');
        expect(cmd).toContain('pg_dump');
        expect(cmd).toContain('> /opt/petcare/backups/push-walks-2026-11-20T10-00-00Z.sql.gz');
        expect(cmd).toContain('umask 077');
        expect(() => vpsBackupCommand('x; rm -rf /')).toThrow();
    });
});
