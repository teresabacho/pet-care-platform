import { connect, createServer as createTcpServer, Server as TcpServer, Socket } from 'net';
import { createServer as createHttpServer, Server as HttpServer } from 'http';
import { ConfigService } from '@nestjs/config';
import { FindOperator, Repository } from 'typeorm';
import {
    DEVICE_COMMAND_MAX_ATTEMPTS,
    DeviceCommandStatus,
    DeviceCommandType,
    DeviceProtocol,
    DeviceType,
} from '@pet-care/shared';
import { Device } from '../entities/device.entity';
import { DeviceCommand } from '../entities/device-command.entity';
import { Tlt2hAdapter } from '../receiver/tlt2h.adapter';
import { OsmandAdapter } from '../receiver/osmand.adapter';
import { ReceiverService } from '../receiver/receiver.service';
import { TraccarRelay } from '../receiver/traccar-relay';
import { makeServer } from '../receiver/receiver.fixture-spec';
import { commandText } from './command-text';
import { DeviceCommandsService } from './device-commands.service';
import { DeviceConnection, DeviceConnections } from './device-connections';

// Synthetic data only: a made-up IMEI and a spot near Lviv (49.8, 24.0).
const IMEI = '860000000000077';
const DEVICE_ID = '00000000-0000-4000-8000-000000000077';
const fixFrame = (time: string): string =>
    [`#${IMEI}#MT710#0000#AUTO#1`, `#4106#$GPRMC,${time},A,4948.0000,N,02400.0000,E,0.00,0.00,111126,,,A*6B`, '##', ''].join(
        '\r\n',
    );

/** Just enough of TypeORM's Repository for DeviceCommandsService (equality + IsNull filters, one-key order). */
function memoryRepo(): Repository<DeviceCommand> & { rows: DeviceCommand[] } {
    const rows: DeviceCommand[] = [];
    let seq = 0;
    const matches = (row: DeviceCommand, where: Record<string, unknown>): boolean =>
        Object.entries(where).every(([k, v]) => {
            const value = (row as unknown as Record<string, unknown>)[k];
            return v instanceof FindOperator ? value === null || value === undefined : value === v;
        });
    const find = async (opts: {
        where: Record<string, unknown>;
        order?: Record<string, 'ASC' | 'DESC'>;
        take?: number;
    }): Promise<DeviceCommand[]> => {
        let out = rows.filter((r) => matches(r, opts.where));
        const [key, dir] = Object.entries(opts.order ?? {})[0] ?? [];
        if (key) {
            // Same time (two commands in one millisecond) → insertion order (id) breaks the tie.
            const val = (r: DeviceCommand): number => (r as unknown as Record<string, Date | null>)[key]?.getTime() ?? 0;
            const cmp = (a: DeviceCommand, b: DeviceCommand): number => val(a) - val(b) || Number(a.id) - Number(b.id);
            out = out.sort((a, b) => (dir === 'DESC' ? cmp(b, a) : cmp(a, b)));
        }
        return out.slice(0, opts.take ?? out.length).map((r) => ({ ...r }));
    };
    return {
        rows,
        create: (data: Partial<DeviceCommand>) => ({ ...data }) as DeviceCommand,
        save: async (entity: DeviceCommand) => {
            if (!entity.id) {
                entity.id = String(++seq);
                entity.createdAt = entity.createdAt ?? new Date();
                Object.assign(entity, { sentAt: null, acknowledgedAt: null, failedAt: null, error: null, ...entity });
                rows.push({ ...entity });
            } else {
                Object.assign(rows.find((r) => r.id === entity.id)!, entity);
            }
            return entity;
        },
        find,
        findOne: async (opts: { where: Record<string, unknown>; order?: Record<string, 'ASC' | 'DESC'> }) =>
            (await find({ ...opts, take: 1 }))[0] ?? null,
        findOneOrFail: async (opts: { where: Record<string, unknown> }) => (await find(opts))[0],
    } as unknown as Repository<DeviceCommand> & { rows: DeviceCommand[] };
}

const tracker = { id: DEVICE_ID, protocol: DeviceProtocol.TLT2H, type: DeviceType.TRACKER } as Device;

function makeCommands(config: Record<string, string> = {}) {
    const repo = memoryRepo();
    const connections = new DeviceConnections();
    const commands = new DeviceCommandsService(repo, connections, new ConfigService(config));
    return { repo, connections, commands };
}

describe('MT710 command text (tlt2h)', () => {
    const adapter = new Tlt2hAdapter();

    it('maps presets to the saved Traccar commands', () => {
        expect(commandText(DeviceProtocol.TLT2H, DeviceCommandType.START_WALK)).toBe('MODE,1,10');
        expect(commandText(DeviceProtocol.TLT2H, DeviceCommandType.STOP_WALK)).toBe('MODE,0,60,1');
        expect(commandText(DeviceProtocol.TLT2H, DeviceCommandType.WALK_60_MIN)).toBe('LOCK,10,60');
    });

    it('accepts short printable custom text only; phones take no commands', () => {
        expect(commandText(DeviceProtocol.TLT2H, DeviceCommandType.CUSTOM, ' RCONF,1 ')).toBe('RCONF,1');
        expect(commandText(DeviceProtocol.TLT2H, DeviceCommandType.CUSTOM, '')).toBeNull();
        expect(commandText(DeviceProtocol.TLT2H, DeviceCommandType.CUSTOM, 'ФОТО')).toBeNull();
        expect(commandText(DeviceProtocol.TLT2H, DeviceCommandType.CUSTOM, 'x'.repeat(101))).toBeNull();
        expect(commandText(DeviceProtocol.OSMAND, DeviceCommandType.START_WALK)).toBeNull();
    });

    it('encodes like Traccar: text as is, escaped \\r \\n become CR LF, no terminator', () => {
        expect(adapter.encodeCommand('MODE,1,10')).toBe('MODE,1,10');
        expect(adapter.encodeCommand('A\\r\\nB')).toBe('A\r\nB');
    });

    it('decodes a command reply frame', () => {
        const { frames } = adapter.splitFrames(`#${IMEI}#REPLY#MODE,1,10,OK##\r\n`);
        expect(adapter.decode(frames[0], new Date())).toEqual({ externalId: IMEI, positions: [], reply: 'MODE,1,10,OK' });
    });
});

describe('DeviceCommandsService (queue)', () => {
    it('keeps a command PENDING while the device is not connected, sends it when it connects', async () => {
        const { repo, connections, commands } = makeCommands();
        const queued = await commands.enqueue(tracker, DeviceCommandType.START_WALK, undefined, 'user-1');
        expect(queued).toMatchObject({ status: DeviceCommandStatus.PENDING, text: 'MODE,1,10', sentAt: null });

        const sent: string[] = [];
        connections.set(DEVICE_ID, { openedAt: new Date(), send: async (t) => void sent.push(t) });
        await commands.flush(DEVICE_ID);
        expect(sent).toEqual(['MODE,1,10']);
        expect(repo.rows[0]).toMatchObject({ status: DeviceCommandStatus.SENT });
        expect(repo.rows[0].sentAt).toBeInstanceOf(Date);

        // Already sent: a second flush writes nothing.
        await commands.flush(DEVICE_ID);
        expect(sent).toHaveLength(1);
    });

    it('sends right away when connected, in queue order, and never twice under concurrent flushes', async () => {
        const { connections, commands } = makeCommands();
        await commands.enqueue(tracker, DeviceCommandType.WALK_60_MIN, undefined, null);
        await commands.enqueue(tracker, DeviceCommandType.STOP_WALK, undefined, null);
        const sent: string[] = [];
        connections.set(DEVICE_ID, {
            openedAt: new Date(),
            send: (t) => new Promise((r) => setTimeout(() => r(void sent.push(t)), 5)),
        });
        await Promise.all([commands.flush(DEVICE_ID), commands.flush(DEVICE_ID), commands.flush(DEVICE_ID)]);
        expect(sent).toEqual(['LOCK,10,60', 'MODE,0,60,1']);
        const now = await commands.enqueue(tracker, DeviceCommandType.START_WALK, undefined, null);
        expect(now.status).toBe(DeviceCommandStatus.SENT);
    });

    it('a failed write drops the dead connection and keeps the commands for the next one (OI-196)', async () => {
        const { repo, connections, commands } = makeCommands();
        await commands.enqueue(tracker, DeviceCommandType.START_WALK, undefined, null);
        await commands.enqueue(tracker, DeviceCommandType.STOP_WALK, undefined, null);
        const close = jest.fn();
        const broken: DeviceConnection = { openedAt: new Date(), send: () => Promise.reject(new Error('EPIPE')), close };
        connections.set(DEVICE_ID, broken);
        await commands.flush(DEVICE_ID);
        expect(repo.rows.map((r) => r.status)).toEqual([DeviceCommandStatus.PENDING, DeviceCommandStatus.PENDING]);
        expect(close).toHaveBeenCalled();
        expect(connections.isConnected(DEVICE_ID)).toBe(false);

        const sent: string[] = [];
        connections.set(DEVICE_ID, { openedAt: new Date(), send: async (t) => void sent.push(t) });
        await commands.flush(DEVICE_ID);
        expect(sent).toEqual(['MODE,1,10', 'MODE,0,60,1']);
        expect(repo.rows.map((r) => r.attempts)).toEqual([1, 1]);
    });

    it('expires commands older than DEVICE_COMMAND_TTL_HOURS instead of sending them', async () => {
        const { repo, connections, commands } = makeCommands({ DEVICE_COMMAND_TTL_HOURS: '1' });
        await commands.enqueue(tracker, DeviceCommandType.START_WALK, undefined, null);
        repo.rows[0].createdAt = new Date(Date.now() - 2 * 3600 * 1000);
        const send = jest.fn().mockResolvedValue(undefined);
        connections.set(DEVICE_ID, { openedAt: new Date(), send });
        await commands.flush(DEVICE_ID);
        expect(send).not.toHaveBeenCalled();
        expect(repo.rows[0]).toMatchObject({ status: DeviceCommandStatus.FAILED });
    });

    it('marks the matching sent command acknowledged on "<command>,OK"', async () => {
        const { repo, connections, commands } = makeCommands();
        connections.set(DEVICE_ID, { openedAt: new Date(), send: async () => undefined });
        await commands.enqueue(tracker, DeviceCommandType.START_WALK, undefined, null);
        await commands.enqueue(tracker, DeviceCommandType.STOP_WALK, undefined, null);
        expect(await commands.acknowledge(DEVICE_ID, 'MODE,1,10,OK', new Date())).toBe(true);
        expect(repo.rows[0].acknowledgedAt).toBeInstanceOf(Date);
        expect(repo.rows[1].acknowledgedAt).toBeNull();
        expect(await commands.acknowledge(DEVICE_ID, 'REBOOT,OK', new Date())).toBe(false);
    });

    // Real MT710 replies (OI-188): it echoes only the command keyword.
    describe('keyword-only replies of the real MT710', () => {
        async function sentCommands(...types: DeviceCommandType[]) {
            const ctx = makeCommands();
            ctx.connections.set(DEVICE_ID, { openedAt: new Date(), send: async () => undefined });
            for (const type of types) await ctx.commands.enqueue(tracker, type, undefined, null);
            return ctx;
        }

        it('"MODE,OK" acknowledges STOP_WALK ("MODE,0,60,1")', async () => {
            const { repo, commands } = await sentCommands(DeviceCommandType.STOP_WALK);
            expect(await commands.acknowledge(DEVICE_ID, 'MODE,OK', new Date())).toBe(true);
            expect(repo.rows[0].acknowledgedAt).toBeInstanceOf(Date);
            expect(repo.rows[0].error).toBeNull();
        });

        it('"mode,ok" (any case) acknowledges START_WALK ("MODE,1,10")', async () => {
            const { repo, commands } = await sentCommands(DeviceCommandType.START_WALK);
            expect(await commands.acknowledge(DEVICE_ID, 'mode,ok', new Date())).toBe(true);
            expect(repo.rows[0].acknowledgedAt).toBeInstanceOf(Date);
        });

        it('"LOCK,OK" acknowledges WALK_60_MIN ("LOCK,10,60") and leaves a pending MODE alone', async () => {
            const { repo, commands } = await sentCommands(DeviceCommandType.WALK_60_MIN, DeviceCommandType.STOP_WALK);
            expect(await commands.acknowledge(DEVICE_ID, 'LOCK,OK', new Date())).toBe(true);
            expect(repo.rows[0].acknowledgedAt).toBeInstanceOf(Date);
            expect(repo.rows[1].acknowledgedAt).toBeNull();
        });

        it('"804,OK" acknowledges a custom server switch', async () => {
            const { repo, connections, commands } = makeCommands();
            connections.set(DEVICE_ID, { openedAt: new Date(), send: async () => undefined });
            await commands.enqueue(tracker, DeviceCommandType.CUSTOM, '804,example.test,5030', null);
            expect(await commands.acknowledge(DEVICE_ID, '804,OK', new Date())).toBe(true);
            expect(repo.rows[0].acknowledgedAt).toBeInstanceOf(Date);
        });

        it('"MODE,ERROR" marks the command FAILED with an error, not acknowledged', async () => {
            const { repo, commands } = await sentCommands(DeviceCommandType.STOP_WALK);
            expect(await commands.acknowledge(DEVICE_ID, 'MODE,ERROR', new Date())).toBe(true);
            expect(repo.rows[0].acknowledgedAt).toBeNull();
            expect(repo.rows[0]).toMatchObject({ status: DeviceCommandStatus.FAILED, error: 'Пристрій відповів помилкою' });
            expect(repo.rows[0].failedAt).toBeInstanceOf(Date);
        });

        // OI-212: the official MT710 protocol answers a failed command with "<keyword>,FS".
        it('"MODE,FS" (any case) marks the command FAILED, not acknowledged', async () => {
            const { repo, commands } = await sentCommands(DeviceCommandType.START_WALK);
            expect(await commands.acknowledge(DEVICE_ID, 'MODE,FS', new Date())).toBe(true);
            expect(repo.rows[0].acknowledgedAt).toBeNull();
            expect(repo.rows[0]).toMatchObject({ status: DeviceCommandStatus.FAILED, error: 'Пристрій відповів помилкою' });

            const lower = await sentCommands(DeviceCommandType.WALK_60_MIN);
            expect(await lower.commands.acknowledge(DEVICE_ID, ' lock , fs ', new Date())).toBe(true);
            expect(lower.repo.rows[0]).toMatchObject({ status: DeviceCommandStatus.FAILED, acknowledgedAt: null });
        });

        it('"FS" only counts as the last comma-separated token, not inside a word', async () => {
            const { repo, commands } = await sentCommands(DeviceCommandType.START_WALK);
            // No command "MODEFS" was sent, so nothing matches and nothing is marked failed.
            expect(await commands.acknowledge(DEVICE_ID, 'MODEFS', new Date())).toBe(false);
            expect(repo.rows[0]).toMatchObject({ status: DeviceCommandStatus.SENT, error: null, acknowledgedAt: null });
            expect(await commands.acknowledge(DEVICE_ID, 'FS', new Date())).toBe(false);
            expect(await commands.acknowledge(DEVICE_ID, 'MODE,OK', new Date())).toBe(true);
            expect(repo.rows[0].acknowledgedAt).toBeInstanceOf(Date);
        });

        it('with two pending MODE commands the newest wins', async () => {
            const { repo, commands } = await sentCommands(DeviceCommandType.START_WALK, DeviceCommandType.STOP_WALK);
            expect(await commands.acknowledge(DEVICE_ID, 'MODE,OK', new Date())).toBe(true);
            expect(repo.rows[0].acknowledgedAt).toBeNull();
            expect(repo.rows[1].acknowledgedAt).toBeInstanceOf(Date);
            // The next reply goes to the older one.
            expect(await commands.acknowledge(DEVICE_ID, 'MODE,OK', new Date())).toBe(true);
            expect(repo.rows[0].acknowledgedAt).toBeInstanceOf(Date);
        });

        it('a full echo is preferred over a newer keyword match', async () => {
            const { repo, commands } = await sentCommands(DeviceCommandType.START_WALK, DeviceCommandType.STOP_WALK);
            expect(await commands.acknowledge(DEVICE_ID, 'MODE,1,10,OK', new Date())).toBe(true);
            expect(repo.rows[0].acknowledgedAt).toBeInstanceOf(Date);
            expect(repo.rows[1].acknowledgedAt).toBeNull();
        });

        it('returns false when nothing is pending', async () => {
            const { commands } = await sentCommands();
            expect(await commands.acknowledge(DEVICE_ID, 'MODE,OK', new Date())).toBe(false);
            const { commands: acked } = await sentCommands(DeviceCommandType.STOP_WALK);
            expect(await acked.acknowledge(DEVICE_ID, 'MODE,OK', new Date())).toBe(true);
            expect(await acked.acknowledge(DEVICE_ID, 'MODE,OK', new Date())).toBe(false);
            expect(await acked.acknowledge(DEVICE_ID, 'OK', new Date())).toBe(false);
        });
    });

    // OI-196: a write into a dead socket "succeeds"; an unanswered preset command is written again.
    describe('resend of unanswered commands', () => {
        const ago = (ms: number) => new Date(Date.now() - ms);
        async function sentStart(config: Record<string, string> = {}) {
            const ctx = makeCommands(config);
            const sent: string[] = [];
            const connection: DeviceConnection = { openedAt: ago(10 * 60_000), send: async (t) => void sent.push(t) };
            ctx.connections.set(DEVICE_ID, connection);
            await ctx.commands.enqueue(tracker, DeviceCommandType.START_WALK, undefined, null);
            sent.length = 0;
            return { ...ctx, sent, connection };
        }

        it('is not written again before DEVICE_COMMAND_RESEND_SECONDS', async () => {
            const { repo, commands, sent } = await sentStart();
            await commands.flush(DEVICE_ID);
            expect(sent).toEqual([]);
            expect(repo.rows[0].attempts).toBe(1);
        });

        it('is written again on the next frame once the delay has passed', async () => {
            const { repo, commands, sent } = await sentStart({ DEVICE_COMMAND_RESEND_SECONDS: '30' });
            repo.rows[0].sentAt = ago(31_000);
            await commands.flush(DEVICE_ID);
            expect(sent).toEqual(['MODE,1,10']);
            expect(repo.rows[0]).toMatchObject({ status: DeviceCommandStatus.SENT, attempts: 2 });
            expect(repo.rows[0].sentAt!.getTime()).toBeGreaterThan(Date.now() - 5000);
        });

        it('is written again at once on a newer connection (the tracker reconnected)', async () => {
            const { repo, connections, commands, sent } = await sentStart();
            const fresh: string[] = [];
            connections.set(DEVICE_ID, { openedAt: new Date(Date.now() + 1000), send: async (t) => void fresh.push(t) });
            await commands.flush(DEVICE_ID);
            expect(sent).toEqual([]);
            expect(fresh).toEqual(['MODE,1,10']);
            expect(repo.rows[0].attempts).toBe(2);
        });

        it(`gives up after ${DEVICE_COMMAND_MAX_ATTEMPTS} writes: FAILED «трекер не відповів»`, async () => {
            const { repo, commands, sent } = await sentStart();
            for (let i = 1; i < DEVICE_COMMAND_MAX_ATTEMPTS; i++) {
                repo.rows[0].sentAt = ago(60_000);
                await commands.flush(DEVICE_ID);
            }
            expect(sent).toHaveLength(DEVICE_COMMAND_MAX_ATTEMPTS - 1);
            repo.rows[0].sentAt = ago(60_000);
            await commands.flush(DEVICE_ID);
            expect(sent).toHaveLength(DEVICE_COMMAND_MAX_ATTEMPTS - 1);
            expect(repo.rows[0]).toMatchObject({
                status: DeviceCommandStatus.FAILED,
                attempts: DEVICE_COMMAND_MAX_ATTEMPTS,
                error: `Трекер не відповів після ${DEVICE_COMMAND_MAX_ATTEMPTS} спроб`,
            });
        });

        it('an acknowledged or error-answered command is never written again', async () => {
            const { repo, commands, sent } = await sentStart();
            await commands.acknowledge(DEVICE_ID, 'MODE,OK', new Date());
            repo.rows[0].sentAt = ago(60_000);
            await commands.flush(DEVICE_ID);
            expect(sent).toEqual([]);

            const other = await sentStart();
            await other.commands.acknowledge(DEVICE_ID, 'MODE,ERROR', new Date());
            other.repo.rows[0].sentAt = ago(60_000);
            await other.commands.flush(DEVICE_ID);
            expect(other.sent).toEqual([]);
        });

        it('a "MODE,FS" reply is not resent as «no reply» and still supersedes an older command', async () => {
            const { repo, commands, sent } = await sentStart();
            await commands.enqueue(tracker, DeviceCommandType.STOP_WALK, undefined, null);
            sent.length = 0;
            // The reply goes to the newest MODE (the STOP).
            await commands.acknowledge(DEVICE_ID, 'MODE,FS', new Date());
            repo.rows[0].sentAt = ago(60_000);
            repo.rows[1].sentAt = ago(60_000);
            await commands.flush(DEVICE_ID);
            expect(sent).toEqual([]);
            expect(repo.rows[1]).toMatchObject({ status: DeviceCommandStatus.FAILED, error: 'Пристрій відповів помилкою', attempts: 1 });
            expect(repo.rows[0]).toMatchObject({ status: DeviceCommandStatus.FAILED, error: 'Замінено новішою командою' });
        });

        it('a newer preset command supersedes an unanswered older one (no START after STOP)', async () => {
            const { repo, commands, sent } = await sentStart();
            await commands.enqueue(tracker, DeviceCommandType.STOP_WALK, undefined, null);
            sent.length = 0;
            repo.rows[0].sentAt = ago(60_000);
            repo.rows[1].sentAt = ago(60_000);
            await commands.flush(DEVICE_ID);
            expect(sent).toEqual(['MODE,0,60,1']);
            expect(repo.rows[0]).toMatchObject({ status: DeviceCommandStatus.FAILED, error: 'Замінено новішою командою' });
            expect(repo.rows[1]).toMatchObject({ status: DeviceCommandStatus.SENT, attempts: 2 });
        });

        it('custom commands and rows from before resending (attempts 0) are never written again', async () => {
            const { repo, connections, commands } = makeCommands();
            const sent: string[] = [];
            connections.set(DEVICE_ID, { openedAt: ago(10 * 60_000), send: async (t) => void sent.push(t) });
            await commands.enqueue(tracker, DeviceCommandType.CUSTOM, '804,example.test,5030', null);
            await commands.enqueue(tracker, DeviceCommandType.STOP_WALK, undefined, null);
            sent.length = 0;
            repo.rows[1].attempts = 0;
            for (const r of repo.rows) r.sentAt = ago(60 * 60_000);
            await commands.flush(DEVICE_ID);
            expect(sent).toEqual([]);
            expect(repo.rows.map((r) => r.status)).toEqual([DeviceCommandStatus.SENT, DeviceCommandStatus.SENT]);
        });
    });

    it('rejects commands for devices that take none', async () => {
        const { commands } = makeCommands();
        const phone = { ...tracker, protocol: DeviceProtocol.OSMAND } as Device;
        await expect(commands.enqueue(phone, DeviceCommandType.START_WALK, undefined, null)).rejects.toThrow();
        await expect(commands.enqueue(tracker, DeviceCommandType.CUSTOM, 'ФОТО', null)).rejects.toThrow();
    });
});

/** Simulated MT710: connects, sends frames, records every byte the server writes back. */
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

describe('ReceiverServer + command queue (simulated MT710 over TCP)', () => {
    it('writes queued commands to the device connection with the exact bytes, after its first frame', async () => {
        const { repo, connections, commands } = makeCommands();
        const ingest = jest.fn().mockResolvedValue({ status: 'stored', deviceId: DEVICE_ID, inserted: 1 });
        const server = makeServer({ ingest } as unknown as ReceiverService, { connections, commands });
        const port = await server.start(new Tlt2hAdapter(), 0);
        const mt710 = new Mt710Simulator();
        try {
            // Queued while the tracker sleeps.
            await commands.enqueue(tracker, DeviceCommandType.START_WALK, undefined, null);
            await mt710.connect(port);
            await new Promise((r) => setTimeout(r, 30));
            expect(mt710.received).toBe(''); // nothing before the device identifies itself
            expect(connections.isConnected(DEVICE_ID)).toBe(false);

            mt710.send(fixFrame('083000.00'));
            await waitFor(() => mt710.received === 'MODE,1,10');
            expect(connections.isConnected(DEVICE_ID)).toBe(true);
            await waitFor(() => repo.rows[0].status === DeviceCommandStatus.SENT);

            // While connected: sent at once.
            await commands.enqueue(tracker, DeviceCommandType.WALK_60_MIN, undefined, null);
            await waitFor(() => mt710.received === 'MODE,1,10LOCK,10,60');
            expect(Buffer.from(mt710.received, 'latin1')).toEqual(Buffer.from('MODE,1,10LOCK,10,60', 'ascii'));

            await mt710.close();
            await waitFor(() => !connections.isConnected(DEVICE_ID));
            await commands.enqueue(tracker, DeviceCommandType.STOP_WALK, undefined, null);
            expect(repo.rows[2].status).toBe(DeviceCommandStatus.PENDING);
        } finally {
            await server.onApplicationShutdown();
        }
    });

    it('never binds a connection for an unknown device', async () => {
        const { connections, commands } = makeCommands();
        const ingest = jest.fn().mockResolvedValue({ status: 'unknown-device' });
        const server = makeServer({ ingest } as unknown as ReceiverService, { connections, commands });
        const port = await server.start(new Tlt2hAdapter(), 0);
        const mt710 = new Mt710Simulator();
        try {
            await commands.enqueue(tracker, DeviceCommandType.START_WALK, undefined, null);
            await mt710.connect(port);
            mt710.send(fixFrame('083000.00'));
            await waitFor(() => ingest.mock.calls.length === 1);
            await new Promise((r) => setTimeout(r, 30));
            expect(mt710.received).toBe('');
            expect(connections.isConnected(DEVICE_ID)).toBe(false);
            await mt710.close();
        } finally {
            await server.onApplicationShutdown();
        }
    });
});

describe('TraccarRelay (copy to Traccar during the transition)', () => {
    let fakeTcp: TcpServer;
    let fakeHttp: HttpServer;
    let tcpPort: number;
    let httpPort: number;
    let tcpBytes = '';
    const httpRequests: Array<{ method: string; url: string; body: string; type: string | undefined }> = [];

    beforeAll(async () => {
        fakeTcp = createTcpServer((s) => {
            s.setEncoding('latin1');
            s.on('data', (d: string) => (tcpBytes += d));
            // Traccar may answer or push its own queued commands — must never reach our device.
            s.write('TRACCAR-SAYS-HI');
        });
        fakeHttp = createHttpServer((req, res) => {
            let body = '';
            req.on('data', (c: Buffer) => (body += c.toString()));
            req.on('end', () => {
                httpRequests.push({ method: req.method ?? '', url: req.url ?? '', body, type: req.headers['content-type'] });
                res.writeHead(200).end();
            });
        });
        tcpPort = await listen(fakeTcp);
        httpPort = await listen(fakeHttp);
    });

    afterAll(async () => {
        await new Promise((r) => fakeTcp.close(r));
        await new Promise((r) => fakeHttp.close(r));
    });

    const relayConfig = (): Record<string, string> => ({
        RECEIVER_FORWARD_TRACCAR_HOST: '127.0.0.1',
        RECEIVER_FORWARD_TRACCAR_PORT_TLT2H: String(tcpPort),
        RECEIVER_FORWARD_TRACCAR_PORT_OSMAND: String(httpPort),
    });

    it('is off by default', () => {
        const relay = new TraccarRelay(new ConfigService({}));
        expect(relay.enabled).toBe(false);
        expect(relay.openTcp(new Tlt2hAdapter())).toBeNull();
    });

    it('copies the raw tlt2h stream byte for byte, also for devices we do not know, and stores ours independently', async () => {
        tcpBytes = '';
        const ingest = jest.fn().mockResolvedValue({ status: 'unknown-device' });
        const server = makeServer({ ingest } as unknown as ReceiverService, { config: relayConfig() });
        const port = await server.start(new Tlt2hAdapter(), 0);
        const mt710 = new Mt710Simulator();
        try {
            const text = fixFrame('083000.00') + fixFrame('083010.00');
            await mt710.connect(port);
            mt710.send(text.slice(0, 15));
            mt710.send(text.slice(15));
            await waitFor(() => tcpBytes === text);
            await waitFor(() => ingest.mock.calls.length === 2);
            await new Promise((r) => setTimeout(r, 30));
            expect(mt710.received).toBe(''); // one-way
            await mt710.close();
        } finally {
            await server.onApplicationShutdown();
        }
    });

    it('re-sends phone requests with the same method, path, query and body', async () => {
        httpRequests.length = 0;
        const relay = new TraccarRelay(new ConfigService(relayConfig()));
        const adapter = new OsmandAdapter();
        await relay.forwardHttp(adapter, {
            method: 'POST',
            path: '/',
            query: new URLSearchParams('id=test-phone-0042&lat=49.8&lon=24.0&timestamp=1794387015'),
            body: '',
            contentType: null,
        });
        await relay.forwardHttp(adapter, {
            method: 'POST',
            path: '/',
            query: new URLSearchParams(),
            body: '{"device_id":"test-phone-0042"}',
            contentType: 'application/json',
        });
        expect(httpRequests).toEqual([
            { method: 'POST', url: '/?id=test-phone-0042&lat=49.8&lon=24.0&timestamp=1794387015', body: '', type: undefined },
            { method: 'POST', url: '/', body: '{"device_id":"test-phone-0042"}', type: 'application/json' },
        ]);
        expect(relay.getCounts()).toMatchObject({ httpRequests: 2, failures: 0 });
        relay.onApplicationShutdown();
    });

    it('swallows failures (Traccar down) and only counts them', async () => {
        // A port nobody listens on: open one, then close it.
        const probe = createTcpServer();
        const closed = await listen(probe);
        await new Promise((r) => probe.close(r));
        const config = new ConfigService({
            RECEIVER_FORWARD_TRACCAR_HOST: '127.0.0.1',
            RECEIVER_FORWARD_TRACCAR_PORT_OSMAND: '1',
            RECEIVER_FORWARD_TRACCAR_PORT_TLT2H: String(closed),
        });
        const relay = new TraccarRelay(config);
        await expect(
            relay.forwardHttp(new OsmandAdapter(), {
                method: 'GET',
                path: '/',
                query: new URLSearchParams('id=x'),
                body: '',
                contentType: null,
            }),
        ).resolves.toBeUndefined();
        const tcp = relay.openTcp(new Tlt2hAdapter());
        tcp?.write('abc');
        await waitFor(() => relay.getCounts().failures >= 2);
        tcp?.close();
        relay.onApplicationShutdown();
    });

    it('a phone request is still answered when Traccar is down', async () => {
        const ingest = jest.fn().mockResolvedValue({ status: 'stored', deviceId: DEVICE_ID, inserted: 1 });
        const server = makeServer({ ingest } as unknown as ReceiverService, {
            config: { RECEIVER_FORWARD_TRACCAR_HOST: '127.0.0.1', RECEIVER_FORWARD_TRACCAR_PORT_OSMAND: '1' },
        });
        const port = await server.start(new OsmandAdapter(), 0);
        try {
            const res = await fetch(`http://127.0.0.1:${port}/?id=test-phone-0042&lat=49.8&lon=24.0&timestamp=1794387015`, {
                method: 'POST',
            });
            expect(res.status).toBe(200);
        } finally {
            await server.onApplicationShutdown();
        }
    });
});

function listen(server: TcpServer | HttpServer): Promise<number> {
    return new Promise((resolve) => {
        server.listen(0, '127.0.0.1', () => {
            const a = server.address();
            resolve(typeof a === 'object' && a ? a.port : 0);
        });
    });
}

async function waitFor(check: () => boolean, timeoutMs = 2000): Promise<void> {
    const start = Date.now();
    while (!check()) {
        if (Date.now() - start > timeoutMs) throw new Error('timeout');
        await new Promise((r) => setTimeout(r, 10));
    }
}
