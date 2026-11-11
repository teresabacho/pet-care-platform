import { DeviceCommandType, DeviceProtocol } from '@pet-care/shared';
import { RawPosition } from '../import/raw-position';
import { CommandPresets, DecodedMessage, emptyPosition, num, TcpAdapter } from './adapter';

// Mictrack MT710 ("tlt2h" in Traccar), plain-text TCP. Behaviour follows Traccar's open-source
// Tlt2hProtocolDecoder (Apache 2.0). One frame, terminated by "##":
//
//   #<IMEI>#<model>#<password>#[<door>#<fuel>#<power>#<battery>#<temp>#]<status>#<record count>\r\n
//   #<voltage>#[mcc,mnc,lac,cid]$GPRMC,hhmmss.ss,A|V,ddmm.mmmm,N|S,dddmm.mmmm,E|W,<knots>,<course>,ddmmyy,,,A*CS\r\n
//   ... (one line per record; MT710 batches several after a pause)
//   ##\r\n
//
// - "V" rows (no fix) have empty coordinates → NaN here, cleanPositions drops them as noFix.
// - $WIFI rows carry access points but no coordinates → skipped (we do not geolocate Wi-Fi).
// - Command replies "#<IMEI>#REPLY#<cmd>,OK##" and heartbeats have no records → no positions.
// - Traccar sends no acknowledgement for this protocol, neither do we.
//
// Commands (downlink): Traccar has no tlt2h encoder; a "Custom Command" goes through
// BaseProtocol.sendDataCommand, which — because the pipeline has a StringEncoder — writes the
// text as is, only turning the two-character escapes backslash-r / backslash-n into CR / LF, with NO terminator added.
// We do exactly the same (encodeCommand). The tracker answers "#<IMEI>#REPLY#<command>,OK##".

const FRAME_END = '##';

// Header status → Traccar's alarm name, so receiver rows match imported Traccar rows.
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
            return { externalId, positions: [], reply: headerFields.slice(1).join('#').trim() };
        }
        // "<status>#<count>": status is the second-to-last header field.
        const status = headerFields.length >= 2 ? headerFields[headerFields.length - 2].toUpperCase() : '';
        const alarm = STATUS_ALARMS[status] ?? null;

        const positions: RawPosition[] = [];
        for (const line of lines) {
            const p = decodeRecord(line, receivedAt);
            if (!p) continue;
            p.alarm = alarm;
            positions.push(p);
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
