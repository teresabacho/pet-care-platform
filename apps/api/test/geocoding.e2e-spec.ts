import { ClassSerializerInterceptor, INestApplication, ValidationPipe } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import { DataSource } from 'typeorm';
import * as request from 'supertest';
import { AppModule } from '../src/app.module';
import { GEOCODER, GeocodeResult, GeocodeSearchOptions, Geocoder } from '../src/modules/geocoding/geocoder';
import { cleanupTrackingFixture, createTrackingFixture, TrackingFixture } from './utils/tracking-fixture';

/** Geocoding proxy endpoints. The real Nominatim is replaced by a fake — no internet in tests. */
describe('Geocoding (e2e)', () => {
    let app: INestApplication;
    let dataSource: DataSource;
    let fx: TrackingFixture;

    const RYNOK: GeocodeResult = {
        address: 'площа Ринок, 1, Львів',
        latitude: 49.8419,
        longitude: 24.0315,
        displayName: '1, площа Ринок, Галицький район, Львів, Україна',
        street: 'площа Ринок, 1',
        city: 'Львів',
        district: 'Галицький район',
        state: 'Львівська область',
        countryCode: 'UA',
    };
    const fakeGeocoder = {
        down: false,
        lastOptions: null as GeocodeSearchOptions | null,
        async search(query: string, options: GeocodeSearchOptions): Promise<GeocodeResult[]> {
            if (this.down) throw new Error('ECONNREFUSED');
            this.lastOptions = options;
            return query.includes('Ринок') || query.includes('Льв') ? [RYNOK] : [];
        },
        async reverse(latitude: number, longitude: number): Promise<GeocodeResult | null> {
            if (this.down) throw new Error('ECONNREFUSED');
            return latitude > 0 ? { ...RYNOK, latitude, longitude } : null;
        },
    } satisfies Geocoder & Record<string, unknown>;

    beforeAll(async () => {
        const moduleFixture = await Test.createTestingModule({ imports: [AppModule] })
            .overrideProvider(GEOCODER)
            .useValue(fakeGeocoder)
            .compile();
        app = moduleFixture.createNestApplication();
        app.useGlobalPipes(new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true }));
        app.useGlobalInterceptors(new ClassSerializerInterceptor(app.get(Reflector)));
        await app.init();
        dataSource = app.get(DataSource);
        fx = await createTrackingFixture(app, 'geocoding');
    });

    afterAll(async () => {
        await cleanupTrackingFixture(dataSource, fx);
        await app.close();
    });

    beforeEach(() => {
        fakeGeocoder.down = false;
    });

    const get = (path: string) =>
        request(app.getHttpServer()).get(path).set('Authorization', `Bearer ${fx.owner.token}`);

    it('GET /geocoding/search returns points for an address', async () => {
        const res = await get(`/geocoding/search?q=${encodeURIComponent('площа Ринок 1')}`).expect(200);
        expect(res.body).toEqual([RYNOK]);
    });

    it('GET /geocoding/search returns [] when nothing is found', async () => {
        const res = await get('/geocoding/search?q=nowhere').expect(200);
        expect(res.body).toEqual([]);
    });

    it('GET /geocoding/search validates the query (400)', async () => {
        await get('/geocoding/search?q=a').expect(400);
        await get('/geocoding/search').expect(400);
        await get('/geocoding/search?q=abc&type=street').expect(400);
        await get('/geocoding/search?q=abc&countries=ukraine').expect(400);
    });

    it('GET /geocoding/search?type=city&countries=… searches settlements in the given countries', async () => {
        const res = await get(`/geocoding/search?q=${encodeURIComponent('Льв')}&type=city&countries=ua,pl,hu`).expect(200);
        expect(res.body).toEqual([RYNOK]);
        expect(fakeGeocoder.lastOptions).toEqual({ limit: 8, countryCodes: ['ua', 'pl', 'hu'], citiesOnly: true });
    });

    it('GET /geocoding/reverse returns the address and keeps the picked point', async () => {
        const res = await get('/geocoding/reverse?lat=49.84&lng=24.03').expect(200);
        expect(res.body).toEqual({ ...RYNOK, latitude: 49.84, longitude: 24.03 });
    });

    it('GET /geocoding/reverse → 404 when no address, 400 for bad coordinates', async () => {
        await get('/geocoding/reverse?lat=-10&lng=24.03').expect(404);
        await get('/geocoding/reverse?lat=200&lng=24.03').expect(400);
    });

    it('returns 503 with a Ukrainian message when the geocoder is down', async () => {
        fakeGeocoder.down = true;
        const res = await get(`/geocoding/search?q=${encodeURIComponent('площа Ринок 1')}`).expect(503);
        expect(res.body.message).toContain('тимчасово недоступний');
    });

    it('is public: guests can search and reverse (city picker, caretaker cards)', async () => {
        const server = app.getHttpServer();
        await request(server).get(`/geocoding/search?q=${encodeURIComponent('площа Ринок 1')}`).expect(200);
        await request(server).get('/geocoding/reverse?lat=49.84&lng=24.03').expect(200);
    });
});
