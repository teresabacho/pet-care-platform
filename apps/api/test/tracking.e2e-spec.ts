import { INestApplication } from '@nestjs/common';
import { getRepositoryToken } from '@nestjs/typeorm';
import { DataSource, Repository } from 'typeorm';
import * as request from 'supertest';
import { TrackingSession } from '../src/modules/tracking/entities/tracking-session.entity';
import { WalkSegment } from '../src/modules/tracking/entities/walk-segment.entity';
import { BookingStatus, ServiceType } from '@pet-care/shared';
import {
    cleanupTrackingFixture, createE2eApp, createInProgressBooking, createTrackingFixture, TrackingFixture,
} from './utils/tracking-fixture';

describe('Tracking (e2e)', () => {
    let app: INestApplication;
    let dataSource: DataSource;
    let trackingSessionRepo: Repository<TrackingSession>;
    let walkSegmentRepo: Repository<WalkSegment>;
    let fx: TrackingFixture;

    let ownerToken: string;
    let caretakerToken: string;

    // Separate bookings for WALKING and PET_SITTING tests
    let walkingBookingId: string;
    let petsittingBookingId: string;
    let walkingSessionId: string;
    let petsittingSessionId: string;

    beforeAll(async () => {
        app = await createE2eApp();
        dataSource = app.get(DataSource);
        trackingSessionRepo = app.get(getRepositoryToken(TrackingSession));
        walkSegmentRepo = app.get(getRepositoryToken(WalkSegment));

        // Owner, caretaker with WALKING + PET_SITTING offerings, pet;
        // bookings go CONFIRMED → HANDOVER_PENDING → confirm-handover x2 → IN_PROGRESS
        fx = await createTrackingFixture(app, 'tracking');
        ownerToken = fx.owner.token;
        caretakerToken = fx.caretaker.token;

        ({ bookingId: walkingBookingId, sessionId: walkingSessionId } =
            await createInProgressBooking(app, dataSource, fx, ServiceType.WALKING));
        ({ bookingId: petsittingBookingId, sessionId: petsittingSessionId } =
            await createInProgressBooking(app, dataSource, fx, ServiceType.PET_SITTING));
    });

    afterAll(async () => {
        // TrackPoints, WalkSegments cascade from TrackingSession; TrackingSession cascades from Booking
        await cleanupTrackingFixture(dataSource, fx);
        await app.close();
    });

    describe('Auto session creation on IN_PROGRESS', () => {
        it('should auto-create TrackingSession for WALKING booking', async () => {
            const session = await trackingSessionRepo.findOne({ where: { bookingId: walkingBookingId } });
            expect(session).not.toBeNull();
            expect(session!.status).toBe('ACTIVE');
        });

        it('should NOT auto-create WalkSegment for WALKING booking (caretaker starts it manually)', async () => {
            const segments = await walkSegmentRepo.find({ where: { sessionId: walkingSessionId } });
            expect(segments.length).toBe(0);
        });

        it('should auto-create TrackingSession for PET_SITTING booking', async () => {
            const session = await trackingSessionRepo.findOne({ where: { bookingId: petsittingBookingId } });
            expect(session).not.toBeNull();
            expect(session!.status).toBe('ACTIVE');
        });

        it('should NOT auto-create WalkSegment for PET_SITTING booking', async () => {
            const segments = await walkSegmentRepo.find({ where: { sessionId: petsittingSessionId } });
            expect(segments.length).toBe(0);
        });
    });

    describe('GET /tracking/sessions/booking/:bookingId', () => {
        it('should return session with segments for WALKING booking', async () => {
            const res = await request(app.getHttpServer())
                .get(`/tracking/sessions/booking/${walkingBookingId}`)
                .set('Authorization', `Bearer ${ownerToken}`)
                .expect(200);

            expect(res.body.session.bookingId).toBe(walkingBookingId);
            expect(res.body.session.status).toBe('ACTIVE');
            expect(Array.isArray(res.body.segments)).toBe(true);
            expect(res.body.segments.length).toBe(0);
        });

        it('should return 401 without token', async () => {
            await request(app.getHttpServer())
                .get(`/tracking/sessions/booking/${walkingBookingId}`)
                .expect(401);
        });
    });

    describe('POST /tracking/sessions/:sessionId/walk-segments (PET_SITTING)', () => {
        let createdSegmentId: string;

        it('should create a walk segment for PET_SITTING session', async () => {
            const res = await request(app.getHttpServer())
                .post(`/tracking/sessions/${petsittingSessionId}/walk-segments`)
                .set('Authorization', `Bearer ${caretakerToken}`)
                .expect(201);

            expect(res.body.sessionId).toBe(petsittingSessionId);
            expect(res.body.status).toBe('ACTIVE');
            createdSegmentId = res.body.id;
        });

        it('should return 409 when active segment already exists', async () => {
            await request(app.getHttpServer())
                .post(`/tracking/sessions/${petsittingSessionId}/walk-segments`)
                .set('Authorization', `Bearer ${caretakerToken}`)
                .expect(409);
        });

        it('should return 401 without token', async () => {
            await request(app.getHttpServer())
                .post(`/tracking/sessions/${petsittingSessionId}/walk-segments`)
                .expect(401);
        });

        describe('PATCH /tracking/walk-segments/:segmentId/complete', () => {
            it('should complete the walk segment', async () => {
                const res = await request(app.getHttpServer())
                    .patch(`/tracking/walk-segments/${createdSegmentId}/complete`)
                    .set('Authorization', `Bearer ${caretakerToken}`)
                    .expect(200);

                expect(res.body.status).toBe('COMPLETED');
                expect(res.body.endedAt).toBeDefined();
            });

            it('should return 400 when segment already completed', async () => {
                await request(app.getHttpServer())
                    .patch(`/tracking/walk-segments/${createdSegmentId}/complete`)
                    .set('Authorization', `Bearer ${caretakerToken}`)
                    .expect(400);
            });
        });
    });

    describe('Auto session completion on COMPLETED booking', () => {
        it('should close TrackingSession when booking reaches COMPLETED', async () => {
            // WALKING: IN_PROGRESS → RETURN_PENDING → confirm-return x2 → COMPLETED
            await request(app.getHttpServer())
                .patch(`/bookings/${walkingBookingId}/status`)
                .set('Authorization', `Bearer ${caretakerToken}`)
                .send({ status: BookingStatus.RETURN_PENDING });
            await request(app.getHttpServer())
                .post(`/bookings/${walkingBookingId}/confirm-return`)
                .set('Authorization', `Bearer ${ownerToken}`);
            await request(app.getHttpServer())
                .post(`/bookings/${walkingBookingId}/confirm-return`)
                .set('Authorization', `Bearer ${caretakerToken}`);

            const session = await trackingSessionRepo.findOne({ where: { bookingId: walkingBookingId } });
            expect(session!.status).toBe('COMPLETED');
            expect(session!.endedAt).not.toBeNull();
        });

        it('should have no open WalkSegments after session completes', async () => {
            const segments = await walkSegmentRepo.find({ where: { sessionId: walkingSessionId } });
            // No auto-created segments for WALKING — caretaker manages them manually
            // Any segment that existed would be COMPLETED; none were created in this test
            const openSegments = segments.filter(s => s.status === 'ACTIVE');
            expect(openSegments.length).toBe(0);
        });
    });

    describe('GET /tracking/sessions/:sessionId/points', () => {
        it('should return empty array when no points exist', async () => {
            const res = await request(app.getHttpServer())
                .get(`/tracking/sessions/${petsittingSessionId}/points`)
                .set('Authorization', `Bearer ${ownerToken}`)
                .expect(200);

            expect(Array.isArray(res.body)).toBe(true);
        });

        it('should return 401 without token', async () => {
            await request(app.getHttpServer())
                .get(`/tracking/sessions/${petsittingSessionId}/points`)
                .expect(401);
        });
    });
});
