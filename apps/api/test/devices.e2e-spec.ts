import { INestApplication } from '@nestjs/common';
import { DataSource } from 'typeorm';
import * as request from 'supertest';
import { mkdtemp, rm, writeFile } from 'fs/promises';
import { tmpdir } from 'os';
import { join } from 'path';
import { DeviceProtocol, DeviceType, ServiceType, ToiletEventSource } from '@pet-care/shared';
import { DeviceImportService } from '../src/modules/devices/import/device-import.service';
import { FetchLike } from '../src/modules/devices/import/traccar-client';
import { TraccarApiPosition } from '../src/modules/devices/import/traccar-normalize';
import {
    cleanupTrackingFixture,
    createE2eApp,
    createInProgressBooking,
    createTrackingFixture,
    setPlatformRole,
    TrackingFixture,
} from './utils/tracking-fixture';

// Synthetic data only: a made-up spot and made-up identifiers. Never real walks or IMEIs.
const LAT = 49.8;
const LNG = 24.0;
const uid = (): string => `TEST${Date.now()}${Math.floor(Math.random() * 1e6)}`;

describe('Devices, raw positions and toilet events (e2e)', () => {
    let app: INestApplication;
    let dataSource: DataSource;
    let fx: TrackingFixture;
    let importer: DeviceImportService;
    let dir: string;
    let trackerId: string;
    let trackerExternalId: string;
    let phoneId: string;

    beforeAll(async () => {
        app = await createE2eApp();
        dataSource = app.get(DataSource);
        importer = app.get(DeviceImportService);
        fx = await createTrackingFixture(app, 'devices');
        dir = await mkdtemp(join(tmpdir(), 'devices-e2e-'));
    });

    afterAll(async () => {
        // Devices cascade from users; positions and toilet events cascade from devices / sessions.
        await cleanupTrackingFixture(dataSource, fx);
        await rm(dir, { recursive: true, force: true });
        await app.close();
    });

    const server = () => app.getHttpServer();

    describe('device registry', () => {
        it('401 without a token', async () => {
            await request(server()).get('/devices').expect(401);
        });

        it('403: an owner cannot register a tracker directly (only by claim code)', async () => {
            await request(server())
                .post('/devices')
                .set('Authorization', `Bearer ${fx.owner.token}`)
                .send({ type: DeviceType.TRACKER, protocol: DeviceProtocol.TLT2H, name: 'x', externalId: uid(), petId: fx.petId })
                .expect(403);
        });

        it('a platform admin registers a tracker directly for their pet (research devices)', async () => {
            await setPlatformRole(dataSource, fx.owner.id, 'ADMIN');
            trackerExternalId = uid();
            const res = await request(server())
                .post('/devices')
                .set('Authorization', `Bearer ${fx.owner.token}`)
                .send({
                    type: DeviceType.TRACKER,
                    protocol: DeviceProtocol.TLT2H,
                    model: 'Mictrack MT710',
                    name: `tracker-${trackerExternalId}`,
                    externalId: trackerExternalId,
                    petId: fx.petId,
                })
                .expect(201);
            expect(res.body).toMatchObject({ type: 'TRACKER', protocol: 'tlt2h', petId: fx.petId, userId: fx.owner.id });
            expect(res.body).not.toHaveProperty('claimCodeHash');
            trackerId = res.body.id;
        });

        it('400 on invalid payload', async () => {
            await request(server())
                .post('/devices')
                .set('Authorization', `Bearer ${fx.owner.token}`)
                .send({ type: 'WATCH', protocol: 'tlt2h', name: 'x' })
                .expect(400);
        });

        it('409 on a duplicate external id', async () => {
            await request(server())
                .post('/devices')
                .set('Authorization', `Bearer ${fx.owner.token}`)
                .send({ type: DeviceType.TRACKER, protocol: DeviceProtocol.TLT2H, name: 'dup', externalId: trackerExternalId })
                .expect(409);
            await setPlatformRole(dataSource, fx.owner.id, null);
        });

        it('403 when an admin links a tracker to someone else’s pet', async () => {
            await setPlatformRole(dataSource, fx.stranger.id, 'ADMIN');
            await request(server())
                .post('/devices')
                .set('Authorization', `Bearer ${fx.stranger.token}`)
                .send({ type: DeviceType.TRACKER, protocol: DeviceProtocol.TLT2H, name: 'x', externalId: uid(), petId: fx.petId })
                .expect(403);
            await setPlatformRole(dataSource, fx.stranger.id, null);
        });

        it('403 when a non-caretaker registers a phone', async () => {
            await request(server())
                .post('/devices')
                .set('Authorization', `Bearer ${fx.owner.token}`)
                .send({ type: DeviceType.PHONE, protocol: DeviceProtocol.OSMAND, name: 'p', externalId: uid() })
                .expect(403);
        });

        it('400 when a phone is linked to a pet', async () => {
            await request(server())
                .post('/devices')
                .set('Authorization', `Bearer ${fx.caretaker.token}`)
                .send({ type: DeviceType.PHONE, protocol: DeviceProtocol.OSMAND, name: 'p', externalId: uid(), petId: fx.petId })
                .expect(400);
        });

        it('caretaker registers their phone', async () => {
            const res = await request(server())
                .post('/devices')
                .set('Authorization', `Bearer ${fx.caretaker.token}`)
                .send({ type: DeviceType.PHONE, protocol: DeviceProtocol.OSMAND, name: `phone-${uid()}`, externalId: uid() })
                .expect(201);
            expect(res.body.petId).toBeNull();
            phoneId = res.body.id;
        });

        it('lists only the caller’s own devices', async () => {
            const res = await request(server()).get('/devices').set('Authorization', `Bearer ${fx.owner.token}`).expect(200);
            expect(res.body.map((d: { id: string }) => d.id)).toEqual([trackerId]);
            const strangers = await request(server())
                .get('/devices')
                .set('Authorization', `Bearer ${fx.stranger.token}`)
                .expect(200);
            expect(strangers.body).toEqual([]);
        });

        it('403 / 404 on a single device', async () => {
            await request(server())
                .get(`/devices/${trackerId}`)
                .set('Authorization', `Bearer ${fx.stranger.token}`)
                .expect(403);
            await request(server())
                .get('/devices/00000000-0000-0000-0000-000000000000')
                .set('Authorization', `Bearer ${fx.owner.token}`)
                .expect(404);
        });

        it('owner renames the tracker; stranger cannot change or delete it', async () => {
            const res = await request(server())
                .patch(`/devices/${trackerId}`)
                .set('Authorization', `Bearer ${fx.owner.token}`)
                .send({ name: `renamed-${trackerExternalId}` })
                .expect(200);
            expect(res.body.name).toBe(`renamed-${trackerExternalId}`);
            await request(server())
                .patch(`/devices/${trackerId}`)
                .set('Authorization', `Bearer ${fx.stranger.token}`)
                .send({ name: 'hijack' })
                .expect(403);
            await request(server())
                .delete(`/devices/${trackerId}`)
                .set('Authorization', `Bearer ${fx.stranger.token}`)
                .expect(403);
        });

        it('caretaker deletes their phone', async () => {
            await request(server())
                .delete(`/devices/${phoneId}`)
                .set('Authorization', `Bearer ${fx.caretaker.token}`)
                .expect(204);
        });
    });

    describe('raw position import (Traccar file + API, deduplicated)', () => {
        const countPositions = async (): Promise<number> => {
            const [row] = await dataSource.query<{ n: number }[]>(
                'SELECT COUNT(*)::int AS n FROM device_positions WHERE device_id = $1',
                [trackerId],
            );
            return row.n;
        };

        it('imports a CSV export, dropping 0,0 fixes and the repeated fix time', async () => {
            const file = join(dir, '2030-01-01_mt710.csv');
            await writeFile(
                file,
                [
                    'id,deviceId,protocol,serverTime,deviceTime,fixTime,valid,latitude,longitude,speed,accuracy,battery',
                    `1,9,tlt2h,2030-01-01 10:00:01,2030-01-01 10:00:00,2030-01-01 10:00:00,true,${LAT},${LNG},0.5,0,4.1`,
                    `2,9,tlt2h,2030-01-01 10:01:30,2030-01-01 10:01:30,2030-01-01 10:00:00,true,${LAT},${LNG},0.0,0,4.1`,
                    `3,9,tlt2h,2030-01-01 10:00:11,2030-01-01 10:00:10,2030-01-01 10:00:10,true,${LAT + 0.0001},${LNG},1.0,0,4.1`,
                    '4,9,tlt2h,2030-01-01 10:00:21,1980-01-06 00:00:00,2030-01-01 10:00:20,false,0,0,0,0,4.1',
                ].join('\n'),
            );
            const r = await importer.importFromFile(file, 'UTC', trackerId);
            expect(r.cleaning).toMatchObject({ input: 4, kept: 2, noFix: 1, duplicateFixTime: 1 });
            expect(r.inserted).toBe(2);
            expect(await countPositions()).toBe(2);

            const again = await importer.importFromFile(file, 'UTC', trackerId);
            expect(again).toMatchObject({ inserted: 0, alreadyStored: 2 });
            expect(await countPositions()).toBe(2);
        });

        it('stores the point as geography with longitude first', async () => {
            const [row] = await dataSource.query<{ lat: number; lng: number }[]>(
                `SELECT ST_Y(geog::geometry) AS lat, ST_X(geog::geometry) AS lng FROM device_positions
                 WHERE device_id = $1 ORDER BY fix_time LIMIT 1`,
                [trackerId],
            );
            expect(Number(row.lat)).toBeCloseTo(LAT, 6);
            expect(Number(row.lng)).toBeCloseTo(LNG, 6);
        });

        it('API import of the same walk adds only the new fix', async () => {
            const apiPositions: TraccarApiPosition[] = [
                { id: 1, deviceId: 9, fixTime: '2030-01-01T10:00:00.000+00:00', latitude: LAT, longitude: LNG },
                { id: 3, deviceId: 9, fixTime: '2030-01-01T10:00:10.000+00:00', latitude: LAT, longitude: LNG },
                { id: 5, deviceId: 9, fixTime: '2030-01-01T10:00:30.000+00:00', latitude: LAT, longitude: LNG, accuracy: 7 },
            ];
            const urls: string[] = [];
            const fake: FetchLike = async (url, init) => {
                urls.push(url);
                expect(init.headers.Authorization).toMatch(/^Bearer /);
                const body = url.includes('/api/devices')
                    ? [{ id: 9, name: 'remote', uniqueId: trackerExternalId }]
                    : apiPositions;
                return { ok: true, status: 200, json: async () => body };
            };
            importer.setFetch(fake);
            process.env.TRACCAR_TOKEN = 'test-token';
            try {
                const [device] = await importer.resolveDevices(trackerId);
                const r = await importer.importFromApi(
                    device,
                    new Date('2030-01-01T09:00:00Z'),
                    new Date('2030-01-01T11:00:00Z'),
                );
                expect(r).toMatchObject({ inserted: 1, alreadyStored: 2 });
                expect(await countPositions()).toBe(3);
                expect(urls[1]).toContain('deviceId=9');
                expect(urls.join(' ')).not.toContain('test-token');
            } finally {
                delete process.env.TRACCAR_TOKEN;
            }
        });

        it('fails clearly when the device is unknown on the Traccar server', async () => {
            importer.setFetch(async () => ({ ok: true, status: 200, json: async () => [] }));
            process.env.TRACCAR_TOKEN = 'test-token';
            try {
                const [device] = await importer.resolveDevices(trackerId);
                await expect(importer.importFromApi(device, new Date(), new Date())).rejects.toThrow(/not found/);
            } finally {
                delete process.env.TRACCAR_TOKEN;
            }
        });
    });

    describe('toilet notes import', () => {
        it('matches each note to the nearest position in time and stays idempotent', async () => {
            const file = join(dir, '2030-01-01_toilet.txt');
            // 11:00:05 UTC+1 (Central European, winter) = 10:00:05 UTC → nearest fix 10:00:00 or 10:00:10 (5 s)
            // 13:00 local = 12:00 UTC → no position within 5 minutes
            await writeFile(file, '11:00:05 туалет\n13:00 туалет пізно\n');
            const r = await importer.importToiletNotes(file, trackerId, 'Europe/Warsaw', 300);
            expect(r).toMatchObject({ notes: 2, inserted: 2, matched: 1, unmatched: 1 });

            const again = await importer.importToiletNotes(file, trackerId, 'Europe/Warsaw', 300);
            expect(again).toMatchObject({ inserted: 0, updated: 2 });

            const res = await request(server())
                .get(`/devices/${trackerId}/toilet-events`)
                .set('Authorization', `Bearer ${fx.owner.token}`)
                .expect(200);
            expect(res.body).toHaveLength(2);
            expect(res.body[0]).toMatchObject({ source: ToiletEventSource.IMPORT, note: 'туалет' });
            expect(res.body[0].occurredAt).toBe('2030-01-01T10:00:05.000Z');
            expect(res.body[0].latitude).toBeCloseTo(LAT, 3);
            expect(res.body[1].latitude).toBeNull();

            await request(server())
                .get(`/devices/${trackerId}/toilet-events`)
                .set('Authorization', `Bearer ${fx.stranger.token}`)
                .expect(403);
        });
    });

    describe('toilet button during a walk', () => {
        let sessionId: string;

        beforeAll(async () => {
            ({ sessionId } = await createInProgressBooking(app, dataSource, fx, ServiceType.WALKING));
        });

        it('caretaker marks a toilet stop with the last live coordinates', async () => {
            const res = await request(server())
                .post(`/tracking/sessions/${sessionId}/toilet-events`)
                .set('Authorization', `Bearer ${fx.caretaker.token}`)
                .send({ latitude: LAT, longitude: LNG, note: 'пісяв' })
                .expect(201);
            expect(res.body).toMatchObject({ sessionId, source: ToiletEventSource.BUTTON, note: 'пісяв' });
            expect(res.body.latitude).toBeCloseTo(LAT, 6);
            expect(res.body.longitude).toBeCloseTo(LNG, 6);
        });

        it('without coordinates takes the nearest stored track point', async () => {
            const at = new Date();
            await dataSource.query(
                `INSERT INTO track_points (session_id, latitude, longitude, timestamp, geom)
                 VALUES ($1, $2, $3, $4, ST_SetSRID(ST_MakePoint($3, $2), 4326))`,
                [sessionId, LAT + 0.001, LNG, new Date(at.getTime() - 20_000)],
            );
            const res = await request(server())
                .post(`/tracking/sessions/${sessionId}/toilet-events`)
                .set('Authorization', `Bearer ${fx.caretaker.token}`)
                .send({ occurredAt: at.toISOString() })
                .expect(201);
            expect(res.body.latitude).toBeCloseTo(LAT + 0.001, 6);
        });

        it('400 with only one coordinate', async () => {
            await request(server())
                .post(`/tracking/sessions/${sessionId}/toilet-events`)
                .set('Authorization', `Bearer ${fx.caretaker.token}`)
                .send({ latitude: LAT })
                .expect(400);
        });

        it('only the caretaker can press it; participants can list', async () => {
            await request(server())
                .post(`/tracking/sessions/${sessionId}/toilet-events`)
                .set('Authorization', `Bearer ${fx.owner.token}`)
                .send({})
                .expect(403);
            await request(server())
                .post(`/tracking/sessions/${sessionId}/toilet-events`)
                .send({})
                .expect(401);
            const list = await request(server())
                .get(`/tracking/sessions/${sessionId}/toilet-events`)
                .set('Authorization', `Bearer ${fx.owner.token}`)
                .expect(200);
            expect(list.body).toHaveLength(2);
            await request(server())
                .get(`/tracking/sessions/${sessionId}/toilet-events`)
                .set('Authorization', `Bearer ${fx.stranger.token}`)
                .expect(403);
        });

        it('404 for an unknown session', async () => {
            await request(server())
                .post('/tracking/sessions/00000000-0000-0000-0000-000000000000/toilet-events')
                .set('Authorization', `Bearer ${fx.caretaker.token}`)
                .send({})
                .expect(404);
        });
    });
});
