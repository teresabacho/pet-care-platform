import { INestApplication } from '@nestjs/common';
import { DataSource } from 'typeorm';
import * as request from 'supertest';
import { DeviceProtocol, DeviceType, PhoneLinkState, PlatformRole, ServiceType } from '@pet-care/shared';
import { DeviceEventsService } from '../src/modules/devices/events/device-events.service';
import {
    cleanupTrackingFixture,
    createE2eApp,
    createInProgressBooking,
    createStaffUser,
    createTrackingFixture,
    TestUser,
    TrackingFixture,
} from './utils/tracking-fixture';

// Made-up identifiers only; no positions at all — this feature works on times.
const uid = (): string => `TEST${Date.now()}${Math.floor(Math.random() * 1e6)}`;
const MIN = 60_000;

/**
 * [M] Caretaker phone (Traccar Client): "phone sends / doesn't send" for both sides of a booking
 * and the warning when it goes silent during a walk; OI-120 catalog models can be edited and
 * deleted (only while unused).
 */
describe('Sitter phone status and catalog models (e2e)', () => {
    let app: INestApplication;
    let dataSource: DataSource;
    let fx: TrackingFixture;
    let admin: TestUser;
    let support: TestUser;
    const staffIds: string[] = [];
    const externalIds: string[] = [];
    const modelNames: string[] = [];

    const server = () => app.getHttpServer();
    const auth = (u: TestUser) => ({ Authorization: `Bearer ${u.token}` });

    beforeAll(async () => {
        app = await createE2eApp();
        dataSource = app.get(DataSource);
        fx = await createTrackingFixture(app, 'sitterphone');
        admin = await createStaffUser(app, PlatformRole.ADMIN, 'sitterphone');
        support = await createStaffUser(app, PlatformRole.SUPPORT, 'sitterphone');
        staffIds.push(admin.id, support.id);
    });

    afterAll(async () => {
        if (dataSource) {
            await dataSource.query('DELETE FROM devices WHERE external_id = ANY($1)', [externalIds]);
            await dataSource.query('DELETE FROM device_models WHERE name = ANY($1)', [modelNames]);
            await dataSource.query('DELETE FROM users WHERE id = ANY($1)', [staffIds]);
        }
        await cleanupTrackingFixture(dataSource, fx);
        await app.close();
    });

    describe('catalog models (OI-120)', () => {
        const newModel = async (type = DeviceType.TRACKER, protocol = DeviceProtocol.TLT2H) => {
            const name = `Test model ${uid()}`;
            modelNames.push(name);
            const res = await request(server())
                .post('/admin/device-models')
                .set(auth(admin))
                .send({ name, type, protocol })
                .expect(201);
            return res.body as { id: string; name: string };
        };

        it('an unused model: full edit, then delete', async () => {
            const m = await newModel();
            const list = await request(server()).get('/admin/device-models').set(auth(admin)).expect(200);
            expect(list.body.find((x: { id: string }) => x.id === m.id)).toMatchObject({ deviceCount: 0 });

            const renamed = `${m.name} v2`;
            modelNames.push(renamed);
            const upd = await request(server())
                .patch(`/admin/device-models/${m.id}`)
                .set(auth(admin))
                .send({ name: renamed, type: DeviceType.PHONE, protocol: DeviceProtocol.OSMAND, isActive: false })
                .expect(200);
            expect(upd.body).toMatchObject({ name: renamed, type: DeviceType.PHONE, protocol: DeviceProtocol.OSMAND, isActive: false });

            await request(server()).patch(`/admin/device-models/${m.id}`).set(auth(admin)).send({ protocol: 'gt06' }).expect(400);
            await request(server()).delete(`/admin/device-models/${m.id}`).expect(401);
            await request(server()).delete(`/admin/device-models/${m.id}`).set(auth(support)).expect(403);
            await request(server()).delete(`/admin/device-models/${m.id}`).set(auth(fx.owner)).expect(403);
            await request(server()).delete(`/admin/device-models/${m.id}`).set(auth(admin)).expect(204);
            await request(server()).delete(`/admin/device-models/${m.id}`).set(auth(admin)).expect(404);
        });

        it('a used model: name and "supported" change, type/protocol and delete give a clear 409', async () => {
            const m = await newModel();
            const ext = uid();
            externalIds.push(ext);
            await request(server()).post('/admin/devices').set(auth(admin)).send({ modelId: m.id, externalId: ext }).expect(201);

            const list = await request(server()).get('/admin/device-models').set(auth(admin)).expect(200);
            expect(list.body.find((x: { id: string }) => x.id === m.id)).toMatchObject({ deviceCount: 1 });

            const bad = await request(server())
                .patch(`/admin/device-models/${m.id}`)
                .set(auth(admin))
                .send({ protocol: DeviceProtocol.OSMAND })
                .expect(409);
            expect(bad.body.message).toMatch(/використовують пристрої \(1\)/);
            // Same type/protocol as now is not a change.
            await request(server())
                .patch(`/admin/device-models/${m.id}`)
                .set(auth(admin))
                .send({ type: DeviceType.TRACKER, protocol: DeviceProtocol.TLT2H, isActive: false })
                .expect(200);

            const del = await request(server()).delete(`/admin/device-models/${m.id}`).set(auth(admin)).expect(409);
            expect(del.body.message).toMatch(/непідтримувану/);
        });

        it('a duplicate name is refused', async () => {
            const a = await newModel();
            const b = await newModel();
            await request(server()).patch(`/admin/device-models/${b.id}`).set(auth(admin)).send({ name: a.name }).expect(409);
        });
    });

    describe('caretaker phone during a walk ([M])', () => {
        let bookingId: string;
        let sessionId: string;
        let phoneId: string;

        const setLastSeen = (deviceId: string, at: Date) =>
            dataSource.query(
                `INSERT INTO device_states (device_id, last_seen_at, last_fix_received_at) VALUES ($1, $2, $2)
                 ON CONFLICT (device_id) DO UPDATE SET last_seen_at = $2, last_fix_received_at = $2`,
                [deviceId, at],
            );
        const status = (u: TestUser, id = bookingId) =>
            request(server()).get(`/bookings/${id}/phone-status`).set(auth(u));

        beforeAll(async () => {
            ({ bookingId, sessionId } = await createInProgressBooking(app, dataSource, fx, ServiceType.WALKING));
        });

        it('no phone yet: the caretaker sees NO_PHONE; strangers are refused', async () => {
            const res = await status(fx.caretaker).expect(200);
            expect(res.body).toMatchObject({ state: PhoneLinkState.NO_PHONE, phones: [], walkStartedAt: null, silentDuringWalk: false });
            expect(res.body.thresholdMinutes).toBeGreaterThan(0);
            await status(fx.stranger).expect(403);
            await request(server()).get(`/bookings/${bookingId}/phone-status`).expect(401);
            await request(server()).get('/bookings/00000000-0000-4000-8000-000000000000/phone-status').set(auth(fx.owner)).expect(404);
        });

        it('a new phone has never sent; once it sends the caretaker sees SENDING; the owner sees nothing outside a walk', async () => {
            const ext = uid();
            externalIds.push(ext);
            const phone = await request(server())
                .post('/devices')
                .set(auth(fx.caretaker))
                .send({ type: DeviceType.PHONE, protocol: DeviceProtocol.OSMAND, name: 'Мій телефон', externalId: ext })
                .expect(201);
            phoneId = phone.body.id;

            const never = await status(fx.caretaker).expect(200);
            expect(never.body.state).toBe(PhoneLinkState.NEVER);
            expect(never.body.phones[0]).toMatchObject({ deviceId: phoneId, name: 'Мій телефон', lastMessageAt: null });

            await setLastSeen(phoneId, new Date());
            const sending = await status(fx.caretaker).expect(200);
            expect(sending.body.state).toBe(PhoneLinkState.SENDING);
            expect(sending.body.lastPointAt).not.toBeNull();

            const owner = await status(fx.owner).expect(200);
            expect(owner.body).toMatchObject({ phones: [], walkStartedAt: null, lastMessageAt: null });
        });

        it('during a walk both sides see the phone; silent longer than the threshold → warning (same rule as the event)', async () => {
            await request(server()).post(`/tracking/sessions/${sessionId}/walk-segments`).set(auth(fx.caretaker)).expect(201);

            const fresh = await status(fx.owner).expect(200);
            expect(fresh.body.walkStartedAt).not.toBeNull();
            expect(fresh.body.state).toBe(PhoneLinkState.SENDING);
            expect(fresh.body.silentDuringWalk).toBe(false);
            // The pet owner never gets the caretaker's device id.
            expect(fresh.body.phones[0].deviceId).toBeNull();

            // Walk started 12 min ago, the phone's last message 8 min ago (threshold 5 min).
            const now = Date.now();
            await dataSource.query('UPDATE walk_segments SET started_at = $2 WHERE session_id = $1 AND status = $3', [
                sessionId,
                new Date(now - 12 * MIN),
                'ACTIVE',
            ]);
            await setLastSeen(phoneId, new Date(now - 8 * MIN));

            for (const u of [fx.owner, fx.caretaker]) {
                const res = await status(u).expect(200);
                expect(res.body).toMatchObject({
                    state: PhoneLinkState.NOT_SENDING,
                    silentDuringWalk: true,
                    silentMinutes: 8,
                    silentEventSince: null,
                });
                expect(JSON.stringify(res.body)).not.toMatch(/latitude|longitude|lat"|lng"/);
            }

            // The minute check opens PHONE_SILENT_DURING_WALK; the status then carries its start.
            await app.get(DeviceEventsService).run(new Date(), [phoneId]);
            const withEvent = await status(fx.owner).expect(200);
            expect(withEvent.body.silentEventSince).not.toBeNull();

            // The caretaker's own phone page shows the same; nobody else may open it.
            const own = await request(server()).get(`/devices/${phoneId}/walk-status`).set(auth(fx.caretaker)).expect(200);
            expect(own.body).toMatchObject({ bookingId, silentDuringWalk: true, silentMinutes: 8 });
            expect(own.body.phones).toHaveLength(1);
            await request(server()).get(`/devices/${phoneId}/walk-status`).set(auth(fx.owner)).expect(403);
            await request(server()).get(`/devices/${phoneId}/walk-status`).set(auth(fx.stranger)).expect(403);

            // Points arrive again → the warning is gone.
            await setLastSeen(phoneId, new Date());
            const back = await status(fx.owner).expect(200);
            expect(back.body).toMatchObject({ state: PhoneLinkState.SENDING, silentDuringWalk: false, silentMinutes: null });
        });

        it('a walk with no phone at all warns after the threshold too', async () => {
            await dataSource.query('UPDATE devices SET is_active = false WHERE id = $1', [phoneId]);
            const res = await status(fx.owner).expect(200);
            expect(res.body).toMatchObject({ state: PhoneLinkState.NO_PHONE, silentDuringWalk: true });
            await dataSource.query('UPDATE devices SET is_active = true WHERE id = $1', [phoneId]);
        });
    });
});
