import { INestApplication } from '@nestjs/common';
import { DataSource } from 'typeorm';
import * as request from 'supertest';
import { BookingStatus, ServiceType } from '@pet-care/shared';
import {
    SYNTHETIC_LOCATION,
    TrackingFixture,
    cleanupTrackingFixture,
    createE2eApp,
    createTrackingFixture,
} from './utils/tracking-fixture';

/**
 * OI-166: GET /users/:id and every place that embeds a user must not hand out e-mail, phone or
 * the street address to strangers. Rules:
 * - anyone (also anonymous): name, avatar, city, caretaker profile without the flat address;
 * - the person themself: the full account;
 * - owner and caretaker of an accepted booking (CONFIRMED … COMPLETED): phone and full address;
 * - booking partners keep seeing each other's e-mail (PARTNERS_SEE_EMAIL), strangers never.
 */
describe('Profile privacy (e2e)', () => {
    let app: INestApplication;
    let dataSource: DataSource;
    let fx: TrackingFixture;
    let bookingId: string;

    // Synthetic values only.
    const caretakerPhone = '+380000000001';
    const ownerPhone = '+380000000002';
    const caretakerAddress = {
        country: 'UA',
        city: 'Тестове',
        street: 'вул. Вигадана, 1',
        apartment: '11',
        floor: '2',
        entrance: '3',
    };

    const PRIVATE_USER_FIELDS = ['email', 'phone', 'street', 'apartment', 'floor', 'entrance'];
    const FLAT_FIELDS = ['street', 'apartment', 'floor', 'entrance'];

    function expectNoPrivateFields(user: Record<string, unknown>, allowEmail = false): void {
        for (const field of PRIVATE_USER_FIELDS) {
            if (field === 'email' && allowEmail) continue;
            expect(user).not.toHaveProperty(field);
        }
        expect(user).not.toHaveProperty('passwordHash');
        expect(user).not.toHaveProperty('refreshTokenHash');
        expect(user).not.toHaveProperty('platformRole');
        const profile = user.caretakerProfile as Record<string, unknown> | null | undefined;
        if (profile) {
            for (const field of FLAT_FIELDS) expect(profile).not.toHaveProperty(field);
        }
    }

    beforeAll(async () => {
        app = await createE2eApp();
        dataSource = app.get(DataSource);
        fx = await createTrackingFixture(app, 'privacy');
        const server = app.getHttpServer();

        await request(server)
            .patch('/users/me')
            .set('Authorization', `Bearer ${fx.caretaker.token}`)
            .send({ firstName: 'Тест', lastName: 'Ситтер', phone: caretakerPhone, ...caretakerAddress })
            .expect(200);
        await request(server)
            .patch('/users/me/caretaker-profile')
            .set('Authorization', `Bearer ${fx.caretaker.token}`)
            .send(caretakerAddress)
            .expect(200);
        await request(server)
            .patch('/users/me')
            .set('Authorization', `Bearer ${fx.owner.token}`)
            .send({ firstName: 'Тест', phone: ownerPhone, city: 'Тестове', street: 'вул. Інша, 2' })
            .expect(200);

        const booking = await request(server)
            .post('/bookings')
            .set('Authorization', `Bearer ${fx.owner.token}`)
            .send({
                caretakerId: fx.caretaker.id,
                petId: fx.petId,
                serviceType: ServiceType.WALKING,
                tierId: fx.walkingTierId,
                scheduledStart: new Date(Date.UTC(2031, 2, 3, 10)).toISOString(),
                scheduledEnd: new Date(Date.UTC(2031, 2, 3, 11)).toISOString(),
                ...SYNTHETIC_LOCATION,
            })
            .expect(201);
        bookingId = booking.body.id;
    });

    afterAll(async () => {
        await cleanupTrackingFixture(dataSource, fx);
        await app.close();
    });

    describe('GET /users/:id', () => {
        it('anonymous: no e-mail, phone, street, apartment, floor or entrance', async () => {
            const res = await request(app.getHttpServer()).get(`/users/${fx.caretaker.id}`).expect(200);

            expectNoPrivateFields(res.body);
            expect(res.body).toMatchObject({ id: fx.caretaker.id, firstName: 'Тест', city: 'Тестове' });
            expect(res.body.caretakerProfile).toMatchObject({ city: 'Тестове', bio: 'Test' });
            // Coordinates stay, but obfuscated (address is not public by default).
            expect(res.body.caretakerProfile.serviceLatitude).not.toBe(50.45);
            expect(JSON.stringify(res.body)).not.toContain(fx.caretaker.email);
            expect(JSON.stringify(res.body)).not.toContain(caretakerPhone);
        });

        it('a logged-in stranger gets the same public view', async () => {
            const res = await request(app.getHttpServer())
                .get(`/users/${fx.caretaker.id}`)
                .set('Authorization', `Bearer ${fx.stranger.token}`)
                .expect(200);
            expectNoPrivateFields(res.body);
        });

        it('the person themself gets the full account', async () => {
            const res = await request(app.getHttpServer())
                .get(`/users/${fx.caretaker.id}`)
                .set('Authorization', `Bearer ${fx.caretaker.token}`)
                .expect(200);

            expect(res.body).toMatchObject({
                email: fx.caretaker.email,
                phone: caretakerPhone,
                ...caretakerAddress,
            });
            expect(res.body.caretakerProfile).toMatchObject(caretakerAddress);
            expect(res.body.caretakerProfile.serviceLatitude).toBe(50.45);
            expect(res.body).not.toHaveProperty('passwordHash');
        });

        it('booking owner before the caretaker accepts (PENDING): public view only', async () => {
            const res = await request(app.getHttpServer())
                .get(`/users/${fx.caretaker.id}`)
                .set('Authorization', `Bearer ${fx.owner.token}`)
                .expect(200);
            expectNoPrivateFields(res.body);
        });

        it('a public business address shows the street, never the flat details', async () => {
            await request(app.getHttpServer())
                .patch('/users/me/caretaker-profile')
                .set('Authorization', `Bearer ${fx.caretaker.token}`)
                .send({ addressIsPublic: true })
                .expect(200);
            try {
                const res = await request(app.getHttpServer()).get(`/users/${fx.caretaker.id}`).expect(200);
                expect(res.body.caretakerProfile.street).toBe(caretakerAddress.street);
                expect(res.body.caretakerProfile).not.toHaveProperty('apartment');
                expect(res.body.caretakerProfile).not.toHaveProperty('floor');
                expect(res.body.caretakerProfile).not.toHaveProperty('entrance');
                expect(res.body).not.toHaveProperty('street');
                expect(res.body).not.toHaveProperty('email');
            } finally {
                await request(app.getHttpServer())
                    .patch('/users/me/caretaker-profile')
                    .set('Authorization', `Bearer ${fx.caretaker.token}`)
                    .send({ addressIsPublic: false })
                    .expect(200);
            }
        });
    });

    describe('GET /services (public search) and GET /services/:id', () => {
        it('embeds the caretaker without contacts or flat address', async () => {
            const res = await request(app.getHttpServer()).get('/services').expect(200);
            const mine = (res.body as { caretakerId: string; caretaker: Record<string, unknown> }[]).filter(
                (o) => o.caretakerId === fx.caretakerProfileId,
            );
            expect(mine.length).toBeGreaterThan(0);
            for (const offering of mine) {
                for (const field of FLAT_FIELDS) expect(offering.caretaker).not.toHaveProperty(field);
                expectNoPrivateFields(offering.caretaker.user as Record<string, unknown>);
                expect(offering.caretaker.serviceLatitude).not.toBe(50.45);
            }
            expect(JSON.stringify(mine)).not.toContain(fx.caretaker.email);

            const one = await request(app.getHttpServer())
                .get(`/services/${(mine[0] as unknown as { id: string }).id}`)
                .expect(200);
            for (const field of FLAT_FIELDS) expect(one.body.caretaker).not.toHaveProperty(field);
            expect(one.body.caretaker.serviceLatitude).not.toBe(50.45);
        });
    });

    describe('GET /bookings/:id — the other side', () => {
        it('PENDING: neither side sees the other one’s phone or address (e-mail stays)', async () => {
            const asOwner = await request(app.getHttpServer())
                .get(`/bookings/${bookingId}`)
                .set('Authorization', `Bearer ${fx.owner.token}`)
                .expect(200);
            expectNoPrivateFields(asOwner.body.caretaker, true);
            expect(asOwner.body.caretaker.email).toBe(fx.caretaker.email);
            // The viewer's own account stays complete.
            expect(asOwner.body.owner.email).toBe(fx.owner.email);

            const asCaretaker = await request(app.getHttpServer())
                .get(`/bookings/${bookingId}`)
                .set('Authorization', `Bearer ${fx.caretaker.token}`)
                .expect(200);
            expectNoPrivateFields(asCaretaker.body.owner, true);
        });

        it('after the caretaker accepts: phone and full address', async () => {
            await request(app.getHttpServer())
                .patch(`/bookings/${bookingId}/status`)
                .set('Authorization', `Bearer ${fx.caretaker.token}`)
                .send({ status: BookingStatus.CONFIRMED })
                .expect(200);

            const asOwner = await request(app.getHttpServer())
                .get(`/bookings/${bookingId}`)
                .set('Authorization', `Bearer ${fx.owner.token}`)
                .expect(200);
            expect(asOwner.body.caretaker).toMatchObject({ phone: caretakerPhone, street: caretakerAddress.street });
            expect(asOwner.body.caretaker.caretakerProfile).toMatchObject(caretakerAddress);
            expect(asOwner.body.caretaker.caretakerProfile.serviceLatitude).toBe(50.45);
            expect(asOwner.body.caretaker.email).toBe(fx.caretaker.email);

            const asCaretaker = await request(app.getHttpServer())
                .get(`/bookings/${bookingId}`)
                .set('Authorization', `Bearer ${fx.caretaker.token}`)
                .expect(200);
            expect(asCaretaker.body.owner.phone).toBe(ownerPhone);
            expect(asCaretaker.body.owner.email).toBe(fx.owner.email);
        });

        it('after acceptance GET /users/:id gives the booking partner phone, address and e-mail', async () => {
            const res = await request(app.getHttpServer())
                .get(`/users/${fx.caretaker.id}`)
                .set('Authorization', `Bearer ${fx.owner.token}`)
                .expect(200);
            expect(res.body).toMatchObject({
                phone: caretakerPhone,
                apartment: caretakerAddress.apartment,
                email: fx.caretaker.email,
            });
            // A stranger still sees nothing private.
            const stranger = await request(app.getHttpServer())
                .get(`/users/${fx.caretaker.id}`)
                .set('Authorization', `Bearer ${fx.stranger.token}`)
                .expect(200);
            expectNoPrivateFields(stranger.body);
        });

        it('a cancelled booking closes the contacts again', async () => {
            await request(app.getHttpServer())
                .patch(`/bookings/${bookingId}/status`)
                .set('Authorization', `Bearer ${fx.owner.token}`)
                .send({ status: BookingStatus.CANCELLED, cancellationReason: 'тест' })
                .expect(200);
            const res = await request(app.getHttpServer())
                .get(`/users/${fx.caretaker.id}`)
                .set('Authorization', `Bearer ${fx.owner.token}`)
                .expect(200);
            expectNoPrivateFields(res.body);
        });
    });
});
