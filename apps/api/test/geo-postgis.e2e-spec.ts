import { INestApplication } from '@nestjs/common';
import { DataSource } from 'typeorm';
import * as request from 'supertest';
import { PointBufferService } from '../src/modules/tracking/point-buffer.service';
import { GeoService } from '../src/modules/geo/geo.service';
import {
    cleanupTrackingFixture, createE2eApp, createInProgressBooking, createTrackingFixture,
    haversineMeters, projectPoint, TrackingFixture,
} from './utils/tracking-fixture';

// eslint-disable-next-line @typescript-eslint/no-var-requires
const parkWalk: { lat: number; lng: number }[] = require('../src/modules/tracking/emulator/scenarios/park-walk.json');

jest.setTimeout(60_000);

// WGS84 meridian arc length between two latitudes: integral of the meridional radius
// of curvature M(φ) = a(1−e²) / (1 − e² sin²φ)^{3/2}. Independent of PostGIS.
function meridianArcMeters(lat1: number, lat2: number): number {
    const a = 6_378_137;
    const f = 1 / 298.257223563;
    const e2 = f * (2 - f);
    const steps = 10_000;
    const phi1 = (lat1 * Math.PI) / 180;
    const phi2 = (lat2 * Math.PI) / 180;
    const h = (phi2 - phi1) / steps;
    let sum = 0;
    for (let i = 0; i < steps; i++) {
        const phi = phi1 + (i + 0.5) * h;
        sum += (a * (1 - e2)) / Math.pow(1 - e2 * Math.sin(phi) ** 2, 1.5);
    }
    return sum * h;
}

const TOLERANCE = 0.005; // ±0.5%

describe('Geo with real PostGIS (e2e)', () => {
    let app: INestApplication;
    let dataSource: DataSource;
    let buffer: PointBufferService;
    let geo: GeoService;
    let fx: TrackingFixture;
    let sessionId: string;

    beforeAll(async () => {
        app = await createE2eApp();
        dataSource = app.get(DataSource);
        buffer = app.get(PointBufferService);
        geo = app.get(GeoService);
        fx = await createTrackingFixture(app, 'geo-postgis');
        ({ sessionId } = await createInProgressBooking(app, dataSource, fx));
    });

    afterAll(async () => {
        await cleanupTrackingFixture(dataSource, fx);
        await app.close();
    });

    const auth = (token: string) => ({ Authorization: `Bearer ${token}` });

    // Start a walk, push the route through the Redis buffer, complete it via REST.
    async function recordWalk(route: { lat: number; lng: number }[]): Promise<{ segmentId: string; distance: number }> {
        const start = await request(app.getHttpServer())
            .post(`/tracking/sessions/${sessionId}/walk-segments`)
            .set(auth(fx.caretaker.token))
            .expect(201);
        const segmentId = start.body.id as string;
        const t0 = Date.now();
        for (const [i, p] of route.entries()) {
            await buffer.push({
                sessionId, walkSegmentId: segmentId, lat: p.lat, lng: p.lng,
                altitude: null, speed: null, timestamp: new Date(t0 + i * 1000).toISOString(),
            });
        }
        const done = await request(app.getHttpServer())
            .patch(`/tracking/walk-segments/${segmentId}/complete`)
            .set(auth(fx.caretaker.token))
            .expect(200);
        return { segmentId, distance: done.body.distanceMeters as number };
    }

    describe('lon/lat order', () => {
        it('stores lat=50.45, lng=30.52 as ST_X=30.52 (lng), ST_Y=50.45 (lat)', async () => {
            await buffer.push({
                sessionId, walkSegmentId: null, lat: 50.45, lng: 30.52,
                altitude: null, speed: null, timestamp: new Date().toISOString(),
            });
            await buffer.flushSession(sessionId);

            const rows = await dataSource.query<{ x: number; y: number; latitude: number; longitude: number }[]>(
                `SELECT ST_X(geom) AS x, ST_Y(geom) AS y, latitude, longitude, ST_SRID(geom) AS srid
                 FROM track_points WHERE session_id = $1 AND latitude = 50.45`,
                [sessionId],
            );
            expect(rows).toHaveLength(1);
            expect(Number(rows[0].x)).toBeCloseTo(30.52, 10);
            expect(Number(rows[0].y)).toBeCloseTo(50.45, 10);
            expect(Number(rows[0].longitude)).toBeCloseTo(30.52, 10);
        });
    });

    describe('distance on reference routes (±0.5%)', () => {
        it('1° of meridian (50°→51° N) matches the WGS84 meridian arc', async () => {
            const expected = meridianArcMeters(50, 51); // ≈ 111 2xx m
            const { segmentId, distance } = await recordWalk([
                { lat: 50, lng: 30.52 },
                { lat: 51, lng: 30.52 },
            ]);
            expect(Math.abs(distance - expected) / expected).toBeLessThan(TOLERANCE);

            const stats = await request(app.getHttpServer())
                .get(`/geo/stats/walk/${segmentId}`)
                .set(auth(fx.owner.token))
                .expect(200);
            expect(stats.body.pointCount).toBe(2);
            expect(stats.body.distanceMeters).toBeCloseTo(distance, 3);
        });

        it('park-walk scenario matches the haversine length of the same points', async () => {
            let expected = 0;
            for (let i = 1; i < parkWalk.length; i++) {
                expected += haversineMeters(parkWalk[i - 1].lat, parkWalk[i - 1].lng, parkWalk[i].lat, parkWalk[i].lng);
            }
            const { segmentId, distance } = await recordWalk(parkWalk);
            expect(expected).toBeGreaterThan(100);
            expect(Math.abs(distance - expected) / expected).toBeLessThan(TOLERANCE);

            const route = await request(app.getHttpServer())
                .get(`/geo/route/${segmentId}`)
                .set(auth(fx.owner.token))
                .expect(200);
            expect(route.body.type).toBe('LineString');
            expect(route.body.coordinates).toHaveLength(parkWalk.length);
            // GeoJSON is [lng, lat]
            expect(route.body.coordinates[0][0]).toBeCloseTo(parkWalk[0].lng, 6);
            expect(route.body.coordinates[0][1]).toBeCloseTo(parkWalk[0].lat, 6);
        });

        it('session stats sum the completed walks', async () => {
            const res = await request(app.getHttpServer())
                .get(`/geo/stats/session/${sessionId}`)
                .set(auth(fx.caretaker.token))
                .expect(200);
            expect(res.body.walkCount).toBe(2);
            expect(res.body.totalDistanceMeters).toBeGreaterThan(meridianArcMeters(50, 51));
        });
    });

    describe('geofence boundary (r ± 1 m)', () => {
        const center = { lat: 49.8397, lng: 24.0297 }; // Lviv
        const radius = 100;
        let geofenceId: string;

        beforeAll(async () => {
            const res = await request(app.getHttpServer())
                .post('/geo/geofences')
                .set(auth(fx.owner.token))
                .send({ sessionId, centerLat: center.lat, centerLng: center.lng, radiusMeters: radius })
                .expect(201);
            geofenceId = res.body.id;
        });

        it.each([0, 90, 180, 270, 45])('azimuth %i°: inside at r−1 m, outside at r+1 m', async (azimuth) => {
            const inner = await projectPoint(dataSource, center.lat, center.lng, radius - 1, azimuth);
            const outer = await projectPoint(dataSource, center.lat, center.lng, radius + 1, azimuth);
            expect(await geo.checkGeofence(inner.lat, inner.lng, sessionId)).toBe(true);
            expect(await geo.checkGeofence(outer.lat, outer.lng, sessionId)).toBe(false);
        });

        it('a session without a geofence treats every point as inside', async () => {
            const other = await createInProgressBooking(app, dataSource, fx);
            expect(await geo.checkGeofence(0, 0, other.sessionId)).toBe(true);
        });

        it('max deviation of the park walk from the centre is a positive distance', async () => {
            const { segmentId } = await recordWalk([
                center,
                await projectPoint(dataSource, center.lat, center.lng, 250, 30),
                center,
            ]);
            const res = await request(app.getHttpServer())
                .get(`/geo/stats/deviation/${segmentId}`)
                .query({ geofenceId })
                .set(auth(fx.owner.token))
                .expect(200);
            expect(res.body.maxDeviationMeters).toBeCloseTo(250, 0);
        });

        it('deviation against a geofence of another session → 404', async () => {
            const other = await createInProgressBooking(app, dataSource, fx);
            const foreign = await request(app.getHttpServer())
                .post('/geo/geofences')
                .set(auth(fx.owner.token))
                .send({ sessionId: other.sessionId, centerLat: 0, centerLng: 0, radiusMeters: 50 })
                .expect(201);
            const seg = await dataSource.query<{ id: string }[]>(
                'SELECT id FROM walk_segments WHERE session_id = $1 LIMIT 1', [sessionId],
            );
            await request(app.getHttpServer())
                .get(`/geo/stats/deviation/${seg[0].id}`)
                .query({ geofenceId: foreign.body.id })
                .set(auth(fx.owner.token))
                .expect(404);
        });

        describe('403 for users outside the booking', () => {
            let segmentId: string;
            beforeAll(async () => {
                const rows = await dataSource.query<{ id: string }[]>(
                    'SELECT id FROM walk_segments WHERE session_id = $1 LIMIT 1', [sessionId],
                );
                segmentId = rows[0].id;
            });

            it.each([
                ['GET geofence', () => `/geo/geofences/session/${sessionId}`],
                ['GET walk stats', () => `/geo/stats/walk/${segmentId}`],
                ['GET session stats', () => `/geo/stats/session/${sessionId}`],
                ['GET route', () => `/geo/route/${segmentId}`],
                ['GET deviation', () => `/geo/stats/deviation/${segmentId}?geofenceId=${geofenceId}`],
            ])('%s → 403 for a stranger', async (_name, url) => {
                await request(app.getHttpServer()).get(url()).set(auth(fx.stranger.token)).expect(403);
            });

            it('DELETE geofence → 403 for a stranger and for the caretaker', async () => {
                await request(app.getHttpServer())
                    .delete(`/geo/geofences/${geofenceId}`).set(auth(fx.stranger.token)).expect(403);
                await request(app.getHttpServer())
                    .delete(`/geo/geofences/${geofenceId}`).set(auth(fx.caretaker.token)).expect(403);
            });

            it('invalid UUID → 400 (not 500)', async () => {
                await request(app.getHttpServer())
                    .get('/geo/stats/walk/not-a-uuid').set(auth(fx.owner.token)).expect(400);
            });

            it('unknown segment → 404', async () => {
                await request(app.getHttpServer())
                    .get('/geo/stats/walk/00000000-0000-4000-8000-000000000000')
                    .set(auth(fx.owner.token)).expect(404);
            });

            it('DELETE geofence → 200 for the owner', async () => {
                await request(app.getHttpServer())
                    .delete(`/geo/geofences/${geofenceId}`).set(auth(fx.owner.token)).expect(200);
            });
        });
    });
});
