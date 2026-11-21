import { ForbiddenException, INestApplication } from '@nestjs/common';
import { DataSource } from 'typeorm';
import * as request from 'supertest';
import { connect, Socket } from 'net';
import { BookingStatus, DeviceCommandStatus, DeviceCommandType, ServiceType } from '@pet-care/shared';
import { ReceiverServer } from '../src/modules/devices/receiver/receiver.server';
import { Tlt2hAdapter } from '../src/modules/devices/receiver/tlt2h.adapter';
import { DeviceAccessService } from '../src/modules/devices/access/device-access.service';
import { DeviceCommandsService } from '../src/modules/devices/control/device-commands.service';
import {
    cleanupTrackingFixture,
    createE2eApp,
    createInProgressBooking,
    createTrackingFixture,
    registerTracker,
    TestUser,
    TrackingFixture,
} from './utils/tracking-fixture';

// Synthetic data only: a made-up numeric IMEI and a spot near Lviv (49.8, 24.0).
const imei = (): string => `86${String(Date.now()).slice(-7)}${String(Math.floor(Math.random() * 1e6)).padStart(6, '0')}`;
const fixFrame = (id: string): string =>
    [`#${id}#MT710#0000#AUTO#1`, '#4106#$GPRMC,083000.00,A,4948.0000,N,02400.0000,E,0.50,90.00,111126,,,A*6B', '##', ''].join(
        '\r\n',
    );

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

describe('OI-192 walk mode on walk start/end, OI-191 toilet events per walk (e2e)', () => {
    let app: INestApplication;
    let dataSource: DataSource;
    let fx: TrackingFixture;
    let bare: TrackingFixture;
    let port: number;
    let trackerId: string;
    let externalId: string;
    const mt710 = new Mt710Simulator();

    const server = () => app.getHttpServer();
    const auth = (u: TestUser) => ({ Authorization: `Bearer ${u.token}` });
    const startWalk = async (f: TrackingFixture, sessionId: string): Promise<string> =>
        (await request(server()).post(`/tracking/sessions/${sessionId}/walk-segments`).set(auth(f.caretaker)).expect(201))
            .body.id as string;
    const endWalk = (f: TrackingFixture, segmentId: string) =>
        request(server()).patch(`/tracking/walk-segments/${segmentId}/complete`).set(auth(f.caretaker)).expect(200);
    const commandsOf = (segmentId: string) =>
        dataSource.query<{ type: string; status: string; device_id: string; requested_by: string | null }[]>(
            'SELECT type, status, device_id, requested_by FROM device_commands WHERE walk_segment_id = $1 ORDER BY created_at',
            [segmentId],
        );

    /** Caretaker starts the return, both confirm it: the booking is COMPLETED and `completeSession` runs. */
    const completeBooking = async (f: TrackingFixture, bookingId: string): Promise<void> => {
        await request(server())
            .patch(`/bookings/${bookingId}/status`)
            .set(auth(f.caretaker))
            .send({ status: BookingStatus.RETURN_PENDING })
            .expect(200);
        await request(server()).post(`/bookings/${bookingId}/confirm-return`).set(auth(f.caretaker)).expect(201);
        const res = await request(server()).post(`/bookings/${bookingId}/confirm-return`).set(auth(f.owner)).expect(201);
        expect(res.body.status).toBe(BookingStatus.COMPLETED);
    };
    const segmentStatus = async (segmentId: string): Promise<string> =>
        (await dataSource.query<{ status: string }[]>('SELECT status FROM walk_segments WHERE id = $1', [segmentId]))[0]
            .status;

    beforeAll(async () => {
        app = await createE2eApp();
        dataSource = app.get(DataSource);
        fx = await createTrackingFixture(app, 'walkauto');
        bare = await createTrackingFixture(app, 'walkauto-bare');
        port = await app.get(ReceiverServer).start(new Tlt2hAdapter(), 0);
        externalId = imei();
        trackerId = await registerTracker(app, fx.owner.id, externalId, fx.petId, 'Нашийник Рекса');
    });

    afterEach(() => jest.restoreAllMocks());

    afterAll(async () => {
        await mt710.close().catch(() => undefined);
        await cleanupTrackingFixture(dataSource, fx);
        await cleanupTrackingFixture(dataSource, bare);
        await app.close();
    });

    describe('tracker asleep (no connection)', () => {
        let sessionId: string;
        let segmentId: string;

        beforeAll(async () => {
            ({ sessionId } = await createInProgressBooking(app, dataSource, fx, ServiceType.PET_SITTING));
        });

        it('«Почати прогулянку» queues START_WALK for the pet’s tracker, linked to the walk', async () => {
            segmentId = await startWalk(fx, sessionId);
            const rows = await commandsOf(segmentId);
            expect(rows).toEqual([
                {
                    type: DeviceCommandType.START_WALK,
                    status: DeviceCommandStatus.PENDING,
                    device_id: trackerId,
                    requested_by: fx.caretaker.id,
                },
            ]);
        });

        it('caretaker and owner see the command on the walk card; a stranger gets 403', async () => {
            for (const u of [fx.caretaker, fx.owner]) {
                const res = await request(server())
                    .get(`/tracking/walk-segments/${segmentId}/tracker-commands`)
                    .set(auth(u))
                    .expect(200);
                expect(res.body).toHaveLength(1);
                expect(res.body[0].deviceName).toBe('Нашийник Рекса');
                expect(res.body[0].command).toMatchObject({ type: 'START_WALK', status: 'PENDING', text: 'MODE,1,10' });
                expect(JSON.stringify(res.body)).not.toContain(externalId.slice(0, 8));
            }
            await request(server())
                .get(`/tracking/walk-segments/${segmentId}/tracker-commands`)
                .set(auth(fx.stranger))
                .expect(403);
        });

        it('«Завершити прогулянку» queues STOP_WALK', async () => {
            await endWalk(fx, segmentId);
            const rows = await commandsOf(segmentId);
            expect(rows.map((r) => r.type)).toEqual([DeviceCommandType.START_WALK, DeviceCommandType.STOP_WALK]);
        });
    });

    describe('tracker connected', () => {
        let sessionId: string;

        beforeAll(async () => {
            ({ sessionId } = await createInProgressBooking(app, dataSource, fx, ServiceType.PET_SITTING));
            await mt710.connect(port);
            mt710.received = '';
            mt710.send(fixFrame(externalId));
            // The frame binds the connection and flushes the commands still queued from the walk above.
            await waitFor(() => mt710.received.includes('MODE,0,60,1'));
            mt710.received = '';
        });

        it('START_WALK is written at once, the reply is shown as acknowledged, STOP_WALK follows on finish', async () => {
            const segmentId = await startWalk(fx, sessionId);
            await waitFor(() => mt710.received === 'MODE,1,10');
            mt710.send(`#${externalId}#REPLY#MODE,OK##\r\n`);
            await waitFor(async () => {
                const res = await request(server())
                    .get(`/tracking/walk-segments/${segmentId}/tracker-commands`)
                    .set(auth(fx.caretaker));
                return res.body[0]?.command.status === 'SENT' && res.body[0]?.command.acknowledgedAt !== null;
            });

            mt710.received = '';
            await endWalk(fx, segmentId);
            await waitFor(() => mt710.received === 'MODE,0,60,1');
        });
    });

    describe('OI-196: START_WALK written into a stale connection is resent after the tracker reconnects', () => {
        it('stale socket → new connection → START written again → «MODE,OK» acknowledges it', async () => {
            const { sessionId } = await createInProgressBooking(app, dataSource, fx, ServiceType.PET_SITTING);
            // `mt710` is the current connection, but the tracker no longer listens on it (dead socket).
            mt710.received = '';
            const segmentId = await startWalk(fx, sessionId);
            await waitFor(() => mt710.received === 'MODE,1,10');
            const attemptsOf = async () =>
                (
                    await dataSource.query<{ attempts: number; acknowledged_at: Date | null }[]>(
                        'SELECT attempts, acknowledged_at FROM device_commands WHERE walk_segment_id = $1',
                        [segmentId],
                    )
                )[0];
            expect(await attemptsOf()).toMatchObject({ attempts: 1, acknowledged_at: null });

            // The tracker comes back on a new connection with its next fix.
            const reconnected = new Mt710Simulator();
            await reconnected.connect(port);
            reconnected.send(fixFrame(externalId));
            await waitFor(() => reconnected.received === 'MODE,1,10');
            reconnected.send(`#${externalId}#REPLY#MODE,OK##\r\n`);
            await waitFor(async () => (await attemptsOf()).acknowledged_at !== null);
            expect((await attemptsOf()).attempts).toBe(2);

            const res = await request(server())
                .get(`/tracking/walk-segments/${segmentId}/tracker-commands`)
                .set(auth(fx.owner))
                .expect(200);
            expect(res.body[0].command).toMatchObject({ type: 'START_WALK', status: 'SENT', attempts: 2 });
            expect(res.body[0].command.acknowledgedAt).not.toBeNull();
            // Nothing was written to the stale socket again.
            expect(mt710.received).toBe('MODE,1,10');
            await endWalk(fx, segmentId);
            await waitFor(() => reconnected.received === 'MODE,1,10MODE,0,60,1');
            await reconnected.close();
        });
    });

    it('401 without a token, 404 for an unknown walk', async () => {
        const unknown = '00000000-0000-4000-8000-000000000000';
        await request(server()).get(`/tracking/walk-segments/${unknown}/tracker-commands`).expect(401);
        await request(server()).get(`/tracking/walk-segments/${unknown}/tracker-commands`).set(auth(fx.owner)).expect(404);
        await request(server()).get(`/tracking/segments/${unknown}/toilet-events`).set(auth(fx.owner)).expect(404);
    });

    describe('skips, never blocks', () => {
        it('no tracker on the pet: the walk starts and ends, no command', async () => {
            const { sessionId } = await createInProgressBooking(app, dataSource, bare, ServiceType.PET_SITTING);
            const segmentId = await startWalk(bare, sessionId);
            await endWalk(bare, segmentId);
            expect(await commandsOf(segmentId)).toEqual([]);
        });

        it('no SEND_COMMAND access: the walk starts, no command, no STOP later', async () => {
            const { sessionId } = await createInProgressBooking(app, dataSource, fx, ServiceType.PET_SITTING);
            jest.spyOn(app.get(DeviceAccessService), 'require').mockRejectedValue(new ForbiddenException());
            const segmentId = await startWalk(fx, sessionId);
            jest.restoreAllMocks();
            await endWalk(fx, segmentId);
            expect(await commandsOf(segmentId)).toEqual([]);
        });

        it('enqueue throws: the walk still starts (201) and ends; no STOP without an automatic START', async () => {
            const { sessionId } = await createInProgressBooking(app, dataSource, fx, ServiceType.PET_SITTING);
            jest.spyOn(app.get(DeviceCommandsService), 'enqueue').mockRejectedValue(new Error('db down'));
            const segmentId = await startWalk(fx, sessionId);
            jest.restoreAllMocks();
            const active = await dataSource.query<{ status: string }[]>('SELECT status FROM walk_segments WHERE id = $1', [
                segmentId,
            ]);
            expect(active[0].status).toBe('ACTIVE');
            await endWalk(fx, segmentId);
            expect(await commandsOf(segmentId)).toEqual([]);
        });

        it('another running walk still uses the tracker: no STOP_WALK on finish', async () => {
            const first = await createInProgressBooking(app, dataSource, fx, ServiceType.PET_SITTING);
            const second = await createInProgressBooking(app, dataSource, fx, ServiceType.PET_SITTING);
            const a = await startWalk(fx, first.sessionId);
            const b = await startWalk(fx, second.sessionId);
            await endWalk(fx, a);
            expect((await commandsOf(a)).map((r) => r.type)).toEqual([DeviceCommandType.START_WALK]);
            // The last walk to finish switches walk mode off.
            await endWalk(fx, b);
            expect((await commandsOf(b)).map((r) => r.type)).toEqual([
                DeviceCommandType.START_WALK,
                DeviceCommandType.STOP_WALK,
            ]);
        });
    });

    describe('OI-193: booking completed while the walk still runs', () => {
        it('the server closes the walk and the system queues STOP_WALK (requested_by null)', async () => {
            const { bookingId, sessionId } = await createInProgressBooking(app, dataSource, fx, ServiceType.PET_SITTING);
            const segmentId = await startWalk(fx, sessionId);
            await completeBooking(fx, bookingId);
            expect(await segmentStatus(segmentId)).toBe('COMPLETED');
            const rows = await commandsOf(segmentId);
            expect(rows.map((r) => [r.type, r.requested_by])).toEqual([
                [DeviceCommandType.START_WALK, fx.caretaker.id],
                [DeviceCommandType.STOP_WALK, null],
            ]);
            expect(rows[1].device_id).toBe(trackerId);
        });

        it('no automatic START for this walk (owner’s own walk mode): no STOP on completion', async () => {
            const { bookingId, sessionId } = await createInProgressBooking(app, dataSource, fx, ServiceType.PET_SITTING);
            jest.spyOn(app.get(DeviceAccessService), 'require').mockRejectedValue(new ForbiddenException());
            const segmentId = await startWalk(fx, sessionId);
            jest.restoreAllMocks();
            await completeBooking(fx, bookingId);
            expect(await commandsOf(segmentId)).toEqual([]);
        });

        it('another running walk still uses the tracker: no STOP; that walk switches it off later', async () => {
            const first = await createInProgressBooking(app, dataSource, fx, ServiceType.PET_SITTING);
            const second = await createInProgressBooking(app, dataSource, fx, ServiceType.PET_SITTING);
            const a = await startWalk(fx, first.sessionId);
            const b = await startWalk(fx, second.sessionId);
            await completeBooking(fx, first.bookingId);
            expect((await commandsOf(a)).map((r) => r.type)).toEqual([DeviceCommandType.START_WALK]);
            await endWalk(fx, b);
            expect((await commandsOf(b)).map((r) => r.type)).toEqual([
                DeviceCommandType.START_WALK,
                DeviceCommandType.STOP_WALK,
            ]);
        });

        it('enqueue throws: the booking still completes and the walk is closed', async () => {
            const { bookingId, sessionId } = await createInProgressBooking(app, dataSource, fx, ServiceType.PET_SITTING);
            const segmentId = await startWalk(fx, sessionId);
            jest.spyOn(app.get(DeviceCommandsService), 'enqueue').mockRejectedValue(new Error('db down'));
            await completeBooking(fx, bookingId);
            jest.restoreAllMocks();
            expect(await segmentStatus(segmentId)).toBe('COMPLETED');
            expect((await commandsOf(segmentId)).map((r) => r.type)).toEqual([DeviceCommandType.START_WALK]);
        });

        it('booking completed after the walk was already finished: no second STOP', async () => {
            const { bookingId, sessionId } = await createInProgressBooking(app, dataSource, fx, ServiceType.PET_SITTING);
            const segmentId = await startWalk(fx, sessionId);
            await endWalk(fx, segmentId);
            await completeBooking(fx, bookingId);
            expect((await commandsOf(segmentId)).map((r) => r.type)).toEqual([
                DeviceCommandType.START_WALK,
                DeviceCommandType.STOP_WALK,
            ]);
        });
    });

    describe('OI-198: IN_PROGRESS booking cancelled while the walk still runs', () => {
        const cancelBooking = (f: TrackingFixture, bookingId: string) =>
            request(server())
                .patch(`/bookings/${bookingId}/status`)
                .set(auth(f.owner))
                .send({ status: BookingStatus.CANCELLED, cancellationReason: 'Тест' })
                .expect(200);
        const sessionStatus = async (sessionId: string): Promise<string> =>
            (await dataSource.query<{ status: string }[]>('SELECT status FROM tracking_sessions WHERE id = $1', [sessionId]))[0]
                .status;

        it('the walk is closed, the session CANCELLED and the system queues STOP_WALK (requested_by null)', async () => {
            const { bookingId, sessionId } = await createInProgressBooking(app, dataSource, fx, ServiceType.PET_SITTING);
            const segmentId = await startWalk(fx, sessionId);
            const res = await cancelBooking(fx, bookingId);
            expect(res.body.status).toBe(BookingStatus.CANCELLED);
            expect(await segmentStatus(segmentId)).toBe('COMPLETED');
            expect(await sessionStatus(sessionId)).toBe('CANCELLED');
            const rows = await commandsOf(segmentId);
            expect(rows.map((r) => [r.type, r.requested_by])).toEqual([
                [DeviceCommandType.START_WALK, fx.caretaker.id],
                [DeviceCommandType.STOP_WALK, null],
            ]);
            expect(rows[1].device_id).toBe(trackerId);
        });

        it('no automatic START for this walk: no STOP on cancel', async () => {
            const { bookingId, sessionId } = await createInProgressBooking(app, dataSource, fx, ServiceType.PET_SITTING);
            jest.spyOn(app.get(DeviceAccessService), 'require').mockRejectedValue(new ForbiddenException());
            const segmentId = await startWalk(fx, sessionId);
            jest.restoreAllMocks();
            await cancelBooking(fx, bookingId);
            expect(await segmentStatus(segmentId)).toBe('COMPLETED');
            expect(await commandsOf(segmentId)).toEqual([]);
        });

        it('another running walk still uses the tracker: no STOP on cancel', async () => {
            const first = await createInProgressBooking(app, dataSource, fx, ServiceType.PET_SITTING);
            const second = await createInProgressBooking(app, dataSource, fx, ServiceType.PET_SITTING);
            const a = await startWalk(fx, first.sessionId);
            const b = await startWalk(fx, second.sessionId);
            await cancelBooking(fx, first.bookingId);
            expect((await commandsOf(a)).map((r) => r.type)).toEqual([DeviceCommandType.START_WALK]);
            await endWalk(fx, b);
            expect((await commandsOf(b)).map((r) => r.type)).toEqual([
                DeviceCommandType.START_WALK,
                DeviceCommandType.STOP_WALK,
            ]);
        });

        it('enqueue throws: the cancel still succeeds and the walk is closed', async () => {
            const { bookingId, sessionId } = await createInProgressBooking(app, dataSource, fx, ServiceType.PET_SITTING);
            const segmentId = await startWalk(fx, sessionId);
            jest.spyOn(app.get(DeviceCommandsService), 'enqueue').mockRejectedValue(new Error('db down'));
            await cancelBooking(fx, bookingId);
            jest.restoreAllMocks();
            expect(await segmentStatus(segmentId)).toBe('COMPLETED');
            expect((await commandsOf(segmentId)).map((r) => r.type)).toEqual([DeviceCommandType.START_WALK]);
        });

        it('cancelled with no running walk: nothing is sent', async () => {
            const { bookingId, sessionId } = await createInProgressBooking(app, dataSource, fx, ServiceType.PET_SITTING);
            const segmentId = await startWalk(fx, sessionId);
            await endWalk(fx, segmentId);
            await cancelBooking(fx, bookingId);
            expect((await commandsOf(segmentId)).map((r) => r.type)).toEqual([
                DeviceCommandType.START_WALK,
                DeviceCommandType.STOP_WALK,
            ]);
        });
    });

    describe('OI-191: GET /tracking/segments/:id/toilet-events counts the current walk only', () => {
        it('a «туалет» of an earlier walk of the same boarding is not counted', async () => {
            const { sessionId } = await createInProgressBooking(app, dataSource, bare, ServiceType.PET_SITTING);
            const mark = () =>
                request(server())
                    .post(`/tracking/sessions/${sessionId}/toilet-events`)
                    .set(auth(bare.caretaker))
                    .send({ latitude: 49.8419, longitude: 24.0315 })
                    .expect(201);
            const list = (u: TestUser, segmentId: string) =>
                request(server()).get(`/tracking/segments/${segmentId}/toilet-events`).set(auth(u)).expect(200);

            const first = await startWalk(bare, sessionId);
            const earlier = (await mark()).body.id as string;
            await endWalk(bare, first);
            // Started a moment later, so the earlier event is strictly before it.
            await new Promise((r) => setTimeout(r, 20));
            const second = await startWalk(bare, sessionId);

            expect((await list(bare.caretaker, second)).body).toEqual([]);
            const now = (await mark()).body.id as string;
            expect((await list(bare.caretaker, second)).body.map((e: { id: string }) => e.id)).toEqual([now]);
            expect((await list(bare.owner, second)).body).toHaveLength(1);
            // A finished walk keeps its own events only.
            expect((await list(bare.caretaker, first)).body.map((e: { id: string }) => e.id)).toEqual([earlier]);
            await request(server()).get(`/tracking/segments/${second}/toilet-events`).set(auth(bare.stranger)).expect(403);
            await endWalk(bare, second);
        });
    });
});
