import { GeoPoint } from '../../routing/routing.types';

/**
 * Pure time logic of the booking reachability check (integration level «б»).
 * No Nest / DB / HTTP here: travel time comes in through `TravelTimeFn`, so the rules
 * can be unit-tested with a fake and explained in the thesis on their own.
 *
 * Rule: a sitter can take booking X only if
 *   previous.end + travel(previous → X) + buffer ≤ X.start   and
 *   X.end + travel(X → next) + buffer ≤ next.start,
 * where previous / next are the sitter's nearest active bookings around X.
 */

export interface ScheduledVisit {
    id: string;
    start: Date;
    end: Date;
    /** Where the service happens; null when unknown (the travel check is then skipped). */
    location: GeoPoint | null;
}

/** Travel time in seconds from one point to another (OSRM in production, a fake in tests). */
export type TravelTimeFn = (from: GeoPoint, to: GeoPoint) => Promise<number>;

export type ReachabilityViolation =
    | { kind: 'OVERLAP'; other: ScheduledVisit }
    | {
          kind: 'FROM_PREVIOUS' | 'TO_NEXT';
          other: ScheduledVisit;
          travelSeconds: number;
          gapSeconds: number;
          /** Minutes missing (travel + buffer − gap), rounded up, always ≥ 1. */
          missingMinutes: number;
      };

export type SkippedReason = 'NO_LOCATION' | 'TRAVEL_TIME_UNAVAILABLE';

export interface ReachabilityResult {
    ok: boolean;
    violation: ReachabilityViolation | null;
    previous: ScheduledVisit | null;
    next: ScheduledVisit | null;
    /** Neighbour pairs that could not be checked, with the reason (for logging). */
    skipped: { other: ScheduledVisit; reason: SkippedReason; error?: string }[];
}

export interface ReachabilityOptions {
    bufferMinutes: number;
}

/**
 * Overlapping visits, plus the nearest one that ends before the candidate starts (previous)
 * and the nearest one that starts after the candidate ends (next).
 * `others` must not contain the candidate itself.
 */
export function findNeighbours(
    candidate: ScheduledVisit,
    others: ScheduledVisit[],
): { overlapping: ScheduledVisit[]; previous: ScheduledVisit | null; next: ScheduledVisit | null } {
    const overlapping: ScheduledVisit[] = [];
    let previous: ScheduledVisit | null = null;
    let next: ScheduledVisit | null = null;

    for (const other of others) {
        if (other.start < candidate.end && candidate.start < other.end) {
            overlapping.push(other);
        } else if (other.end <= candidate.start) {
            if (!previous || other.end > previous.end) previous = other;
        } else if (!next || other.start < next.start) {
            next = other;
        }
    }
    overlapping.sort((a, b) => a.start.getTime() - b.start.getTime());
    return { overlapping, previous, next };
}

export async function checkReachability(
    candidate: ScheduledVisit,
    others: ScheduledVisit[],
    travelTime: TravelTimeFn,
    options: ReachabilityOptions,
): Promise<ReachabilityResult> {
    const { overlapping, previous, next } = findNeighbours(candidate, others);
    const result: ReachabilityResult = { ok: true, violation: null, previous, next, skipped: [] };

    if (overlapping.length > 0) {
        return { ...result, ok: false, violation: { kind: 'OVERLAP', other: overlapping[0] } };
    }

    const bufferSeconds = options.bufferMinutes * 60;
    const legs: { kind: 'FROM_PREVIOUS' | 'TO_NEXT'; other: ScheduledVisit | null }[] = [
        { kind: 'FROM_PREVIOUS', other: previous },
        { kind: 'TO_NEXT', other: next },
    ];

    for (const leg of legs) {
        const other = leg.other;
        if (!other) continue;
        if (!candidate.location || !other.location) {
            result.skipped.push({ other, reason: 'NO_LOCATION' });
            continue;
        }

        const [from, to] =
            leg.kind === 'FROM_PREVIOUS'
                ? [other.location, candidate.location]
                : [candidate.location, other.location];
        const gapSeconds =
            leg.kind === 'FROM_PREVIOUS'
                ? (candidate.start.getTime() - other.end.getTime()) / 1000
                : (other.start.getTime() - candidate.end.getTime()) / 1000;

        let travelSeconds: number;
        try {
            travelSeconds = await travelTime(from, to);
        } catch (error) {
            result.skipped.push({
                other,
                reason: 'TRAVEL_TIME_UNAVAILABLE',
                error: error instanceof Error ? error.message : String(error),
            });
            continue;
        }

        const shortfallSeconds = travelSeconds + bufferSeconds - gapSeconds;
        if (shortfallSeconds > 0) {
            return {
                ...result,
                ok: false,
                violation: {
                    kind: leg.kind,
                    other,
                    travelSeconds,
                    gapSeconds,
                    missingMinutes: Math.max(1, Math.ceil(shortfallSeconds / 60)),
                },
            };
        }
    }

    return result;
}

/** Ukrainian explanation for the API error (shown as-is in the booking form). */
export function describeViolation(
    violation: ReachabilityViolation,
    bufferMinutes: number,
    timeZone = 'Europe/Kyiv',
): string {
    const formatRange = (v: ScheduledVisit) => rangeIn(v, timeZone);
    if (violation.kind === 'OVERLAP') {
        return `Ситер уже має замовлення на цей час (${formatRange(violation.other)}). Оберіть інший час.`;
    }
    const travelMinutes = Math.ceil(violation.travelSeconds / 60);
    const gapMinutes = Math.floor(violation.gapSeconds / 60);
    const bufferPart = bufferMinutes > 0 ? ` + ${bufferMinutes} хв запасу` : '';
    if (violation.kind === 'FROM_PREVIOUS') {
        return (
            `Ситер не встигне дістатися після попереднього замовлення (${formatRange(violation.other)}): ` +
            `дорога займе ~${travelMinutes} хв${bufferPart}, а між замовленнями лише ${gapMinutes} хв. ` +
            `Бракує ${violation.missingMinutes} хв — оберіть пізніший початок.`
        );
    }
    return (
        `Ситер не встигне на наступне замовлення (${formatRange(violation.other)}): ` +
        `дорога займе ~${travelMinutes} хв${bufferPart}, а між замовленнями лише ${gapMinutes} хв. ` +
        `Бракує ${violation.missingMinutes} хв — оберіть раніший час або коротшу послугу.`
    );
}

/** "09:00–10:00" in the platform's time zone (users are in Ukraine → Europe/Kyiv by default). */
function rangeIn(visit: ScheduledVisit, timeZone: string): string {
    const format = new Intl.DateTimeFormat('uk-UA', { hour: '2-digit', minute: '2-digit', timeZone });
    return `${format.format(visit.start)}–${format.format(visit.end)}`;
}
