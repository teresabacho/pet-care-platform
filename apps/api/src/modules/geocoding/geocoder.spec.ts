import { ConfigService } from '@nestjs/config';
import { GeocoderFetch, NominatimGeocoder, shortAddress } from './geocoder';

function config(values: Record<string, unknown> = {}): ConfigService {
    return { get: (key: string, fallback?: unknown) => (key in values ? values[key] : fallback) } as ConfigService;
}

const GORODOTSKA = {
    lat: '49.8401',
    lon: '24.0210',
    display_name: '15, вулиця Городоцька, Личаківський район, Львів, Львівська область, 79000, Україна',
    address: { road: 'вулиця Городоцька', house_number: '15', city: 'Львів' },
};

function fakeFetch(body: unknown, ok = true) {
    const calls: { url: string; headers: Record<string, string>; at: number }[] = [];
    const fn: GeocoderFetch = async (url, init) => {
        calls.push({ url, headers: init.headers, at: Date.now() });
        return { ok, status: ok ? 200 : 503, json: async () => body };
    };
    return { fn, calls };
}

describe('NominatimGeocoder', () => {
    it('searches with uk language, country filter and a generic User-Agent', async () => {
        const { fn, calls } = fakeFetch([GORODOTSKA]);
        const geocoder = new NominatimGeocoder(config({ GEOCODER_MIN_GAP_MS: 0 }), fn);

        const results = await geocoder.search('Городоцька 15', 5);

        expect(results).toEqual([{ address: 'вулиця Городоцька, 15, Львів', latitude: 49.8401, longitude: 24.021 }]);
        const url = new URL(calls[0].url);
        expect(url.origin + url.pathname).toBe('https://nominatim.openstreetmap.org/search');
        expect(url.searchParams.get('accept-language')).toBe('uk');
        expect(url.searchParams.get('countrycodes')).toBe('ua');
        expect(url.searchParams.get('limit')).toBe('5');
        expect(calls[0].headers['User-Agent']).toMatch(/^pet-care-platform\//);
        expect(calls[0].headers['User-Agent']).not.toMatch(/@/);
    });

    it('reverse keeps the picked point and takes only the address text', async () => {
        const { fn } = fakeFetch(GORODOTSKA);
        const geocoder = new NominatimGeocoder(config({ GEOCODER_MIN_GAP_MS: 0 }), fn);

        const result = await geocoder.reverse(49.84, 24.02);

        expect(result).toEqual({ address: 'вулиця Городоцька, 15, Львів', latitude: 49.84, longitude: 24.02 });
    });

    it('reverse returns null when Nominatim finds nothing', async () => {
        const { fn } = fakeFetch({ error: 'Unable to geocode' });
        const geocoder = new NominatimGeocoder(config({ GEOCODER_MIN_GAP_MS: 0 }), fn);
        expect(await geocoder.reverse(0, 0)).toBeNull();
    });

    it('caches identical requests', async () => {
        const { fn, calls } = fakeFetch([GORODOTSKA]);
        const geocoder = new NominatimGeocoder(config({ GEOCODER_MIN_GAP_MS: 0 }), fn);
        await geocoder.search('Городоцька 15', 5);
        await geocoder.search('Городоцька 15', 5);
        expect(calls).toHaveLength(1);
    });

    it('keeps at least the minimum gap between requests, also for parallel calls', async () => {
        const { fn, calls } = fakeFetch([GORODOTSKA]);
        const geocoder = new NominatimGeocoder(config({ GEOCODER_MIN_GAP_MS: 150 }), fn);
        await Promise.all([geocoder.search('a1 b', 1), geocoder.search('a2 b', 1), geocoder.search('a3 b', 1)]);
        expect(calls).toHaveLength(3);
        expect(calls[1].at - calls[0].at).toBeGreaterThanOrEqual(140);
        expect(calls[2].at - calls[1].at).toBeGreaterThanOrEqual(140);
    });

    it('throws on HTTP errors and does not break the queue for later calls', async () => {
        let fail = true;
        const fn: GeocoderFetch = async () =>
            fail
                ? { ok: false, status: 429, json: async () => ({}) }
                : { ok: true, status: 200, json: async () => [GORODOTSKA] };
        const geocoder = new NominatimGeocoder(config({ GEOCODER_MIN_GAP_MS: 0 }), fn);
        await expect(geocoder.search('x y z', 1)).rejects.toThrow('Geocoder HTTP 429');
        fail = false;
        await expect(geocoder.search('x y z', 1)).resolves.toHaveLength(1);
    });
});

describe('shortAddress', () => {
    it('falls back to display_name when there is no street', () => {
        expect(shortAddress({ display_name: 'Львів, Україна', address: { city: 'Львів' } })).toBe('Львів, Україна');
    });
});
