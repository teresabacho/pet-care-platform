import { DeviceProtocol } from '@pet-care/shared';
import { RawPosition } from '../import/raw-position';
import { DecodedMessage, emptyPosition, HttpAdapter, HttpRequestData, KNOTS_PER_MPS, num } from './adapter';

// Phone with Traccar Client ("osmand" in Traccar), HTTP on port 5055. Behaviour follows Traccar's
// open-source OsmAndProtocolDecoder (Apache 2.0). Two request shapes:
//
// 1. Query string (OsmAnd style, older Traccar Client; GET or POST, params in the URL or a form body):
//    ?id=<identifier>&timestamp=<unix s | unix ms | ISO>&lat=..&lon=..&speed=<knots>&bearing=..
//     &altitude=..&accuracy=..&batt=<%>&charge=true&valid=true
//    `location=lat,lon` may replace lat/lon; `deviceid` may replace id; `heading` may replace bearing.
// 2. JSON body (Traccar Client 9+, Content-Type application/json):
//    {"device_id": "...", "location": {"timestamp": ISO, "coords": {latitude, longitude,
//     speed <m/s>, heading, accuracy, altitude}, "is_moving": bool, "battery": {level 0..1, is_charging}}}
//    `location` may also be an array (offline buffer flushed in one request).
//
// A request without coordinates gives no position (Traccar would reuse the last known one).

export class OsmandAdapter implements HttpAdapter {
    readonly protocol = DeviceProtocol.OSMAND;
    readonly transport = 'http' as const;
    readonly defaultPort = 5055;

    decode(request: HttpRequestData, receivedAt: Date): DecodedMessage | null {
        if (request.contentType?.toLowerCase().startsWith('application/json')) {
            return decodeJson(request.body, receivedAt);
        }
        const params = [...request.query.keys()].length > 0 ? request.query : new URLSearchParams(request.body);
        return decodeQuery(params, receivedAt);
    }
}

function decodeQuery(q: URLSearchParams, receivedAt: Date): DecodedMessage | null {
    const externalId = q.get('id') ?? q.get('deviceid');
    if (!externalId) return null;

    let lat = num(q.get('lat'));
    let lon = num(q.get('lon'));
    const location = q.get('location');
    if (location) {
        const [a, b] = location.split(',');
        lat = num(a);
        lon = num(b);
    }
    if (lat === null || lon === null) return { externalId, positions: [] };

    const p = emptyPosition(parseQueryTimestamp(q.get('timestamp'), receivedAt), receivedAt);
    p.latitude = lat;
    p.longitude = lon;
    const valid = q.get('valid');
    p.valid = valid === null || valid.toLowerCase() === 'true' || valid === '1';
    p.speedKnots = num(q.get('speed'));
    p.course = num(q.get('bearing') ?? q.get('heading'));
    p.altitude = num(q.get('altitude'));
    p.accuracy = num(q.get('accuracy'));
    p.batteryLevel = num(q.get('batt'));
    return { externalId, positions: [p] };
}

/** Unix seconds, unix milliseconds or an ISO date; missing → time of receipt (as Traccar does). */
function parseQueryTimestamp(value: string | null, receivedAt: Date): Date {
    if (!value) return receivedAt;
    if (/^\d+(\.\d+)?$/.test(value)) {
        const n = Number(value);
        // Below 2^31 it is seconds, otherwise milliseconds.
        return new Date(n < 2_147_483_647 ? n * 1000 : n);
    }
    // "yyyy-MM-dd HH:mm:ss" without a zone is read as UTC (the server's zone in Traccar's setup).
    return new Date(value.includes('T') ? value : `${value.replace(' ', 'T')}Z`);
}

interface JsonLocation {
    timestamp?: unknown;
    coords?: Record<string, unknown>;
    is_moving?: unknown;
    battery?: { level?: unknown };
}

function decodeJson(body: string, receivedAt: Date): DecodedMessage | null {
    let data: { device_id?: unknown; location?: JsonLocation | JsonLocation[] };
    try {
        data = JSON.parse(body) as typeof data;
    } catch {
        return null;
    }
    if (typeof data?.device_id !== 'string' || data.device_id === '') return null;
    const locations = Array.isArray(data.location) ? data.location : data.location ? [data.location] : [];
    const positions: RawPosition[] = [];
    for (const loc of locations) {
        const p = jsonPosition(loc, receivedAt);
        if (p) positions.push(p);
    }
    return { externalId: data.device_id, positions };
}

function jsonPosition(loc: JsonLocation, receivedAt: Date): RawPosition | null {
    const c = loc.coords;
    const lat = jsonNum(c?.latitude);
    const lon = jsonNum(c?.longitude);
    if (lat === null || lon === null) return null;
    const ts = typeof loc.timestamp === 'string' || typeof loc.timestamp === 'number' ? new Date(loc.timestamp) : receivedAt;

    const p = emptyPosition(ts, receivedAt);
    p.latitude = lat;
    p.longitude = lon;
    p.valid = true;
    const speed = jsonNum(c?.speed);
    p.speedKnots = speed !== null && speed >= 0 ? speed * KNOTS_PER_MPS : null;
    const heading = jsonNum(c?.heading);
    p.course = heading !== null && heading >= 0 ? heading : null;
    p.altitude = jsonNum(c?.altitude);
    p.accuracy = jsonNum(c?.accuracy);
    p.motion = typeof loc.is_moving === 'boolean' ? loc.is_moving : null;
    const level = jsonNum(loc.battery?.level);
    p.batteryLevel = level !== null && level >= 0 ? Math.round(level * 100) : null;
    return p;
}

function jsonNum(value: unknown): number | null {
    return typeof value === 'number' && Number.isFinite(value) ? value : null;
}
