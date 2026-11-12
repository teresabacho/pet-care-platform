import { createHash } from 'crypto';
import { DeviceType } from '@pet-care/shared';

/**
 * Where a point of a live walk came from.
 * BROWSER = `tracking:send-point` over WebSocket (GPS emulator CLI, in-app emulator, a future web client).
 */
export type PointSource = 'TRACKER' | 'PHONE' | 'BROWSER';

/** How long a device "owns" a session after its last point. Shorter than any sane walk gap, longer than MT710 walk mode (10–60 s). */
export const DEVICE_FEED_TTL_SECONDS = 120;

/** 1 knot = 1852 m / 3600 s. device_positions keeps knots (Traccar convention), TrackPoint keeps m/s. */
export const KNOTS_TO_MS = 1852 / 3600;

/** A running walk a device could feed: an ACTIVE walk segment of an ACTIVE session of an active booking. */
export interface WalkCandidate {
    bookingId: string;
    sessionId: string;
    segmentId: string;
    segmentStartedAt: Date;
}

export interface FeedingDevice {
    type: DeviceType;
    userId: string | null;
    petId: string | null;
    isActive: boolean;
}

/**
 * Which running walks receive this device's points.
 *
 * - TRACKER (worn by a pet, owned by the pet owner): the walk of that pet. A pet is in one
 *   booking at a time; if data says otherwise the walk started last wins (deterministic:
 *   newest `startedAt`, then segment id).
 * - PHONE (carried by the caretaker): every walk the caretaker is running right now. A group
 *   walk puts several bookings' dogs next to the same phone, so each owner sees the same track.
 *   [K2] already lets the booking owner see the caretaker's phone during their active walk.
 * - Free catalog devices (no owner), inactive devices, trackers without a pet: nothing.
 *
 * `candidates` must already be filtered by the SQL rules (see DeviceWalkResolver).
 */
export function chooseWalkTargets(device: FeedingDevice, candidates: WalkCandidate[]): WalkCandidate[] {
    if (!device.isActive || !device.userId) return [];
    const sorted = [...candidates].sort(
        (a, b) =>
            b.segmentStartedAt.getTime() - a.segmentStartedAt.getTime() || a.segmentId.localeCompare(b.segmentId),
    );
    if (device.type === DeviceType.TRACKER) return device.petId ? sorted.slice(0, 1) : [];
    if (device.type === DeviceType.PHONE) return sorted;
    return [];
}

/**
 * Source priority per session: TRACKER > PHONE > BROWSER.
 * `current` is the source that fed the session within the last DEVICE_FEED_TTL_SECONDS (null = none).
 * The tracker is on the pet, so it is the truth about where the pet is; the phone is the
 * caretaker's position; browser points are the fallback when no device is reporting.
 */
export function mayFeed(source: PointSource, current: PointSource | null): boolean {
    return rank(source) >= rank(current);
}

function rank(source: PointSource | null): number {
    switch (source) {
        case 'TRACKER':
            return 3;
        case 'PHONE':
            return 2;
        case 'BROWSER':
            return 1;
        default:
            return 0;
    }
}

export type DeviceSource = Exclude<PointSource, 'BROWSER'>;

/** Device type → point source. */
export function sourceOf(type: DeviceType): DeviceSource | null {
    if (type === DeviceType.TRACKER) return 'TRACKER';
    if (type === DeviceType.PHONE) return 'PHONE';
    return null;
}

/**
 * Stable TrackPoint id for (device position, session). The same receiver row handled twice
 * (event redelivery, overlapping lookups) maps to the same id, so ON CONFLICT (id) DO NOTHING
 * drops the repeat. Per session, because one phone row may feed several walks.
 * UUID v5 layout (SHA-1, RFC 4122 variant).
 */
export function trackPointIdFor(devicePositionId: string, sessionId: string): string {
    const h = createHash('sha1').update(`device-position:${devicePositionId}:${sessionId}`).digest();
    h[6] = (h[6] & 0x0f) | 0x50;
    h[8] = (h[8] & 0x3f) | 0x80;
    const hex = h.subarray(0, 16).toString('hex');
    return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`;
}
