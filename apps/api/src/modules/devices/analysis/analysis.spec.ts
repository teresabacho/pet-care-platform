import { readFileSync } from 'fs';
import { join } from 'path';
import { cleanTrack, AnalysisPoint } from './track-cleaning';
import { detectStops, DEFAULT_STOP_PARAMS, minPointsFor, medianIntervalS } from './stop-detection';
import { isHidden, loadPrivacyZones, parsePrivacyZones, privateCentres, splitWalks } from './privacy-zones';
import { buildDemoWalk } from './demo-walk';

/**
 * Parity with the Python research code (tools/walks-analysis, task H). The fixture is produced by
 * `python -m walks_analysis.parity_fixture` from synthetic tracks near Lviv — no real data.
 */
interface FixtureTrack {
    t: number[];
    lat: number[];
    lon: number[];
}
interface Fixture {
    params: { eps_m: number; min_points: number; time_eps_s: number; max_gap_s: number; max_outside: number };
    stops: Record<string, { track: FixtureTrack; expected: Array<{ start_t: number; end_t: number; n_points: number; radius_m: number; lat: number; lon: number }> }>;
    cleaning: Record<string, { track: FixtureTrack; kept: boolean[] }>;
}

const fixture = JSON.parse(readFileSync(join(__dirname, 'fixtures', 'stops-parity.json'), 'utf8')) as Fixture;

function points(tr: FixtureTrack): AnalysisPoint[] {
    return tr.t.map((t, i) => ({ t, lat: tr.lat[i], lon: tr.lon[i] }));
}

describe('stop detection: parity with the Python version', () => {
    it('uses the same defaults (10 m, ≥ 30 s → 4 fixes at 10 s, 60 s, gap 60 s, 2 foreign fixes)', () => {
        const p = fixture.params;
        expect(DEFAULT_STOP_PARAMS.epsM).toBe(p.eps_m);
        expect(DEFAULT_STOP_PARAMS.timeEpsS).toBe(p.time_eps_s);
        expect(DEFAULT_STOP_PARAMS.maxGapS).toBe(p.max_gap_s);
        expect(DEFAULT_STOP_PARAMS.maxOutside).toBe(p.max_outside);
        expect(minPointsFor(DEFAULT_STOP_PARAMS.minStopS, 10)).toBe(p.min_points);
        expect([20, 30, 50].map((d) => minPointsFor(d, 10))).toEqual([3, 4, 6]);
        expect(minPointsFor(30, 4)).toBe(9);
    });

    it.each(Object.keys(fixture.stops))('%s: same stops as Python', (name) => {
        const { track, expected } = fixture.stops[name];
        const pts = points(track);
        expect(medianIntervalS(pts)).toBe(10);
        const found = detectStops(pts);
        expect(found.map((s) => [s.startT, s.endT, s.nPoints])).toEqual(expected.map((s) => [s.start_t, s.end_t, s.n_points]));
        found.forEach((s, i) => {
            expect(s.radiusM).toBeCloseTo(expected[i].radius_m, 6);
            expect(s.lat).toBeCloseTo(expected[i].lat, 9);
            expect(s.lon).toBeCloseTo(expected[i].lon, 9);
        });
    });

    it('stops of 60 / 120 / 30 s are found, passing the same places again adds none', () => {
        const found = detectStops(points(fixture.stops['stops-60-120-30-out-and-back'].track));
        expect(found.map((s) => s.endT - s.startT)).toEqual([70, 130, 30]); // ±1 sampling interval
    });

    it('4 loops through the same place → 0 stops', () => {
        expect(detectStops(points(fixture.stops['four-loops'].track))).toEqual([]);
        expect(detectStops(points(fixture.stops['four-loops-noise-3m'].track))).toEqual([]);
        // Plain spatial DBSCAN would chain the loops (that is why the time condition exists).
        const plain = detectStops(points(fixture.stops['four-loops'].track), { ...DEFAULT_STOP_PARAMS, epsM: 20, timeEpsS: null });
        expect(plain.length).toBeGreaterThan(0);
    });
});

describe('track cleaning: parity with the Python speed filter', () => {
    it('keeps the same fixes (20 km/h)', () => {
        const { track, kept } = fixture.cleaning['straight-with-jumps'];
        const pts = points(track);
        const { cleaned, removedSpeed } = cleanTrack(pts);
        expect(cleaned.map((p) => p.t)).toEqual(pts.filter((_, i) => kept[i]).map((p) => p.t));
        expect(removedSpeed).toBe(kept.filter((k) => !k).length);
    });

    it('drops invalid, 0,0, coarse and repeated fixes', () => {
        const base = { lat: 49.8, lon: 24.0 };
        const { cleaned, removedSanity } = cleanTrack([
            { t: 0, ...base },
            { t: 10, ...base, valid: false },
            { t: 20, lat: 0, lon: 0 },
            { t: 30, ...base, accuracyM: 80 },
            { t: 40, ...base, accuracyM: 0 },
            { t: 40, ...base },
        ]);
        expect(cleaned.map((p) => p.t)).toEqual([0, 40]);
        expect(removedSanity).toBe(4);
    });
});

describe('privacy zones', () => {
    it('reads both file shapes; radius at least 200 m', () => {
        const a = parsePrivacyZones({ radius_m: 300, points: [{ lat: 49.8, lon: 24 }] });
        expect(a).toEqual({ radiusM: 300, hideWalkEnds: true, points: [{ lat: 49.8, lon: 24 }] });
        const b = parsePrivacyZones({ home: { lat: 49.8, lon: 24, trim_m: 150 }, private_points: [{ lat: 49.81, lng: 24.01 }] });
        expect(b.radiusM).toBe(200);
        expect(b.points).toHaveLength(2);
        expect(parsePrivacyZones({ hide_walk_ends: false }).hideWalkEnds).toBe(false);
    });

    it('is off without a file, on with WALK_PRIVACY=1, fails closed on a broken file', () => {
        expect(loadPrivacyZones({ file: 'does-not-exist.json' })).toBeNull();
        expect(loadPrivacyZones({ file: 'does-not-exist.json', mode: '1' })).toEqual({ radiusM: 200, hideWalkEnds: true, points: [] });
        expect(loadPrivacyZones({ file: __filename })).toEqual({ radiusM: 200, hideWalkEnds: true, points: [] });
        expect(loadPrivacyZones({ file: __filename, mode: '0' })).toBeNull();
    });

    it('hides the start and end of every walk and private points, keeps the middle', () => {
        const walk = buildDemoWalk(new Date('2030-01-01T10:00:00Z'));
        const pts = walk.positions.map((p) => ({ t: p.fixTime.getTime() / 1000, lat: p.latitude, lon: p.longitude }));
        const second = pts.map((p) => ({ ...p, t: p.t + 3600 }));
        expect(splitWalks([...pts, ...second])).toHaveLength(2);
        const zones = parsePrivacyZones({ points: [pts[Math.floor(pts.length / 2)]] });
        const centres = privateCentres(pts, zones);
        expect(centres).toHaveLength(3);
        const hidden = pts.filter((p) => isHidden(p, centres, zones.radiusM));
        expect(isHidden(pts[0], centres, 200)).toBe(true);
        expect(isHidden(pts[pts.length - 1], centres, 200)).toBe(true);
        expect(hidden.length).toBeGreaterThan(0);
        expect(hidden.length).toBeLessThan(pts.length);
    });
});

describe('demo walk (synthetic, Lviv)', () => {
    it('has the planned stops and no stop on the repeated pass', () => {
        const walk = buildDemoWalk(new Date('2030-01-01T10:00:00Z'));
        const pts = walk.positions.map((p) => ({ t: p.fixTime.getTime() / 1000, lat: p.latitude, lon: p.longitude }));
        const { cleaned, removedSpeed } = cleanTrack(pts);
        expect(removedSpeed).toBe(walk.jumps);
        const stops = detectStops(cleaned);
        expect(stops).toHaveLength(walk.stops.length);
        stops.forEach((s, i) => {
            expect(Math.abs(s.endT - s.startT - walk.stops[i].durationS)).toBeLessThanOrEqual(20);
        });
        // Toilets fall into stops.
        for (const t of walk.toilets) {
            const at = t.getTime() / 1000;
            expect(stops.some((s) => s.startT - 60 <= at && s.endT + 60 >= at)).toBe(true);
        }
    });
});
