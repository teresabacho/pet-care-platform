import { INestApplication } from '@nestjs/common';
import { DataSource } from 'typeorm';
import Redis from 'ioredis';
import * as request from 'supertest';
import { io, Socket } from 'socket.io-client';
import { BookingStatus, TrackPointSource } from '@pet-care/shared';
import { PointBufferService, bufferKey, flushingKey } from '../src/modules/tracking/point-buffer.service';
import { TrackingRepository } from '../src/modules/tracking/tracking.repository';
import { TrackingService } from '../src/modules/tracking/tracking.service';
import { REDIS_CLIENT } from '../src/common/providers/redis.provider';
import {
    cleanupTrackingFixture, createE2eApp, createInProgressBooking, createTrackingFixture, TrackingFixture,
} from './utils/tracking-fixture';

jest.setTimeout(60_000);

describe('Tracking integrity: buffer, access, WebSocket (e2e)', () => {
    let app: INestApplication;
    let dataSource: DataSource;
    let redis: Redis;
    let buffer: PointBufferService;
    let repo: TrackingRepository;
    let tracking: TrackingService;
    let fx: TrackingFixture;
    let baseUrl: string;
    const sessionIds: string[] = [];

    const auth = (token: string) => ({ Authorization: `Bearer ${token}` });

    async function newSession(): Promise<{ bookingId: string; sessionId: string }> {
        const created = await createInProgressBooking(app, dataSource, fx);
        sessionIds.push(created.sessionId);
        return created;
    }

    async function startWalk(sessionId: string): Promise<string> {
        const res = await request(app.getHttpServer())
            .post(`/tracking/sessions/${sessionId}/walk-segments`)
            .set(auth(fx.caretaker.token))
            .expect(201);
        return res.body.id as string;
    }

    function pointAt(sessionId: string, walkSegmentId: string | null, i: number, lat = 50 + i * 1e-5) {
        return {
            sessionId, walkSegmentId, lat, lng: 30.52,
            altitude: null, speed: null, timestamp: new Date(Date.UTC(2030, 0, 1) + i * 1000).toISOString(),
            source: TrackPointSource.BROWSER,
        };
    }

    async function countPoints(sessionId: string): Promise<{ total: number; distinct: number }> {
        const rows = await dataSource.query<{ total: string; distinct: string }[]>(
            `SELECT COUNT(*) AS total, COUNT(DISTINCT timestamp) AS distinct FROM track_points WHERE session_id = $1`,
            [sessionId],
        );
        return { total: Number(rows[0].total), distinct: Number(rows[0].distinct) };
    }

    beforeAll(async () => {
        app = await createE2eApp();
        dataSource = app.get(DataSource);
        redis = app.get<Redis>(REDIS_CLIENT);
        buffer = app.get(PointBufferService);
        repo = app.get(TrackingRepository);
        tracking = app.get(TrackingService);
        baseUrl = await app.getUrl();
        fx = await createTrackingFixture(app, 'tracking-integrity');
    });

    afterEach(() => {
        jest.restoreAllMocks();
    });

    afterAll(async () => {
        for (const id of sessionIds) {
            await redis.del(bufferKey(id), flushingKey(id));
        }
        await cleanupTrackingFixture(dataSource, fx);
        await app.close();
    });

    describe('Redis flush', () => {
        it('concurrent flushes (interval + completeWalkSegment) lose nothing and duplicate nothing', async () => {
            const { sessionId } = await newSession();
            const segmentId = await startWalk(sessionId);
            const N = 400;

            // Producers push while several flushers run at the same time.
            const producer = (async () => {
                for (let i = 0; i < N; i++) {
                    await buffer.push(pointAt(sessionId, segmentId, i));
                    if (i % 50 === 0) await new Promise((r) => setImmediate(r));
                }
            })();
            const flushers = Array.from({ length: 6 }, (_, k) =>
                (async () => {
                    for (let j = 0; j < 8; j++) {
                        if (k % 2 === 0) await tracking.flushPointBuffer();
                        else await buffer.flushSession(sessionId);
                        await new Promise((r) => setTimeout(r, 5));
                    }
                })(),
            );
            await Promise.all([producer, ...flushers]);

            // completeWalkSegment flushes the rest itself and runs alongside one more interval flush
            const [done] = await Promise.all([
                request(app.getHttpServer())
                    .patch(`/tracking/walk-segments/${segmentId}/complete`)
                    .set(auth(fx.caretaker.token))
                    .expect(200),
                tracking.flushPointBuffer(),
            ]);

            const counts = await countPoints(sessionId);
            expect(counts.total).toBe(N);
            expect(counts.distinct).toBe(N);
            expect(await redis.exists(bufferKey(sessionId), flushingKey(sessionId))).toBe(0);

            // Distance after complete includes every point: (N−1)·1e-5° of latitude ≈ 0.44 km
            expect(done.body.distanceMeters).toBeGreaterThan(400);
        });

        it('a failed INSERT keeps the batch in Redis; the next flush writes it once', async () => {
            const { sessionId } = await newSession();
            for (let i = 0; i < 20; i++) await buffer.push(pointAt(sessionId, null, i));

            jest.spyOn(repo, 'insertPoints').mockRejectedValueOnce(new Error('db down'));
            await tracking.flushPointBuffer(); // logs the error, does not throw
            expect((await countPoints(sessionId)).total).toBe(0);
            expect(await redis.llen(flushingKey(sessionId))).toBe(20);

            // New points arrive while the failed batch waits for a retry
            for (let i = 20; i < 25; i++) await buffer.push(pointAt(sessionId, null, i));

            await tracking.flushPointBuffer();
            expect(await countPoints(sessionId)).toEqual({ total: 25, distinct: 25 });
            expect(await redis.exists(bufferKey(sessionId), flushingKey(sessionId))).toBe(0);
        });

        it('a batch inserted but not deleted from Redis (crash after INSERT) is not duplicated on retry', async () => {
            const { sessionId } = await newSession();
            for (let i = 0; i < 10; i++) await buffer.push(pointAt(sessionId, null, i));

            // Simulate: INSERT succeeded, then the process died before DEL
            jest.spyOn(redis, 'del').mockImplementationOnce(async () => {
                throw new Error('connection lost');
            });
            await expect(buffer.flushSession(sessionId)).rejects.toThrow('connection lost');
            expect((await countPoints(sessionId)).total).toBe(10);
            expect(await redis.llen(flushingKey(sessionId))).toBe(10);

            await buffer.flushSession(sessionId);
            expect(await countPoints(sessionId)).toEqual({ total: 10, distinct: 10 });
        });

        it('finds sessions through the active-session set, not KEYS', async () => {
            const keysSpy = jest.spyOn(redis, 'keys');
            const { sessionId } = await newSession();
            await buffer.push(pointAt(sessionId, null, 0));
            await tracking.flushPointBuffer();
            expect(keysSpy).not.toHaveBeenCalled();
            expect((await countPoints(sessionId)).total).toBe(1);
        });
    });

    describe('completeSession with an unflushed buffer (confirm-return)', () => {
        it('closes the open walk with the distance of points still in Redis', async () => {
            const { bookingId, sessionId } = await newSession();
            const segmentId = await startWalk(sessionId);

            // Keep the 10 s interval flush out of the way, so the points really are unflushed
            jest.spyOn(buffer, 'flushAll').mockResolvedValue(undefined);

            // 11 points, 0.001° of latitude apart → 0.01° ≈ 1.11 km
            for (let i = 0; i <= 10; i++) await buffer.push(pointAt(sessionId, segmentId, i, 50 + i * 0.001));
            expect((await countPoints(sessionId)).total).toBe(0);

            await request(app.getHttpServer())
                .patch(`/bookings/${bookingId}/status`)
                .set(auth(fx.caretaker.token))
                .send({ status: BookingStatus.RETURN_PENDING })
                .expect(200);
            for (const token of [fx.owner.token, fx.caretaker.token]) {
                await request(app.getHttpServer())
                    .post(`/bookings/${bookingId}/confirm-return`)
                    .set(auth(token))
                    .expect(201);
            }

            const [segment] = await dataSource.query<{ status: string; distance_meters: number }[]>(
                'SELECT status, distance_meters FROM walk_segments WHERE id = $1', [segmentId],
            );
            expect(segment.status).toBe('COMPLETED');
            expect(Number(segment.distance_meters)).toBeGreaterThan(1100);
            expect(Number(segment.distance_meters)).toBeLessThan(1125);
            expect((await countPoints(sessionId)).total).toBe(11);

            const [session] = await dataSource.query<{ status: string }[]>(
                'SELECT status FROM tracking_sessions WHERE id = $1', [sessionId],
            );
            expect(session.status).toBe('COMPLETED');
        });
    });

    describe('TTL cleanup of background points', () => {
        it('deletes only old points without a walk segment', async () => {
            const { sessionId } = await newSession();
            const segmentId = await startWalk(sessionId);
            const hoursAgo = (h: number) => new Date(Date.now() - h * 3600_000);
            const base = { sessionId, lat: 50, lng: 30, altitude: null, speed: null, source: TrackPointSource.BROWSER };
            const ids = {
                oldBackground: '10000000-0000-4000-8000-000000000001',
                recentBackground: '10000000-0000-4000-8000-000000000002',
                oldWalk: '10000000-0000-4000-8000-000000000003',
            };
            await repo.insertPoints([
                { ...base, id: ids.oldBackground, walkSegmentId: null, timestamp: hoursAgo(48) },
                { ...base, id: ids.recentBackground, walkSegmentId: null, timestamp: hoursAgo(1) },
                { ...base, id: ids.oldWalk, walkSegmentId: segmentId, timestamp: hoursAgo(48) },
            ]);

            await tracking.cleanupOldBackgroundPoints();

            const rows = await dataSource.query<{ id: string }[]>(
                'SELECT id FROM track_points WHERE session_id = $1 ORDER BY id', [sessionId],
            );
            expect(rows.map((r) => r.id)).toEqual([ids.recentBackground, ids.oldWalk]);
        });
    });

    describe('REST access', () => {
        let sessionId: string;
        let bookingId: string;
        let segmentId: string;

        beforeAll(async () => {
            ({ sessionId, bookingId } = await newSession());
            segmentId = await startWalk(sessionId);
        });

        it.each([
            ['GET session by booking', () => `/tracking/sessions/booking/${bookingId}`],
            ['GET points', () => `/tracking/sessions/${sessionId}/points`],
        ])('%s → 403 for a stranger, 200 for owner and caretaker', async (_n, url) => {
            await request(app.getHttpServer()).get(url()).set(auth(fx.stranger.token)).expect(403);
            await request(app.getHttpServer()).get(url()).set(auth(fx.owner.token)).expect(200);
            await request(app.getHttpServer()).get(url()).set(auth(fx.caretaker.token)).expect(200);
        });

        it('GET session by booking does not expose the booking relation', async () => {
            const res = await request(app.getHttpServer())
                .get(`/tracking/sessions/booking/${bookingId}`)
                .set(auth(fx.owner.token))
                .expect(200);
            expect(res.body.session.id).toBe(sessionId);
            expect(res.body.session).not.toHaveProperty('booking');
            expect(res.body.segments).toHaveLength(1);
        });

        it('startWalkSegment → 403 (not 400) for a stranger and for the owner', async () => {
            const other = await newSession();
            for (const token of [fx.stranger.token, fx.owner.token]) {
                await request(app.getHttpServer())
                    .post(`/tracking/sessions/${other.sessionId}/walk-segments`)
                    .set(auth(token))
                    .expect(403);
            }
        });

        it('completeWalkSegment → 403 for a stranger and for the owner; segment stays ACTIVE', async () => {
            for (const token of [fx.stranger.token, fx.owner.token]) {
                await request(app.getHttpServer())
                    .patch(`/tracking/walk-segments/${segmentId}/complete`)
                    .set(auth(token))
                    .expect(403);
            }
            const [row] = await dataSource.query<{ status: string }[]>(
                'SELECT status FROM walk_segments WHERE id = $1', [segmentId],
            );
            expect(row.status).toBe('ACTIVE');
        });

        it('unknown session → 404, invalid UUID → 400', async () => {
            await request(app.getHttpServer())
                .get('/tracking/sessions/00000000-0000-4000-8000-000000000000/points')
                .set(auth(fx.owner.token)).expect(404);
            await request(app.getHttpServer())
                .get('/tracking/sessions/nope/points')
                .set(auth(fx.owner.token)).expect(400);
        });
    });

    describe('WebSocket /tracking', () => {
        let sessionId: string;
        let segmentId: string;
        const sockets: Socket[] = [];

        function connect(token?: string): Socket {
            const s = io(`${baseUrl.replace('[::1]', 'localhost')}/tracking`, {
                transports: ['websocket'],
                auth: token ? { token } : {},
                reconnection: false,
                forceNew: true,
            });
            sockets.push(s);
            return s;
        }

        function once<T>(s: Socket, event: string, ms = 3000): Promise<T> {
            return new Promise((resolve, reject) => {
                const t = setTimeout(() => reject(new Error(`timeout waiting for ${event}`)), ms);
                s.once(event, (data: T) => {
                    clearTimeout(t);
                    resolve(data);
                });
            });
        }

        async function connected(token: string): Promise<Socket> {
            const s = connect(token);
            await once(s, 'tracking:connected');
            return s;
        }

        // Resolves with the server's verdict for one emit: an ack (allowed) or an `exception` event.
        function emitAndWait(s: Socket, event: string, payload: object): Promise<'ok' | string> {
            return new Promise((resolve, reject) => {
                const t = setTimeout(() => reject(new Error(`no answer to ${event}`)), 3000);
                const onException = (err: { message: string }) => {
                    clearTimeout(t);
                    resolve(err.message);
                };
                s.once('exception', onException);
                s.emit(event, payload, () => {
                    clearTimeout(t);
                    s.off('exception', onException);
                    resolve('ok');
                });
            });
        }

        function point(i: number) {
            return { sessionId, lat: 49.84 + i * 1e-4, lng: 24.03, timestamp: new Date().toISOString() };
        }

        beforeAll(async () => {
            ({ sessionId } = await newSession());
            segmentId = await startWalk(sessionId);
        });

        afterAll(() => {
            sockets.forEach((s) => s.disconnect());
        });

        it('disconnects a socket without a token', async () => {
            const s = connect();
            await once(s, 'disconnect');
        });

        it('disconnects a socket with an invalid token', async () => {
            const s = connect('not.a.jwt');
            await once(s, 'disconnect');
        });

        it('a stranger cannot subscribe or send points', async () => {
            const s = await connected(fx.stranger.token);
            expect(await emitAndWait(s, 'tracking:subscribe', { sessionId })).toMatch(/Forbidden/);
            expect(await emitAndWait(s, 'tracking:send-point', point(0))).toMatch(/Forbidden/);
            expect(await redis.llen(bufferKey(sessionId))).toBe(0);
        });

        it('the owner can subscribe but cannot send points', async () => {
            const s = await connected(fx.owner.token);
            const subscribed = once<{ sessionId: string }>(s, 'tracking:subscribed');
            s.emit('tracking:subscribe', { sessionId });
            expect((await subscribed).sessionId).toBe(sessionId);
            expect(await emitAndWait(s, 'tracking:send-point', point(1))).toMatch(/Forbidden/);
        });

        it('the caretaker sends a point; the subscribed owner receives it live; it lands in the walk', async () => {
            jest.spyOn(buffer, 'flushAll').mockResolvedValue(undefined);
            const owner = await connected(fx.owner.token);
            const subscribed = once(owner, 'tracking:subscribed');
            owner.emit('tracking:subscribe', { sessionId });
            await subscribed;

            const caretaker = await connected(fx.caretaker.token);
            const live = once<{ lat: number; walkSegmentId: string }>(owner, 'tracking:live-point');
            expect(await emitAndWait(caretaker, 'tracking:send-point', point(2))).toBe('ok');
            const received = await live;
            expect(received.lat).toBeCloseTo(49.8402, 6);
            expect(received.walkSegmentId).toBe(segmentId);

            await buffer.flushSession(sessionId);
            const rows = await dataSource.query<{ walk_segment_id: string }[]>(
                'SELECT walk_segment_id FROM track_points WHERE session_id = $1', [sessionId],
            );
            expect(rows).toEqual([{ walk_segment_id: segmentId }]);
        });

        it('rejects an out-of-range latitude', async () => {
            const caretaker = await connected(fx.caretaker.token);
            expect(await emitAndWait(caretaker, 'tracking:send-point', { ...point(3), lat: 120 })).toMatch(/Invalid/);
        });
    });
});
