import { INestApplication } from '@nestjs/common';
import { DataSource } from 'typeorm';
import * as request from 'supertest';
import { BookingStatus, DogSize, ServiceType } from '@pet-care/shared';
import {
    cleanupTrackingFixture,
    createE2eApp,
    createInProgressBooking,
    createTrackingFixture,
    registerTracker,
    SYNTHETIC_LOCATION,
    TestUser,
    TrackingFixture,
} from './utils/tracking-fixture';

// Made-up identifiers only.
const uid = (): string => `TEST${Date.now()}${Math.floor(Math.random() * 1e6)}`;

/**
 * Tracker ↔ pet link: the device shows which pet it is on, the pet page shows its tracker only to
 * the pet owner and the caretaker of a booking that gives device access now ([K2]), and only the
 * owner may move the tracker to another of their own pets (never during a running walk).
 */
describe('Tracker ↔ pet link (e2e)', () => {
    let app: INestApplication;
    let dataSource: DataSource;
    let fx: TrackingFixture;
    let secondPetId: string;
    let strangerPetId: string;
    let trackerId: string;
    const externalId = uid();

    const server = () => app.getHttpServer();
    const auth = (u: TestUser) => ({ Authorization: `Bearer ${u.token}` });
    const trackerOf = (u: TestUser, petId: string) =>
        request(server()).get(`/devices/by-pet/${petId}`).set(auth(u)).expect(200);

    async function addPet(u: TestUser, name: string): Promise<string> {
        const res = await request(server())
            .post('/pets')
            .set(auth(u))
            .send({ name, species: 'dog', breed: 'Тестова порода', size: DogSize.MEDIUM })
            .expect(201);
        return res.body.id;
    }

    beforeAll(async () => {
        app = await createE2eApp();
        dataSource = app.get(DataSource);
        fx = await createTrackingFixture(app, 'petlink');
        secondPetId = await addPet(fx.owner, 'Тестова Белла');
        strangerPetId = await addPet(fx.stranger, 'Тестовий Чужий');
        trackerId = await registerTracker(app, fx.owner.id, externalId, fx.petId, 'petlink-tracker');
    });

    afterAll(async () => {
        await dataSource.query('DELETE FROM devices WHERE external_id = $1', [externalId]);
        await cleanupTrackingFixture(dataSource, fx);
        await app.close();
    });

    describe('device → pet', () => {
        it('the owner’s device list and device page carry the pet’s name and breed', async () => {
            const list = await request(server()).get('/devices').set(auth(fx.owner)).expect(200);
            const mine = list.body.find((d: { id: string }) => d.id === trackerId);
            expect(mine.petSummary).toMatchObject({ id: fx.petId, name: 'Тестовий Рекс', species: 'dog' });
            const one = await request(server()).get(`/devices/${trackerId}`).set(auth(fx.owner)).expect(200);
            expect(one.body.petSummary).toMatchObject({ id: fx.petId, name: 'Тестовий Рекс' });
            expect(one.body.petSummary).not.toHaveProperty('ownerId');
        });
    });

    describe('pet → tracker visibility', () => {
        it('401 without a token, 400 on a bad id, null for an unknown pet', async () => {
            await request(server()).get(`/devices/by-pet/${fx.petId}`).expect(401);
            await request(server()).get('/devices/by-pet/not-a-uuid').set(auth(fx.owner)).expect(400);
            const res = await trackerOf(fx.owner, '00000000-0000-4000-8000-000000000000');
            expect(res.body).toEqual({ tracker: null });
        });

        it('the pet owner sees the tracker', async () => {
            const res = await trackerOf(fx.owner, fx.petId);
            expect(res.body.tracker).toMatchObject({ id: trackerId, name: 'petlink-tracker', relation: 'OWNER' });
            expect(res.body.tracker).not.toHaveProperty('externalId');
        });

        it('an unrelated user and the caretaker without a booking do not', async () => {
            expect((await trackerOf(fx.stranger, fx.petId)).body).toEqual({ tracker: null });
            expect((await trackerOf(fx.caretaker, fx.petId)).body).toEqual({ tracker: null });
        });

        it('the caretaker of a confirmed, not yet started booking does not', async () => {
            const start = new Date(Date.UTC(2031, 5, 1, 10));
            const res = await request(server())
                .post('/bookings')
                .set(auth(fx.owner))
                .send({
                    caretakerId: fx.caretaker.id,
                    petId: fx.petId,
                    serviceType: ServiceType.PET_SITTING,
                    tierId: fx.petSittingTierId,
                    scheduledStart: start.toISOString(),
                    scheduledEnd: new Date(start.getTime() + 2 * 86400_000).toISOString(),
                    ...SYNTHETIC_LOCATION,
                })
                .expect(201);
            await request(server())
                .patch(`/bookings/${res.body.id}/status`)
                .set(auth(fx.caretaker))
                .send({ status: BookingStatus.CONFIRMED })
                .expect(200);
            expect((await trackerOf(fx.caretaker, fx.petId)).body).toEqual({ tracker: null });
        });
    });

    describe('during an active booking, then after it', () => {
        let bookingId: string;
        let sessionId: string;

        beforeAll(async () => {
            ({ bookingId, sessionId } = await createInProgressBooking(app, dataSource, fx));
        });

        it('the caretaker sees the tracker on the pet page and the pet on the shared device', async () => {
            const res = await trackerOf(fx.caretaker, fx.petId);
            expect(res.body.tracker).toMatchObject({ id: trackerId, relation: 'CARETAKER' });
            const one = await request(server()).get(`/devices/${trackerId}`).set(auth(fx.caretaker)).expect(200);
            expect(one.body.petSummary).toMatchObject({ id: fx.petId, name: 'Тестовий Рекс' });
            const shared = await request(server()).get('/devices/shared').set(auth(fx.caretaker)).expect(200);
            const dev = shared.body.find((d: { id: string }) => d.id === trackerId);
            expect(dev.petSummary).toMatchObject({ name: 'Тестовий Рекс' });
            // Still nobody else.
            expect((await trackerOf(fx.stranger, fx.petId)).body).toEqual({ tracker: null });
        });

        it('only the owner may change the pet, and only to their own pet', async () => {
            const patch = (u: TestUser, body: object) =>
                request(server()).patch(`/devices/${trackerId}`).set(auth(u)).send(body);
            await patch(fx.caretaker, { petId: secondPetId }).expect(403);
            await patch(fx.stranger, { petId: strangerPetId }).expect(403);
            await patch(fx.owner, { petId: strangerPetId }).expect(403);
            await patch(fx.owner, { petId: '00000000-0000-4000-8000-000000000000' }).expect(404);
            await patch(fx.owner, { petId: null }).expect(400);
            await patch(fx.owner, { petId: 'not-a-uuid' }).expect(400);
        });

        it('409 while a walk with the pet runs; allowed after it ends', async () => {
            const seg = await request(server())
                .post(`/tracking/sessions/${sessionId}/walk-segments`)
                .set(auth(fx.caretaker))
                .expect(201);
            const blocked = await request(server())
                .patch(`/devices/${trackerId}`)
                .set(auth(fx.owner))
                .send({ petId: secondPetId })
                .expect(409);
            expect(blocked.body.message).toContain('прогулянка');
            // Renaming is not a pet change: still fine mid-walk.
            await request(server()).patch(`/devices/${trackerId}`).set(auth(fx.owner)).send({ name: 'petlink-tracker' }).expect(200);
            await request(server())
                .patch(`/tracking/walk-segments/${seg.body.id}/complete`)
                .set(auth(fx.caretaker))
                .expect(200);

            const moved = await request(server())
                .patch(`/devices/${trackerId}`)
                .set(auth(fx.owner))
                .send({ petId: secondPetId })
                .expect(200);
            expect(moved.body).toMatchObject({ petId: secondPetId, petSummary: { id: secondPetId, name: 'Тестова Белла' } });
            // The booking is for the first pet, so its caretaker loses sight of the moved tracker.
            expect((await trackerOf(fx.caretaker, fx.petId)).body).toEqual({ tracker: null });
            expect((await trackerOf(fx.owner, secondPetId)).body.tracker).toMatchObject({ id: trackerId });
            expect((await trackerOf(fx.owner, fx.petId)).body).toEqual({ tracker: null });

            await request(server()).patch(`/devices/${trackerId}`).set(auth(fx.owner)).send({ petId: fx.petId }).expect(200);
            expect((await trackerOf(fx.caretaker, fx.petId)).body.tracker).toMatchObject({ id: trackerId });
        });

        it('after the return is confirmed the caretaker no longer sees it', async () => {
            await request(server())
                .patch(`/bookings/${bookingId}/status`)
                .set(auth(fx.caretaker))
                .send({ status: BookingStatus.RETURN_PENDING })
                .expect(200);
            await request(server()).post(`/bookings/${bookingId}/confirm-return`).set(auth(fx.owner)).expect(201);
            await request(server()).post(`/bookings/${bookingId}/confirm-return`).set(auth(fx.caretaker)).expect(201);
            expect((await trackerOf(fx.caretaker, fx.petId)).body).toEqual({ tracker: null });
            expect((await trackerOf(fx.owner, fx.petId)).body.tracker).toMatchObject({ id: trackerId });
        });
    });
});
