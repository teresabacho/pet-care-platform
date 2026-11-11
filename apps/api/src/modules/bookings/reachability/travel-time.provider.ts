import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { OsrmClient } from '../../routing/osrm.client';
import { GeoPoint } from '../../routing/routing.types';

/** DI token: e2e tests override it with a fake, so they never depend on a running OSRM. */
export const TRAVEL_TIME_PROVIDER = Symbol('TRAVEL_TIME_PROVIDER');

export interface TravelTimeProvider {
    /** Travel time in seconds by the configured mode (car by default). Throws if unavailable. */
    durationSeconds(from: GeoPoint, to: GeoPoint): Promise<number>;
}

export type TravelMode = 'car' | 'foot';

/** Reads OSRM travel time with the existing routing client (one OSRM server per profile). */
@Injectable()
export class OsrmTravelTimeProvider implements TravelTimeProvider {
    private readonly client: OsrmClient;
    private readonly timeoutMs: number;

    constructor(config: ConfigService) {
        const mode = config.get<string>('BOOKING_TRAVEL_MODE', 'car') === 'foot' ? 'foot' : 'car';
        const baseUrl =
            mode === 'foot'
                ? config.get<string>('OSRM_FOOT_URL', 'http://localhost:5101')
                : config.get<string>('OSRM_URL', 'http://localhost:5100');
        this.timeoutMs = Number(config.get<number>('OSRM_TIMEOUT_MS', 3000));
        this.client = new OsrmClient({
            baseUrl,
            profile: mode,
            // A slow or hanging OSRM must not hold the booking request.
            fetch: (url) => fetch(url, { signal: AbortSignal.timeout(this.timeoutMs) }),
        });
    }

    async durationSeconds(from: GeoPoint, to: GeoPoint): Promise<number> {
        const matrix = await this.client.table([from, to]);
        return matrix.durations[0][1];
    }
}
