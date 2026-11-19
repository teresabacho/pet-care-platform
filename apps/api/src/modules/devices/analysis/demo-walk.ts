import { EARTH_RADIUS_M } from './geo';
import { RawPosition } from '../import/raw-position';

/**
 * A synthetic demo walk in a public park in Lviv ([I]): for the defense demo and tests without
 * any real location. A 1.4 km loop and then part of it once more, at 5 km/h, a fix every 10 s,
 * ~2 m GPS noise, four stops (60 / 120 / 30 / 45 s; «туалет» on the first two), two 300 m jumps
 * the speed filter removes. The second pass goes through the first stop's place without stopping.
 */
export const DEMO_ORIGIN = { lat: 49.8236, lon: 24.0236 }; // Stryiskyi Park, Lviv (public place)

const PATH_XY: Array<[number, number]> = [
    [0, 0],
    [400, 0],
    [400, 300],
    [0, 300],
    [0, 0],
    [400, 0],
];
const STOPS: Array<{ atM: number; durationS: number; toilet: boolean }> = [
    { atM: 200, durationS: 60, toilet: true },
    { atM: 550, durationS: 120, toilet: true },
    { atM: 950, durationS: 30, toilet: false },
    { atM: 1250, durationS: 45, toilet: false },
];
const SPEED_MS = 5 / 3.6;
const INTERVAL_S = 10;
const NOISE_M = 2;
const JUMP_AT_S = [200, 900];

export interface DemoWalk {
    positions: RawPosition[];
    stops: Array<{ start: Date; durationS: number }>;
    toilets: Date[];
    jumps: number;
}

/** Deterministic PRNG (mulberry32) + Box-Muller, so the demo looks the same every time. */
function gaussian(seed: number): () => number {
    let a = seed >>> 0;
    const next = (): number => {
        a = (a + 0x6d2b79f5) >>> 0;
        let t = a;
        t = Math.imul(t ^ (t >>> 15), t | 1);
        t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
    return () => Math.sqrt(-2 * Math.log(1 - next())) * Math.cos(2 * Math.PI * next());
}

function pointAt(distM: number): [number, number] {
    let left = distM;
    for (let i = 1; i < PATH_XY.length; i++) {
        const [x0, y0] = PATH_XY[i - 1];
        const [x1, y1] = PATH_XY[i];
        const len = Math.hypot(x1 - x0, y1 - y0);
        if (left <= len) return [x0 + ((x1 - x0) * left) / len, y0 + ((y1 - y0) * left) / len];
        left -= len;
    }
    return PATH_XY[PATH_XY.length - 1];
}

function pathLength(): number {
    let s = 0;
    for (let i = 1; i < PATH_XY.length; i++) s += Math.hypot(PATH_XY[i][0] - PATH_XY[i - 1][0], PATH_XY[i][1] - PATH_XY[i - 1][1]);
    return s;
}

function toLatLon(x: number, y: number): { lat: number; lon: number } {
    const lat = DEMO_ORIGIN.lat + ((y / EARTH_RADIUS_M) * 180) / Math.PI;
    const lon = DEMO_ORIGIN.lon + ((x / (EARTH_RADIUS_M * Math.cos((DEMO_ORIGIN.lat * Math.PI) / 180))) * 180) / Math.PI;
    return { lat, lon };
}

export function buildDemoWalk(start: Date): DemoWalk {
    // Timeline knots: (time s, distance m).
    const knots: Array<[number, number]> = [[0, 0]];
    const stops: DemoWalk['stops'] = [];
    const toilets: Date[] = [];
    for (const s of STOPS) {
        const [t0, d0] = knots[knots.length - 1];
        const arrive = t0 + (s.atM - d0) / SPEED_MS;
        knots.push([arrive, s.atM], [arrive + s.durationS, s.atM]);
        const at = new Date(start.getTime() + arrive * 1000);
        stops.push({ start: at, durationS: s.durationS });
        // The «туалет» note is written in the middle of the stop.
        if (s.toilet) toilets.push(new Date(at.getTime() + (s.durationS / 2) * 1000));
    }
    const total = pathLength();
    const [tl, dl] = knots[knots.length - 1];
    knots.push([tl + (total - dl) / SPEED_MS, total]);

    const noise = gaussian(20261118);
    const positions: RawPosition[] = [];
    const end = knots[knots.length - 1][0];
    for (let t = 0; t <= end; t += INTERVAL_S) {
        let k = 1;
        while (k < knots.length - 1 && knots[k][0] < t) k++;
        const [ta, da] = knots[k - 1];
        const [tb, db] = knots[k];
        const dist = tb === ta ? db : da + ((db - da) * (t - ta)) / (tb - ta);
        let [x, y] = pointAt(dist);
        x += noise() * NOISE_M;
        y += noise() * NOISE_M;
        if (JUMP_AT_S.includes(t)) {
            x += 300;
            y += 120;
        }
        const { lat, lon } = toLatLon(x, y);
        positions.push({
            fixTime: new Date(start.getTime() + t * 1000),
            deviceTime: null,
            serverTime: null,
            latitude: lat,
            longitude: lon,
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
        });
    }
    return { positions, stops, toilets, jumps: JUMP_AT_S.length };
}
