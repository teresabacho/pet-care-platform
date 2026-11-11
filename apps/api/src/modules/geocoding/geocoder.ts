import { ConfigService } from '@nestjs/config';

/** DI token: tests replace the real geocoder with a fake, so they never call the internet. */
export const GEOCODER = Symbol('GEOCODER');

export interface GeocodeResult {
    /** Short human-readable address in Ukrainian (street, house number, city). */
    address: string;
    latitude: number;
    longitude: number;
    /** Nominatim's full name of the place (for lists where the short form is ambiguous). */
    displayName: string;
    /** "вулиця Городоцька, 15" — road and house number, null when the place has no road. */
    street: string | null;
    /** City, town or village. */
    city: string | null;
    /** Suburb / neighbourhood / city district. */
    district: string | null;
    /** Region (oblast / megye / voivodeship). */
    state: string | null;
    /** ISO 3166-1 alpha-2, upper case ("UA"). */
    countryCode: string | null;
}

export interface GeocodeSearchOptions {
    limit: number;
    /** Lower-case ISO codes for Nominatim's `countrycodes`; empty → the configured default. */
    countryCodes?: string[];
    /** Only settlements (Nominatim `featuretype=city`) — for the city picker in search. */
    citiesOnly?: boolean;
}

export interface Geocoder {
    /** Address text → candidate points (best first). */
    search(query: string, options: GeocodeSearchOptions): Promise<GeocodeResult[]>;
    /** Point → nearest address, or null when nothing is there. */
    reverse(latitude: number, longitude: number): Promise<GeocodeResult | null>;
}

export type GeocoderFetch = (
    url: string,
    init: { headers: Record<string, string>; signal: AbortSignal },
) => Promise<{ ok: boolean; status: number; json(): Promise<unknown> }>;

interface NominatimAddress {
    road?: string;
    pedestrian?: string;
    footway?: string;
    house_number?: string;
    suburb?: string;
    neighbourhood?: string;
    city_district?: string;
    city?: string;
    town?: string;
    village?: string;
    municipality?: string;
    state?: string;
    country_code?: string;
}

interface NominatimPlace {
    lat: string;
    lon: string;
    display_name: string;
    address?: NominatimAddress;
}

const CACHE_TTL_MS = 24 * 60 * 60 * 1000;
const CACHE_MAX_ENTRIES = 1000;

/**
 * Proxy to OpenStreetMap Nominatim (public instance by default).
 * Its usage policy: at most 1 request/second, an identifying User-Agent, cache results.
 * So all calls from this API go through one queue with ≥ 1.1 s between requests, results are
 * cached in memory, and the User-Agent names the application only (no personal data).
 * The URL is configurable, so a self-hosted Nominatim/Photon can replace it later.
 * Created by a factory provider (see GeocodingModule); `fetchFn` is for unit tests.
 */
export class NominatimGeocoder implements Geocoder {
    private readonly baseUrl: string;
    private readonly userAgent: string;
    private readonly countryCodes: string;
    private readonly minGapMs: number;
    private readonly timeoutMs: number;
    private readonly fetchFn: GeocoderFetch;
    private readonly cache = new Map<string, { at: number; value: unknown }>();
    private queue: Promise<unknown> = Promise.resolve();
    private lastRequestAt = 0;

    constructor(config: ConfigService, fetchFn?: GeocoderFetch) {
        this.baseUrl = config
            .get<string>('GEOCODER_URL', 'https://nominatim.openstreetmap.org')
            .replace(/\/+$/, '');
        this.userAgent = config.get<string>('GEOCODER_USER_AGENT', 'pet-care-platform/0.1 (university prototype)');
        this.countryCodes = config.get<string>('GEOCODER_COUNTRY_CODES', 'ua');
        this.minGapMs = Number(config.get<number>('GEOCODER_MIN_GAP_MS', 1100));
        this.timeoutMs = Number(config.get<number>('GEOCODER_TIMEOUT_MS', 5000));
        this.fetchFn = fetchFn ?? ((url, init) => fetch(url, init));
    }

    async search(query: string, options: GeocodeSearchOptions): Promise<GeocodeResult[]> {
        const params = new URLSearchParams({
            q: query,
            format: 'jsonv2',
            addressdetails: '1',
            limit: String(options.limit),
            'accept-language': 'uk',
        });
        const countryCodes = options.countryCodes?.length ? options.countryCodes.join(',') : this.countryCodes;
        if (countryCodes) params.set('countrycodes', countryCodes);
        if (options.citiesOnly) params.set('featuretype', 'city');
        const places = await this.get<NominatimPlace[]>(`/search?${params}`);
        return places.map(toResult);
    }

    async reverse(latitude: number, longitude: number): Promise<GeocodeResult | null> {
        const params = new URLSearchParams({
            lat: latitude.toFixed(6),
            lon: longitude.toFixed(6),
            format: 'jsonv2',
            addressdetails: '1',
            zoom: '18',
            'accept-language': 'uk',
        });
        const place = await this.get<NominatimPlace | { error: string }>(`/reverse?${params}`);
        if ('error' in place) return null;
        // Keep the point the user picked; only the address text comes from Nominatim.
        return { ...toResult(place), latitude, longitude };
    }

    private async get<T>(path: string): Promise<T> {
        const cached = this.cache.get(path);
        if (cached && Date.now() - cached.at < CACHE_TTL_MS) return cached.value as T;

        const run = async (): Promise<T> => {
            const wait = this.lastRequestAt + this.minGapMs - Date.now();
            if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait));
            this.lastRequestAt = Date.now();
            const response = await this.fetchFn(`${this.baseUrl}${path}`, {
                headers: { 'User-Agent': this.userAgent, Accept: 'application/json' },
                signal: AbortSignal.timeout(this.timeoutMs),
            });
            if (!response.ok) throw new Error(`Geocoder HTTP ${response.status}`);
            return (await response.json()) as T;
        };

        // One request at a time, in order (the 1 req/s policy is per application).
        const result = this.queue.then(run, run);
        this.queue = result.catch(() => undefined);
        const value = await result;

        if (this.cache.size >= CACHE_MAX_ENTRIES) {
            const oldest = this.cache.keys().next().value;
            if (oldest !== undefined) this.cache.delete(oldest);
        }
        this.cache.set(path, { at: Date.now(), value });
        return value;
    }
}

function toResult(place: NominatimPlace): GeocodeResult {
    const a = place.address ?? {};
    const road = a.road ?? a.pedestrian ?? a.footway;
    return {
        address: shortAddress(place),
        latitude: Number(place.lat),
        longitude: Number(place.lon),
        displayName: place.display_name,
        street: road ? [road, a.house_number].filter(Boolean).join(', ') : null,
        city: a.city ?? a.town ?? a.village ?? a.municipality ?? null,
        district: a.suburb ?? a.neighbourhood ?? a.city_district ?? null,
        state: a.state ?? null,
        countryCode: a.country_code ? a.country_code.toUpperCase() : null,
    };
}

/** "вулиця Городоцька, 15, Львів" instead of Nominatim's long display_name. */
export function shortAddress(place: Pick<NominatimPlace, 'display_name' | 'address'>): string {
    const a = place.address;
    if (!a) return place.display_name;
    const street = a.road ?? a.pedestrian ?? a.footway;
    const city = a.city ?? a.town ?? a.village;
    const parts = [street, street ? a.house_number : undefined, city ?? a.suburb].filter(
        (p): p is string => Boolean(p),
    );
    return parts.length >= 2 ? parts.join(', ') : place.display_name;
}
