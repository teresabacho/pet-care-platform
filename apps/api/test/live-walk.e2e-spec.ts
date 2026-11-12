import { INestApplication } from '@nestjs/common';
import { DataSource } from 'typeorm';
import Redis from 'ioredis';
import * as request from 'supertest';
import { io, Socket } from 'socket.io-client';
import { DeviceProtocol, DeviceType } from '@pet-care/shared';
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
    TrackingFixture,
} from './utils/tracking-fixture';

jest.setTimeout(60_000);

// Synthetic points near Lviv and made-up identifiers only — no real device is touched.
const LAT = 49.84;
const LNG = 24.03;
const uid = (): string => `TEST${Date.now()}${Math.floor(Math.random() * 1e6)}`;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

interface LivePointEvent {
    lat: number;
    lng: number;
    walkSegmentId: string | null;
    source: string;
    timestamp: string;
}

/**
 * [J] Receiver → live walk: points our receiver stores for a linked device during an active walk
 * reach TrackPoint and the owner's WebSocket; outside a walk they don't; device points win over
 * the caretaker's browser; a tracker wins over the caretaker's phone.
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
        p.longitude = LNG;
        p.valid = true;
        p.speedKnots = 2;
        const res = await receiver.ingest(adapter, { externalId, positions: [p] });
        if (res.status !== 'stored') throw new Error(`ingest: ${res.status}`);
        return res.inserted;
    }

    async function walkPoints(): Promise<Array<{ walkSegmentId: string | null }>> {
        await buffer.flushSession(sessionId);
        return dataSource.query(
            'SELECT walk_segment_id AS "walkSegmentId" FROM track_points WHERE session_id = $1 ORDER BY timestamp',
            [sessionId],
        );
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

    /** Collects live points for `ms`; used to prove that nothing arrives. */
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

    it('outside a walk: the receiver stores the point, the booking track gets nothing', async () => {
        const owner = await subscribedOwner();
        const live = collect(owner, 800);
        expect(await send(trackerExternalId)).toBe(1);
        expect(await live).toEqual([]);
        expect(await walkPoints()).toEqual([]);
    });

    let segmentId: string;

    it('during a walk: a tracker point lands in TrackPoint and reaches the owner live', async () => {
        const res = await request(app.getHttpServer())
            .post(`/tracking/sessions/${sessionId}/walk-segments`)
            .set(auth(fx.caretaker.token))
            .expect(201);
        segmentId = res.body.id;

        const owner = await subscribedOwner();
        const live = once<LivePointEvent>(owner, 'tracking:live-point');
        expect(await send(trackerExternalId)).toBe(1);
        const p = await live;
        expect(p).toMatchObject({ walkSegmentId: segmentId, source: 'TRACKER' });
        expect(p.lat).toBeCloseTo(LAT + step * 1e-4, 6);
        expect(p.lng).toBeCloseTo(LNG, 6);

        expect(await walkPoints()).toEqual([{ walkSegmentId: segmentId }]);
    });

    it('a fix taken before "Start walk" is not part of the walk', async () => {
        expect(await send(trackerExternalId, new Date(Date.now() - 10 * 60_000))).toBe(1);
        await sleep(300);
        expect(await walkPoints()).toHaveLength(1);
    });

    it('handling the same receiver rows again never duplicates a TrackPoint', async () => {
        await listener.handle({ deviceId: trackerId, inserted: 5 });
        await listener.handle({ deviceId: trackerId, inserted: 5 });
        expect(await walkPoints()).toHaveLength(1);
    });

    it('while the tracker feeds the walk, browser points and the phone are ignored', async () => {
        const caretaker = connect(fx.caretaker.token);
        await once(caretaker, 'tracking:connected');
        const ack = await new Promise<unknown>((resolve) =>
            caretaker.emit(
                'tracking:send-point',
                { sessionId, lat: LAT, lng: LNG, timestamp: new Date().toISOString() },
                resolve,
            ),
        );
        expect(ack).toEqual({ ok: true, skipped: 'TRACKER' });

        expect(await send(phoneExternalId)).toBe(1);
        await sleep(300);
        expect(await walkPoints()).toHaveLength(1);
    });

    it('without a tracker reporting, the caretaker phone feeds the walk', async () => {
        await redis.del(deviceFeedKey(sessionId)); // as if the tracker went silent for DEVICE_FEED_TTL_SECONDS
        const owner = await subscribedOwner();
        const live = once<LivePointEvent>(owner, 'tracking:live-point');
        expect(await send(phoneExternalId)).toBe(1);
        expect(await live).toMatchObject({ walkSegmentId: segmentId, source: 'PHONE' });
        expect(await walkPoints()).toHaveLength(2);
    });

    it('after "End walk" device points stop reaching the booking', async () => {
        await request(app.getHttpServer())
            .patch(`/tracking/walk-segments/${segmentId}/complete`)
            .set(auth(fx.caretaker.token))
            .expect(200);
        await redis.del(deviceFeedKey(sessionId));
        const owner = await subscribedOwner();
        const live = collect(owner, 800);
        expect(await send(trackerExternalId)).toBe(1);
        expect(await live).toEqual([]);
        expect(await walkPoints()).toHaveLength(2);
    });
});
