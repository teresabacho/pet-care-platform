import { INestApplication } from '@nestjs/common';
import { DataSource } from 'typeorm';
import * as request from 'supertest';
import {
    DeviceEventType,
    DeviceProtocol,
    DeviceType,
    PlatformRole,
    PositionSource,
    ServiceType,
} from '@pet-care/shared';
import { DevicePositionsRepository } from '../src/modules/devices/device-positions.repository';
import { emptyPosition } from '../src/modules/devices/receiver/adapter';
import { DeviceEventsService } from '../src/modules/devices/events/device-events.service';
import { StaffAccountsService } from '../src/modules/admin/staff-accounts.service';
import { POSITIONS_CSV_HEADER } from '../src/modules/devices/access/device-track.service';
import {
    cleanupTrackingFixture,
    createE2eApp,
    createInProgressBooking,
    createStaffUser,
    createTrackingFixture,
    registerTracker,
    STAFF_TEST_PASSWORD,
    TestUser,
    TrackingFixture,
} from './utils/tracking-fixture';

// Synthetic points near Lviv and made-up identifiers only.
const LAT = 49.8;
const LNG = 24.0;
const uid = (): string => `TEST${Date.now()}${Math.floor(Math.random() * 1e6)}`;
const tokenOf = (link: string): string => link.split('/').pop() as string;

/**
 * [L] Staff accounts and the admin panel: invite flow (one-time, expiry, wrong token), staff vs
 * member guards both ways, own devices like Traccar (list, points table, CSV), custom command
 * audit, device events with unread state, users list.
 */
describe('Admin panel and staff accounts (e2e)', () => {
    let app: INestApplication;
    let dataSource: DataSource;
    let staffService: StaffAccountsService;
    let fx: TrackingFixture;
    let admin: TestUser;
    let support: TestUser;
    const staffIds: string[] = [];
    const externalIds: string[] = [];

    const server = () => app.getHttpServer();
    const auth = (u: TestUser | string) => ({ Authorization: `Bearer ${typeof u === 'string' ? u : u.token}` });
    const staffEmail = (p: string) => `test-admin-${p}-${uid()}@test.com`.toLowerCase();

    beforeAll(async () => {
        app = await createE2eApp();
        dataSource = app.get(DataSource);
        staffService = app.get(StaffAccountsService);
        fx = await createTrackingFixture(app, 'admin');
        admin = await createStaffUser(app, PlatformRole.ADMIN, 'admin');
        support = await createStaffUser(app, PlatformRole.SUPPORT, 'admin');
        staffIds.push(admin.id, support.id);
    });

    afterAll(async () => {
        if (dataSource) {
            await dataSource.query('DELETE FROM devices WHERE external_id = ANY($1)', [externalIds]);
            await dataSource.query('DELETE FROM devices WHERE user_id = ANY($1)', [staffIds]);
            await dataSource.query('DELETE FROM users WHERE id = ANY($1)', [staffIds]);
        }
        await cleanupTrackingFixture(dataSource, fx);
        await app.close();
    });

    describe('invite flow', () => {
        it('invite → info → set password → signed in; the link works once', async () => {
            const email = staffEmail('inv');
            const invite = await staffService.invite(email, PlatformRole.ADMIN, 'https://example.test/');
            expect(invite.link).toMatch(/^https:\/\/example\.test\/admin\/invite\/[A-Za-z0-9_-]{40,}$/);
            const hours = (invite.expiresAt.getTime() - Date.now()) / 3600_000;
            expect(hours).toBeGreaterThan(23.9);
            expect(hours).toBeLessThanOrEqual(24);
            const token = tokenOf(invite.link);

            // Only the hash is stored.
            const [row] = await dataSource.query(
                'SELECT i.token_hash, u.role, u.platform_role, u.password_hash, u.id FROM staff_invites i JOIN users u ON u.id = i.user_id WHERE u.email = $1',
                [email],
            );
            staffIds.push(row.id);
            expect(row.token_hash).not.toContain(token);
            expect(row).toMatchObject({ role: null, platform_role: 'ADMIN', password_hash: '' });

            // A pending account cannot sign in anywhere.
            await request(server()).post('/admin/auth/login').send({ email, password: 'whatever1' }).expect(401);

            const info = await request(server()).get(`/admin/invites/${token}`).expect(200);
            expect(info.body).toMatchObject({ email, platformRole: 'ADMIN' });

            await request(server()).post(`/admin/invites/${token}/accept`).send({ password: '123' }).expect(400);
            const ok = await request(server()).post(`/admin/invites/${token}/accept`).send({ password: STAFF_TEST_PASSWORD }).expect(201);
            const me = await request(server()).get('/admin/auth/me').set(auth(ok.body.access_token)).expect(200);
            expect(me.body).toMatchObject({ email, platformRole: 'ADMIN' });
            expect(me.body).not.toHaveProperty('passwordHash');

            // One-time.
            await request(server()).get(`/admin/invites/${token}`).expect(404);
            await request(server()).post(`/admin/invites/${token}/accept`).send({ password: 'another-pass' }).expect(404);
            await request(server()).post('/admin/auth/login').send({ email, password: STAFF_TEST_PASSWORD }).expect(201);
        });

        it('wrong token → 404', async () => {
            await request(server()).get(`/admin/invites/${'x'.repeat(43)}`).expect(404);
            await request(server()).post(`/admin/invites/${'y'.repeat(43)}/accept`).send({ password: 'password123' }).expect(404);
            await request(server()).get('/admin/invites/short').expect(400);
        });

        it('expired link → 404; reinvite gives a new link and the old one stops working', async () => {
            const email = staffEmail('exp');
            const first = await staffService.invite(email, PlatformRole.SUPPORT);
            const [u] = await dataSource.query('SELECT id FROM users WHERE email = $1', [email]);
            staffIds.push(u.id);
            await dataSource.query("UPDATE staff_invites SET expires_at = now() - interval '1 minute' WHERE user_id = $1", [u.id]);
            await request(server()).get(`/admin/invites/${tokenOf(first.link)}`).expect(404);
            await request(server())
                .post(`/admin/invites/${tokenOf(first.link)}/accept`)
                .send({ password: 'password123' })
                .expect(404);

            const second = await staffService.reinvite(email);
            const third = await staffService.reinvite(email);
            await request(server()).get(`/admin/invites/${tokenOf(second.link)}`).expect(404);
            await request(server()).get(`/admin/invites/${tokenOf(third.link)}`).expect(200);
            expect(await staffService.revokeInvites(email)).toBe(1);
            await request(server()).get(`/admin/invites/${tokenOf(third.link)}`).expect(404);
        });

        it('a member e-mail cannot become staff (separate account)', async () => {
            await expect(staffService.invite(fx.owner.email, PlatformRole.ADMIN)).rejects.toThrow(/member/);
        });

        it('demote: the staff account can no longer sign in or use its token', async () => {
            const tmp = await createStaffUser(app, PlatformRole.ADMIN, 'demote');
            staffIds.push(tmp.id);
            await request(server()).get('/admin/fleet').set(auth(tmp)).expect(200);
            expect((await staffService.demote(tmp.email)).result).toBe('staff-removed');
            await request(server()).get('/admin/fleet').set(auth(tmp)).expect(403);
            await request(server()).post('/admin/auth/login').send({ email: tmp.email, password: STAFF_TEST_PASSWORD }).expect(401);
            await request(server()).post('/auth/login').send({ email: tmp.email, password: STAFF_TEST_PASSWORD }).expect(401);
        });

        it('demote of an old owner+ADMIN row leaves a plain owner', async () => {
            await dataSource.query("UPDATE users SET platform_role = 'ADMIN' WHERE id = $1", [fx.stranger.id]);
            expect((await staffService.demote(fx.stranger.email)).result).toBe('member-cleared');
            const [row] = await dataSource.query('SELECT role, platform_role FROM users WHERE id = $1', [fx.stranger.id]);
            expect(row).toEqual({ role: 'OWNER', platform_role: null });
        });
    });

    describe('guards both ways', () => {
        it('a staff account cannot sign in on /login and its token opens no member endpoint', async () => {
            const res = await request(server())
                .post('/auth/login')
                .send({ email: admin.email, password: STAFF_TEST_PASSWORD })
                .expect(403);
            expect(res.body.message).toMatch(/\/admin/);
            for (const path of ['/auth/me', '/pets', '/bookings', '/devices', '/chat/conversations']) {
                await request(server()).get(path).set(auth(admin)).expect(403);
            }
            await request(server())
                .post('/pets')
                .set(auth(admin))
                .send({ name: 'Бім', species: 'dog' })
                .expect(403);
            await request(server()).post('/services').set(auth(admin)).send({ serviceType: ServiceType.WALKING }).expect(403);
            // No public profile either.
            await request(server()).get(`/users/${admin.id}`).expect(404);
            await request(server()).get(`/users/${fx.owner.id}`).expect(200);
        });

        it('a member cannot sign in on /admin and its token opens no admin endpoint', async () => {
            await request(server()).post('/admin/auth/login').send({ email: fx.owner.email, password: 'password123' }).expect(401);
            for (const path of ['/admin/auth/me', '/admin/fleet', '/admin/events', '/admin/users', '/admin/devices']) {
                await request(server()).get(path).set(auth(fx.owner)).expect(403);
            }
            for (const path of ['/admin/auth/me', '/admin/fleet', '/admin/users']) {
                await request(server()).get(path).expect(401);
            }
        });

        it('refresh tokens stay on their side', async () => {
            const staff = await request(server())
                .post('/admin/auth/login')
                .send({ email: admin.email, password: STAFF_TEST_PASSWORD })
                .expect(201);
            await request(server()).post('/auth/refresh').send({ refresh_token: staff.body.refresh_token }).expect(401);
            await request(server()).post('/admin/auth/refresh').send({ refresh_token: staff.body.refresh_token }).expect(201);
        });

        it('support: no users list, cannot add devices', async () => {
            await request(server()).get('/admin/users').set(auth(support)).expect(403);
            await request(server())
                .post('/admin/fleet')
                .set(auth(support))
                .send({ type: DeviceType.PHONE, protocol: DeviceProtocol.OSMAND, name: 'p', externalId: uid() })
                .expect(403);
        });
    });

    describe('own devices like Traccar', () => {
        let trackerId: string;
        let phoneId: string;
        const trackerExt = uid();
        const phoneExt = uid();
        const start = Date.UTC(2026, 10, 10, 8, 0, 0);

        beforeAll(() => {
            externalIds.push(trackerExt, phoneExt);
        });

        it('admin adds a research tracker and a phone (no pet, no caretaker profile)', async () => {
            const t = await request(server())
                .post('/admin/fleet')
                .set(auth(admin))
                .send({ type: DeviceType.TRACKER, protocol: DeviceProtocol.TLT2H, name: 'research-mt710', externalId: trackerExt })
                .expect(201);
            expect(t.body).toMatchObject({ relation: 'OWNER', externalId: trackerExt, canSendCustomCommands: true, lastPoint: null });
            trackerId = t.body.id;
            const p = await request(server())
                .post('/admin/fleet')
                .set(auth(admin))
                .send({ type: DeviceType.PHONE, protocol: DeviceProtocol.OSMAND, name: 'research-phone', externalId: phoneExt })
                .expect(201);
            phoneId = p.body.id;
            await request(server())
                .post('/admin/fleet')
                .set(auth(admin))
                .send({ type: DeviceType.PHONE, protocol: DeviceProtocol.OSMAND, name: 'dup', externalId: phoneExt })
                .expect(409);
            await request(server()).post('/admin/fleet').set(auth(admin)).send({ type: 'WATCH' }).expect(400);
        });

        it('overview: own devices with status and the last point', async () => {
            const positions = app.get(DevicePositionsRepository);
            const rows = Array.from({ length: 120 }, (_, i) => {
                const t = new Date(start + i * 10_000);
                const p = emptyPosition(t, t);
                p.latitude = LAT + i * 0.0001;
                p.longitude = LNG;
                p.valid = i % 10 !== 0;
                p.speedKnots = 2;
                p.batteryLevel = 90 - Math.floor(i / 10);
                return p;
            });
            await positions.insertMany(trackerId, PositionSource.RECEIVER, rows);
            const list = await request(server()).get('/admin/fleet?scope=own').set(auth(admin)).expect(200);
            const t = list.body.find((d: { id: string }) => d.id === trackerId);
            expect(t.status).toHaveProperty('online');
            expect(t.lastPoint).toMatchObject({ fixTime: new Date(start + 119 * 10_000).toISOString() });
            expect(list.body.map((d: { id: string }) => d.id)).toContain(phoneId);
        });

        it('others: the owner’s tracker without coordinates and with a masked number', async () => {
            const ext = uid();
            externalIds.push(ext);
            const id = await registerTracker(app, fx.owner.id, ext, fx.petId);
            const list = await request(server()).get('/admin/fleet?scope=others').set(auth(admin)).expect(200);
            const d = list.body.find((x: { id: string }) => x.id === id);
            expect(d).toMatchObject({ relation: 'STAFF', canSeePositions: false, lastPoint: null, ownerEmail: fx.owner.email });
            expect(d.externalId).not.toBe(ext);
            expect(JSON.stringify(d)).not.toMatch(/latitude|longitude/);
            expect(list.body.map((x: { id: string }) => x.id)).not.toContain(trackerId);
        });

        it('route for an arbitrary period and the points table with paging', async () => {
            const range = { from: new Date(start - 60_000).toISOString(), to: new Date(start + 3600_000).toISOString() };
            const track = await request(server()).get(`/admin/fleet/${trackerId}/track`).query(range).set(auth(admin)).expect(200);
            expect(track.body.totalPoints).toBe(120);

            const p2 = await request(server())
                .get(`/admin/fleet/${trackerId}/positions`)
                .query({ ...range, page: 2, pageSize: 50 })
                .set(auth(admin))
                .expect(200);
            expect(p2.body).toMatchObject({ total: 120, page: 2, pageSize: 50 });
            expect(p2.body.rows).toHaveLength(50);
            expect(p2.body.rows[0]).toMatchObject({
                fixTime: new Date(start + 50 * 10_000).toISOString(),
                gpsValid: false,
                speedKmh: 3.7,
                batteryLevel: 85,
            });
            const p3 = await request(server())
                .get(`/admin/fleet/${trackerId}/positions`)
                .query({ ...range, page: 3, pageSize: 50 })
                .set(auth(admin))
                .expect(200);
            expect(p3.body.rows).toHaveLength(20);

            await request(server())
                .get(`/admin/fleet/${trackerId}/positions`)
                .query({ from: range.to, to: range.from })
                .set(auth(admin))
                .expect(400);
            await request(server())
                .get(`/admin/fleet/${trackerId}/track`)
                .query({ from: '2026-01-01T00:00:00Z', to: '2026-06-01T00:00:00Z' })
                .set(auth(admin))
                .expect(400);
        });

        it('CSV export of the period, streamed', async () => {
            const res = await request(server())
                .get(`/admin/fleet/${trackerId}/positions.csv`)
                .query({ from: new Date(start).toISOString(), to: new Date(start + 3600_000).toISOString() })
                .set(auth(admin))
                .buffer(true)
                .parse((r, cb) => {
                    let data = '';
                    r.setEncoding('utf8');
                    r.on('data', (c: string) => (data += c));
                    r.on('end', () => cb(null, data));
                })
                .expect(200);
            expect(res.headers['content-type']).toMatch(/text\/csv/);
            expect(res.headers['content-disposition']).toMatch(/attachment; filename="research-mt710_2026-11-10_2026-11-10\.csv"/);
            const lines = (res.body as string).trim().split('\n');
            expect(lines[0]).toBe(POSITIONS_CSV_HEADER);
            expect(lines).toHaveLength(121);
            expect(lines[1].split(',')).toEqual([
                new Date(start).toISOString(),
                new Date(start).toISOString(),
                '49.8',
                '24',
                '3.7',
                '',
                '',
                '',
                '90',
                '',
                'false',
                '',
                'RECEIVER',
            ]);
        });

        it('preset and custom commands; the custom one is stored with who sent it', async () => {
            const presets = await request(server()).get(`/admin/fleet/${trackerId}/command-presets`).set(auth(admin)).expect(200);
            expect(presets.body.map((p: { type: string }) => p.type).sort()).toEqual(['START_WALK', 'STOP_WALK', 'WALK_60_MIN']);
            await request(server()).post(`/admin/fleet/${trackerId}/commands`).set(auth(admin)).send({ type: 'START_WALK' }).expect(201);
            const custom = await request(server())
                .post(`/admin/fleet/${trackerId}/commands`)
                .set(auth(admin))
                .send({ type: 'CUSTOM', text: 'GPSON,1' })
                .expect(201);
            // Not connected now → waits in the queue.
            expect(custom.body).toMatchObject({ type: 'CUSTOM', text: 'GPSON,1', status: 'PENDING' });
            const [row] = await dataSource.query('SELECT requested_by FROM device_commands WHERE id = $1', [custom.body.id]);
            expect(row.requested_by).toBe(admin.id);
            await request(server())
                .post(`/admin/fleet/${trackerId}/commands`)
                .set(auth(admin))
                .send({ type: 'CUSTOM', text: 'КОМАНДА' })
                .expect(400);
            await request(server())
                .post(`/admin/fleet/${trackerId}/commands`)
                .set(auth(admin))
                .send({ type: 'CUSTOM', text: 'A'.repeat(101) })
                .expect(400);
            // A phone takes no commands.
            await request(server()).post(`/admin/fleet/${phoneId}/commands`).set(auth(admin)).send({ type: 'START_WALK' }).expect(400);
            const list = await request(server()).get(`/admin/fleet/${trackerId}/commands`).set(auth(admin)).expect(200);
            expect(list.body.map((c: { text: string }) => c.text)).toEqual(expect.arrayContaining(['GPSON,1', 'MODE,1,10']));
        });

        it('events: offline + low battery open, unread until read, resolve when the state recovers', async () => {
            const events = app.get(DeviceEventsService);
            const now = new Date();
            await dataSource.query(
                `INSERT INTO device_states (device_id, last_seen_at, last_fix_received_at, battery_level)
                 VALUES ($1, $2, $2, 10)
                 ON CONFLICT (device_id) DO UPDATE SET last_seen_at = $2, last_fix_received_at = $2, battery_level = 10`,
                [trackerId, new Date(now.getTime() - 45 * 60_000)],
            );
            const r1 = await events.run(now, [trackerId]);
            expect(r1.opened).toBe(2);
            // Repeated runs do not duplicate open events.
            expect((await events.run(now, [trackerId])).opened).toBe(0);

            const count = await request(server()).get('/admin/events/unread-count').set(auth(admin)).expect(200);
            expect(count.body.count).toBeGreaterThanOrEqual(2);
            const list = await request(server()).get('/admin/events?unreadOnly=true').set(auth(admin)).expect(200);
            const mine = list.body.filter((e: { deviceId: string }) => e.deviceId === trackerId);
            expect(mine.map((e: { type: string }) => e.type).sort()).toEqual([DeviceEventType.LOW_BATTERY, DeviceEventType.OFFLINE]);
            expect(mine[0]).toMatchObject({ read: false, ownDevice: true, resolvedAt: null, deviceName: 'research-mt710' });
            expect(JSON.stringify(list.body)).not.toMatch(/latitude|longitude/);

            const dev = await request(server()).get(`/admin/fleet/${trackerId}`).set(auth(admin)).expect(200);
            expect(dev.body.unreadEvents).toBe(2);

            // Another staff account has its own read state; a member sees no admin events.
            await request(server()).get('/admin/events').set(auth(fx.owner)).expect(403);
            await request(server())
                .post('/admin/events/read')
                .set(auth(admin))
                .send({ ids: [mine[0].id] })
                .expect(200);
            const after = await request(server()).get(`/admin/events?deviceId=${trackerId}`).set(auth(admin)).expect(200);
            expect(after.body.filter((e: { read: boolean }) => e.read)).toHaveLength(1);
            await request(server()).post('/admin/events/read').set(auth(admin)).send({}).expect(200);
            const zero = await request(server()).get(`/admin/events?deviceId=${trackerId}&unreadOnly=true`).set(auth(admin)).expect(200);
            expect(zero.body).toHaveLength(0);

            await dataSource.query(
                'UPDATE device_states SET last_seen_at = $2, last_fix_received_at = $2, battery_level = 90 WHERE device_id = $1',
                [trackerId, now],
            );
            const r2 = await events.run(new Date(now.getTime() + 1000), [trackerId]);
            expect(r2.resolved).toBe(2);
            const done = await request(server()).get(`/admin/events?deviceId=${trackerId}`).set(auth(admin)).expect(200);
            expect(done.body.every((e: { resolvedAt: string | null }) => e.resolvedAt !== null)).toBe(true);
        });

        it('events: a caretaker phone silent during an active walk (reusable for [M])', async () => {
            const ext = uid();
            externalIds.push(ext);
            const phone = await request(server())
                .post('/devices')
                .set(auth(fx.caretaker))
                .send({ type: DeviceType.PHONE, protocol: DeviceProtocol.OSMAND, name: 'sitter-phone', externalId: ext })
                .expect(201);
            const { bookingId, sessionId } = await createInProgressBooking(app, dataSource, fx, ServiceType.WALKING);
            await request(server()).post(`/tracking/sessions/${sessionId}/walk-segments`).set(auth(fx.caretaker)).expect(201);
            const events = app.get(DeviceEventsService);
            const soon = await events.run(new Date(Date.now() + 60_000), [phone.body.id]);
            expect(soon.opened).toBe(0);
            await events.run(new Date(Date.now() + 10 * 60_000), [phone.body.id]);
            const all = await request(server())
                .get(`/admin/events?scope=all&deviceId=${phone.body.id}`)
                .set(auth(admin))
                .expect(200);
            expect(all.body).toHaveLength(1);
            expect(all.body[0]).toMatchObject({
                type: DeviceEventType.PHONE_SILENT_DURING_WALK,
                bookingId,
                ownDevice: false,
            });
        });
    });

    describe('users', () => {
        it('list with search and counts; card with pets and bookings', async () => {
            const list = await request(server())
                .get('/admin/users')
                .query({ search: fx.owner.email })
                .set(auth(admin))
                .expect(200);
            expect(list.body.total).toBe(1);
            const u = list.body.items[0];
            expect(u).toMatchObject({ id: fx.owner.id, role: 'OWNER', platformRole: null });
            expect(u.devicesCount).toBeGreaterThanOrEqual(1);
            expect(u.bookingsCount).toBeGreaterThanOrEqual(1);
            expect(u).not.toHaveProperty('passwordHash');

            const card = await request(server()).get(`/admin/users/${fx.owner.id}`).set(auth(admin)).expect(200);
            expect(card.body.petsCount).toBe(1);
            expect(card.body.bookingsAsOwner).toBeGreaterThanOrEqual(1);
            expect(card.body.devices[0].externalIdMasked).toMatch(/^…/);

            const staffCard = await request(server()).get(`/admin/users/${support.id}`).set(auth(admin)).expect(200);
            expect(staffCard.body).toMatchObject({ role: null, platformRole: 'SUPPORT', invitePending: false });

            await request(server()).get('/admin/users/00000000-0000-4000-8000-000000000000').set(auth(admin)).expect(404);
            await request(server()).get('/admin/users?pageSize=1000').set(auth(admin)).expect(400);
        });
    });
});
