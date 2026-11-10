import { TraccarApiPosition } from './traccar-normalize';

export interface TraccarDevice {
    id: number;
    name: string;
    uniqueId: string;
}

export type FetchLike = (url: string, init: { headers: Record<string, string> }) => Promise<{
    ok: boolean;
    status: number;
    json(): Promise<unknown>;
}>;

/**
 * Read-only client for the Traccar REST API, authenticated with a user API token
 * (Traccar → Settings → Preferences → Token). The token is sent as a Bearer header,
 * never logged and never put in a URL.
 */
export class TraccarClient {
    constructor(
        private readonly baseUrl: string,
        private readonly token: string,
        private readonly fetchFn: FetchLike = fetch as unknown as FetchLike,
    ) {
        if (!token) throw new Error('TRACCAR_TOKEN is not set (see .env)');
    }

    private async get<T>(path: string, params: Record<string, string>): Promise<T> {
        const url = `${this.baseUrl.replace(/\/+$/, '')}${path}?${new URLSearchParams(params).toString()}`;
        const res = await this.fetchFn(url, {
            headers: { Authorization: `Bearer ${this.token}`, Accept: 'application/json' },
        });
        if (res.status === 401) throw new Error('Traccar rejected the token (401): create a new one in Settings → Preferences');
        if (!res.ok) throw new Error(`Traccar API ${path} failed with HTTP ${res.status}`);
        return (await res.json()) as T;
    }

    async findDeviceByUniqueId(uniqueId: string): Promise<TraccarDevice | null> {
        const list = await this.get<TraccarDevice[]>('/api/devices', { uniqueId });
        return list.find((d) => d.uniqueId === uniqueId) ?? null;
    }

    getPositions(traccarDeviceId: number, from: Date, to: Date): Promise<TraccarApiPosition[]> {
        return this.get<TraccarApiPosition[]>('/api/positions', {
            deviceId: String(traccarDeviceId),
            from: from.toISOString(),
            to: to.toISOString(),
        });
    }
}
