import { INestApplication } from '@nestjs/common';
import { DataSource } from 'typeorm';
import * as request from 'supertest';
import { BookingStatus, DeviceProtocol, DeviceType, DogSize, PlatformRole, PositionSource, ServiceType } from '@pet-care/shared';
import { DevicePositionsRepository } from '../src/modules/devices/device-positions.repository';
import { emptyPosition } from '../src/modules/devices/receiver/adapter';
import {
    cleanupTrackingFixture,
    createE2eApp,
    createInProgressBooking,
    createStaffUser,
    createTrackingFixture,
    TestUser,
    TrackingFixture,
} from './utils/tracking-fixture';

// Synthetic points near Lviv and made-up identifiers only.
const LAT = 49.8;
const LNG = 24.0;
const uid = (): string => `TEST${Date.now()}${Math.floor(Math.random() * 1e6)}`;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * [K2] device roles and access: admin role, catalog + claiming, the access matrix on every
 * device endpoint (owner / caretaker during a booking / booking owner during a walk / staff),
 * support grant with expiry and audit, track history.
 */
describe('Device access: roles, claiming, support grant, history (e2e)', () => {
    let app: INestApplication;
    let dataSource: DataSource;
    let positions: DevicePositionsRepository;
    let fx: TrackingFixture;
    let admin: TestUser;
    let support: TestUser;
    let owner2: TestUser;
    let owner2PetId: string;
    let strangerPetId: string;
    const modelName = `Test MT710 ${uid()}`;
    let modelId: string;
    const trackerExternalId = uid();
    let trackerId: string;
    let claimCode: string;
    const externalIds: string[] = [trackerExternalId];

    const server = () => app.getHttpServer();
    const auth = (u: TestUser) => ({ Authorization: `Bearer ${u.token}` });

    async function register(prefix: string): Promise<TestUser> {
        const email = `test-devaccess-${prefix}-${uid()}@test.com`;
        const res = await request(server()).post('/auth/register').send({ email, password: 'password123' }).expect(201);
        const me = await request(server()).get('/auth/me').set('Authorization', `Bearer ${res.body.access_token}`).expect(200);
        return { id: me.body.id, token: res.body.access_token, email };
    }

    async function addPet(u: TestUser): Promise<string> {
        const res = await request(server())
            .post('/pets')
            .set(auth(u))
            .send({ name: 'Тестовий Бім', species: 'dog', size: DogSize.MEDIUM })
            .expect(201);
        return res.body.id;
    }

    async function addPoint(deviceId: string, fixTime: Date, dLat = 0): Promise<void> {
        const p = emptyPosition(fixTime, fixTime);
        p.latitude = LAT + dLat;
        p.longitude = LNG;
        p.valid = true;
        await positions.insertMany(deviceId, PositionSource.RECEIVER, [p]);
    }

    const dayRange = () => ({
        from: new Date(Date.now() - 24 * 3600 * 1000).toISOString(),
        to: new Date(Date.now() + 3600 * 1000).toISOString(),
    });

    beforeAll(async () => {
        app = await createE2eApp();
        dataSource = app.get(DataSource);
        positions = app.get(DevicePositionsRepository);
        fx = await createTrackingFixture(app, 'devaccess');
        // Staff are separate accounts made by invite ([L]); they use the admin panel API only.
        admin = await createStaffUser(app, PlatformRole.ADMIN, 'devaccess');
        support = await createStaffUser(app, PlatformRole.SUPPORT, 'devaccess');
        owner2 = await register('owner2');
        owner2PetId = await addPet(owner2);
        strangerPetId = await addPet(fx.stranger);
    });

    afterAll(async () => {
        await dataSource.query('DELETE FROM devices WHERE external_id = ANY($1)', [externalIds]);
        await dataSource.query('DELETE FROM device_models WHERE name = $1', [modelName]);
        await cleanupTrackingFixture(dataSource, fx);
        const extra = [admin?.id, support?.id, owner2?.id].filter(Boolean);
        await dataSource.query('DELETE FROM pets WHERE owner_id = ANY($1)', [extra]);
        await dataSource.query('DELETE FROM sessions WHERE user_id = ANY($1)', [extra]);
        await dataSource.query('DELETE FROM device_access_logs WHERE actor_user_id = ANY($1)', [extra]);
        await dataSource.query('DELETE FROM users WHERE id = ANY($1)', [extra]);
        await app.close();
    });

    describe('platform admin role', () => {
        it('cannot be chosen at sign-up', async () => {
            await request(server())
                .post('/auth/register')
                .send({ email: `test-devaccess-self-${uid()}@test.com`, password: 'password123', platformRole: 'ADMIN' })
                .expect(400);
        });

        it('401 without a token, 403 for ordinary users on admin endpoints', async () => {
            await request(server()).get('/admin/devices').expect(401);
            await request(server()).get('/admin/devices').set(auth(fx.owner)).expect(403);
            await request(server()).post('/admin/device-models').set(auth(fx.owner)).send({}).expect(403);
        });

        it('support may list devices but not change the catalog', async () => {
            await request(server()).get('/admin/devices').set(auth(support)).expect(200);
            await request(server())
                .post('/admin/device-models')
                .set(auth(support))
                .send({ name: 'x', type: DeviceType.TRACKER, protocol: DeviceProtocol.TLT2H })
                .expect(403);
        });

        it('admin adds a model; 400 invalid, 409 duplicate; everyone sees active models', async () => {
            const res = await request(server())
                .post('/admin/device-models')
                .set(auth(admin))
                .send({ name: modelName, type: DeviceType.TRACKER, protocol: DeviceProtocol.TLT2H })
                .expect(201);
            modelId = res.body.id;
            await request(server()).post('/admin/device-models').set(auth(admin)).send({ name: modelName }).expect(400);
            await request(server())
                .post('/admin/device-models')
                .set(auth(admin))
                .send({ name: modelName, type: DeviceType.TRACKER, protocol: DeviceProtocol.TLT2H })
                .expect(409);
            const list = await request(server()).get('/device-models').set(auth(fx.owner)).expect(200);
            expect(list.body.map((m: { id: string }) => m.id)).toContain(modelId);
        });
    });

    describe('catalog and claiming', () => {
        it('admin adds a pre-configured free device and gets a one-time code', async () => {
            const res = await request(server())
                .post('/admin/devices')
                .set(auth(admin))
                .send({ modelId, externalId: trackerExternalId })
                .expect(201);
            expect(res.body.claimCode).toMatch(/^[A-Z2-9]{4}-[A-Z2-9]{4}$/);
            expect(res.body.device).toMatchObject({ userId: null, type: 'TRACKER', protocol: 'tlt2h', modelId });
            expect(res.body.device).not.toHaveProperty('claimCodeHash');
            trackerId = res.body.deviceId;
            claimCode = res.body.claimCode;
            const free = await request(server()).get('/admin/devices?free=true').set(auth(admin)).expect(200);
            expect(free.body.map((d: { id: string }) => d.id)).toContain(trackerId);
        });

        it('400 with a wrong code and the same 400 for an unknown number', async () => {
            const wrong = await request(server())
                .post('/devices/claim')
                .set(auth(fx.owner))
                .send({ externalId: trackerExternalId, claimCode: 'AAAA-AAAA', petId: fx.petId })
                .expect(400);
            const unknown = await request(server())
                .post('/devices/claim')
                .set(auth(fx.owner))
                .send({ externalId: uid(), claimCode, petId: fx.petId })
                .expect(400);
            expect(unknown.body.message).toBe(wrong.body.message);
        });

        it('403 when claiming for someone else’s pet', async () => {
            await request(server())
                .post('/devices/claim')
                .set(auth(fx.stranger))
                .send({ externalId: trackerExternalId, claimCode, petId: fx.petId })
                .expect(403);
        });

        it('429 after too many wrong codes — even the right code is refused then', async () => {
            for (let i = 0; i < 5; i++) {
                await request(server())
                    .post('/devices/claim')
                    .set(auth(fx.stranger))
                    .send({ externalId: trackerExternalId, claimCode: `AAAA-AAA${'2345'[i % 4]}`, petId: strangerPetId })
                    .expect(400);
            }
            await request(server())
                .post('/devices/claim')
                .set(auth(fx.stranger))
                .send({ externalId: trackerExternalId, claimCode, petId: strangerPetId })
                .expect(429);
        });

        it('owner claims with the number and the code (typed loosely); repeat is idempotent', async () => {
            const typed = claimCode.toLowerCase().replace('-', ' ');
            const res = await request(server())
                .post('/devices/claim')
                .set(auth(fx.owner))
                .send({ externalId: trackerExternalId, claimCode: typed, petId: fx.petId })
                .expect(201);
            expect(res.body).toMatchObject({ id: trackerId, userId: fx.owner.id, petId: fx.petId });
            expect(res.body.ownedSince).toBeTruthy();
            await request(server())
                .post('/devices/claim')
                .set(auth(fx.owner))
                .send({ externalId: trackerExternalId, claimCode: typed, petId: fx.petId })
                .expect(201);
        });

        it('a used code no longer works for anybody else; admin cannot re-code an owned device', async () => {
            await request(server())
                .post('/devices/claim')
                .set(auth(owner2))
                .send({ externalId: trackerExternalId, claimCode, petId: owner2PetId })
                .expect(400);
            await request(server()).post(`/admin/devices/${trackerId}/claim-code`).set(auth(admin)).expect(409);
        });

        it('a catalog tracker cannot be deleted, only released', async () => {
            await request(server()).delete(`/devices/${trackerId}`).set(auth(fx.owner)).expect(400);
        });
    });

    describe('caretaker: the owner’s tracker only during an active booking', () => {
        let bookingId: string;
        let beforeBooking: Date;
        let duringBooking: Date;

        beforeAll(async () => {
            // A point from an earlier owner (before the claim) and one after the claim, before the booking.
            await addPoint(trackerId, new Date(Date.now() - 3 * 3600 * 1000), 0.01);
            beforeBooking = new Date();
            await addPoint(trackerId, beforeBooking, 0.002);
            await sleep(50);
        });

        const forbiddenForCaretaker = async () => {
            await request(server()).get(`/devices/${trackerId}`).set(auth(fx.caretaker)).expect(403);
            await request(server()).get(`/devices/${trackerId}/status`).set(auth(fx.caretaker)).expect(403);
            await request(server()).get(`/devices/${trackerId}/position`).set(auth(fx.caretaker)).expect(403);
            await request(server()).get(`/devices/${trackerId}/track`).query(dayRange()).set(auth(fx.caretaker)).expect(403);
            await request(server())
                .post(`/devices/${trackerId}/commands`)
                .set(auth(fx.caretaker))
                .send({ type: 'START_WALK' })
                .expect(403);
        };

        it('before the booking: 403 everywhere', forbiddenForCaretaker);

        it('owner sees points since they own it, not the earlier owner’s', async () => {
            const res = await request(server()).get(`/devices/${trackerId}/track`).query(dayRange()).set(auth(fx.owner)).expect(200);
            expect(res.body.totalPoints).toBe(1);
            expect(res.body.points[0].fixTime).toBe(beforeBooking.toISOString());
        });

        it('during the booking: status, position since the booking began, preset commands', async () => {
            ({ bookingId } = await createInProgressBooking(app, dataSource, fx, ServiceType.PET_SITTING));
            await sleep(20);
            duringBooking = new Date();
            await addPoint(trackerId, duringBooking);

            const status = await request(server()).get(`/devices/${trackerId}/status`).set(auth(fx.caretaker)).expect(200);
            expect(status.body).not.toHaveProperty('latitude');
            const pos = await request(server()).get(`/devices/${trackerId}/position`).set(auth(fx.caretaker)).expect(200);
            expect(pos.body.fixTime).toBe(duringBooking.toISOString());
            const track = await request(server()).get(`/devices/${trackerId}/track`).query(dayRange()).set(auth(fx.caretaker)).expect(200);
            expect(track.body.points.map((p: { fixTime: string }) => p.fixTime)).toEqual([duringBooking.toISOString()]);

            const cmd = await request(server())
                .post(`/devices/${trackerId}/commands`)
                .set(auth(fx.caretaker))
                .send({ type: 'START_WALK' })
                .expect(201);
            expect(cmd.body).toMatchObject({ type: 'START_WALK', status: 'PENDING' });
            await request(server()).get(`/devices/${trackerId}/commands`).set(auth(fx.caretaker)).expect(200);
        });

        it('during the booking the caretaker still cannot manage the device', async () => {
            await request(server())
                .post(`/devices/${trackerId}/commands`)
                .set(auth(fx.caretaker))
                .send({ type: 'CUSTOM', text: 'RCONF,1' })
                .expect(403);
            await request(server()).patch(`/devices/${trackerId}`).set(auth(fx.caretaker)).send({ name: 'x' }).expect(403);
            await request(server()).post(`/devices/${trackerId}/release`).set(auth(fx.caretaker)).expect(403);
            await request(server()).post(`/devices/${trackerId}/support-access`).set(auth(fx.caretaker)).send({}).expect(403);
            await request(server()).get(`/devices/${trackerId}/toilet-events`).set(auth(fx.caretaker)).expect(403);
        });

        it('the tracker shows up in the caretaker’s shared list with a masked number', async () => {
            const res = await request(server()).get('/devices/shared').set(auth(fx.caretaker)).expect(200);
            const mine = res.body.find((d: { id: string }) => d.id === trackerId);
            expect(mine).toMatchObject({ relation: 'CARETAKER', bookingId, canSeePositions: true, canSendCommands: true });
            expect(mine.externalIdMasked).toBe(`…${trackerExternalId.slice(-4)}`);
            const one = await request(server()).get(`/devices/${trackerId}`).set(auth(fx.caretaker)).expect(200);
            expect(one.body).not.toHaveProperty('externalId');
        });

        it('a stranger still gets 403; unknown device is 404', async () => {
            await request(server()).get(`/devices/${trackerId}/status`).set(auth(fx.stranger)).expect(403);
            await request(server())
                .get('/devices/00000000-0000-4000-8000-000000000000/status')
                .set(auth(fx.caretaker))
                .expect(404);
        });

        it('RETURN_PENDING still counts; after the return is confirmed access ends by itself', async () => {
            await request(server())
                .patch(`/bookings/${bookingId}/status`)
                .set(auth(fx.caretaker))
                .send({ status: BookingStatus.RETURN_PENDING })
                .expect(200);
            await request(server()).get(`/devices/${trackerId}/status`).set(auth(fx.caretaker)).expect(200);
            await request(server()).post(`/bookings/${bookingId}/confirm-return`).set(auth(fx.owner)).expect(201);
            await request(server()).post(`/bookings/${bookingId}/confirm-return`).set(auth(fx.caretaker)).expect(201);
            await forbiddenForCaretaker();
            const shared = await request(server()).get('/devices/shared').set(auth(fx.caretaker)).expect(200);
            expect(shared.body.map((d: { id: string }) => d.id)).not.toContain(trackerId);
        });
    });

    describe('support: status without coordinates; coordinates only with an owner grant', () => {
        it('without a grant: status yes, coordinates no, no preset commands', async () => {
            const dev = await request(server()).get(`/admin/fleet/${trackerId}`).set(auth(support)).expect(200);
            expect(dev.body.status).toHaveProperty('online');
            expect(dev.body).toMatchObject({ relation: 'STAFF', canSeePositions: false, lastPoint: null });
            expect(dev.body.externalId).not.toBe(trackerExternalId);
            await request(server()).get(`/admin/fleet/${trackerId}/track`).query(dayRange()).set(auth(support)).expect(403);
            await request(server()).get(`/admin/fleet/${trackerId}/positions`).query(dayRange()).set(auth(support)).expect(403);
            await request(server()).get(`/admin/fleet/${trackerId}/positions.csv`).query(dayRange()).set(auth(support)).expect(403);
            await request(server()).post(`/admin/fleet/${trackerId}/commands`).set(auth(support)).send({ type: 'START_WALK' }).expect(403);
            await request(server())
                .post(`/admin/fleet/${trackerId}/commands`)
                .set(auth(support))
                .send({ type: 'CUSTOM', text: 'RCONF,1' })
                .expect(403);
            await request(server()).get(`/admin/fleet/${trackerId}/track`).query(dayRange()).set(auth(admin)).expect(403);
            // Staff tokens never open the member device API.
            await request(server()).get(`/devices/${trackerId}/status`).set(auth(support)).expect(403);
        });

        it('admin may send a service (custom) command but cannot manage the owner’s device', async () => {
            await request(server())
                .post(`/admin/fleet/${trackerId}/commands`)
                .set(auth(admin))
                .send({ type: 'CUSTOM', text: 'RCONF,1' })
                .expect(201);
            await request(server()).patch(`/devices/${trackerId}`).set(auth(admin)).send({ name: 'x' }).expect(403);
        });

        it('only the owner grants; 400 for a bad duration', async () => {
            await request(server()).post(`/devices/${trackerId}/support-access`).set(auth(support)).send({}).expect(403);
            await request(server()).post(`/devices/${trackerId}/support-access`).set(auth(fx.owner)).send({ hours: 0 }).expect(400);
            await request(server()).post(`/devices/${trackerId}/support-access`).set(auth(fx.owner)).send({ hours: 100 }).expect(400);
        });

        it('with a 24 h grant support sees coordinates and every read is in the owner’s log', async () => {
            const before = Date.now();
            const grant = await request(server()).post(`/devices/${trackerId}/support-access`).set(auth(fx.owner)).send({}).expect(201);
            expect(grant.body.active).toBe(true);
            const hours = (Date.parse(grant.body.expiresAt) - before) / 3600_000;
            expect(hours).toBeGreaterThan(23.9);
            expect(hours).toBeLessThan(24.1);

            const dev = await request(server()).get(`/admin/fleet/${trackerId}`).set(auth(support)).expect(200);
            expect(dev.body.canSeePositions).toBe(true);
            expect(dev.body.lastPoint).toHaveProperty('latitude');
            const track = await request(server()).get(`/admin/fleet/${trackerId}/track`).query(dayRange()).set(auth(support)).expect(200);
            expect(track.body.points.length).toBeGreaterThan(0);
            // The owner's own reads are not audited.
            await request(server()).get(`/devices/${trackerId}/position`).set(auth(fx.owner)).expect(200);

            const log = await request(server()).get(`/devices/${trackerId}/access-log`).set(auth(fx.owner)).expect(200);
            expect(log.body).toHaveLength(2);
            expect(log.body.map((e: { action: string }) => e.action).sort()).toEqual(['LAST_POSITION', 'TRACK']);
            expect(log.body[0]).toMatchObject({ actorName: support.email, grantId: grant.body.id });
            expect(JSON.stringify(log.body)).not.toMatch(/latitude|longitude/);
            await request(server()).get(`/devices/${trackerId}/access-log`).set(auth(support)).expect(403);
        });

        it('the owner revokes early → 403 again', async () => {
            await request(server()).delete(`/devices/${trackerId}/support-access`).set(auth(fx.owner)).expect(204);
            await request(server()).get(`/admin/fleet/${trackerId}/track`).query(dayRange()).set(auth(support)).expect(403);
        });

        it('a grant expires by itself', async () => {
            await request(server()).post(`/devices/${trackerId}/support-access`).set(auth(fx.owner)).send({ hours: 1 }).expect(201);
            await request(server()).get(`/admin/fleet/${trackerId}/track`).query(dayRange()).set(auth(support)).expect(200);
            await dataSource.query(
                "UPDATE device_support_grants SET expires_at = now() - interval '1 minute' WHERE device_id = $1 AND revoked_at IS NULL",
                [trackerId],
            );
            await request(server()).get(`/admin/fleet/${trackerId}/track`).query(dayRange()).set(auth(support)).expect(403);
            const grants = await request(server()).get(`/devices/${trackerId}/support-access`).set(auth(fx.owner)).expect(200);
            expect(grants.body.every((g: { active: boolean }) => !g.active)).toBe(true);
        });
    });

    describe('caretaker’s phone: the pet owner sees it only during the walk of their booking', () => {
        let phoneId: string;
        let segmentId: string;
        let walkPoint: Date;

        beforeAll(async () => {
            const phoneExternalId = uid();
            externalIds.push(phoneExternalId);
            const res = await request(server())
                .post('/devices')
                .set(auth(fx.caretaker))
                .send({ type: DeviceType.PHONE, protocol: DeviceProtocol.OSMAND, name: 'phone', externalId: phoneExternalId })
                .expect(201);
            phoneId = res.body.id;
            await addPoint(phoneId, new Date(Date.now() - 60_000), 0.003);
        });

        it('outside a walk nobody else sees the caretaker', async () => {
            await request(server()).get(`/devices/${phoneId}/position`).set(auth(fx.owner)).expect(403);
            await request(server()).get(`/devices/${phoneId}/status`).set(auth(fx.owner)).expect(403);
        });

        it('during the walk: positions from the walk start only; no status, no commands', async () => {
            const { sessionId } = await createInProgressBooking(app, dataSource, fx, ServiceType.WALKING);
            await request(server()).get(`/devices/${phoneId}/position`).set(auth(fx.owner)).expect(403);
            const seg = await request(server())
                .post(`/tracking/sessions/${sessionId}/walk-segments`)
                .set(auth(fx.caretaker))
                .expect(201);
            segmentId = seg.body.id;
            await sleep(20);
            walkPoint = new Date();
            await addPoint(phoneId, walkPoint);

            const pos = await request(server()).get(`/devices/${phoneId}/position`).set(auth(fx.owner)).expect(200);
            expect(pos.body.fixTime).toBe(walkPoint.toISOString());
            const track = await request(server()).get(`/devices/${phoneId}/track`).query(dayRange()).set(auth(fx.owner)).expect(200);
            expect(track.body.points.map((p: { fixTime: string }) => p.fixTime)).toEqual([walkPoint.toISOString()]);
            await request(server()).get(`/devices/${phoneId}/status`).set(auth(fx.owner)).expect(403);
            await request(server()).post(`/devices/${phoneId}/commands`).set(auth(fx.owner)).send({ type: 'START_WALK' }).expect(403);
            await request(server()).get(`/devices/${phoneId}/position`).set(auth(fx.stranger)).expect(403);

            const shared = await request(server()).get('/devices/shared').set(auth(fx.owner)).expect(200);
            expect(shared.body.find((d: { id: string }) => d.id === phoneId)).toMatchObject({
                relation: 'BOOKING_OWNER',
                canSeePositions: true,
                canSendCommands: false,
            });

            // The owner learns only the caretaker's first name — no surname, e-mail or user id.
            await dataSource.query(`UPDATE users SET first_name = 'Оксана', last_name = 'Секретна' WHERE id = $1`, [fx.caretaker.id]);
            const named = await request(server()).get('/devices/shared').set(auth(fx.owner)).expect(200);
            const phone = named.body.find((d: { id: string }) => d.id === phoneId);
            expect(phone.caretakerFirstName).toBe('Оксана');
            expect(Object.keys(phone).sort()).toEqual(
                ['bookingId', 'canSeePositions', 'canSendCommands', 'caretakerFirstName', 'externalIdMasked', 'id', 'isActive', 'model', 'name', 'petId', 'petSummary', 'protocol', 'relation', 'type'].sort(),
            );
            expect(JSON.stringify(phone)).not.toContain('Секретна');
            expect(JSON.stringify(phone)).not.toContain(fx.caretaker.email);
        });

        it('after the walk ends the owner loses the phone again', async () => {
            await request(server()).patch(`/tracking/walk-segments/${segmentId}/complete`).set(auth(fx.caretaker)).expect(200);
            await request(server()).get(`/devices/${phoneId}/position`).set(auth(fx.owner)).expect(403);
        });
    });

    describe('release, re-claim, track history, transfer', () => {
        let newCode: string;

        it('owner releases the tracker: a fresh code, the old owner loses access, grants end', async () => {
            await request(server()).post(`/devices/${trackerId}/support-access`).set(auth(fx.owner)).send({}).expect(201);
            const res = await request(server()).post(`/devices/${trackerId}/release`).set(auth(fx.owner)).expect(200);
            expect(res.body.claimCode).toMatch(/^[A-Z2-9]{4}-[A-Z2-9]{4}$/);
            newCode = res.body.claimCode;
            await request(server()).get(`/devices/${trackerId}/status`).set(auth(fx.owner)).expect(403);
            await request(server()).get(`/admin/fleet/${trackerId}/track`).query(dayRange()).set(auth(support)).expect(403);
        });

        it('a new owner claims it and does not see the previous owner’s points', async () => {
            await request(server())
                .post('/devices/claim')
                .set(auth(owner2))
                .send({ externalId: trackerExternalId, claimCode: newCode, petId: owner2PetId })
                .expect(201);
            const res = await request(server()).get(`/devices/${trackerId}/track`).query(dayRange()).set(auth(owner2)).expect(200);
            expect(res.body.totalPoints).toBe(0);
        });

        it('track: 400 for a bad range, downsampling keeps first and last', async () => {
            const q = dayRange();
            await request(server()).get(`/devices/${trackerId}/track`).query({ from: q.to, to: q.from }).set(auth(owner2)).expect(400);
            await request(server())
                .get(`/devices/${trackerId}/track`)
                .query({ from: '2026-01-01T00:00:00Z', to: '2026-02-01T00:00:00Z' })
                .set(auth(owner2))
                .expect(400);
            await request(server()).get(`/devices/${trackerId}/track`).set(auth(owner2)).expect(400);

            const start = Date.now() + 1000;
            for (let i = 0; i < 50; i++) await addPoint(trackerId, new Date(start + i * 1000), i * 0.00001);
            const res = await request(server())
                .get(`/devices/${trackerId}/track`)
                .query({ ...dayRange(), maxPoints: 10 })
                .set(auth(owner2))
                .expect(200);
            expect(res.body).toMatchObject({ totalPoints: 50, downsampled: true });
            expect(res.body.points.length).toBeLessThanOrEqual(11);
            expect(res.body.points[0].fixTime).toBe(new Date(start).toISOString());
            expect(res.body.points[res.body.points.length - 1].fixTime).toBe(new Date(start + 49_000).toISOString());
        });

        it('admin transfers the device (OI-068 path); only admins may', async () => {
            await request(server())
                .post(`/admin/devices/${trackerId}/transfer`)
                .set(auth(support))
                .send({ email: fx.owner.email })
                .expect(403);
            await request(server())
                .post(`/admin/devices/${trackerId}/transfer`)
                .set(auth(admin))
                .send({ email: fx.owner.email, keepHistory: true })
                .expect(201);
            await request(server()).get(`/devices/${trackerId}/status`).set(auth(owner2)).expect(403);
            const res = await request(server()).get(`/devices/${trackerId}/track`).query(dayRange()).set(auth(fx.owner)).expect(200);
            expect(res.body.totalPoints).toBe(50);
        });
    });
});
