import { Injectable, Logger, OnApplicationBootstrap, OnApplicationShutdown } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createServer as createHttpServer, IncomingMessage, Server as HttpServer, ServerResponse } from 'http';
import { createServer as createTcpServer, Server as TcpServer, Socket } from 'net';
import { HttpAdapter, maskId, ProtocolAdapter, TcpAdapter } from './adapter';
import { RECEIVER_ADAPTERS } from './adapters';
import { ReceiverService } from './receiver.service';
import { TraccarRelay } from './traccar-relay';
import { DeviceConnection, DeviceConnections } from '../control/device-connections';
import { DeviceCommandsService } from '../control/device-commands.service';

/** What a TCP connection has identified itself as (after its first frame from a known device). */
interface ConnectionContext {
    deviceId: string | null;
    connection: DeviceConnection | null;
}

// Largest unfinished TCP frame / HTTP body we keep; anything bigger is not a GPS message.
const MAX_BUFFER = 64 * 1024;
// A tracker in power-saving mode reports hourly; drop sockets silent for longer than that.
const TCP_IDLE_MS = 2 * 60 * 60 * 1000;
// OI-196: TCP keepalive probes after this much silence, so the OS notices a dead peer (a tracker
// that reconnected over the mobile network without closing the old socket) and fires 'close'.
const TCP_KEEPALIVE_MS = 60 * 1000;

/**
 * Own GPS receiver: one listener per adapter (TCP or HTTP) on the port the device is configured
 * for. Off unless RECEIVER_ENABLED=1, so local dev and e2e never bind these ports.
 * Port override: RECEIVER_PORT_<PROTOCOL>, e.g. RECEIVER_PORT_TLT2H=5030.
 */
@Injectable()
export class ReceiverServer implements OnApplicationBootstrap, OnApplicationShutdown {
    private readonly logger = new Logger(ReceiverServer.name);
    private readonly servers: Array<TcpServer | HttpServer> = [];
    private readonly sockets = new Set<Socket>();

    constructor(
        private readonly receiver: ReceiverService,
        private readonly config: ConfigService,
        private readonly relay: TraccarRelay,
        private readonly connections: DeviceConnections,
        private readonly commands: DeviceCommandsService,
    ) {}

    async onApplicationBootstrap(): Promise<void> {
        if (this.config.get<string>('RECEIVER_ENABLED') !== '1') return;
        for (const adapter of RECEIVER_ADAPTERS) {
            await this.start(adapter, this.portFor(adapter));
        }
    }

    async onApplicationShutdown(): Promise<void> {
        for (const s of this.sockets) s.destroy();
        await Promise.all(this.servers.map((s) => new Promise<void>((done) => s.close(() => done()))));
        this.servers.length = 0;
    }

    /** Start one listener; public so tests can run an adapter on an ephemeral port (0). Returns the bound port. */
    async start(adapter: ProtocolAdapter, port: number): Promise<number> {
        const server =
            adapter.transport === 'tcp'
                ? createTcpServer((socket) => this.handleSocket(adapter, socket))
                : createHttpServer((req, res) => void this.handleHttp(adapter, req, res));
        await new Promise<void>((resolve, reject) => {
            server.once('error', reject);
            server.listen(port, '0.0.0.0', () => resolve());
        });
        this.servers.push(server);
        const address = server.address();
        const bound = typeof address === 'object' && address ? address.port : port;
        this.logger.log(`${adapter.protocol} receiver listening on ${adapter.transport} :${bound}`);
        return bound;
    }

    private portFor(adapter: ProtocolAdapter): number {
        const raw = this.config.get<string>(`RECEIVER_PORT_${adapter.protocol.toUpperCase()}`);
        const port = raw ? Number(raw) : adapter.defaultPort;
        return Number.isInteger(port) && port > 0 ? port : adapter.defaultPort;
    }

    private handleSocket(adapter: TcpAdapter, socket: Socket): void {
        this.sockets.add(socket);
        // latin1 keeps every byte as one char, so a multi-byte split across chunks cannot corrupt a frame.
        socket.setEncoding('latin1');
        socket.setTimeout(TCP_IDLE_MS, () => socket.destroy());
        socket.setKeepAlive(true, TCP_KEEPALIVE_MS);
        socket.on('error', (err) => this.logger.debug(`${adapter.protocol} socket error: ${err.message}`));
        const relay = this.relay.openTcp(adapter);
        const ctx: ConnectionContext = { deviceId: null, connection: null };
        socket.on('close', () => {
            this.sockets.delete(socket);
            relay?.close();
            if (ctx.deviceId && ctx.connection) this.connections.delete(ctx.deviceId, ctx.connection);
        });

        let buffer = '';
        // Frames of one connection are stored in order, one after another.
        let queue: Promise<void> = Promise.resolve();
        socket.on('data', (chunk: string) => {
            // Copy for Traccar first, byte for byte, independent of our own decoding.
            relay?.write(chunk);
            buffer += chunk;
            const { frames, rest } = adapter.splitFrames(buffer);
            buffer = rest;
            if (buffer.length > MAX_BUFFER) {
                this.logger.warn(`${adapter.protocol}: frame too large, connection closed`);
                socket.destroy();
                return;
            }
            for (const frame of frames) {
                queue = queue.then(() => this.handleFrame(adapter, socket, frame, ctx));
            }
        });
    }

    private async handleFrame(adapter: TcpAdapter, socket: Socket, frame: string, ctx: ConnectionContext): Promise<void> {
        const message = adapter.decode(frame, new Date());
        if (!message) {
            this.logger.debug(`${adapter.protocol}: undecodable frame (${frame.length} chars) dropped`);
            return;
        }
        let deviceId: string | null = null;
        try {
            const result = await this.receiver.ingest(adapter, message);
            if (result.status === 'stored') deviceId = result.deviceId;
        } catch (err) {
            this.logger.error(`${adapter.protocol} ${maskId(message.externalId)}: store failed: ${errMessage(err)}`);
            return;
        }
        const ack = adapter.ack?.(message);
        if (ack && !socket.destroyed) socket.write(ack, 'latin1');
        if (deviceId && adapter.encodeCommand && !socket.destroyed) {
            this.bindConnection(adapter, socket, deviceId, ctx);
            // Queued commands go out as soon as the device shows up (MT710 in sleep mode connects rarely).
            await this.commands.flush(deviceId);
        }
    }

    /** Remember this socket as the device's open connection, so commands can be written to it. */
    private bindConnection(adapter: TcpAdapter, socket: Socket, deviceId: string, ctx: ConnectionContext): void {
        if (ctx.deviceId === deviceId && ctx.connection && this.connections.get(deviceId) === ctx.connection) return;
        if (ctx.deviceId && ctx.connection) this.connections.delete(ctx.deviceId, ctx.connection);
        const encode = (text: string): string => adapter.encodeCommand?.(text) ?? text;
        const connection: DeviceConnection = {
            openedAt: new Date(),
            send: (text: string) =>
                new Promise<void>((resolve, reject) => {
                    if (socket.destroyed || !socket.writable) return reject(new Error('connection closed'));
                    socket.write(encode(text), 'latin1', (err) => (err ? reject(err) : resolve()));
                }),
            close: () => socket.destroy(),
        };
        ctx.deviceId = deviceId;
        ctx.connection = connection;
        // A newer connection of the same device replaces the old one (the tracker reconnected).
        this.connections.set(deviceId, connection);
    }

    private async handleHttp(adapter: HttpAdapter, req: IncomingMessage, res: ServerResponse): Promise<void> {
        try {
            const body = await readBody(req);
            const url = new URL(req.url ?? '/', 'http://receiver');
            const request = {
                method: req.method ?? 'GET',
                path: url.pathname,
                query: url.searchParams,
                body,
                contentType: req.headers['content-type'] ?? null,
            };
            // Copy for Traccar: not awaited, its outcome never changes our answer.
            void this.relay.forwardHttp(adapter, request);
            const message = adapter.decode(request, new Date());
            if (!message) return reply(res, 400);
            const result = await this.receiver.ingest(adapter, message);
            // Non-200 makes Traccar Client keep the point in its offline buffer and retry later.
            reply(res, result.status === 'stored' ? 200 : 404);
        } catch (err) {
            this.logger.error(`${adapter.protocol}: request failed: ${errMessage(err)}`);
            reply(res, err instanceof BodyTooLargeError ? 413 : 500);
        }
    }
}

class BodyTooLargeError extends Error {}

function readBody(req: IncomingMessage): Promise<string> {
    return new Promise((resolve, reject) => {
        const chunks: Buffer[] = [];
        let size = 0;
        req.on('data', (chunk: Buffer) => {
            size += chunk.length;
            if (size > MAX_BUFFER) {
                reject(new BodyTooLargeError('body too large'));
                req.destroy();
                return;
            }
            chunks.push(chunk);
        });
        req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
        req.on('error', reject);
    });
}

function reply(res: ServerResponse, status: number): void {
    if (res.headersSent) return;
    res.writeHead(status, { 'Content-Type': 'text/plain' }).end();
}

function errMessage(err: unknown): string {
    return err instanceof Error ? err.message : String(err);
}
