import { INestApplication } from '@nestjs/common';
import { DataSource } from 'typeorm';
import * as request from 'supertest';
import { PositionSource, ToiletEventSource, WalkAnalysisDto } from '@pet-care/shared';
import { DevicePositionsRepository } from '../src/modules/devices/device-positions.repository';
import { ToiletEventsService } from '../src/modules/devices/toilet-events.service';
import { buildDemoWalk, DemoWalk } from '../src/modules/devices/analysis/demo-walk';
import { haversineM } from '../src/modules/devices/analysis/geo';
import {
    cleanupTrackingFixture,
    createE2eApp,
    createInProgressBooking,
    createTrackingFixture,
    registerTracker,
    TestUser,
    TrackingFixture,
} from './utils/tracking-fixture';

// Synthetic demo walk in a Lviv park and made-up identifiers only.
const uid = (): string => `TEST${Date.now()}${Math.floor(Math.random() * 1e6)}`;

/**
 * [I] walk analysis: GET /devices/:id/walk-analysis — stops + «туалет» on the caller's visible
 * track, the same access rules as the track, privacy zones cut on the server.
 */
describe('Walk analysis: stops and toilets on the track (e2e)', () => {
    let app: INestApplication;
    let dataSource: DataSource;
    let fx: TrackingFixture;
    let trackerId: string;
    let demoId = '';
    let walk: DemoWalk;
    let range: { from: string; to: string };
    const externalId = uid();
    const savedEnv = { file: process.env.WALK_PRIVACY_FILE, mode: process.env.WALK_PRIVACY };

    const server = () => app.getHttpServer();
    const auth = (u: TestUser) => ({ Authorization: `Bearer ${u.token}` });
    const get = (u: TestUser | null, q = range, id = trackerId) => {
        const r = request(server()).get(`/devices/${id}/walk-analysis`).query(q);
        return u ? r.set(auth(u)) : r;
    };

    beforeAll(async () => {
        // Never pick up a developer's local privacy file in tests.
        process.env.WALK_PRIVACY_FILE = 'test/does-not-exist.json';
        delete process.env.WALK_PRIVACY;
        app = await createE2eApp();
        dataSource = app.get(DataSource);
        fx = await createTrackingFixture(app, 'walkstops');
        trackerId = await registerTracker(app, fx.owner.id, externalId, fx.petId);
        const { sessionId } = await createInProgressBooking(app, dataSource, fx);
        // The caretaker sees the tracker from the start of the booking (now), so the walk starts after it.
        walk = buildDemoWalk(new Date(Date.now() + 60_000));
        await app.get(DevicePositionsRepository).insertMany(trackerId, PositionSource.RECEIVER, walk.positions);
        await app.get(ToiletEventsService).importNotes(
            trackerId,
            walk.toilets.map((occurredAt, i) => ({ occurredAt, note: 'туалет', line: i + 1 })),
            300,
        );
        // Caretaker's button during the 30 s stop.
        const at = new Date(walk.stops[2].start.getTime() + 15_000);
        const p = walk.positions.find((x) => x.fixTime >= at) ?? walk.positions[0];
        await request(server())
            .post(`/tracking/sessions/${sessionId}/toilet-events`)
            .set(auth(fx.caretaker))
            .send({ occurredAt: at.toISOString(), latitude: p.latitude, longitude: p.longitude })
            .expect(201);
        const last = walk.positions[walk.positions.length - 1].fixTime;
        range = {
            from: new Date(walk.positions[0].fixTime.getTime() - 60_000).toISOString(),
            to: new Date(last.getTime() + 60_000).toISOString(),
        };
    });

    afterAll(async () => {
        process.env.WALK_PRIVACY_FILE = savedEnv.file;
        if (savedEnv.mode === undefined) delete process.env.WALK_PRIVACY;
        else process.env.WALK_PRIVACY = savedEnv.mode;
        await dataSource.query('DELETE FROM devices WHERE id = ANY($1)', [[trackerId, demoId].filter(Boolean)]);
        await cleanupTrackingFixture(dataSource, fx);
        await app.close();
    });

    it('owner: cleaned track, 4 stops, toilets from the journal and the button matched to stops', async () => {
        const res = await get(fx.owner).expect(200);
        const body = res.body as WalkAnalysisDto;
        expect(body.totalPoints).toBe(walk.positions.length);
        expect(body.removedBySpeed).toBe(walk.jumps);
        expect(body.params).toMatchObject({ epsM: 10, minStopS: 30, minPoints: 4, timeEpsS: 60, intervalS: 10, vMaxKmh: 20 });
        expect(body.stops).toHaveLength(4);
        body.stops.forEach((s, i) => expect(Math.abs(s.durationS - walk.stops[i].durationS)).toBeLessThanOrEqual(20));
        expect(body.toilets.map((t) => t.source).sort()).toEqual(
            [ToiletEventSource.BUTTON, ToiletEventSource.IMPORT, ToiletEventSource.IMPORT].sort(),
        );
        expect(body.toilets.map((t) => t.stopIndex)).toEqual([0, 1, 2]);
        expect(body.stops.filter((s) => s.toiletIds.length > 0)).toHaveLength(3);
        expect(body.privacy).toEqual({ applied: false, radiusM: null, hiddenPoints: 0, hiddenStops: 0, hiddenToilets: 0 });
        expect(body.segments.flat()).toHaveLength(walk.positions.length - walk.jumps);
    });

    it('caretaker during the booking: same stops, only the button event (the journal is the owner’s)', async () => {
        const body = (await get(fx.caretaker).expect(200)).body as WalkAnalysisDto;
        expect(body.stops).toHaveLength(4);
        expect(body.toilets.map((t) => t.source)).toEqual([ToiletEventSource.BUTTON]);
    });

    it('stranger 403, no token 401, unknown device 404, bad range / params 400', async () => {
        await get(fx.stranger).expect(403);
        await get(null).expect(401);
        await get(fx.owner, range, '00000000-0000-4000-8000-000000000000').expect(404);
        const from = new Date(range.from);
        await get(fx.owner, { from: range.from, to: new Date(from.getTime() + 27 * 3600_000).toISOString() }).expect(400);
        await get(fx.owner, { from: range.to, to: range.from }).expect(400);
        await get(fx.owner, { ...range, epsM: 500 } as unknown as typeof range).expect(400);
    });

    it('a longer minimum stop finds fewer stops', async () => {
        const body = (await get(fx.owner, { ...range, minStopS: 50 } as unknown as typeof range).expect(200)).body as WalkAnalysisDto;
        expect(body.params.minPoints).toBe(6);
        expect(body.stops.length).toBeLessThan(4);
    });

    it('privacy on: nothing within 200 m of the walk start / end leaves the server', async () => {
        process.env.WALK_PRIVACY = '1';
        try {
            const body = (await get(fx.owner).expect(200)).body as WalkAnalysisDto;
            expect(body.privacy.applied).toBe(true);
            expect(body.privacy.radiusM).toBe(200);
            expect(body.privacy.hiddenPoints).toBeGreaterThan(0);
            const first = walk.positions[0];
            const lastP = walk.positions[walk.positions.length - 1];
            for (const p of body.segments.flat()) {
                expect(haversineM(p.latitude, p.longitude, first.latitude, first.longitude)).toBeGreaterThan(200);
                expect(haversineM(p.latitude, p.longitude, lastP.latitude, lastP.longitude)).toBeGreaterThan(200);
            }
            for (const s of body.stops) {
                expect(haversineM(s.latitude, s.longitude, first.latitude, first.longitude)).toBeGreaterThan(200);
            }
            expect(body.stops.length + body.privacy.hiddenStops).toBe(4);
        } finally {
            delete process.env.WALK_PRIVACY;
        }
    });

    it('a purely synthetic demo walk (source DEMO) is shown whole even with privacy on', async () => {
        demoId = await registerTracker(app, fx.owner.id, uid(), undefined);
        await app.get(DevicePositionsRepository).insertMany(demoId, PositionSource.DEMO, walk.positions);
        process.env.WALK_PRIVACY = '1';
        try {
            const body = (await get(fx.owner, range, demoId).expect(200)).body as WalkAnalysisDto;
            expect(body.privacy.applied).toBe(false);
            expect(body.stops).toHaveLength(4);
        } finally {
            delete process.env.WALK_PRIVACY;
        }
    });
});
