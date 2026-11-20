import { INestApplication } from '@nestjs/common';
import { DataSource } from 'typeorm';
import * as request from 'supertest';
import { SegmentStopsDto, ServiceType, ToiletEventSource, TrackPointSource } from '@pet-care/shared';
import { buildDemoWalk, DemoWalk } from '../src/modules/devices/analysis/demo-walk';
import {
    cleanupTrackingFixture,
    createE2eApp,
    createInProgressBooking,
    createTrackingFixture,
    registerTracker,
    TestUser,
    TrackingFixture,
} from './utils/tracking-fixture';

/**
 * OI-154: after a walk its sitter picks one of the detected stops as «туалет».
 * GET /tracking/segments/:id/stops, POST …/toilet-events/from-stop, DELETE …/toilet-events/:eventId.
 * Track = the synthetic Lviv demo walk only.
 */
describe('Toilet from a stop after the walk (e2e)', () => {
    let app: INestApplication;
    let dataSource: DataSource;
    let fx: TrackingFixture;
    let other: TrackingFixture;
    let sessionId: string;
    let segmentId: string;
    let otherSegmentId: string;
    let walk: DemoWalk;

    const server = () => app.getHttpServer();
    const auth = (u: TestUser) => ({ Authorization: `Bearer ${u.token}` });
    const stopsOf = (u: TestUser, seg = segmentId) =>
        request(server()).get(`/tracking/segments/${seg}/stops`).set(auth(u));
    const mark = (u: TestUser, stopStartTime: unknown, seg = segmentId) =>
        request(server()).post(`/tracking/segments/${seg}/toilet-events/from-stop`).set(auth(u)).send({ stopStartTime });
    const undo = (u: TestUser, eventId: string, seg = segmentId) =>
        request(server()).delete(`/tracking/segments/${seg}/toilet-events/${eventId}`).set(auth(u));

    /** A finished walk of the booking whose TRACKER line is the demo walk, ended `endedAgoMs` ago. */
    async function finishedDemoWalk(f: TrackingFixture, session: string, endedAgoMs = 3600_000, w = walk): Promise<string> {
        const seg = (
            await request(server()).post(`/tracking/sessions/${session}/walk-segments`).set(auth(f.caretaker)).expect(201)
        ).body.id as string;
        for (const p of w.positions) {
            await dataSource.query(
                `INSERT INTO track_points (session_id, walk_segment_id, latitude, longitude, timestamp, source, geom)
                 VALUES ($1, $2, $3, $4, $5, $6, ST_SetSRID(ST_MakePoint($4, $3), 4326))`,
                [session, seg, p.latitude, p.longitude, p.fixTime, TrackPointSource.TRACKER],
            );
        }
        await request(server()).patch(`/tracking/walk-segments/${seg}/complete`).set(auth(f.caretaker)).expect(200);
        // The demo walk lies in the past; make the segment cover it and end `endedAgoMs` ago.
        await dataSource.query('UPDATE walk_segments SET started_at = $2, ended_at = $3 WHERE id = $1', [
            seg,
            new Date(w.positions[0].fixTime.getTime() - 60_000),
            new Date(Date.now() - endedAgoMs),
        ]);
        return seg;
    }

    beforeAll(async () => {
        app = await createE2eApp();
        dataSource = app.get(DataSource);
        walk = buildDemoWalk(new Date(Date.now() - 3 * 3600_000));
        fx = await createTrackingFixture(app, 'toiletstop');
        other = await createTrackingFixture(app, 'toiletstop2');
        ({ sessionId } = await createInProgressBooking(app, dataSource, fx, ServiceType.WALKING));
        segmentId = await finishedDemoWalk(fx, sessionId);
        const second = await createInProgressBooking(app, dataSource, other, ServiceType.WALKING);
        otherSegmentId = await finishedDemoWalk(other, second.sessionId);
    });

    afterAll(async () => {
        await cleanupTrackingFixture(dataSource, fx);
        await cleanupTrackingFixture(dataSource, other);
        await app.close();
    });

    it('sitter sees the four stops of the finished walk and may mark for 24 h', async () => {
        const body = (await stopsOf(fx.caretaker).expect(200)).body as SegmentStopsDto;
        expect(body.stops).toHaveLength(4);
        expect(body.source).toBe(TrackPointSource.TRACKER);
        expect(body.toilets).toEqual([]);
        expect(body.canMark).toBe(true);
        expect(Date.parse(body.markUntil as string)).toBeGreaterThan(Date.now() + 22 * 3600_000);
    });

    it('owner sees the stops but cannot mark; stranger 403, no token 401, unknown walk 404', async () => {
        const body = (await stopsOf(fx.owner).expect(200)).body as SegmentStopsDto;
        expect(body.stops).toHaveLength(4);
        expect(body.canMark).toBe(false);
        await stopsOf(fx.stranger).expect(403);
        await request(server()).get(`/tracking/segments/${segmentId}/stops`).expect(401);
        await stopsOf(fx.caretaker, '00000000-0000-4000-8000-000000000000').expect(404);
    });

    it('sitter marks a stop: STOP event at the stop’s middle, shown on the stop; a second mark there is 409', async () => {
        const before = (await stopsOf(fx.caretaker).expect(200)).body as SegmentStopsDto;
        const stop = before.stops[1];
        const created = (await mark(fx.caretaker, stop.startTime).expect(201)).body;
        expect(created.source).toBe(ToiletEventSource.STOP);
        expect(created.sessionId).toBe(sessionId);
        expect(Date.parse(created.occurredAt)).toBe((Date.parse(stop.startTime) + Date.parse(stop.endTime)) / 2);
        expect(created.latitude).toBeCloseTo(stop.latitude, 6);
        expect(created.longitude).toBeCloseTo(stop.longitude, 6);

        const after = (await stopsOf(fx.caretaker).expect(200)).body as SegmentStopsDto;
        expect(after.stops[1].toiletIds).toEqual([created.id]);
        expect(after.toilets).toEqual([expect.objectContaining({ id: created.id, stopIndex: 1, canUndo: true })]);
        // The owner sees it too (also in the session's toilet list), without undo.
        const forOwner = (await stopsOf(fx.owner).expect(200)).body as SegmentStopsDto;
        expect(forOwner.toilets[0]).toMatchObject({ id: created.id, canUndo: false });
        const list = await request(server()).get(`/tracking/sessions/${sessionId}/toilet-events`).set(auth(fx.owner)).expect(200);
        expect(list.body.map((t: { id: string }) => t.id)).toContain(created.id);

        await mark(fx.caretaker, stop.startTime).expect(409);
    });

    it('access denied: the owner (not the sitter) and the sitter of another booking get 403', async () => {
        const { stops } = (await stopsOf(fx.caretaker).expect(200)).body as SegmentStopsDto;
        await mark(fx.owner, stops[0].startTime).expect(403);
        await mark(fx.stranger, stops[0].startTime).expect(403);
        // other's sitter on our walk, and our sitter on other's walk
        await mark(other.caretaker, stops[0].startTime).expect(403);
        await stopsOf(fx.caretaker, otherSegmentId).expect(403);
        await mark(fx.caretaker, stops[0].startTime, otherSegmentId).expect(403);
        const rows = await dataSource.query(`SELECT 1 FROM toilet_events WHERE source = 'STOP' AND created_by_id = ANY($1)`, [
            [fx.owner.id, fx.stranger.id, other.caretaker.id],
        ]);
        expect(rows).toHaveLength(0);
    });

    it('400 for a bad body, 404 for a time that is not a stop, 401 without a token', async () => {
        await mark(fx.caretaker, 'not-a-date').expect(400);
        await request(server()).post(`/tracking/segments/${segmentId}/toilet-events/from-stop`).set(auth(fx.caretaker)).send({}).expect(400);
        await mark(fx.caretaker, walk.positions[0].fixTime.toISOString()).expect(404);
        await request(server())
            .post(`/tracking/segments/${segmentId}/toilet-events/from-stop`)
            .send({ stopStartTime: new Date().toISOString() })
            .expect(401);
    });

    it('undo: own STOP mark → 204 and the stop is free again; others and button presses cannot be undone', async () => {
        const { stops } = (await stopsOf(fx.caretaker).expect(200)).body as SegmentStopsDto;
        const created = (await mark(fx.caretaker, stops[3].startTime).expect(201)).body;
        await undo(fx.owner, created.id).expect(403);
        await undo(other.caretaker, created.id).expect(403);
        await undo(fx.caretaker, created.id, otherSegmentId).expect(403);
        await undo(fx.caretaker, '00000000-0000-4000-8000-000000000000').expect(404);
        await undo(fx.caretaker, created.id).expect(204);
        await undo(fx.caretaker, created.id).expect(404);
        const after = (await stopsOf(fx.caretaker).expect(200)).body as SegmentStopsDto;
        expect(after.stops[3].toiletIds).toEqual([]);

        const [button] = await dataSource.query(
            `INSERT INTO toilet_events (session_id, occurred_at, source, created_by_id)
             VALUES ($1, $2, 'BUTTON', $3) RETURNING id`,
            [sessionId, walk.stops[2].start, fx.caretaker.id],
        );
        await undo(fx.caretaker, button.id).expect(403);
        await dataSource.query('DELETE FROM toilet_events WHERE id = $1', [button.id]);
    });

    it('window: 25 h after the walk marking and undo are 403; a running walk is 400', async () => {
        // An older walk of the same booking: 28 h ago, ended 25 h ago, with a STOP mark from back then.
        const oldWalk = buildDemoWalk(new Date(Date.now() - 28 * 3600_000));
        const oldSeg = await finishedDemoWalk(fx, sessionId, 25 * 3600_000, oldWalk);
        const late = (await stopsOf(fx.caretaker, oldSeg).expect(200)).body as SegmentStopsDto;
        expect(late.stops).toHaveLength(4);
        expect(late.canMark).toBe(false);
        const [old] = await dataSource.query(
            `INSERT INTO toilet_events (session_id, occurred_at, source, created_by_id)
             VALUES ($1, $2, 'STOP', $3) RETURNING id`,
            [sessionId, new Date(Date.parse(late.stops[0].startTime) + 10_000), fx.caretaker.id],
        );
        const withOld = (await stopsOf(fx.caretaker, oldSeg).expect(200)).body as SegmentStopsDto;
        expect(withOld.toilets).toEqual([expect.objectContaining({ id: old.id, canUndo: false })]);
        await mark(fx.caretaker, late.stops[2].startTime, oldSeg).expect(403);
        await undo(fx.caretaker, old.id, oldSeg).expect(403);

        const running = (
            await request(server()).post(`/tracking/sessions/${sessionId}/walk-segments`).set(auth(fx.caretaker)).expect(201)
        ).body.id as string;
        await mark(fx.caretaker, late.stops[2].startTime, running).expect(400);
        const view = (await stopsOf(fx.caretaker, running).expect(200)).body as SegmentStopsDto;
        expect(view.canMark).toBe(false);
        expect(view.markUntil).toBeNull();
    });
    it('IMPORT notes of the booking pet’s tracker show on the walk’s stops; other devices’ notes do not', async () => {
        const tag = Date.now().toString().slice(-8);
        const ourTracker = await registerTracker(app, fx.owner.id, `e2e-ts-our-${tag}`, fx.petId);
        const otherTracker = await registerTracker(app, other.owner.id, `e2e-ts-oth-${tag}`, other.petId);
        const at = new Date(walk.stops[0].start.getTime() + 20_000);
        const [ours] = await dataSource.query(
            `INSERT INTO toilet_events (device_id, occurred_at, source, note) VALUES ($1, $2, 'IMPORT', 'туалет') RETURNING id`,
            [ourTracker, at],
        );
        const [theirs] = await dataSource.query(
            `INSERT INTO toilet_events (device_id, occurred_at, source) VALUES ($1, $2, 'IMPORT') RETURNING id`,
            [otherTracker, new Date(at.getTime() + 1000)],
        );
        try {
            for (const u of [fx.caretaker, fx.owner]) {
                const body = (await stopsOf(u).expect(200)).body as SegmentStopsDto;
                expect(body.stops[0].toiletIds).toEqual([ours.id]);
                expect(body.toilets).toContainEqual(
                    expect.objectContaining({ id: ours.id, source: ToiletEventSource.IMPORT, stopIndex: 0, canUndo: false }),
                );
                expect(body.toilets.map((t) => t.id)).not.toContain(theirs.id);
            }
            // The other booking's walk lies in the same time window but is not this pet's: no leak either way.
            const otherView = (await stopsOf(other.caretaker, otherSegmentId).expect(200)).body as SegmentStopsDto;
            expect(otherView.toilets.map((t) => t.id)).toEqual([theirs.id]);
            // The stop already has a toilet; the imported note is not the sitter's to undo.
            await mark(fx.caretaker, (await stopsOf(fx.caretaker).expect(200)).body.stops[0].startTime).expect(409);
            await undo(fx.caretaker, ours.id).expect(404);
            // Notes from before the current owner got the tracker stay hidden.
            await dataSource.query('UPDATE devices SET owned_since = $2 WHERE id = $1', [ourTracker, new Date(at.getTime() + 60_000)]);
            const hidden = (await stopsOf(fx.owner).expect(200)).body as SegmentStopsDto;
            expect(hidden.toilets.map((t) => t.id)).not.toContain(ours.id);
        } finally {
            await dataSource.query('DELETE FROM devices WHERE id = ANY($1)', [[ourTracker, otherTracker]]);
        }
    });
});
