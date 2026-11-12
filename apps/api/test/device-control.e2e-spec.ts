import { INestApplication } from '@nestjs/common';
import { DataSource } from 'typeorm';
import * as request from 'supertest';
import { connect, Socket } from 'net';
import { DeviceCommandStatus, DeviceCommandType, DeviceProtocol, DeviceType, PlatformRole } from '@pet-care/shared';
import { ReceiverServer } from '../src/modules/devices/receiver/receiver.server';
import { Tlt2hAdapter } from '../src/modules/devices/receiver/tlt2h.adapter';
import { DeviceImportService } from '../src/modules/devices/import/device-import.service';
import { receiverExportSql } from '../src/modules/devices/import/vps-export';
import {
    cleanupTrackingFixture,
    createE2eApp,
    createStaffUser,
    createTrackingFixture,
    registerTracker,
    setPlatformRole,
    TestUser,
    TrackingFixture,
} from './utils/tracking-fixture';

// Synthetic data only: a made-up numeric IMEI and a spot near Lviv (49.8, 24.0).
const imei = (): string => `86${String(Date.now()).slice(-7)}${String(Math.floor(Math.random() * 1e6)).padStart(6, '0')}`;
const FIX_TIME = '2026-11-11T08:30:00.000Z';
const fixFrame = (id: string): string =>
    [`#${id}#MT710#0000#AUTO#1`, '#4106#$GPRMC,083000.00,A,4948.0000,N,02400.0000,E,0.50,90.00,111126,,,A*6B', '##', ''].join(
        '\r\n',
    );
const noFixFrame = (id: string): string =>
    [`#${id}#MT710#0000#AUTO#1`, '#39#262,03,8CE6,A672$GPRMC,115419.00,V,,,,,,,050180,,,A*7D', '##', ''].join('\r\n');

/** Simulated MT710 over TCP: records every byte the server writes back. */
class Mt710Simulator {
    received = '';
    private socket!: Socket;

    async connect(port: number): Promise<void> {
        await new Promise<void>((resolve, reject) => {
            this.socket = connect(port, '127.0.0.1', () => resolve());
            this.socket.on('error', reject);
        });
        this.socket.setEncoding('latin1');
        this.socket.on('data', (d: string) => (this.received += d));
    }

    send(text: string): void {
        this.socket.write(text, 'latin1');
    }

    close(): Promise<void> {
        return new Promise((resolve) => {
            this.socket.once('close', () => resolve());
            this.socket.end();
        });
    }
}

async function waitFor(check: () => boolean | Promise<boolean>, timeoutMs = 5000): Promise<void> {
    const start = Date.now();
    while (!(await check())) {
        if (Date.now() - start > timeoutMs) throw new Error('timeout');
        await new Promise((r) => setTimeout(r, 25));
    }
}

/** A status / command body must never carry coordinates. */
function expectNoCoordinates(body: unknown): void {
    expect(JSON.stringify(body)).not.toMatch(/lat|lng|lon|coord|geog/i);
}

describe('Device control: commands, status, last position (e2e)', () => {
    let app: INestApplication;
    let dataSource: DataSource;
    let fx: TrackingFixture;
    let port: number;
    let trackerId: string;
    let admin: TestUser;
    let externalId: string;
    const mt710 = new Mt710Simulator();

    beforeAll(async () => {
        app = await createE2eApp();
        dataSource = app.get(DataSource);
        fx = await createTrackingFixture(app, 'devctl');
        // The receiver never binds its real ports in e2e; run the MT710 adapter on an ephemeral port.
        port = await app.get(ReceiverServer).start(new Tlt2hAdapter(), 0);
        externalId = imei();
        // Owners claim catalog trackers by code; the CLI `add` path registers one directly.
        trackerId = await registerTracker(app, fx.owner.id, externalId, fx.petId);
        admin = await createStaffUser(app, PlatformRole.ADMIN, 'devctl');
    });

    afterAll(async () => {
        await cleanupTrackingFixture(dataSource, fx);
        if (admin) await dataSource.query('DELETE FROM users WHERE id = $1', [admin.id]);
        await app.close();
    });

    const server = () => app.getHttpServer();
    const auth = (token: string) => ({ Authorization: `Bearer ${token}` });

    describe('POST /devices/:id/commands', () => {
        it('401 without a token', async () => {
            await request(server()).post(`/devices/${trackerId}/commands`).send({ type: 'START_WALK' }).expect(401);
        });

        it('403 for someone else’s device', async () => {
            await request(server())
                .post(`/devices/${trackerId}/commands`)
                .set(auth(fx.stranger.token))
                .send({ type: DeviceCommandType.START_WALK })
                .expect(403);
        });

        it('404 for an unknown device, 400 for an unknown command type', async () => {
            await request(server())
                .post('/devices/00000000-0000-4000-8000-000000000000/commands')
                .set(auth(fx.owner.token))
                .send({ type: DeviceCommandType.START_WALK })
                .expect(404);
            await request(server())
                .post(`/devices/${trackerId}/commands`)
                .set(auth(fx.owner.token))
                .send({ type: 'SELF_DESTRUCT' })
                .expect(400);
        });

        it('403 for a custom command from a non-admin', async () => {
            await request(server())
                .post(`/devices/${trackerId}/commands`)
                .set(auth(fx.owner.token))
                .send({ type: DeviceCommandType.CUSTOM, text: 'RCONF,1' })
                .expect(403);
        });

        it('400 for a phone (it takes no commands)', async () => {
            const phone = await request(server())
                .post('/devices')
                .set(auth(fx.caretaker.token))
                .send({ type: DeviceType.PHONE, protocol: DeviceProtocol.OSMAND, name: 'phone', externalId: `TEST${Date.now()}` })
                .expect(201);
            await request(server())
                .post(`/devices/${phone.body.id}/commands`)
                .set(auth(fx.caretaker.token))
                .send({ type: DeviceCommandType.START_WALK })
                .expect(400);
        });

        it('queues Start walk while the tracker is offline', async () => {
            const res = await request(server())
                .post(`/devices/${trackerId}/commands`)
                .set(auth(fx.owner.token))
                .send({ type: DeviceCommandType.START_WALK })
                .expect(201);
            expect(res.body).toMatchObject({ type: 'START_WALK', text: 'MODE,1,10', status: 'PENDING', sentAt: null });
        });
    });

    describe('status before the tracker connects', () => {
        it('offline, nothing received, last command pending, no coordinates', async () => {
            const res = await request(server()).get(`/devices/${trackerId}/status`).set(auth(fx.owner.token)).expect(200);
            expect(res.body).toMatchObject({
                deviceId: trackerId,
                online: false,
                connected: false,
                lastMessageAt: null,
                lastFixAt: null,
                waitingForGps: false,
                signal: null,
                lastCommand: { type: 'START_WALK', status: 'PENDING' },
            });
            expectNoCoordinates(res.body);
        });

        it('404 for the last position while there is none; 403 for a stranger', async () => {
            await request(server()).get(`/devices/${trackerId}/position`).set(auth(fx.owner.token)).expect(404);
            await request(server()).get(`/devices/${trackerId}/status`).set(auth(fx.stranger.token)).expect(403);
            await request(server()).get(`/devices/${trackerId}/position`).set(auth(fx.stranger.token)).expect(403);
            await request(server()).get(`/devices/${trackerId}/status`).expect(401);
        });
    });

    describe('simulated MT710 connects', () => {
        it('receives the queued command with the exact bytes after its first frame', async () => {
            await mt710.connect(port);
            mt710.send(fixFrame(externalId));
            await waitFor(() => mt710.received === 'MODE,1,10');
            await waitFor(async () => {
                const res = await request(server()).get(`/devices/${trackerId}/commands`).set(auth(fx.owner.token));
                return res.body[0]?.status === DeviceCommandStatus.SENT;
            });
        });

        it('marks the command acknowledged on the tracker’s REPLY', async () => {
            mt710.send(`#${externalId}#REPLY#MODE,1,10,OK##\r\n`);
            await waitFor(async () => {
                const res = await request(server()).get(`/devices/${trackerId}/commands`).set(auth(fx.owner.token));
                return res.body[0]?.acknowledgedAt !== null;
            });
        });

        it('status: online, connected, last fix time, battery — still no coordinates', async () => {
            const res = await request(server()).get(`/devices/${trackerId}/status`).set(auth(fx.owner.token)).expect(200);
            expect(res.body).toMatchObject({
                online: true,
                connected: true,
                lastFixAt: FIX_TIME,
                batteryVoltage: 4.106,
                waitingForGps: false,
                lastCommand: { text: 'MODE,1,10', status: 'SENT' },
            });
            expect(res.body.lastMessageAt).not.toBeNull();
            expectNoCoordinates(res.body);
        });

        it('sends a command at once while connected (Walk 60 min)', async () => {
            const res = await request(server())
                .post(`/devices/${trackerId}/commands`)
                .set(auth(fx.owner.token))
                .send({ type: DeviceCommandType.WALK_60_MIN })
                .expect(201);
            expect(res.body.status).toBe('SENT');
            await waitFor(() => mt710.received === 'MODE,1,10LOCK,10,60');
        });

        it('a legacy owner with an old platform role is a plain member: no custom command', async () => {
            await setPlatformRole(dataSource, fx.owner.id, 'ADMIN');
            await request(server())
                .post(`/devices/${trackerId}/commands`)
                .set(auth(fx.owner.token))
                .send({ type: DeviceCommandType.CUSTOM, text: 'RCONF,1' })
                .expect(403);
            await setPlatformRole(dataSource, fx.owner.id, null);
        });

        it('a staff admin sends a custom command from the admin panel; who and what is stored', async () => {
            const res = await request(server())
                .post(`/admin/fleet/${trackerId}/commands`)
                .set(auth(admin.token))
                .send({ type: DeviceCommandType.CUSTOM, text: 'RCONF,1' })
                .expect(201);
            expect(res.body).toMatchObject({ type: 'CUSTOM', text: 'RCONF,1', status: 'SENT' });
            await waitFor(() => mt710.received.endsWith('RCONF,1'));
            const [row] = await dataSource.query('SELECT requested_by, type, text FROM device_commands WHERE id = $1', [res.body.id]);
            expect(row).toEqual({ requested_by: admin.id, type: 'CUSTOM', text: 'RCONF,1' });
        });

        it('status shows "waiting for GPS" after messages without a fix', async () => {
            mt710.send(noFixFrame(externalId));
            await waitFor(async () => {
                const res = await request(server()).get(`/devices/${trackerId}/status`).set(auth(fx.owner.token));
                return res.body.waitingForGps === true;
            });
        });

        it('owner gets the last position from the separate endpoint', async () => {
            const res = await request(server()).get(`/devices/${trackerId}/position`).set(auth(fx.owner.token)).expect(200);
            expect(res.body.fixTime).toBe(FIX_TIME);
            expect(res.body.latitude).toBeCloseTo(49.8, 5);
            expect(res.body.longitude).toBeCloseTo(24.0, 5);
        });

        it('after disconnecting: not connected, new commands wait in the queue', async () => {
            await mt710.close();
            await waitFor(async () => {
                const res = await request(server()).get(`/devices/${trackerId}/status`).set(auth(fx.owner.token));
                return res.body.connected === false;
            });
            const res = await request(server())
                .post(`/devices/${trackerId}/commands`)
                .set(auth(fx.owner.token))
                .send({ type: DeviceCommandType.STOP_WALK })
                .expect(201);
            expect(res.body).toMatchObject({ text: 'MODE,0,60,1', status: 'PENDING' });
            const list = await request(server()).get(`/devices/${trackerId}/commands`).set(auth(fx.owner.token)).expect(200);
            expect(list.body.map((c: { status: string }) => c.status)).toEqual(['PENDING', 'SENT', 'SENT', 'SENT']);
        });
    });

    describe('VPS → local pull (OI-069)', () => {
        // The export SQL runs on the VPS through `ssh … psql -c "COPY (…) TO STDOUT"`. Here the same
        // SELECT runs on the e2e database and its rows are turned into the CSV psql would print.
        const exportCsv = async (since: Date): Promise<string> => {
            const select = receiverExportSql(since).replace(/^COPY \(/, '').replace(/\) TO STDOUT WITH \(FORMAT csv\)$/, '');
            const rows = (await dataSource.query(`SELECT * FROM (${select}) x`)) as Array<Record<string, unknown>>;
            const cell = (v: unknown): string =>
                v === null ? '' : typeof v === 'boolean' ? (v ? 't' : 'f') : `"${String(v).replace(/"/g, '""')}"`;
            return rows.map((r) => Object.values(r).map(cell).join(',')).join('\n');
        };

        it('exports RECEIVER rows and imports them idempotently, matched by external id', async () => {
            const csv = await exportCsv(new Date('2026-11-01T00:00:00Z'));
            const ours = csv.split('\n').filter((l) => l.includes(externalId));
            expect(ours).toHaveLength(1);
            expect(ours[0]).toContain(`"${FIX_TIME}"`);

            // Pretend the local database does not have the point yet.
            await dataSource.query('DELETE FROM device_positions WHERE device_id = $1', [trackerId]);
            const importer = app.get(DeviceImportService);
            const unknownId = '860000000000999';
            const foreign = ours[0].replace(externalId, unknownId);
            const first = await importer.importReceiverExport([ours[0], foreign, 'garbage'].join('\n'));
            expect(first.results).toHaveLength(1);
            expect(first.results[0]).toMatchObject({ source: 'RECEIVER', inserted: 1, firstFix: FIX_TIME });
            expect(first.unknown).toEqual([{ device: '…0999', rows: 1 }]);
            expect(first.unreadable).toBe(1);

            const again = await importer.importReceiverExport(ours[0]);
            expect(again.results[0]).toMatchObject({ inserted: 0, alreadyStored: 1 });

            const pos = await request(server()).get(`/devices/${trackerId}/position`).set(auth(fx.owner.token)).expect(200);
            expect(pos.body.latitude).toBeCloseTo(49.8, 5);
            expect(pos.body.longitude).toBeCloseTo(24.0, 5);
        });
    });
});
