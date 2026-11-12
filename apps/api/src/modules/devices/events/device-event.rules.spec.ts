import { DeviceEventType, DeviceType } from '@pet-care/shared';
import { DEFAULT_EVENT_THRESHOLDS, DeviceEventInput, evaluateDeviceConditions } from './device-event.rules';

const NOW = new Date('2026-11-12T12:00:00Z');
const minAgo = (m: number) => new Date(NOW.getTime() - m * 60_000);

function input(over: Partial<DeviceEventInput> = {}): DeviceEventInput {
    return {
        type: DeviceType.TRACKER,
        connected: false,
        lastSeenAt: minAgo(1),
        lastFixReceivedAt: minAgo(1),
        lastNoFixAt: null,
        batteryLevel: 80,
        activeWalk: null,
        ...over,
    };
}

const types = (i: DeviceEventInput) => evaluateDeviceConditions(i, NOW).map((c) => c.type);

describe('evaluateDeviceConditions', () => {
    it('healthy device → no events', () => {
        expect(types(input())).toEqual([]);
    });

    it('never seen → not offline (nothing to report yet)', () => {
        expect(types(input({ lastSeenAt: null, lastFixReceivedAt: null }))).toEqual([]);
    });

    it('offline after the threshold, not before', () => {
        expect(types(input({ lastSeenAt: minAgo(29), lastFixReceivedAt: minAgo(29) }))).toEqual([]);
        const c = evaluateDeviceConditions(input({ lastSeenAt: minAgo(31), lastFixReceivedAt: minAgo(31) }), NOW);
        expect(c.map((x) => x.type)).toEqual([DeviceEventType.OFFLINE]);
        expect(c[0].details.minutesSilent).toBe(31);
    });

    it('an open connection is online however old the last message', () => {
        expect(types(input({ connected: true, lastSeenAt: minAgo(300), lastFixReceivedAt: minAgo(300) }))).not.toContain(
            DeviceEventType.OFFLINE,
        );
    });

    it('low battery at or below the threshold', () => {
        expect(types(input({ batteryLevel: 21 }))).toEqual([]);
        expect(types(input({ batteryLevel: 20 }))).toEqual([DeviceEventType.LOW_BATTERY]);
        expect(types(input({ batteryLevel: null }))).toEqual([]);
    });

    it('no GPS fix: online, sending rows without a fix, last fix older than the threshold', () => {
        expect(types(input({ lastFixReceivedAt: minAgo(20), lastNoFixAt: minAgo(1) }))).toEqual([DeviceEventType.NO_GPS_FIX]);
        // recent fix → not yet
        expect(types(input({ lastFixReceivedAt: minAgo(10), lastNoFixAt: minAgo(1) }))).toEqual([]);
        // a new fix after the no-fix rows → resolved
        expect(types(input({ lastFixReceivedAt: minAgo(1), lastNoFixAt: minAgo(20) }))).toEqual([]);
        // never had a fix
        expect(types(input({ lastFixReceivedAt: null, lastNoFixAt: minAgo(1) }))).toEqual([DeviceEventType.NO_GPS_FIX]);
    });

    it('no GPS fix is not reported for an offline device (offline says it all)', () => {
        expect(types(input({ lastSeenAt: minAgo(60), lastFixReceivedAt: minAgo(90), lastNoFixAt: minAgo(60) }))).toEqual([
            DeviceEventType.OFFLINE,
        ]);
    });

    describe('phone silent during a walk', () => {
        const walk = { bookingId: 'b1', startedAt: minAgo(30) };

        it('only for phones in an active walk', () => {
            expect(types(input({ type: DeviceType.PHONE, lastSeenAt: minAgo(10) }))).toEqual([]);
            expect(types(input({ type: DeviceType.TRACKER, lastSeenAt: minAgo(10), activeWalk: walk }))).toEqual([]);
        });

        it('silent longer than the threshold since the last message', () => {
            const c = evaluateDeviceConditions(input({ type: DeviceType.PHONE, lastSeenAt: minAgo(6), activeWalk: walk }), NOW);
            expect(c.map((x) => x.type)).toEqual([DeviceEventType.PHONE_SILENT_DURING_WALK]);
            expect(c[0].bookingId).toBe('b1');
            expect(types(input({ type: DeviceType.PHONE, lastSeenAt: minAgo(4), activeWalk: walk }))).toEqual([]);
        });

        it('counts from the walk start when the phone was quiet before it', () => {
            const fresh = { bookingId: 'b1', startedAt: minAgo(3) };
            expect(types(input({ type: DeviceType.PHONE, lastSeenAt: minAgo(120), lastFixReceivedAt: minAgo(120), activeWalk: fresh }))).toEqual([
                DeviceEventType.OFFLINE,
            ]);
            const older = { bookingId: 'b1', startedAt: minAgo(7) };
            expect(types(input({ type: DeviceType.PHONE, lastSeenAt: null, lastFixReceivedAt: null, activeWalk: older }))).toEqual([
                DeviceEventType.PHONE_SILENT_DURING_WALK,
            ]);
        });
    });

    it('thresholds are configurable', () => {
        const t = { ...DEFAULT_EVENT_THRESHOLDS, offlineMinutes: 5 };
        expect(evaluateDeviceConditions(input({ lastSeenAt: minAgo(6) }), NOW, t).map((c) => c.type)).toContain(
            DeviceEventType.OFFLINE,
        );
    });
});
