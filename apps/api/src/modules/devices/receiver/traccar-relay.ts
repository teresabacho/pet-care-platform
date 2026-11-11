import { Injectable, Logger, OnApplicationShutdown } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { connect, Socket } from 'net';
import { HttpRequestData, ProtocolAdapter } from './adapter';

// Bytes kept while the upstream connection is still opening; more than that is dropped.
const MAX_PENDING = 64 * 1024;
const HTTP_TIMEOUT_MS = 5_000;
const SUMMARY_EVERY_MS = 10 * 60 * 1000;

/** One device connection's copy stream towards Traccar. */
export interface TcpRelay {
    write(chunk: string): void;
    close(): void;
}

export interface RelayCounts {
    tcpConnections: number;
    tcpChunks: number;
    httpRequests: number;
    failures: number;
}

type FetchLike = (url: string, init: { method: string; headers: Record<string, string>; body?: string; signal: AbortSignal }) => Promise<{ status: number }>;

/**
 * Transition period ([K1]): a copy of everything the devices send goes to a Traccar server too,
 * so Traccar stays a working backup until our site offers everything.
 * Off unless RECEIVER_FORWARD_TRACCAR_HOST is set. Ports: RECEIVER_FORWARD_TRACCAR_PORT_<PROTOCOL>,
 * default = the adapter's own port (tlt2h 5030, osmand 5055).
 *
 * One-way: tlt2h bytes are copied as received (one upstream TCP connection per device connection,
 * Traccar's answers and commands are discarded); osmand requests are re-sent with the same method,
 * path, query and body. Failures never affect our own storage; logs carry counts only.
 */
@Injectable()
export class TraccarRelay implements OnApplicationShutdown {
    private readonly logger = new Logger(TraccarRelay.name);
    private readonly upstreams = new Set<Socket>();
    private readonly counts: RelayCounts = { tcpConnections: 0, tcpChunks: 0, httpRequests: 0, failures: 0 };
    private lastLogged = '';
    private timer: NodeJS.Timeout | null = null;
    private fetchImpl: FetchLike = (url, init) => fetch(url, init);

    constructor(private readonly config: ConfigService) {}

    get enabled(): boolean {
        return this.host() !== null;
    }

    /** Copy of one device TCP connection; null when the relay is off. */
    openTcp(adapter: ProtocolAdapter): TcpRelay | null {
        const host = this.host();
        if (!host) return null;
        this.startSummary();
        const port = this.portFor(adapter);
        let socket: Socket | null = null;
        let connected = false;
        let pending: string[] = [];
        let pendingSize = 0;
        let closed = false;

        const open = (): void => {
            connected = false;
            const s = connect({ host, port });
            socket = s;
            this.upstreams.add(s);
            this.counts.tcpConnections += 1;
            s.setNoDelay(true);
            s.on('connect', () => {
                connected = true;
                for (const chunk of pending) s.write(chunk, 'latin1');
                pending = [];
                pendingSize = 0;
            });
            // One-way: whatever Traccar answers (or queues as a command) is not passed to the device.
            s.on('data', () => undefined);
            s.on('error', (err) => {
                this.counts.failures += 1;
                this.logger.debug(`${adapter.protocol} relay error: ${err.message}`);
            });
            s.on('close', () => {
                this.upstreams.delete(s);
                if (socket === s) socket = null;
                connected = false;
            });
        };

        return {
            write: (chunk: string) => {
                if (closed) return;
                this.counts.tcpChunks += 1;
                if (!socket) open();
                if (connected && socket) {
                    socket.write(chunk, 'latin1');
                } else if (pendingSize + chunk.length <= MAX_PENDING) {
                    pending.push(chunk);
                    pendingSize += chunk.length;
                } else {
                    this.counts.failures += 1;
                }
            },
            close: () => {
                closed = true;
                socket?.end();
            },
        };
    }

    /** Re-send one device HTTP request to Traccar. Never throws; resolves when done (tests await it). */
    async forwardHttp(adapter: ProtocolAdapter, request: HttpRequestData): Promise<void> {
        const host = this.host();
        if (!host) return;
        this.startSummary();
        this.counts.httpRequests += 1;
        const query = request.query.toString();
        const url = `http://${host}:${this.portFor(adapter)}${request.path || '/'}${query ? `?${query}` : ''}`;
        const controller = new AbortController();
        const timeout = setTimeout(() => controller.abort(), HTTP_TIMEOUT_MS);
        try {
            const hasBody = request.body.length > 0 && request.method !== 'GET' && request.method !== 'HEAD';
            const res = await this.fetchImpl(url, {
                method: request.method,
                headers: request.contentType ? { 'Content-Type': request.contentType } : {},
                ...(hasBody && { body: request.body }),
                signal: controller.signal,
            });
            if (res.status >= 500) this.counts.failures += 1;
        } catch {
            this.counts.failures += 1;
        } finally {
            clearTimeout(timeout);
        }
    }

    getCounts(): RelayCounts {
        return { ...this.counts };
    }

    /** Tests: replace fetch. */
    setFetch(fetchImpl: FetchLike): void {
        this.fetchImpl = fetchImpl;
    }

    onApplicationShutdown(): void {
        if (this.timer) clearInterval(this.timer);
        this.timer = null;
        for (const s of this.upstreams) s.destroy();
        this.upstreams.clear();
    }

    private host(): string | null {
        const host = this.config.get<string>('RECEIVER_FORWARD_TRACCAR_HOST')?.trim();
        return host ? host : null;
    }

    private portFor(adapter: ProtocolAdapter): number {
        const raw = this.config.get<string>(`RECEIVER_FORWARD_TRACCAR_PORT_${adapter.protocol.toUpperCase()}`);
        const port = raw ? Number(raw) : adapter.defaultPort;
        return Number.isInteger(port) && port > 0 ? port : adapter.defaultPort;
    }

    private startSummary(): void {
        if (this.timer) return;
        this.timer = setInterval(() => this.logSummary(), SUMMARY_EVERY_MS);
        this.timer.unref();
    }

    private logSummary(): void {
        const c = this.counts;
        const line = `traccar relay: tcpConnections=${c.tcpConnections} tcpChunks=${c.tcpChunks} httpRequests=${c.httpRequests} failures=${c.failures}`;
        if (line === this.lastLogged) return;
        this.lastLogged = line;
        this.logger.log(line);
    }
}
