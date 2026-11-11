import { ServiceType } from '@pet-care/shared';
import { GeoPoint } from '../../routing/routing.types';
import {
    checkReachability,
    describeViolation,
    findNeighbours,
    ScheduledVisit,
    TravelTimeFn,
} from './reachability';
import { resolveLocation } from './booking-reachability.service';

const A: GeoPoint = { lat: 49.84, lng: 24.03 };
const B: GeoPoint = { lat: 49.81, lng: 24.06 };
const C: GeoPoint = { lat: 49.86, lng: 23.98 };

function visit(id: string, start: string, end: string, location: GeoPoint | null = A): ScheduledVisit {
    return { id, start: new Date(`2026-12-01T${start}:00Z`), end: new Date(`2026-12-01T${end}:00Z`), location };
}

/** Fixed travel time (minutes) for every pair; records the calls. */
function fixedTravel(minutes: number): TravelTimeFn & { calls: [GeoPoint, GeoPoint][] } {
    const calls: [GeoPoint, GeoPoint][] = [];
    const fn = (async (from: GeoPoint, to: GeoPoint) => {
        calls.push([from, to]);
        return minutes * 60;
    }) as TravelTimeFn & { calls: [GeoPoint, GeoPoint][] };
    fn.calls = calls;
    return fn;
}

const opts = { bufferMinutes: 10 };

describe('findNeighbours', () => {
    it('picks the nearest previous and next and collects overlaps', () => {
        const candidate = visit('x', '12:00', '13:00');
        const r = findNeighbours(candidate, [
            visit('early', '08:00', '09:00'),
            visit('prev', '10:00', '11:30'),
            visit('next', '14:00', '15:00'),
            visit('late', '17:00', '18:00'),
            visit('clash', '12:30', '13:30'),
        ]);
        expect(r.previous?.id).toBe('prev');
        expect(r.next?.id).toBe('next');
        expect(r.overlapping.map((v) => v.id)).toEqual(['clash']);
    });

    it('treats back-to-back visits (end == start) as neighbours, not overlaps', () => {
        const r = findNeighbours(visit('x', '12:00', '13:00'), [
            visit('prev', '11:00', '12:00'),
            visit('next', '13:00', '14:00'),
        ]);
        expect(r.overlapping).toHaveLength(0);
        expect(r.previous?.id).toBe('prev');
        expect(r.next?.id).toBe('next');
    });
});

describe('checkReachability', () => {
    it('passes when there are no other visits (no OSRM call)', async () => {
        const travel = fixedTravel(30);
        const r = await checkReachability(visit('x', '12:00', '13:00'), [], travel, opts);
        expect(r.ok).toBe(true);
        expect(travel.calls).toHaveLength(0);
    });

    it('passes when gap ≥ travel + buffer (exact fit)', async () => {
        // prev ends 11:20, travel 30 + buffer 10 = 40 → arrives exactly 12:00
        const r = await checkReachability(
            visit('x', '12:00', '13:00', B),
            [visit('prev', '10:00', '11:20', A)],
            fixedTravel(30),
            opts,
        );
        expect(r.ok).toBe(true);
        expect(r.violation).toBeNull();
    });

    it('rejects when the sitter cannot arrive from the previous visit, with missing minutes', async () => {
        // gap 20 min, need 30 + 10 → 20 min missing
        const r = await checkReachability(
            visit('x', '12:00', '13:00', B),
            [visit('prev', '10:00', '11:40', A)],
            fixedTravel(30),
            opts,
        );
        expect(r.ok).toBe(false);
        expect(r.violation).toMatchObject({ kind: 'FROM_PREVIOUS', missingMinutes: 20, gapSeconds: 1200, travelSeconds: 1800 });
    });

    it('rejects when the sitter cannot reach the next visit', async () => {
        // ends 13:00, next 13:15 → gap 15, need 25 + 10 → 20 missing
        const r = await checkReachability(
            visit('x', '12:00', '13:00', A),
            [visit('next', '13:15', '14:00', C)],
            fixedTravel(25),
            opts,
        );
        expect(r.violation).toMatchObject({ kind: 'TO_NEXT', missingMinutes: 20 });
    });

    it('asks travel time in the right direction (prev → candidate, candidate → next)', async () => {
        const travel = fixedTravel(5);
        await checkReachability(
            visit('x', '12:00', '13:00', B),
            [visit('prev', '09:00', '10:00', A), visit('next', '15:00', '16:00', C)],
            travel,
            opts,
        );
        expect(travel.calls).toEqual([
            [A, B],
            [B, C],
        ]);
    });

    it('rounds missing minutes up and never reports 0', async () => {
        const travel: TravelTimeFn = async () => 30 * 60 + 1; // 30 min 1 s
        const r = await checkReachability(
            visit('x', '12:00', '13:00', B),
            [visit('prev', '10:00', '11:20', A)],
            travel,
            opts,
        );
        expect(r.violation).toMatchObject({ kind: 'FROM_PREVIOUS', missingMinutes: 1 });
    });

    it('rejects overlapping visits without calling OSRM', async () => {
        const travel = fixedTravel(1);
        const r = await checkReachability(
            visit('x', '12:00', '13:00'),
            [visit('clash', '12:30', '14:00')],
            travel,
            opts,
        );
        expect(r.violation).toMatchObject({ kind: 'OVERLAP' });
        expect(travel.calls).toHaveLength(0);
    });

    it('skips a pair when a location is unknown', async () => {
        const r = await checkReachability(
            visit('x', '12:00', '13:00', null),
            [visit('prev', '11:55', '11:58', A)],
            fixedTravel(60),
            opts,
        );
        expect(r.ok).toBe(true);
        expect(r.skipped).toEqual([expect.objectContaining({ reason: 'NO_LOCATION' })]);
    });

    it('allows the booking and records the error when travel time is unavailable', async () => {
        const failing: TravelTimeFn = async () => {
            throw new Error('connect ECONNREFUSED');
        };
        const r = await checkReachability(
            visit('x', '12:00', '13:00', B),
            [visit('prev', '11:55', '11:58', A)],
            failing,
            opts,
        );
        expect(r.ok).toBe(true);
        expect(r.skipped).toEqual([
            expect.objectContaining({ reason: 'TRAVEL_TIME_UNAVAILABLE', error: 'connect ECONNREFUSED' }),
        ]);
    });

    it('still checks the next visit when the previous one is fine', async () => {
        const r = await checkReachability(
            visit('x', '12:00', '13:00', B),
            [visit('prev', '09:00', '10:00', A), visit('next', '13:05', '14:00', C)],
            fixedTravel(20),
            opts,
        );
        expect(r.violation).toMatchObject({ kind: 'TO_NEXT', missingMinutes: 25 });
    });
});

describe('describeViolation', () => {
    it('explains a missing-travel-time rejection in Ukrainian with Kyiv times', () => {
        const message = describeViolation(
            {
                kind: 'FROM_PREVIOUS',
                other: visit('prev', '09:00', '09:40'),
                travelSeconds: 1800,
                gapSeconds: 1200,
                missingMinutes: 20,
            },
            10,
        );
        // 09:00Z = 11:00 in Kyiv (EET, December)
        expect(message).toContain('11:00–11:40');
        expect(message).toContain('~30 хв + 10 хв запасу');
        expect(message).toContain('лише 20 хв');
        expect(message).toContain('Бракує 20 хв');
    });

    it('explains an overlap', () => {
        const message = describeViolation({ kind: 'OVERLAP', other: visit('c', '10:00', '11:00') }, 10);
        expect(message).toContain('уже має замовлення');
    });
});

describe('resolveLocation', () => {
    const base = { lat: 49.8, lng: 24.0 };
    it('uses the point stored on the booking', () => {
        expect(
            resolveLocation({ serviceType: ServiceType.WALKING, locationLatitude: 49.84, locationLongitude: 24.03 }, base),
        ).toEqual({ lat: 49.84, lng: 24.03 });
    });
    it('uses the sitter base for BOARDING', () => {
        expect(
            resolveLocation({ serviceType: ServiceType.BOARDING, locationLatitude: null, locationLongitude: null }, base),
        ).toEqual(base);
    });
    it('returns null for a legacy non-BOARDING row without a point', () => {
        expect(
            resolveLocation({ serviceType: ServiceType.WALKING, locationLatitude: null, locationLongitude: null }, base),
        ).toBeNull();
    });
});
