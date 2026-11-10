import { INestApplication } from '@nestjs/common';
import { DataSource } from 'typeorm';
import * as request from 'supertest';
import {
    cleanupTrackingFixture, createE2eApp, createInProgressBooking, createTrackingFixture, TrackingFixture,
} from './utils/tracking-fixture';

describe('Geo (e2e)', () => {
    let app: INestApplication;
    let dataSource: DataSource;
    let fx: TrackingFixture;

    let ownerToken: string;
    let sessionId: string;

    beforeAll(async () => {
        app = await createE2eApp();
        dataSource = app.get(DataSource);
        fx = await createTrackingFixture(app, 'geo');
        ownerToken = fx.owner.token;
        ({ sessionId } = await createInProgressBooking(app, dataSource, fx));
    });

    afterAll(async () => {
        await cleanupTrackingFixture(dataSource, fx);
        await app.close();
    });

    describe('POST /geo/geofences', () => {
        let geofenceId: string;

        it('should create a geofence for the session (owner)', async () => {
            const res = await request(app.getHttpServer())
                .post('/geo/geofences')
                .set('Authorization', `Bearer ${ownerToken}`)
                .send({ sessionId, centerLat: 50.4501, centerLng: 30.5234, radiusMeters: 500 })
                .expect(201);

            expect(res.body.sessionId).toBe(sessionId);
            expect(res.body.centerLat).toBe(50.4501);
            expect(res.body.radiusMeters).toBe(500);
            geofenceId = res.body.id;
        });

        it('should return 401 without token', async () => {
            await request(app.getHttpServer())
                .post('/geo/geofences')
                .send({ sessionId, centerLat: 50.4501, centerLng: 30.5234, radiusMeters: 500 })
                .expect(401);
        });

        it('should return 400 for invalid radiusMeters', async () => {
            await request(app.getHttpServer())
                .post('/geo/geofences')
                .set('Authorization', `Bearer ${ownerToken}`)
                .send({ sessionId, centerLat: 50.4501, centerLng: 30.5234, radiusMeters: 5 }) // below @Min(10)
                .expect(400);
        });

        describe('GET /geo/geofences/session/:sessionId', () => {
            it('should return the geofence for the session', async () => {
                const res = await request(app.getHttpServer())
                    .get(`/geo/geofences/session/${sessionId}`)
                    .set('Authorization', `Bearer ${ownerToken}`)
                    .expect(200);

                expect(res.body.sessionId).toBe(sessionId);
            });
        });

        describe('GET /geo/stats/session/:sessionId', () => {
            it('should return session stats (empty walk history)', async () => {
                const res = await request(app.getHttpServer())
                    .get(`/geo/stats/session/${sessionId}`)
                    .set('Authorization', `Bearer ${ownerToken}`)
                    .expect(200);

                expect(res.body.walkCount).toBe(0);
                expect(res.body.totalDistanceMeters).toBe(0);
            });
        });

        describe('DELETE /geo/geofences/:id', () => {
            it('should delete the geofence', async () => {
                await request(app.getHttpServer())
                    .delete(`/geo/geofences/${geofenceId}`)
                    .set('Authorization', `Bearer ${ownerToken}`)
                    .expect(200);
            });

            it('GET should return empty after deletion', async () => {
                const res = await request(app.getHttpServer())
                    .get(`/geo/geofences/session/${sessionId}`)
                    .set('Authorization', `Bearer ${ownerToken}`)
                    .expect(200);

                // NestJS serializes null as {} with ClassSerializerInterceptor
                expect(res.body).not.toHaveProperty('id');
            });
        });
    });
});
