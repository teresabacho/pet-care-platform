import { connect } from 'net';
import { Logger } from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { DeviceProtocol, PositionSource } from '@pet-care/shared';
import { DecodedMessage, maskId } from './adapter';
import { checksumOk, Tlt2hAdapter } from './tlt2h.adapter';
import { isSane } from '../analysis/track-cleaning';
import { POSITIONS_RECEIVED_EVENT, ReceiverService } from './receiver.service';
import { DevicesService } from '../devices.service';
import { DevicePositionsRepository } from '../device-positions.repository';
import { RawPosition } from '../import/raw-position';
import { DeviceStatusService } from '../control/device-status.service';
import { DeviceCommandsService } from '../control/device-commands.service';
import { makeServer } from './receiver.fixture-spec';

// Synthetic data only: a made-up IMEI and a spot near Lviv (49.8, 24.0).
const IMEI = '860000000000001';
const RECEIVED = new Date('2026-11-11T09:00:00Z');

/** XOR of the characters (the MT710 record checksum), two hex digits. */
const xor = (body: string): string =>
    [...body]
        .reduce((sum, c) => sum ^ c.charCodeAt(0), 0)
        .toString(16)
        .toUpperCase()
        .padStart(2, '0');
// 49°48.0000' N, 24°00.0000' E = 49.8, 24.0
const fixLine = (time: string, prefix = '#4106#', lat = '4948.0000', lng = '02400.0000', flag = 'A'): string => {
    const body = `GPRMC,${time},${flag},${lat},N,${lng},E,1.20,180.50,111126,,,A`;
    return `${prefix}$${body}*${xor(body)}`;
};
const frame = (status: string, records: string[]): string =>
    [`#${IMEI}#MT710#0000#${status}#${records.length}`, ...records, '##', ''].join('\r\n');

describe('Tlt2hAdapter (MT710)', () => {
    const adapter = new Tlt2hAdapter();
    let warn: jest.SpyInstance;
    beforeEach(() => {
        warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    });
    afterEach(() => warn.mockRestore());
    const decode = (text: string): DecodedMessage => {
        const { frames } = adapter.splitFrames(text);
        expect(frames).toHaveLength(1);
        const msg = adapter.decode(frames[0], RECEIVED);
        if (!msg) throw new Error('not decoded');
        return msg;
    };

    it('decodes one position line', () => {
        const msg = decode(frame('AUTO', [fixLine('083015.000')]));
        expect(msg.externalId).toBe(IMEI);
        expect(msg.positions).toHaveLength(1);
        const [p] = msg.positions;
        expect(p.fixTime.toISOString()).toBe('2026-11-11T08:30:15.000Z');
        expect(p.latitude).toBeCloseTo(49.8, 6);
        expect(p.longitude).toBeCloseTo(24.0, 6);
        expect(p.valid).toBe(true);
        expect(p.speedKnots).toBe(1.2);
        expect(p.course).toBe(180.5);
        expect(p.batteryVoltage).toBe(4.106);
        expect(p.serverTime).toBe(RECEIVED);
        expect(p.alarm).toBeNull();
    });

    it('decodes southern / western hemispheres and minutes', () => {
        const line = '#39#$GPRMC,120000.00,A,4948.6000,S,02430.0000,W,,,111126,,,A*00';
        const [p] = decode(frame('AUTO', [line])).positions;
        expect(p.latitude).toBeCloseTo(-49.81, 6);
        expect(p.longitude).toBeCloseTo(-24.5, 6);
        expect(p.batteryVoltage).toBe(3.9);
        expect(p.speedKnots).toBeNull();
    });

    it('decodes a multi-position packet in order', () => {
        const msg = decode(frame('AUTO', [fixLine('083000.00'), fixLine('083010.00'), fixLine('083020.00')]));
        expect(msg.positions.map((p) => p.fixTime.toISOString().slice(11, 19))).toEqual([
            '08:30:00',
            '08:30:10',
            '08:30:20',
        ]);
    });

    it('keeps no-fix rows as NaN coordinates / bad time so cleaning drops them', () => {
        const msg = decode(
            frame('AUTO', ['#36$GPRMC,,V,,,,,,,,,,A*5C', '#39#262,03,8CE6,A672$GPRMC,115419.00,V,,,,,,,050180,,,A*7D']),
        );
        expect(msg.positions).toHaveLength(2);
        expect(msg.positions[0].fixTime.getTime()).toBeNaN();
        expect(msg.positions[1].fixTime.getUTCFullYear()).toBe(1980);
        expect(msg.positions.every((p) => !p.valid && Number.isNaN(p.latitude))).toBe(true);
    });

    it('skips $WIFI rows, maps the header status to an alarm', () => {
        const wifi = '#4502$WIFI,051550.00,A,-50,7683C2CBC0B0,-51,7683C29BC0B0,111126*78';
        const msg = decode(frame('TOWED', [wifi, fixLine('083015.000')]));
        expect(msg.positions).toHaveLength(1);
        expect(msg.positions[0].alarm).toBe('tow');
    });

    it('treats heartbeats and command replies as messages without positions', () => {
        expect(decode(`#${IMEI}#MT710#0000#AUTO#0\r\n##\r\n`).positions).toEqual([]);
        expect(decode(`#${IMEI}#REPLY#MODE,OK##`).positions).toEqual([]);
    });

    it('splits frames across TCP chunks and keeps the incomplete tail', () => {
        const text = frame('AUTO', [fixLine('083000.00')]) + frame('AUTO', [fixLine('083010.00')]);
        const cut = text.length - 10;
        const first = adapter.splitFrames(text.slice(0, cut));
        expect(first.frames).toHaveLength(1);
        const second = adapter.splitFrames(first.rest + text.slice(cut));
        expect(second.frames).toHaveLength(1);
        expect(second.rest).toBe('');
        expect(adapter.decode(second.frames[0], RECEIVED)?.positions[0].fixTime.toISOString()).toContain('08:30:10');
    });

    // Record lines from the official doc (M1 §2.2, p. 5–7); the header IMEI is our made-up one.
    const DOC_GPS = '#3815$GPRMC,123318.00,A,2238.8946,N,11402.0635,E,,,100124,,,A*5C';
    const DOC_WIFI =
        '#3815$WIFI,124517.00,A,-39,6877248FA31A,-39,7E77248FA31A,-73,DC333DF82C74,-75,0260736CF982,-77,90769F421140,100124*0E';

    it('verifies the record checksum like the doc examples (XOR between $ and *)', () => {
        expect(checksumOk(DOC_GPS)).toBe(true);
        expect(checksumOk('#3815#$GPRMC,123548.00,A,2238.8936,N,11402.0640,E,,,100124,,,A*5A')).toBe(true);
        expect(checksumOk('#3815$GPRMC,023216.00,V,,,,,,,290424,,,A*7F')).toBe(true);
        expect(checksumOk('#3815#460,00,1D29,156153D$GPRMC,121831.00,V,,,,,,,100124,,,A*7C')).toBe(true);
        expect(checksumOk(DOC_WIFI)).toBe(true);
        expect(checksumOk(DOC_GPS.replace('*5C', '*5D'))).toBe(false);
        expect(checksumOk(DOC_GPS.replace('*5C', ''))).toBe(false);
        expect(checksumOk('#3815')).toBe(true);
    });

    it('decodes the doc frame without warnings', () => {
        const [p] = decode(frame('AUTO', [DOC_GPS])).positions;
        expect(p.fixTime.toISOString()).toBe('2024-01-10T12:33:18.000Z');
        expect(p.valid).toBe(true);
        expect(p.batteryVoltage).toBe(3.815);
        expect(warn).not.toHaveBeenCalled();
    });

    it('keeps a row with a bad checksum and only logs a masked warning', () => {
        const msg = decode(frame('AUTO', [DOC_GPS.replace('*5C', '*00'), fixLine('083015.00')]));
        expect(msg.positions).toHaveLength(2);
        expect(warn).toHaveBeenCalledTimes(1);
        const text = String(warn.mock.calls[0][0]);
        expect(text).toContain('checksum mismatch in 1 of 2');
        expect(text).toContain('…0001');
        expect(text).not.toContain(IMEI);
    });

    it('stores an "L" (last known position) row as not valid, so walk analysis skips it', () => {
        const [p] = decode(frame('AUTO', [fixLine('083015.00', '#4106#', '4948.0000', '02400.0000', 'L')])).positions;
        expect(p.valid).toBe(false);
        expect(p.latitude).toBeCloseTo(49.8, 6);
        expect(isSane({ t: 0, lat: p.latitude, lon: p.longitude, valid: p.valid }, 100)).toBe(false);
        expect(warn).not.toHaveBeenCalled();
    });

    it('leaves documented mode / charging statuses without an alarm, warns on unknown ones', () => {
        const documented = ['AUTOLOW', 'HT', 'LOCK', 'CALL', 'WIFI', 'SMS', 'PLUG', 'UNPLUG', 'FULL', 'INDOOR', 'OUTDOOR', 'STILL'];
        for (const status of documented) {
            expect(decode(frame(status, [fixLine('083015.00')])).positions[0].alarm).toBeNull();
        }
        expect(warn).not.toHaveBeenCalled();
        expect(decode(frame('WEIRD', [fixLine('083015.00')])).positions[0].alarm).toBeNull();
        expect(warn).toHaveBeenCalledWith(expect.stringContaining('unknown status "WEIRD"'));
    });

    it('keeps every line of a multi-line RCONF reply', () => {
        const msg = decode(`#${IMEI}#REPLY#RCONF,1#MODE:1,10\r\nLEP:0\r\nLBS:0##`);
        expect(msg.reply).toBe('RCONF,1#MODE:1,10\nLEP:0\nLBS:0');
        expect(decode(`#${IMEI}#REPLY#MODE,FS##`).reply).toBe('MODE,FS');
    });

    it('rejects frames that do not start with an IMEI header', () => {
        expect(adapter.decode('GET / HTTP/1.1', RECEIVED)).toBeNull();
        expect(adapter.decode('#abc#MT710#0000#AUTO#1', RECEIVED)).toBeNull();
    });
});

describe('ReceiverService', () => {
    const adapter = new Tlt2hAdapter();
    const make = (device: { id: string; isActive: boolean } | null) => {
        const devices = { findByExternalId: jest.fn().mockResolvedValue(device) };
        const repo = { insertMany: jest.fn(async (_id: string, _s: PositionSource, rows: RawPosition[]) => rows.length) };
        const events = { emit: jest.fn() };
        const status = { recordMessage: jest.fn().mockResolvedValue(undefined) };
        const commands = { acknowledge: jest.fn().mockResolvedValue(true) };
        const service = new ReceiverService(
            devices as unknown as DevicesService,
            repo as unknown as DevicePositionsRepository,
            events as unknown as EventEmitter2,
            status as unknown as DeviceStatusService,
            commands as unknown as DeviceCommandsService,
        );
        return { service, devices, repo, events, status, commands };
    };
    const message = (): DecodedMessage =>
        adapter.decode(frame('AUTO', [fixLine('083000.00'), fixLine('083000.00'), '#36$GPRMC,,V,,,,,,,,,,A*5C']), RECEIVED)!;

    it('cleans and stores rows as RECEIVER positions, then emits an event', async () => {
        const { service, devices, repo, events } = make({ id: 'dev-1', isActive: true });
        const result = await service.ingest(adapter, message());
        expect(devices.findByExternalId).toHaveBeenCalledWith(IMEI, DeviceProtocol.TLT2H);
        expect(repo.insertMany).toHaveBeenCalledWith('dev-1', PositionSource.RECEIVER, expect.any(Array));
        expect(result).toMatchObject({ status: 'stored', inserted: 1, stats: { noFix: 1, duplicateFixTime: 1 } });
        expect(events.emit).toHaveBeenCalledWith(POSITIONS_RECEIVED_EVENT, { deviceId: 'dev-1', inserted: 1 });
    });

    it('drops rows of unknown or inactive devices', async () => {
        const unknown = make(null);
        expect(await unknown.service.ingest(adapter, message())).toEqual({ status: 'unknown-device' });
        expect(unknown.repo.insertMany).not.toHaveBeenCalled();
        const inactive = make({ id: 'dev-1', isActive: false });
        expect(await inactive.service.ingest(adapter, message())).toEqual({ status: 'inactive-device' });
        expect(inactive.repo.insertMany).not.toHaveBeenCalled();
    });

    it('records the device state (no coordinates): new fix, battery; no-fix messages mark waiting for GPS', async () => {
        const { service, status } = make({ id: 'dev-1', isActive: true });
        await service.ingest(adapter, message());
        expect(status.recordMessage).toHaveBeenLastCalledWith('dev-1', {
            receivedAt: RECEIVED,
            newFix: true,
            noFix: false,
            // newest row that reports battery: the trailing no-fix row "#36"
            batteryVoltage: 3.6,
            batteryLevel: null,
        });
        const noFix = adapter.decode(frame('AUTO', ['#39#262,03,8CE6,A672$GPRMC,115419.00,V,,,,,,,050180,,,A*7D']), RECEIVED)!;
        await service.ingest(adapter, noFix);
        expect(status.recordMessage).toHaveBeenLastCalledWith('dev-1', expect.objectContaining({ newFix: false, noFix: true, batteryVoltage: 3.9 }));
    });

    it('passes a command reply to the command queue', async () => {
        const { service, commands, status } = make({ id: 'dev-1', isActive: true });
        const reply = adapter.decode(`#${IMEI}#REPLY#MODE,1,10,OK`, RECEIVED)!;
        expect(await service.ingest(adapter, reply)).toMatchObject({ status: 'stored', inserted: 0 });
        expect(commands.acknowledge).toHaveBeenCalledWith('dev-1', 'MODE,1,10,OK', expect.any(Date));
        expect(status.recordMessage).toHaveBeenCalledWith('dev-1', expect.objectContaining({ newFix: false, noFix: false }));
    });

    it('masks device ids to the last 4 characters', () => {
        expect(maskId(IMEI)).toBe('…0001');
    });
});

describe('ReceiverServer (TCP)', () => {
    it('stores frames sent over a real socket, split across chunks', async () => {
        const ingest = jest.fn().mockResolvedValue({ status: 'stored' });
        const server = makeServer({ ingest } as unknown as ReceiverService);
        const port = await server.start(new Tlt2hAdapter(), 0);
        try {
            const text = frame('AUTO', [fixLine('083000.00')]) + frame('AUTO', [fixLine('083010.00')]);
            await new Promise<void>((resolve, reject) => {
                const socket = connect(port, '127.0.0.1', () => {
                    socket.write(text.slice(0, 20));
                    setTimeout(() => socket.end(text.slice(20)), 20);
                });
                socket.on('error', reject);
                socket.on('close', () => resolve());
            });
            await waitFor(() => ingest.mock.calls.length === 2);
            const times = ingest.mock.calls.map(
                ([, msg]: [unknown, DecodedMessage]) => msg.positions[0].fixTime.toISOString(),
            );
            expect(times).toEqual(['2026-11-11T08:30:00.000Z', '2026-11-11T08:30:10.000Z']);
        } finally {
            await server.onApplicationShutdown();
        }
    });
});

async function waitFor(check: () => boolean, timeoutMs = 2000): Promise<void> {
    const start = Date.now();
    while (!check()) {
        if (Date.now() - start > timeoutMs) throw new Error('timeout');
        await new Promise((r) => setTimeout(r, 10));
    }
}
