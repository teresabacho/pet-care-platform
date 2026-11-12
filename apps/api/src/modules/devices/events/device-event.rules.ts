import { DeviceEventType, DeviceType } from '@pet-care/shared';

/** Thresholds (env, see DeviceEventsService.thresholds()). */
export interface DeviceEventThresholds {
    offlineMinutes: number;
    lowBatteryPercent: number;
    noGpsMinutes: number;
    phoneSilentMinutes: number;
}

export const DEFAULT_EVENT_THRESHOLDS: DeviceEventThresholds = {
    offlineMinutes: 30,
    lowBatteryPercent: 20,
    noGpsMinutes: 15,
    phoneSilentMinutes: 5,
};

/** What the rules know about one device right now. No coordinates. */
export interface DeviceEventInput {
    type: DeviceType;
    // Open TCP connection now (an MT710 in a long sleep keeps none).
    connected: boolean;
    lastSeenAt: Date | null;
    lastFixReceivedAt: Date | null;
    lastNoFixAt: Date | null;
    batteryLevel: number | null;
    // PHONE only: the caretaker who owns the phone is in an active walk of an active booking.
    activeWalk: { bookingId: string; startedAt: Date } | null;
}

export interface DeviceCondition {
    type: DeviceEventType;
    bookingId: string | null;
    details: Record<string, number | string | null>;
}

const MIN = 60_000;

/**
 * Conditions that hold for a device at `now`. Pure, so every rule is unit-tested.
 * DeviceEventsService opens an event for a new condition and resolves an open one that
 * no longer holds — events are edges, not repeated alerts.
 *
 *  OFFLINE      seen at least once, not connected, last message older than offlineMinutes
 *  LOW_BATTERY  last known battery level <= lowBatteryPercent
 *  NO_GPS_FIX   online and has sent rows without a fix, and no new fix for noGpsMinutes
 *               (never a fix: as soon as it sends rows without one)
 *  PHONE_SILENT_DURING_WALK  phone of a caretaker in an active walk, nothing received for
 *               phoneSilentMinutes since max(walk start, last message)
 */
export function evaluateDeviceConditions(
    d: DeviceEventInput,
    now: Date,
    t: DeviceEventThresholds = DEFAULT_EVENT_THRESHOLDS,
): DeviceCondition[] {
    const out: DeviceCondition[] = [];
    const t0 = now.getTime();
    const sinceSeen = d.lastSeenAt ? t0 - d.lastSeenAt.getTime() : null;
    const offline = !d.connected && sinceSeen !== null && sinceSeen > t.offlineMinutes * MIN;

    if (offline) {
        out.push({ type: DeviceEventType.OFFLINE, bookingId: null, details: { minutesSilent: minutes(sinceSeen) } });
    }

    if (d.batteryLevel !== null && d.batteryLevel <= t.lowBatteryPercent) {
        out.push({
            type: DeviceEventType.LOW_BATTERY,
            bookingId: null,
            details: { batteryLevel: Math.round(d.batteryLevel), threshold: t.lowBatteryPercent },
        });
    }

    const online = d.connected || (sinceSeen !== null && !offline);
    if (online && d.lastNoFixAt) {
        const fix = d.lastFixReceivedAt;
        const noFixNow = fix === null || d.lastNoFixAt > fix;
        const long = fix === null || t0 - fix.getTime() > t.noGpsMinutes * MIN;
        if (noFixNow && long) {
            out.push({
                type: DeviceEventType.NO_GPS_FIX,
                bookingId: null,
                details: { minutesWithoutFix: fix ? minutes(t0 - fix.getTime()) : null },
            });
        }
    }

    if (d.type === DeviceType.PHONE && d.activeWalk) {
        const walkStart = d.activeWalk.startedAt.getTime();
        const last = Math.max(walkStart, d.lastSeenAt?.getTime() ?? 0);
        if (t0 - last > t.phoneSilentMinutes * MIN) {
            out.push({
                type: DeviceEventType.PHONE_SILENT_DURING_WALK,
                bookingId: d.activeWalk.bookingId,
                details: { minutesSilent: minutes(t0 - last), threshold: t.phoneSilentMinutes },
            });
        }
    }
    return out;
}

function minutes(ms: number): number {
    return Math.floor(ms / MIN);
}
