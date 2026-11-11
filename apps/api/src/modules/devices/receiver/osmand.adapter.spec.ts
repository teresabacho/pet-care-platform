import { ConfigService } from '@nestjs/config';
import { DeviceProtocol } from '@pet-care/shared';
import { DecodedMessage, HttpRequestData } from './adapter';
import { OsmandAdapter } from './osmand.adapter';
import { ReceiverServer } from './receiver.server';
import { ReceiverService } from './receiver.service';

// Synthetic data only: a made-up client identifier and a spot near Lviv (49.8, 24.0).
const ID = 'test-phone-0042';
const RECEIVED = new Date('2026-11-11T09:00:00Z');

const adapter = new OsmandAdapter();
const query = (qs: string, method = 'GET'): HttpRequestData => ({
    method,
    path: '/',
    query: new URLSearchParams(qs),
    body: '',
    contentType: null,
});
const json = (body: unknown): HttpRequestData => ({
    method: 'POST',
    path: '/',
    query: new URLSearchParams(),
    body: JSON.stringify(body),
    contentType: 'application/json; charset=utf-8',
});
const decode = (req: HttpRequestData): DecodedMessage => {
    const msg = adapter.decode(req, RECEIVED);
    if (!msg) throw new Error('not decoded');
    return msg;
};

describe('OsmandAdapter (Traccar Client)', () => {
    it('is the osmand protocol over HTTP on 5055', () => {
        expect(adapter.protocol).toBe(DeviceProtocol.OSMAND);
        expect([adapter.transport, adapter.defaultPort]).toEqual(['http', 5055]);
    });

    it('decodes query parameters (seconds timestamp, knots, battery %)', () => {
        const msg = decode(
            query(`id=${ID}&timestamp=1794387015&lat=49.8&lon=24.0&speed=2.5&bearing=90&altitude=290&accuracy=4.7&batt=81&charge=false`),
        );
        expect(msg.externalId).toBe(ID);
        const [p] = msg.positions;
        expect(p.fixTime.toISOString()).toBe('2026-11-11T08:50:15.000Z');
        expect([p.latitude, p.longitude]).toEqual([49.8, 24.0]);
        expect(p).toMatchObject({ valid: true, speedKnots: 2.5, course: 90, altitude: 290, accuracy: 4.7, batteryLevel: 81 });
        expect(p.serverTime).toBe(RECEIVED);
    });

    it('accepts deviceid, location=lat,lon, heading, millisecond and ISO timestamps, valid=false', () => {
        const [a] = decode(query(`deviceid=${ID}&location=49.8,24.0&heading=45&timestamp=1794387015123`)).positions;
        expect(a.fixTime.toISOString()).toBe('2026-11-11T08:50:15.123Z');
        expect([a.latitude, a.longitude, a.course]).toEqual([49.8, 24.0, 45]);
        const [b] = decode(query(`id=${ID}&lat=49.8&lon=24&timestamp=2026-11-11T08:50:15Z&valid=false`)).positions;
        expect(b.fixTime.toISOString()).toBe('2026-11-11T08:50:15.000Z');
        expect(b.valid).toBe(false);
    });

    it('reads a form body when the URL has no query', () => {
        const req = { ...query(''), method: 'POST', body: `id=${ID}&lat=49.8&lon=24.0&timestamp=1794387015` };
        expect(decode(req).positions).toHaveLength(1);
    });

    it('decodes the JSON body of Traccar Client 9+ (m/s → knots, battery 0..1 → %)', () => {
        const msg = decode(
            json({
                device_id: ID,
                location: {
                    timestamp: '2026-11-11T08:50:15.000Z',
                    coords: { latitude: 49.8, longitude: 24.0, speed: 1.4, heading: 180, accuracy: 5, altitude: 290 },
                    is_moving: true,
                    battery: { level: 0.81, is_charging: false },
                },
            }),
        );
        const [p] = msg.positions;
        expect(msg.externalId).toBe(ID);
        expect(p.fixTime.toISOString()).toBe('2026-11-11T08:50:15.000Z');
        expect(p.speedKnots).toBeCloseTo(2.7214, 3);
        expect(p).toMatchObject({ latitude: 49.8, longitude: 24.0, course: 180, accuracy: 5, motion: true, batteryLevel: 81 });
    });

    it('decodes a JSON array of buffered locations; negative speed/heading mean unknown', () => {
        const loc = (s: string) => ({
            timestamp: `2026-11-11T08:50:${s}Z`,
            coords: { latitude: 49.8, longitude: 24.0, speed: -1, heading: -1 },
        });
        const msg = decode(json({ device_id: ID, location: [loc('00'), loc('10')] }));
        expect(msg.positions).toHaveLength(2);
        expect(msg.positions[0]).toMatchObject({ speedKnots: null, course: null });
    });

    it('gives no position without coordinates, and null without an id or with broken JSON', () => {
        expect(decode(query(`id=${ID}&batt=50`)).positions).toEqual([]);
        expect(decode(json({ device_id: ID, location: { timestamp: '2026-11-11T08:50:00Z' } })).positions).toEqual([]);
        expect(adapter.decode(query('lat=49.8&lon=24.0'), RECEIVED)).toBeNull();
        expect(adapter.decode({ ...json({}), body: '{oops' }, RECEIVED)).toBeNull();
    });
});

describe('ReceiverServer (HTTP)', () => {
    it('answers 200 when stored, 404 for an unknown device, 400 for a bad request', async () => {
        const ingest = jest
            .fn()
            .mockResolvedValueOnce({ status: 'stored' })
            .mockResolvedValueOnce({ status: 'unknown-device' });
        const server = new ReceiverServer({ ingest } as unknown as ReceiverService, new ConfigService({}));
        const port = await server.start(adapter, 0);
        try {
            const url = `http://127.0.0.1:${port}/?id=${ID}&lat=49.8&lon=24.0&timestamp=1794387015`;
            expect((await fetch(url, { method: 'POST' })).status).toBe(200);
            const res = await fetch(`http://127.0.0.1:${port}/`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ device_id: 'other', location: { coords: { latitude: 49.8, longitude: 24 } } }),
            });
            expect(res.status).toBe(404);
            expect((await fetch(`http://127.0.0.1:${port}/`)).status).toBe(400);
            expect(ingest).toHaveBeenCalledTimes(2);
            expect((ingest.mock.calls[0][1] as DecodedMessage).externalId).toBe(ID);
        } finally {
            await server.onApplicationShutdown();
        }
    });
});
