import { mkdtemp, rm, writeFile } from 'fs/promises';
import { tmpdir } from 'os';
import { join } from 'path';
import { Workbook } from 'exceljs';
import { parseTimestamp, wallTimeToUtc } from './zoned-time';
import { cleanPositions, findWaitingForFix, RawPosition } from './raw-position';
import { parseCsv, readExportFile } from './export-file-reader';
import { apiToPosition } from './traccar-normalize';
import { dateFromFileName, parseToiletNotes } from './toilet-notes-parser';
import { FetchLike, TraccarClient } from './traccar-client';

// Synthetic coordinates only (a made-up spot near Lviv). Never real walk data.
const LAT = 49.8;
const LNG = 24.0;

function pos(fixIso: string, over: Partial<RawPosition> = {}): RawPosition {
    return {
        fixTime: new Date(fixIso),
        deviceTime: null,
        serverTime: null,
        latitude: LAT,
        longitude: LNG,
        valid: true,
        speedKnots: null,
        course: null,
        altitude: null,
        accuracy: null,
        batteryVoltage: null,
        batteryLevel: null,
        alarm: null,
        motion: null,
        sourcePositionId: null,
        ...over,
    };
}

describe('zoned time', () => {
    it('converts Central European wall time to UTC in winter (+01:00) and summer (+02:00)', () => {
        const base = { hour: 14, minute: 32 };
        expect(wallTimeToUtc({ year: 2026, month: 11, day: 10, ...base }, 'Europe/Warsaw').toISOString()).toBe(
            '2026-11-10T13:32:00.000Z',
        );
        expect(wallTimeToUtc({ year: 2026, month: 7, day: 1, ...base }, 'Europe/Warsaw').toISOString()).toBe(
            '2026-07-01T12:32:00.000Z',
        );
    });

    it('switches offset exactly at the 2026 DST boundaries (Central European time)', () => {
        const at = (s: string): string | undefined => parseTimestamp(s, 'Europe/Warsaw')?.toISOString();
        // 29 March: 02:00 CET → 03:00 CEST
        expect(at('2026-03-29 01:59:59')).toBe('2026-03-29T00:59:59.000Z');
        expect(at('2026-03-29 03:00:00')).toBe('2026-03-29T01:00:00.000Z');
        // 25 October: 03:00 CEST → 02:00 CET
        expect(at('2026-10-25 01:59:59')).toBe('2026-10-24T23:59:59.000Z');
        expect(at('2026-10-25 03:00:00')).toBe('2026-10-25T02:00:00.000Z');
        // repeated hour → winter offset; nonexistent spring time → one hour later
        expect(at('2026-10-25 02:30:00')).toBe('2026-10-25T01:30:00.000Z');
        expect(at('2026-03-29 02:30:00')).toBe('2026-03-29T01:30:00.000Z');
    });

    it('keeps explicit offsets and reads naive strings in the given zone', () => {
        expect(parseTimestamp('2026-11-10T14:33:53.000+00:00', 'Europe/Warsaw')?.toISOString()).toBe(
            '2026-11-10T14:33:53.000Z',
        );
        expect(parseTimestamp('2026-11-10 14:33:53', 'UTC')?.toISOString()).toBe('2026-11-10T14:33:53.000Z');
        expect(parseTimestamp('2026-11-10 14:33:53', 'Europe/Warsaw')?.toISOString()).toBe(
            '2026-11-10T13:33:53.000Z',
        );
        expect(parseTimestamp('', 'UTC')).toBeNull();
        expect(parseTimestamp('not a date', 'UTC')).toBeNull();
    });
});

describe('cleanPositions', () => {
    it('drops 0,0 fixes, pre-2000 times and repeated fix times (MT710 duplicate after a command)', () => {
        const { positions, stats } = cleanPositions([
            pos('2026-11-10T10:00:00Z'),
            pos('2026-11-10T10:00:00Z', { alarm: 'tow' }),
            pos('2026-11-10T10:00:10Z', { latitude: 0, longitude: 0 }),
            pos('1980-01-06T00:00:00Z'),
            pos('2026-11-10T10:00:20Z'),
        ]);
        expect(positions.map((p) => p.fixTime.toISOString())).toEqual([
            '2026-11-10T10:00:00.000Z',
            '2026-11-10T10:00:20.000Z',
        ]);
        expect(positions[0].alarm).toBeNull();
        expect(stats).toEqual({ input: 5, kept: 2, noFix: 1, badTime: 1, duplicateFixTime: 1 });
    });
});

describe('findWaitingForFix', () => {
    it('groups rows that repeat an old fix into stretches by server time', () => {
        const stale = (server: string) => pos('2026-11-10T16:46:41Z', { serverTime: new Date(server) });
        const waits = findWaitingForFix([
            pos('2026-11-10T16:46:41Z', { serverTime: new Date('2026-11-10T16:46:41Z') }),
            stale('2026-11-10T20:31:00Z'),
            stale('2026-11-10T20:38:00Z'),
            stale('2026-11-10T20:45:00Z'),
            pos('2026-11-10T20:45:35Z', { serverTime: new Date('2026-11-10T20:45:35Z') }),
            pos('2026-11-10T21:00:00Z', { valid: false, serverTime: new Date('2026-11-10T22:30:00Z') }),
            pos('2026-11-10T21:05:00Z', { serverTime: new Date('2026-11-10T21:30:00Z') }),
        ]);
        expect(waits).toEqual([
            { from: '2026-11-10T20:31:00.000Z', to: '2026-11-10T20:45:00.000Z', rows: 3, staleFix: '2026-11-10T16:46:41.000Z' },
            { from: '2026-11-10T22:30:00.000Z', to: '2026-11-10T22:30:00.000Z', rows: 1, staleFix: '2026-11-10T21:00:00.000Z' },
        ]);
    });
});

describe('export files', () => {
    let dir: string;
    beforeAll(async () => {
        dir = await mkdtemp(join(tmpdir(), 'traccar-export-'));
    });
    afterAll(async () => {
        await rm(dir, { recursive: true, force: true });
    });

    it('parses quoted CSV fields', () => {
        expect(parseCsv('a,b\r\n"x, y","say ""hi"""\n')).toEqual([
            ['a', 'b'],
            ['x, y', 'say "hi"'],
        ]);
    });

    it('reads the CSV export with raw Traccar keys', async () => {
        const file = join(dir, '2026-11-10_mt710.csv');
        await writeFile(
            file,
            [
                'id,deviceId,protocol,serverTime,deviceTime,fixTime,valid,latitude,longitude,altitude,speed,course,address,accuracy,alarm,motion,battery',
                `11,1,tlt2h,2026-11-10 14:00:01,2026-11-10 14:00:00,2026-11-10 14:00:00,true,${LAT},${LNG},0.0,1.5,90,,0.0,,true,4.15`,
                `12,1,tlt2h,2026-11-10 14:00:11,2026-11-10 14:00:10,2026-11-10 14:00:10,true,${LAT},${LNG},0.0,0.0,0,,0.0,tow,false,4.14`,
            ].join('\n'),
        );
        const parsed = await readExportFile(file, 'UTC');
        expect(parsed.protocols).toEqual(['tlt2h']);
        expect(parsed.positions).toHaveLength(2);
        expect(parsed.positions[0]).toMatchObject({
            fixTime: new Date('2026-11-10T14:00:00Z'),
            speedKnots: 1.5,
            batteryVoltage: 4.15,
            motion: true,
            sourcePositionId: '11',
        });
        expect(parsed.positions[1].alarm).toBe('tow');
    });

    it('reads the XLSX report with human column titles and unit suffixes', async () => {
        const file = join(dir, '2026-11-10_iphone.xlsx');
        const wb = new Workbook();
        const ws = wb.addWorksheet('Positions');
        ws.addRow(['Fix Time', 'Latitude', 'Longitude', 'Speed', 'Accuracy', 'Valid', 'Battery Level (%)', 'Protocol']);
        ws.addRow(['2026-11-10 15:00:00', LAT, LNG, '3.704 km/h', '5.2 m', 'Yes', '90', 'osmand']);
        ws.addRow([new Date(Date.UTC(2026, 10, 10, 15, 0, 10)), LAT, LNG, '0 kn', '4', 'No', '89', 'osmand']);
        await wb.xlsx.writeFile(file);

        const parsed = await readExportFile(file, 'Europe/Warsaw');
        expect(parsed.protocols).toEqual(['osmand']);
        expect(parsed.positions.map((p) => p.fixTime.toISOString())).toEqual([
            '2026-11-10T14:00:00.000Z',
            '2026-11-10T14:00:10.000Z',
        ]);
        expect(parsed.positions[0].speedKnots).toBeCloseTo(2, 5);
        expect(parsed.positions[0]).toMatchObject({ accuracy: 5.2, batteryLevel: 90, valid: true });
        expect(parsed.positions[1].valid).toBe(false);
    });

    it('rejects a file without a Fix Time column', async () => {
        const file = join(dir, 'other.csv');
        await writeFile(file, 'foo,bar\n1,2\n');
        await expect(readExportFile(file, 'UTC')).rejects.toThrow(/Fix Time/);
    });
});

describe('apiToPosition', () => {
    it('maps the REST position and its attributes', () => {
        const p = apiToPosition({
            id: 7,
            deviceId: 1,
            fixTime: '2026-11-10T14:00:00.000+00:00',
            latitude: LAT,
            longitude: LNG,
            speed: 2,
            accuracy: 6,
            attributes: { batteryLevel: 80, battery: 4.1, motion: true, alarm: 'tow' },
        });
        expect(p).toMatchObject({
            fixTime: new Date('2026-11-10T14:00:00Z'),
            speedKnots: 2,
            accuracy: 6,
            batteryLevel: 80,
            batteryVoltage: 4.1,
            alarm: 'tow',
            sourcePositionId: '7',
        });
    });
});

describe('toilet notes', () => {
    it('reads time lines, date headers, full date-times and CSV rows', () => {
        const text = [
            '# прогулянка',
            '14:32 туалет',
            '14:50 — пісяв',
            '11.11.2026',
            '08:05',
            '2026-11-12 09:10 туалет какав',
            '2026-11-12,09:20,туалет',
        ].join('\n');
        const { notes, undatedLines } = parseToiletNotes(text, 'Europe/Warsaw', dateFromFileName('2026-11-10_toilet.txt'));
        expect(undatedLines).toEqual([]);
        expect(notes.map((n) => [n.occurredAt.toISOString(), n.note])).toEqual([
            ['2026-11-10T13:32:00.000Z', 'туалет'],
            ['2026-11-10T13:50:00.000Z', 'пісяв'],
            ['2026-11-11T07:05:00.000Z', null],
            ['2026-11-12T08:10:00.000Z', 'туалет какав'],
            ['2026-11-12T08:20:00.000Z', 'туалет'],
        ]);
    });

    it('reports time lines without any date', () => {
        const { notes, undatedLines } = parseToiletNotes('14:32 туалет\n', 'UTC', null);
        expect(notes).toEqual([]);
        expect(undatedLines).toEqual([1]);
    });
});

describe('TraccarClient', () => {
    it('sends the token as a Bearer header and never in the URL', async () => {
        const calls: Array<{ url: string; headers: Record<string, string> }> = [];
        const fake: FetchLike = async (url, init) => {
            calls.push({ url, headers: init.headers });
            return { ok: true, status: 200, json: async () => [] };
        };
        const client = new TraccarClient('https://traccar.example/', 'secret-token', fake);
        await client.getPositions(5, new Date('2026-11-10T00:00:00Z'), new Date('2026-11-11T00:00:00Z'));
        expect(calls[0].url).toBe(
            'https://traccar.example/api/positions?deviceId=5&from=2026-11-10T00%3A00%3A00.000Z&to=2026-11-11T00%3A00%3A00.000Z',
        );
        expect(calls[0].url).not.toContain('secret-token');
        expect(calls[0].headers.Authorization).toBe('Bearer secret-token');
    });

    it('explains a rejected token', async () => {
        const fake: FetchLike = async () => ({ ok: false, status: 401, json: async () => ({}) });
        await expect(new TraccarClient('https://t', 'x', fake).findDeviceByUniqueId('1')).rejects.toThrow(/token/);
    });

    it('refuses to start without a token', () => {
        expect(() => new TraccarClient('https://t', '')).toThrow(/TRACCAR_TOKEN/);
    });
});
