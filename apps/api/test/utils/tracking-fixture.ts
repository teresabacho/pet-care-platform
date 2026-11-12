import { ClassSerializerInterceptor, INestApplication, ValidationPipe } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import { DataSource } from 'typeorm';
import * as request from 'supertest';
import { AppModule } from '../../src/app.module';
import { BookingStatus, DeviceProtocol, DeviceType, DogSize, PetAgeGroup, PlatformRole, PriceUnit, ServiceType } from '@pet-care/shared';
import { StaffAccountsService } from '../../src/modules/admin/staff-accounts.service';
import { DevicesService } from '../../src/modules/devices/devices.service';

export interface TestUser {
    id: string;
    token: string;
    email: string;
}

export interface TrackingFixture {
    owner: TestUser;
    caretaker: TestUser;
    stranger: TestUser;
    petId: string;
    walkingTierId: string;
    petSittingTierId: string;
    caretakerProfileId: string;
}

async function registerUser(app: INestApplication, email: string): Promise<TestUser> {
    const res = await request(app.getHttpServer())
        .post('/auth/register')
        .send({ email, password: 'password123' })
        .expect(201);
    const token = res.body.access_token as string;
    const me = await request(app.getHttpServer())
        .get('/auth/me')
        .set('Authorization', `Bearer ${token}`)
        .expect(200);
    return { id: me.body.id as string, token, email };
}

/**
 * Owner, caretaker (with profile + WALKING and PET_SITTING offerings), an unrelated
 * stranger, and a pet — everything a booking with tracking needs.
 */
export async function createTrackingFixture(app: INestApplication, prefix: string): Promise<TrackingFixture> {
    const stamp = `${Date.now()}-${Math.floor(Math.random() * 1e6)}`;
    const owner = await registerUser(app, `test-${prefix}-owner-${stamp}@test.com`);
    const caretaker = await registerUser(app, `test-${prefix}-caretaker-${stamp}@test.com`);
    const stranger = await registerUser(app, `test-${prefix}-stranger-${stamp}@test.com`);
    const server = app.getHttpServer();

    const profileRes = await request(server)
        .post('/users/me/caretaker-profile')
        .set('Authorization', `Bearer ${caretaker.token}`)
        .send({ bio: 'Test', serviceLatitude: 50.45, serviceLongitude: 30.52, radiusKm: 5 })
        .expect(201);

    const walking = await request(server)
        .post('/services')
        .set('Authorization', `Bearer ${caretaker.token}`)
        .send({
            serviceType: ServiceType.WALKING,
            tiers: [{ durationMinutes: 60, basePrice: 200, priceUnit: PriceUnit.PER_SESSION }],
            sizeSurcharges: [],
            addons: [],
            walkingPolicy: {
                acceptedDogSizes: [DogSize.MEDIUM],
                acceptedAgeGroups: [PetAgeGroup.ADULT],
                acceptsSpecialNeedsPets: false,
                maxDogsAtOnce: 1,
            },
        })
        .expect(201);

    const petSitting = await request(server)
        .post('/services')
        .set('Authorization', `Bearer ${caretaker.token}`)
        .send({
            serviceType: ServiceType.PET_SITTING,
            tiers: [{ basePrice: 600, priceUnit: PriceUnit.PER_DAY }],
            petSittingPolicy: {
                acceptedDogSizes: [DogSize.MEDIUM],
                acceptedCatSizes: [],
                acceptedAgeGroups: [PetAgeGroup.ADULT],
                acceptsSpecialNeedsPets: false,
            },
        })
        .expect(201);

    const pet = await request(server)
        .post('/pets')
        .set('Authorization', `Bearer ${owner.token}`)
        .send({ name: 'Тестовий Рекс', species: 'dog', size: DogSize.MEDIUM })
        .expect(201);

    return {
        owner,
        caretaker,
        stranger,
        petId: pet.body.id as string,
        walkingTierId: walking.body.tiers[0].id as string,
        petSittingTierId: petSitting.body.tiers[0].id as string,
        caretakerProfileId: profileRes.body.id as string,
    };
}

/**
 * Legacy rows: a member account that still carries a platform role (the old `devices promote`).
 * Since [L] such a role is ignored everywhere; tests use it to prove that.
 */
export async function setPlatformRole(
    dataSource: DataSource,
    userId: string,
    role: 'ADMIN' | 'SUPPORT' | null,
): Promise<void> {
    await dataSource.query('UPDATE users SET platform_role = $2 WHERE id = $1', [userId, role]);
}

export const STAFF_TEST_PASSWORD = 'staff-password-123';

/**
 * A real staff account ([L]): invite through the same service the admin CLI uses, then accept
 * the link over HTTP like the invite page does. Returns a staff token.
 */
export async function createStaffUser(app: INestApplication, role: PlatformRole, prefix: string): Promise<TestUser> {
    const email = `test-${prefix}-staff-${Date.now()}-${Math.floor(Math.random() * 1e6)}@test.com`;
    const invite = await app.get(StaffAccountsService).invite(email, role, 'http://localhost:5173');
    const token = invite.link.split('/').pop() as string;
    const res = await request(app.getHttpServer())
        .post(`/admin/invites/${token}/accept`)
        .send({ password: STAFF_TEST_PASSWORD })
        .expect(201);
    const me = await request(app.getHttpServer())
        .get('/admin/auth/me')
        .set('Authorization', `Bearer ${res.body.access_token}`)
        .expect(200);
    return { id: me.body.id as string, token: res.body.access_token as string, email };
}

/** Owner's tracker registered directly (the CLI `devices add` path); members claim trackers by code. */
export async function registerTracker(
    app: INestApplication,
    ownerId: string,
    externalId: string,
    petId: string | undefined,
    name = `tracker-${externalId}`,
): Promise<string> {
    const device = await app
        .get(DevicesService)
        .create(ownerId, { type: DeviceType.TRACKER, protocol: DeviceProtocol.TLT2H, name, externalId, petId }, { allowTracker: true });
    return device.id;
}

let dayOffset = 0;

/** Every new booking needs a place (synthetic point in Lviv); the reachability check uses it. */
export const SYNTHETIC_LOCATION = { address: 'площа Ринок, 1, Львів', latitude: 49.8419, longitude: 24.0315 };

/**
 * Creates a booking and walks it through the real flow up to IN_PROGRESS
 * (CONFIRMED → HANDOVER_PENDING → confirm-handover by both), which creates the TrackingSession.
 */
export async function createInProgressBooking(
    app: INestApplication,
    dataSource: DataSource,
    fx: TrackingFixture,
    serviceType: ServiceType = ServiceType.PET_SITTING,
): Promise<{ bookingId: string; sessionId: string }> {
    const server = app.getHttpServer();
    // Each booking on its own future days, so availability never conflicts.
    dayOffset += 3;
    const start = new Date(Date.UTC(2030, 0, 1 + dayOffset, 10));
    const end = new Date(start.getTime() + (serviceType === ServiceType.WALKING ? 3600_000 : 2 * 86400_000));

    const res = await request(server)
        .post('/bookings')
        .set('Authorization', `Bearer ${fx.owner.token}`)
        .send({
            caretakerId: fx.caretaker.id,
            petId: fx.petId,
            serviceType,
            tierId: serviceType === ServiceType.WALKING ? fx.walkingTierId : fx.petSittingTierId,
            scheduledStart: start.toISOString(),
            scheduledEnd: end.toISOString(),
            ...SYNTHETIC_LOCATION,
        });
    if (res.status !== 201) {
        throw new Error(`POST /bookings failed: ${res.status} ${JSON.stringify(res.body)}`);
    }
    const bookingId = res.body.id as string;

    for (const status of [BookingStatus.CONFIRMED, BookingStatus.HANDOVER_PENDING]) {
        await request(server)
            .patch(`/bookings/${bookingId}/status`)
            .set('Authorization', `Bearer ${fx.caretaker.token}`)
            .send({ status })
            .expect(200);
    }
    await request(server)
        .post(`/bookings/${bookingId}/confirm-handover`)
        .set('Authorization', `Bearer ${fx.owner.token}`)
        .expect(201);
    await request(server)
        .post(`/bookings/${bookingId}/confirm-handover`)
        .set('Authorization', `Bearer ${fx.caretaker.token}`)
        .expect(201);

    const rows = await dataSource.query<{ id: string }[]>(
        'SELECT id FROM tracking_sessions WHERE booking_id = $1',
        [bookingId],
    );
    if (!rows[0]) throw new Error(`No tracking session for booking ${bookingId}`);
    return { bookingId, sessionId: rows[0].id };
}

/** Deletes everything the fixture created (bookings cascade to sessions, segments, points). */
export async function cleanupTrackingFixture(dataSource: DataSource, fx: TrackingFixture | undefined): Promise<void> {
    if (!fx) return;
    const userIds = [fx.owner.id, fx.caretaker.id, fx.stranger.id];
    await dataSource.query('DELETE FROM bookings WHERE owner_id = ANY($1)', [userIds]);
    await dataSource.query('DELETE FROM pets WHERE owner_id = ANY($1)', [userIds]);
    await dataSource.query('DELETE FROM service_offerings WHERE caretaker_id = $1', [fx.caretakerProfileId]);
    await dataSource.query('DELETE FROM caretaker_profiles WHERE id = $1', [fx.caretakerProfileId]);
    await dataSource.query('DELETE FROM sessions WHERE user_id = ANY($1)', [userIds]);
    await dataSource.query('DELETE FROM users WHERE id = ANY($1)', [userIds]);
}

/** App configured like main.ts, listening on a random port (needed for WebSocket tests). */
export async function createE2eApp(): Promise<INestApplication> {
    const moduleFixture = await Test.createTestingModule({ imports: [AppModule] }).compile();
    const app = moduleFixture.createNestApplication();
    app.useGlobalPipes(new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true }));
    app.useGlobalInterceptors(new ClassSerializerInterceptor(app.get(Reflector)));
    await app.listen(0);
    return app;
}

/** Geodesic point at `distanceMeters` / `azimuthDeg` from (lat, lng), computed by PostGIS on the spheroid. */
export async function projectPoint(
    dataSource: DataSource,
    lat: number,
    lng: number,
    distanceMeters: number,
    azimuthDeg: number,
): Promise<{ lat: number; lng: number }> {
    const rows = await dataSource.query<{ lat: number; lng: number }[]>(
        `SELECT ST_Y(p::geometry) AS lat, ST_X(p::geometry) AS lng
         FROM (SELECT ST_Project(ST_SetSRID(ST_MakePoint($2, $1), 4326)::geography, $3::float8, radians($4::float8)) AS p) t`,
        [lat, lng, distanceMeters, azimuthDeg],
    );
    return { lat: Number(rows[0].lat), lng: Number(rows[0].lng) };
}

/** Spherical haversine, R = 6 371 008.8 m (mean Earth radius) — independent reference for route lengths. */
export function haversineMeters(lat1: number, lng1: number, lat2: number, lng2: number): number {
    const R = 6_371_008.8;
    const toRad = (d: number) => (d * Math.PI) / 180;
    const dLat = toRad(lat2 - lat1);
    const dLng = toRad(lng2 - lng1);
    const a = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) ** 2;
    return 2 * R * Math.asin(Math.sqrt(a));
}
