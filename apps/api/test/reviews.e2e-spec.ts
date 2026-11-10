import { INestApplication } from '@nestjs/common';
import { DataSource } from 'typeorm';
import * as request from 'supertest';
import { BookingStatus, ServiceType } from '@pet-care/shared';
import {
    cleanupTrackingFixture,
    createE2eApp,
    createInProgressBooking,
    createTrackingFixture,
    TrackingFixture,
} from './utils/tracking-fixture';

describe('Reviews (e2e)', () => {
    let app: INestApplication;
    let dataSource: DataSource;
    let fx: TrackingFixture;
    let bookingId: string;
    let inProgressBookingId: string;

    /** IN_PROGRESS → RETURN_PENDING → confirm-return by both sides → COMPLETED (the real flow). */
    async function completeBooking(id: string): Promise<void> {
        const server = app.getHttpServer();
        await request(server)
            .patch(`/bookings/${id}/status`)
            .set('Authorization', `Bearer ${fx.caretaker.token}`)
            .send({ status: BookingStatus.RETURN_PENDING })
            .expect(200);
        await request(server)
            .post(`/bookings/${id}/confirm-return`)
            .set('Authorization', `Bearer ${fx.caretaker.token}`)
            .expect(201);
        const res = await request(server)
            .post(`/bookings/${id}/confirm-return`)
            .set('Authorization', `Bearer ${fx.owner.token}`)
            .expect(201);
        expect(res.body.status).toBe(BookingStatus.COMPLETED);
    }

    beforeAll(async () => {
        app = await createE2eApp();
        dataSource = app.get(DataSource);
        fx = await createTrackingFixture(app, 'reviews');

        ({ bookingId } = await createInProgressBooking(app, dataSource, fx, ServiceType.WALKING));
        await completeBooking(bookingId);
        ({ bookingId: inProgressBookingId } = await createInProgressBooking(app, dataSource, fx, ServiceType.WALKING));
    });

    afterAll(async () => {
        await dataSource.query('DELETE FROM reviews WHERE author_id = ANY($1)', [[fx.owner.id, fx.stranger.id]]);
        await cleanupTrackingFixture(dataSource, fx);
        await app.close();
    });

    describe('POST /reviews', () => {
        it('should return 400 for a booking that is not completed', async () => {
            await request(app.getHttpServer())
                .post('/reviews')
                .set('Authorization', `Bearer ${fx.owner.token}`)
                .send({ bookingId: inProgressBookingId, rating: 5 })
                .expect(400);
        });

        it('should return 403 when the author is not the booking owner', async () => {
            await request(app.getHttpServer())
                .post('/reviews')
                .set('Authorization', `Bearer ${fx.stranger.token}`)
                .send({ bookingId, rating: 1 })
                .expect(403);
        });

        it('should return 404 for an unknown booking', async () => {
            await request(app.getHttpServer())
                .post('/reviews')
                .set('Authorization', `Bearer ${fx.owner.token}`)
                .send({ bookingId: '00000000-0000-0000-0000-000000000000', rating: 5 })
                .expect(404);
        });

        it('should create a review for a completed booking', async () => {
            const res = await request(app.getHttpServer())
                .post('/reviews')
                .set('Authorization', `Bearer ${fx.owner.token}`)
                .send({ bookingId, rating: 5, comment: 'Чудовий виконавець!' })
                .expect(201);

            expect(res.body.rating).toBe(5);
            expect(res.body.authorId).toBe(fx.owner.id);
            expect(res.body.targetId).toBe(fx.caretaker.id);
        });

        it('should return 409 when review already exists for booking', async () => {
            await request(app.getHttpServer())
                .post('/reviews')
                .set('Authorization', `Bearer ${fx.owner.token}`)
                .send({ bookingId, rating: 3 })
                .expect(409);
        });

        it('should return 400 for rating out of range', async () => {
            await request(app.getHttpServer())
                .post('/reviews')
                .set('Authorization', `Bearer ${fx.owner.token}`)
                .send({ bookingId, rating: 6 })
                .expect(400);
        });

        it('should return 401 without token', async () => {
            await request(app.getHttpServer()).post('/reviews').send({ bookingId, rating: 5 }).expect(401);
        });
    });

    describe('GET /reviews/user/:id', () => {
        it('should return reviews and average rating for caretaker', async () => {
            const res = await request(app.getHttpServer()).get(`/reviews/user/${fx.caretaker.id}`).expect(200);

            expect(Array.isArray(res.body.reviews)).toBe(true);
            expect(res.body.reviews).toHaveLength(1);
            expect(res.body.averageRating).toBe(5);
            expect(res.body.totalCount).toBe(1);
        });

        it('should return empty reviews for user with no reviews', async () => {
            const res = await request(app.getHttpServer()).get(`/reviews/user/${fx.owner.id}`).expect(200);

            expect(res.body.reviews).toEqual([]);
            expect(res.body.averageRating).toBe(0);
        });
    });
});
