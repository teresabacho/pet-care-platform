import { INestApplication } from '@nestjs/common';
import { DataSource } from 'typeorm';
import Redis from 'ioredis';
import * as request from 'supertest';
import { io, Socket } from 'socket.io-client';
import { DeviceProtocol, DeviceType, TrackPointSource } from '@pet-care/shared';
import { ReceiverService } from '../src/modules/devices/receiver/receiver.service';
import { OsmandAdapter } from '../src/modules/devices/receiver/osmand.adapter';
import { emptyPosition } from '../src/modules/devices/receiver/adapter';
import { DevicePositionsListener } from '../src/modules/tracking/devices/device-positions.listener';
import { deviceFeedKey } from '../src/modules/tracking/devices/device-feed.service';
import { PointBufferService, bufferKey, flushingKey } from '../src/modules/tracking/point-buffer.service';
import { REDIS_CLIENT } from '../src/common/providers/redis.provider';
import {
    cleanupTrackingFixture,
    createE2eApp,
    createInProgressBooking,
    createTrackingFixture,
    haversineMeters,
    TrackingFixture,
} from './utils/tracking-fixture';

jest.setTimeout(60_000);

// Synthetic points near Lviv and made-up identifiers only — no real device is touched.
const LAT = 49.84;
const LNG = 24.03;
// The phone walks a parallel line ~70 m east of the tracker, so the two lines differ.
const PHONE_DLNG = 0.001;
const uid = (): string => `TEST${Date.now()}${Math.floor(Math.random() * 1e6)}`;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

interface LivePointEvent {
    lat: number;
    lng: number;
    walkSegmentId: string | null;
    source: TrackPointSource;
    timestamp: string;
}

interface StoredPoint {
    walkSegmentId: string | null;
    source: TrackPointSource;
    lat: number;
    lng: number;
}

/**
 * [J] Receiver → live walk, both device sources: a tracker on the pet and the caretaker's phone
 * feed the same walk side by side, each stored and broadcast with its own source; the walk's
 * distance is the main source's line (tracker first) and every source keeps its own length.
 * Outside a walk nothing reaches the booking; browser points are only a fallback without devices.
 */
describe('Live walk from receiver devices (e2e)', () => {
    let app: INestApplication;
    let dataSource: DataSource;
    let redis: Redis;
    let receiver: ReceiverService;
    let buffer: PointBufferService;
    let listener: DevicePositionsListener;
    let fx: TrackingFixture;
    let baseUrl: string;
    let sessionId: string;
    let trackerId: string;
    const adapter = new OsmandAdapter();
    const trackerExternalId = uid();
    const phoneExternalId = uid();
    const sockets: Socket[] = [];
    let step = 0;

    const auth = (token: string) => ({ Authorization: `Bearer ${token}` });

    async function addDevice(type: DeviceType, externalId: string, userId: string, petId: string | null): Promise<string> {
        const rows = await dataSource.query<{ id: string }[]>(
            `INSERT INTO devices (type, protocol, name, external_id, user_id, pet_id, is_active)
             VALUES ($1, $2, $3, $4, $5, $6, true) RETURNING id`,
            [type, DeviceProtocol.OSMAND, `live-walk-${externalId}`, externalId, userId, petId],
        );
        return rows[0].id;
    }

    /** One synthetic fix through the real receiver tail (device lookup → device_positions → event). */
    async function send(externalId: string, fixTime = new Date()): Promise<number> {
        step += 1;
        const p = emptyPosition(fixTime, new Date());
        p.latitude = LAT + step * 1e-4;
        p.longitude = LNG + (externalId === phoneExternalId ? PHONE_DLNG : 0);
        p.valid = true;
        p.speedKnots = 2;
        const res = await receiver.ingest(adapter, { externalId, positions: [p] });
        if (res.status !== 'stored') throw new Error(`ingest: ${res.status}`);
        return res.inserted;
    }

    async function storedPoints(): Promise<StoredPoint[]> {
        await buffer.flushSession(sessionId);
        return dataSource.query(
            `SELECT walk_segment_id AS "walkSegmentId", source, latitude AS lat, longitude AS lng
             FROM track_points WHERE session_id = $1 ORDER BY timestamp`,
            [sessionId],
        );
    }

    const bySource = (points: StoredPoint[], source: TrackPointSource) => points.filter((p) => p.source === source);

    function lineLength(points: StoredPoint[]): number {
        let total = 0;
        for (let i = 1; i < points.length; i++) {
            total += haversineMeters(points[i - 1].lat, points[i - 1].lng, points[i].lat, points[i].lng);
        }
        return total;
    }

    function connect(token: string): Socket {
        const s = io(`${baseUrl.replace('[::1]', 'localhost')}/tracking`, {
            transports: ['websocket'],
            auth: { token },
            reconnection: false,
            forceNew: true,
        });
        sockets.push(s);
        return s;
    }

    function once<T>(s: Socket, event: string, ms = 5000): Promise<T> {
        return new Promise((resolve, reject) => {
            const t = setTimeout(() => reject(new Error(`timeout waiting for ${event}`)), ms);
            s.once(event, (data: T) => {
                clearTimeout(t);
                resolve(data);
            });
        });
    }

    /** Collects live points for `ms`. */
    function collect(s: Socket, ms: number): Promise<LivePointEvent[]> {
        const got: LivePointEvent[] = [];
        const on = (p: LivePointEvent) => got.push(p);
        s.on('tracking:live-point', on);
        return sleep(ms).then(() => {
            s.off('tracking:live-point', on);
            return got;
        });
    }

    async function subscribedOwner(): Promise<Socket> {
        const s = connect(fx.owner.token);
        await once(s, 'tracking:connected');
        const ok = once(s, 'tracking:subscribed');
        s.emit('tracking:subscribe', { sessionId });
        await ok;
        return s;
    }

    async function sendFromBrowser(): Promise<unknown> {
        const caretaker = connect(fx.caretaker.token);
        await once(caretaker, 'tracking:connected');
        return new Promise<unknown>((resolve) =>
            caretaker.emit(
                'tracking:send-point',
                { sessionId, lat: LAT, lng: LNG - PHONE_DLNG, timestamp: new Date().toISOString() },
                resolve,
            ),
        );
    }

    async function startWalk(): Promise<string> {
        const res = await request(app.getHttpServer())
            .post(`/tracking/sessions/${sessionId}/walk-segments`)
            .set(auth(fx.caretaker.token))
            .expect(201);
        return res.body.id as string;
    }

    beforeAll(async () => {
        app = await createE2eApp();
        dataSource = app.get(DataSource);
        redis = app.get<Redis>(REDIS_CLIENT);
        receiver = app.get(ReceiverService);
        buffer = app.get(PointBufferService);
        listener = app.get(DevicePositionsListener);
        baseUrl = await app.getUrl();
        fx = await createTrackingFixture(app, 'livewalk');
        ({ sessionId } = await createInProgressBooking(app, dataSource, fx));
        trackerId = await addDevice(DeviceType.TRACKER, trackerExternalId, fx.owner.id, fx.petId);
        await addDevice(DeviceType.PHONE, phoneExternalId, fx.caretaker.id, null);
    });

    afterAll(async () => {
        sockets.forEach((s) => s.disconnect());
        if (sessionId) await redis.del(bufferKey(sessionId), flushingKey(sessionId), deviceFeedKey(sessionId));
        if (dataSource) {
            await dataSource.query('DELETE FROM devices WHERE external_id = ANY($1)', [[trackerExternalId, phoneExternalId]]);
        }
        await cleanupTrackingFixture(dataSource, fx);
        await app.close();
    });

    it('outside a walk: the receiver stores the points, the booking track gets nothing', async () => {
        const owner = await subscribedOwner();
        const live = collect(owner, 800);
        expect(await send(trackerExternalId)).toBe(1);
        expect(await send(phoneExternalId)).toBe(1);
        expect(await live).toEqual([]);
        expect(await storedPoints()).toEqual([]);
    });

    let segmentId: string;

    it('during a walk: a tracker point lands in TrackPoint and reaches the owner live as TRACKER', async () => {
        segmentId = await startWalk();
        const owner = await subscribedOwner();
        const live = once<LivePointEvent>(owner, 'tracking:live-point');
        expect(await send(trackerExternalId)).toBe(1);
        const p = await live;
        expect(p).toMatchObject({ walkSegmentId: segmentId, source: TrackPointSource.TRACKER });
        expect(p.lat).toBeCloseTo(LAT + step * 1e-4, 6);
        expect(p.lng).toBeCloseTo(LNG, 6);

        expect(await storedPoints()).toEqual([
            expect.objectContaining({ walkSegmentId: segmentId, source: TrackPointSource.TRACKER }),
        ]);
    });

    it('the caretaker phone feeds the same walk as a second source, stored and broadcast separately', async () => {
        const owner = await subscribedOwner();
        const live = once<LivePointEvent>(owner, 'tracking:live-point');
        expect(await send(phoneExternalId)).toBe(1);
        expect(await live).toMatchObject({ walkSegmentId: segmentId, source: TrackPointSource.PHONE });

        const points = await storedPoints();
        expect(bySource(points, TrackPointSource.TRACKER)).toHaveLength(1);
        expect(bySource(points, TrackPointSource.PHONE)).toHaveLength(1);
        expect(points.every((p) => p.walkSegmentId === segmentId)).toBe(true);
    });

    it('REST points carry their source, so the page can draw one line per source', async () => {
        const res = await request(app.getHttpServer())
            .get(`/tracking/sessions/${sessionId}/points?segmentId=${segmentId}`)
            .set(auth(fx.owner.token))
            .expect(200);
        const sources = (res.body as Array<{ source: TrackPointSource }>).map((p) => p.source).sort();
        expect(sources).toEqual([TrackPointSource.PHONE, TrackPointSource.TRACKER]);
    });

    it('a fix taken before "Start walk" is not part of the walk', async () => {
        expect(await send(trackerExternalId, new Date(Date.now() - 10 * 60_000))).toBe(1);
        await sleep(300);
        expect(await storedPoints()).toHaveLength(2);
    });

    it('handling the same receiver rows again never duplicates a TrackPoint', async () => {
        await listener.handle({ deviceId: trackerId, inserted: 5 });
        await listener.handle({ deviceId: trackerId, inserted: 5 });
        expect(await storedPoints()).toHaveLength(2);
    });

    it('while a device feeds the walk, browser / emulator points are acknowledged but not stored', async () => {
        expect(await sendFromBrowser()).toEqual({ ok: true, skipped: expect.any(String) });
        await sleep(300);
        expect(bySource(await storedPoints(), TrackPointSource.BROWSER)).toHaveLength(0);
    });

    it('"End walk": the main source is the tracker; every source keeps its own distance', async () => {
        // Second point per device, so each source has a line with a length.
        expect(await send(trackerExternalId)).toBe(1);
        expect(await send(phoneExternalId)).toBe(1);
        await sleep(300);
        const points = await storedPoints();
        const trackerLine = bySource(points, TrackPointSource.TRACKER);
        const phoneLine = bySource(points, TrackPointSource.PHONE);
        expect(trackerLine).toHaveLength(2);
        expect(phoneLine).toHaveLength(2);

        const done = await request(app.getHttpServer())
            .patch(`/tracking/walk-segments/${segmentId}/complete`)
            .set(auth(fx.caretaker.token))
            .expect(200);
        expect(done.body.mainSource).toBe(TrackPointSource.TRACKER);
        const tracker = done.body.distanceBySource[TrackPointSource.TRACKER] as number;
        const phone = done.body.distanceBySource[TrackPointSource.PHONE] as number;
        // PostGIS (spheroid) vs. haversine (sphere): within 0.5 %.
        expect(tracker).toBeCloseTo(lineLength(trackerLine), -1);
        expect(phone).toBeCloseTo(lineLength(phoneLine), -1);
        expect(tracker).toBeGreaterThan(0);
        // The walk's distance is the tracker line, not tracker + phone and not a zigzag between them.
        expect(done.body.distanceMeters).toBeCloseTo(tracker, 6);
    });

    it('after "End walk" device points stop reaching the booking', async () => {
        await redis.del(deviceFeedKey(sessionId));
        const owner = await subscribedOwner();
        const live = collect(owner, 800);
        expect(await send(trackerExternalId)).toBe(1);
        expect(await send(phoneExternalId)).toBe(1);
        expect(await live).toEqual([]);
        expect(await storedPoints()).toHaveLength(4);
    });

    it('a walk without reporting devices takes browser / emulator points as BROWSER', async () => {
        await redis.del(deviceFeedKey(sessionId)); // as if the devices were silent for DEVICE_FEED_TTL_SECONDS
        const second = await startWalk();
        const owner = await subscribedOwner();
        const live = once<LivePointEvent>(owner, 'tracking:live-point');
        expect(await sendFromBrowser()).toEqual({ ok: true });
        expect(await live).toMatchObject({ walkSegmentId: second, source: TrackPointSource.BROWSER });
        const points = await storedPoints();
        expect(points.filter((p) => p.walkSegmentId === second)).toEqual([
            expect.objectContaining({ source: TrackPointSource.BROWSER }),
        ]);
    });
});
