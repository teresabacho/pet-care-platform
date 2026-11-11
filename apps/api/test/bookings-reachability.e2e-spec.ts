import { ClassSerializerInterceptor, INestApplication, ValidationPipe } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import { DataSource } from 'typeorm';
import * as request from 'supertest';
import { BookingStatus, ServiceType } from '@pet-care/shared';
import { AppModule } from '../src/app.module';
import { Booking } from '../src/modules/bookings/entities/booking.entity';
import { TRAVEL_TIME_PROVIDER, TravelTimeProvider } from '../src/modules/bookings/reachability/travel-time.provider';
import { GeoPoint } from '../src/modules/routing/routing.types';
import { cleanupTrackingFixture, createTrackingFixture, TrackingFixture } from './utils/tracking-fixture';

/**
 * Booking reachability (level «б») through the real HTTP flow and database.
 * OSRM is replaced by a fake travel-time provider: 30 min between any two points
 * (or a thrown error when `osrmDown`), so the test never needs the OSRM container.
 * Buffer: default 10 min → a gap of 40 min is the minimum that passes.
 */
describe('Bookings reachability (e2e)', () => {
    let app: INestApplication;
    let dataSource: DataSource;
    let fx: TrackingFixture;

    const fakeTravel = {
        osrmDown: false,
        calls: [] as [GeoPoint, GeoPoint][],
        async durationSeconds(from: GeoPoint, to: GeoPoint): Promise<number> {
            this.calls.push([from, to]);
            if (this.osrmDown) throw new Error('connect ECONNREFUSED 127.0.0.1:5100');
            return 30 * 60;
        },
    } satisfies TravelTimeProvider & Record<string, unknown>;

    // Synthetic points in Lviv (Rynok Square and Sykhiv).
    const CENTER = { address: 'площа Ринок, 1, Львів', latitude: 49.8419, longitude: 24.0315 };
    const SYKHIV = { address: 'проспект Червоної Калини, 60, Львів', latitude: 49.8045, longitude: 24.0573 };
    type Place = typeof CENTER;

    const at = (hhmm: string) => `2031-03-10T${hhmm}:00.000Z`;

    function book(start: string, end: string, place: Place = CENTER) {
        return request(app.getHttpServer())
            .post('/bookings')
            .set('Authorization', `Bearer ${fx.owner.token}`)
            .send({
                caretakerId: fx.caretaker.id,
                petId: fx.petId,
                serviceType: ServiceType.WALKING,
                tierId: fx.walkingTierId,
                scheduledStart: at(start),
                scheduledEnd: at(end),
                ...place,
            });
    }

    beforeAll(async () => {
        const moduleFixture = await Test.createTestingModule({ imports: [AppModule] })
            .overrideProvider(TRAVEL_TIME_PROVIDER)
            .useValue(fakeTravel)
            .compile();
        app = moduleFixture.createNestApplication();
        app.useGlobalPipes(new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true }));
        app.useGlobalInterceptors(new ClassSerializerInterceptor(app.get(Reflector)));
        await app.init();
        dataSource = app.get(DataSource);
        fx = await createTrackingFixture(app, 'reach');
    });

    afterAll(async () => {
        await cleanupTrackingFixture(dataSource, fx);
        await app.close();
    });

    beforeEach(() => {
        fakeTravel.osrmDown = false;
        fakeTravel.calls = [];
    });

    it('first booking of the day passes and stores the location', async () => {
        const res = await book('10:00', '11:00').expect(201);
        expect(res.body.locationAddress).toBe(CENTER.address);
        expect(res.body.locationLatitude).toBeCloseTo(CENTER.latitude);
        expect(res.body.locationLongitude).toBeCloseTo(CENTER.longitude);
        expect(fakeTravel.calls).toHaveLength(0);
    });

    it('rejects a slot the sitter cannot reach from the previous booking (409, Ukrainian, minutes missing)', async () => {
        // previous ends 11:00, gap 20 min, needs 30 travel + 10 buffer
        const res = await book('11:20', '12:20', SYKHIV).expect(409);
        expect(res.body.message).toContain('Ситер не встигне дістатися');
        expect(res.body.message).toContain('Бракує 20 хв');
        // previous → candidate, lng/lat passed through unchanged
        expect(fakeTravel.calls[0]).toEqual([
            { lat: CENTER.latitude, lng: CENTER.longitude },
            { lat: SYKHIV.latitude, lng: SYKHIV.longitude },
        ]);
    });

    it('accepts a reachable slot (gap 40 min = 30 travel + 10 buffer)', async () => {
        await book('11:40', '12:40', SYKHIV).expect(201);
    });

    it('rejects a slot after which the sitter cannot reach the next booking', async () => {
        // next starts 10:00, this ends 09:40 → gap 20
        const res = await book('08:40', '09:40', SYKHIV).expect(409);
        expect(res.body.message).toContain('не встигне на наступне замовлення');
        expect(res.body.message).toContain('Бракує 20 хв');
    });

    it('rejects an overlapping slot without asking OSRM', async () => {
        const res = await book('10:30', '11:30').expect(409);
        expect(res.body.message).toContain('уже має замовлення');
        expect(fakeTravel.calls).toHaveLength(0);
    });

    it('does not block the booking when OSRM is unreachable (allowed, warning logged)', async () => {
        // 12:40 → 13:00 would be too tight, but travel time is unknown
        fakeTravel.osrmDown = true;
        await book('13:00', '13:30', CENTER).expect(201);
        expect(fakeTravel.calls.length).toBeGreaterThan(0);
    });

    it('requires address and point for a non-BOARDING booking (400)', async () => {
        const base = {
            caretakerId: fx.caretaker.id,
            petId: fx.petId,
            serviceType: ServiceType.WALKING,
            tierId: fx.walkingTierId,
            scheduledStart: at('18:00'),
            scheduledEnd: at('19:00'),
        };
        const post = (body: object) =>
            request(app.getHttpServer())
                .post('/bookings')
                .set('Authorization', `Bearer ${fx.owner.token}`)
                .send({ ...base, ...body });
        await post({}).expect(400);
        await post({ latitude: CENTER.latitude, longitude: CENTER.longitude }).expect(400);
        await post({ address: CENTER.address, latitude: CENTER.latitude }).expect(400);
        await post({ address: CENTER.address, latitude: 120, longitude: CENTER.longitude }).expect(400);
    });

    it('lets a booking through when a neighbour is a legacy row without a point (warning logged)', async () => {
        const repo = dataSource.getRepository(Booking);
        await repo.save(
            repo.create({
                ownerId: fx.owner.id,
                caretakerId: fx.caretaker.id,
                petId: fx.petId,
                serviceType: ServiceType.WALKING,
                tierId: fx.walkingTierId,
                status: BookingStatus.CONFIRMED,
                scheduledStart: new Date(at('14:00')),
                scheduledEnd: new Date(at('14:30')),
                price: 200,
            }),
        );
        await book('14:35', '15:00', SYKHIV).expect(201);
        expect(fakeTravel.calls).toHaveLength(0);
    });

    it('re-checks at confirmation against bookings accepted in the meantime', async () => {
        const created = await book('20:00', '21:00', SYKHIV).expect(201);
        // Another booking the sitter accepted meanwhile, ending 19:45 elsewhere (inserted directly,
        // as if it had been created before this rule existed).
        await dataSource.getRepository(Booking).save(
            dataSource.getRepository(Booking).create({
                ownerId: fx.owner.id,
                caretakerId: fx.caretaker.id,
                petId: fx.petId,
                serviceType: ServiceType.WALKING,
                tierId: fx.walkingTierId,
                status: BookingStatus.CONFIRMED,
                scheduledStart: new Date(at('19:00')),
                scheduledEnd: new Date(at('19:45')),
                price: 200,
                locationLatitude: CENTER.latitude,
                locationLongitude: CENTER.longitude,
            }),
        );

        const res = await request(app.getHttpServer())
            .patch(`/bookings/${created.body.id}/status`)
            .set('Authorization', `Bearer ${fx.caretaker.token}`)
            .send({ status: BookingStatus.CONFIRMED })
            .expect(409);
        expect(res.body.message).toContain('Бракує 25 хв');
    });

    it('confirms a booking whose neighbours are only other PENDING requests', async () => {
        // 11:40–12:40 (SYKHIV) is PENDING; the 10:00 one is PENDING too → nothing accepted around it
        const list = await request(app.getHttpServer())
            .get('/bookings')
            .set('Authorization', `Bearer ${fx.caretaker.token}`)
            .expect(200);
        const target = (list.body as { id: string; scheduledStart: string }[]).find(
            (b) => b.scheduledStart === at('11:40'),
        );
        expect(target).toBeDefined();
        await request(app.getHttpServer())
            .patch(`/bookings/${target!.id}/status`)
            .set('Authorization', `Bearer ${fx.caretaker.token}`)
            .send({ status: BookingStatus.CONFIRMED })
            .expect(200);
    });
});
