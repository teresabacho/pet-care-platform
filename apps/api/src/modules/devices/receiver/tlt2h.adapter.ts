import { Logger } from '@nestjs/common';
import { DeviceCommandType, DeviceProtocol } from '@pet-care/shared';
import { RawPosition } from '../import/raw-position';
import { CommandPresets, DecodedMessage, emptyPosition, maskId, num, TcpAdapter } from './adapter';

// Mictrack MT710 ("tlt2h" in Traccar), plain-text TCP. Format per the official "Mictrack
// Communication Protocol for MT710/MT710L V1.0" (§2, p. 4–6); first written after Traccar's
// open-source Tlt2hProtocolDecoder (Apache 2.0). One frame, terminated by "##":
//
//   #<IMEI>#MT710#0000#<status>#1\r\n
//   #<voltage mV>[#<mcc,mnc,lac,cid>]$GPRMC,hhmmss.ss,A|V|L,ddmm.mmmm,N|S,dddmm.mmmm,E|W,<knots>,<course>,ddmmyy,,,A*CS\r\n
//   ##\r\n
//
// - "MT710" / "0000" are fixed user name / password; the last header field is a fixed "1"
//   (Traccar calls it a record count). The doc shows one record per frame; we still read every
//   record line, as Traccar does.
// - Validity: A = valid, V = invalid, L = last known position (only sent after "LEP,1").
//   Only A gives valid = true; V/L rows are stored with valid = false, so walk analysis
//   (track-cleaning isSane) leaves them out. V rows have empty coordinates → NaN here,
//   cleanPositions drops them as noFix.
// - CS = XOR of all bytes between "$" and "*", hex. A mismatch is only logged (OI-213):
//   rows are never dropped for it, so a misread of the format cannot lose real points.
// - $WIFI rows carry access points but no coordinates → skipped (we do not geolocate Wi-Fi).
// - Command replies "#<IMEI>#REPLY#<keyword>,OK##" / ",FS##" (keyword only, no parameters;
//   RCONF: "#<IMEI>#REPLY#RCONF,1#<info>##") and heartbeats have no records → no positions.
// - The protocol has no acknowledgement (M1 §1), so we send none.
//
// Commands (downlink): plain text without password. Traccar has no tlt2h encoder; a "Custom
// Command" goes through BaseProtocol.sendDataCommand, which — because the pipeline has a
// StringEncoder — writes the text as is, only turning the two-character escapes backslash-r /
// backslash-n into CR / LF, with NO terminator added. We do exactly the same (encodeCommand).

const FRAME_END = '##';

// Header status → Traccar's alarm name, so receiver rows match imported Traccar rows.
// On MT710, TOWED / SHAKE mean "moving" / "woke up on vibration" (user manual §8.15), not theft.
// DEF, CLP, OS, RS, OVERSPEED are not in the MT710 doc (Traccar's list for other models); kept
// for parity with imported Traccar rows, harmless if never sent.
const STATUS_ALARMS: Record<string, string> = {
    TOWED: 'tow',
    SHAKE: 'vibration',
    SOS: 'sos',
    DEF: 'powerCut',
    BLP: 'lowBattery',
    CLP: 'lowPower',
    OS: 'geofenceExit',
    RS: 'geofenceEnter',
    OVERSPEED: 'overspeed',
};

// Statuses from the MT710 doc (§2.2.3, p. 7–8) that are deliberately NOT alarms: they name the
// working mode (AUTO = mode 1, AUTOLOW = 2, HT = 0/3/7/9/10, LOCK, WIFI = 5, SMS = 6, INDOOR /
// OUTDOOR / STILL = 7–9), a heartbeat (CALL) or charging (PLUG, UNPLUG, FULL). Traccar maps
// none of them either, so alarm stays null. Only a status in neither list is logged.
const NON_ALARM_STATUSES = new Set([
    'AUTO',
    'AUTOLOW',
    'HT',
    'LOCK',
    'CALL',
    'WIFI',
    'SMS',
    'PLUG',
    'UNPLUG',
    'FULL',
    'INDOOR',
    'OUTDOOR',
    'STILL',
]);

const logger = new Logger('Tlt2hAdapter');

export class Tlt2hAdapter implements TcpAdapter {
    readonly protocol = DeviceProtocol.TLT2H;
    readonly transport = 'tcp' as const;
    readonly defaultPort = 5030;

    // Saved commands from the Mictrack MT710 command list (downlink form).
    readonly commandPresets: CommandPresets = {
        [DeviceCommandType.START_WALK]: 'MODE,1,10',
        [DeviceCommandType.STOP_WALK]: 'MODE,0,60,1',
        [DeviceCommandType.WALK_60_MIN]: 'LOCK,10,60',
    };

    encodeCommand(text: string): string {
        return text.replace(/\\r/g, '\r').replace(/\\n/g, '\n');
    }

    splitFrames(buffer: string): { frames: string[]; rest: string } {
        const parts = buffer.split(FRAME_END);
        const rest = parts.pop() ?? '';
        const frames = parts.map((p) => p.trim()).filter((p) => p.length > 0);
        // Leading "\r\n" of the next frame is not part of it.
        return { frames, rest: rest.replace(/^[\r\n]+/, '') };
    }

    decode(frame: string, receivedAt: Date): DecodedMessage | null {
        const lines = frame
            .split(/\r?\n/)
            .map((l) => l.trim())
            .filter((l) => l.length > 0);
        const header = lines.shift();
        const match = header?.match(/^#(\d{6,20})#(.*)$/);
        if (!match) return null;

        const externalId = match[1];
        const headerFields = match[2].split('#');
        if (headerFields[0].toUpperCase() === 'REPLY') {
            // RCONF answers may span several lines: keep them all.
            const reply = [headerFields.slice(1).join('#').trim(), ...lines].join('\n');
            return { externalId, positions: [], reply };
        }
        // "<status>#1": status is the second-to-last header field.
        const status = headerFields.length >= 2 ? headerFields[headerFields.length - 2].toUpperCase() : '';
        const alarm = STATUS_ALARMS[status] ?? null;
        if (alarm === null && status && !NON_ALARM_STATUSES.has(status)) {
            logger.warn(`${maskId(externalId)}: unknown status "${status.slice(0, 20)}"`);
        }

        const positions: RawPosition[] = [];
        let badChecksums = 0;
        for (const line of lines) {
            if (!checksumOk(line)) badChecksums += 1;
            const p = decodeRecord(line, receivedAt);
            if (!p) continue;
            p.alarm = alarm;
            positions.push(p);
        }
        if (badChecksums > 0) {
            // Rows are kept anyway (see the header comment).
            logger.warn(`${maskId(externalId)}: checksum mismatch in ${badChecksums} of ${lines.length} record line(s)`);
        }
        return { externalId, positions };
    }
}

/** One "#<prefix>$GPRMC,..." record line; null for $WIFI and anything else. */
function decodeRecord(line: string, receivedAt: Date): RawPosition | null {
    const at = line.indexOf('$GPRMC,');
    if (at < 0) return null;
    const batteryVoltage = parseVoltage(line.slice(0, at));
    const f = line.slice(at + '$GPRMC,'.length).split(',');
    const [time, validity, lat, ns, lng, ew, speed, course, date] = f;

    const p = emptyPosition(parseRmcTime(time, date), receivedAt);
    p.valid = validity === 'A';
    p.batteryVoltage = batteryVoltage;
    const latitude = parseCoordinate(lat, ns, 'S');
    const longitude = parseCoordinate(lng, ew, 'W');
    if (latitude !== null && longitude !== null) {
        p.latitude = latitude;
        p.longitude = longitude;
    }
    p.speedKnots = num(speed);
    p.course = num(course);
    return p;
}

/**
 * NMEA-style checksum of a "$GPRMC" / "$WIFI" record: XOR of the bytes between "$" and "*",
 * two hex digits after "*". Lines without "$" (nothing to check) count as OK; a record without
 * "*CS" does not.
 */
export function checksumOk(line: string): boolean {
    const start = line.indexOf('$');
    if (start < 0) return true;
    const star = line.lastIndexOf('*');
    if (star < start) return false;
    const expected = line.slice(star + 1, star + 3);
    if (!/^[0-9A-Fa-f]{2}$/.test(expected)) return false;
    let sum = 0;
    for (let i = start + 1; i < star; i += 1) sum ^= line.charCodeAt(i);
    return sum === parseInt(expected, 16);
}

/** "#4106#" → 4.106 V (millivolts), "#39#" → 3.9 V (tenths); cell info / hex prefixes → null. */
function parseVoltage(prefix: string): number | null {
    for (const token of prefix.split('#')) {
        if (/^(\d{2}|\d{4})$/.test(token)) {
            const v = Number(token);
            return v > 100 ? v / 1000 : v / 10;
        }
    }
    return null;
}

/** NMEA ddmm.mmmm / dddmm.mmmm + hemisphere → signed degrees. */
function parseCoordinate(value: string | undefined, hemisphere: string | undefined, negative: string): number | null {
    const v = num(value);
    if (v === null || !hemisphere) return null;
    const degrees = Math.floor(v / 100);
    const result = degrees + (v - degrees * 100) / 60;
    return hemisphere === negative ? -result : result;
}

/** hhmmss(.sss) + ddmmyy (UTC) → Date; missing parts → Invalid Date (cleanPositions drops it). */
function parseRmcTime(time: string | undefined, date: string | undefined): Date {
    const t = time?.match(/^(\d{2})(\d{2})(\d{2})(?:\.(\d+))?$/);
    const d = date?.match(/^(\d{2})(\d{2})(\d{2})$/);
    if (!t || !d) return new Date(Number.NaN);
    const ms = t[4] ? Math.round(Number(`0.${t[4]}`) * 1000) : 0;
    const year = Number(d[3]);
    // NMEA has a two-digit year; MT710 without a fix reports 1980.
    const fullYear = year >= 80 ? 1900 + year : 2000 + year;
    return new Date(
        Date.UTC(fullYear, Number(d[2]) - 1, Number(d[1]), Number(t[1]), Number(t[2]), Number(t[3]), ms),
    );
}
