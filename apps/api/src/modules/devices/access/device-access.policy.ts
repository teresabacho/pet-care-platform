import { BookingStatus, DeviceAccessRelation, DeviceType, PlatformRole } from '@pet-care/shared';

/**
 * Device access matrix ([K2]) — the single source of truth for who may do what with a device.
 * Pure function of facts loaded by DeviceAccessService, so the matrix is unit-tested without a DB.
 *
 *                       status  commands(preset) custom  positions                    manage/grant
 *   owner               yes     yes              admin   since ownedSince             yes
 *   caretaker (TRACKER) yes     yes              no      since the booking began      no
 *     only while a booking of that pet is HANDOVER_PENDING … RETURN_PENDING
 *   booking owner       no      no               no      only inside the active walk  no
 *     (caretaker's PHONE, only while a walk of an active booking between them is running)
 *   admin / support     yes     no (admin: custom) admin with an active owner grant (audited)  no
 *   anyone else         —  (403)
 */
export enum DeviceAction {
    // See the device card (non-owners get a masked identifier).
    VIEW = 'VIEW',
    // Technical status without coordinates, command history.
    VIEW_STATUS = 'VIEW_STATUS',
    // Last position and track history (coordinates).
    VIEW_POSITIONS = 'VIEW_POSITIONS',
    // Preset commands: Start/Stop walk, Walk 60 min.
    SEND_COMMAND = 'SEND_COMMAND',
    // Free-text command to the tracker (platform admin only).
    SEND_CUSTOM_COMMAND = 'SEND_CUSTOM_COMMAND',
    // Rename, link to a pet, release, delete, toilet notes.
    MANAGE = 'MANAGE',
    // Give / revoke support access, read the access log.
    MANAGE_SUPPORT_ACCESS = 'MANAGE_SUPPORT_ACCESS',
}

/** Booking statuses during which the pet (and its tracker) is with the caretaker. */
export const DEVICE_ACCESS_BOOKING_STATUSES: readonly BookingStatus[] = [
    BookingStatus.HANDOVER_PENDING,
    BookingStatus.IN_PROGRESS,
    BookingStatus.RETURN_PENDING,
];

export interface TimeWindow {
    from: Date;
    // NULL = open (up to now).
    to: Date | null;
}

/** Which stored positions the caller may read: the union of these windows. Empty = none. */
export interface PositionScope {
    windows: TimeWindow[];
}

export interface DeviceAccessFacts {
    // platformRole = the staff role of a staff account ([L]); always null for members.
    user: { id: string; platformRole: PlatformRole | null };
    device: { id: string; type: DeviceType; userId: string | null; petId: string | null; ownedSince: Date | null };
    // Active booking where the user is the caretaker of the pet wearing this tracker.
    caretakerBooking: { id: string; startedAt: Date } | null;
    // Running walk of an active booking where the user is the pet owner and the device is the caretaker's phone.
    ownerWalk: { bookingId: string; startedAt: Date } | null;
    // Active support grant given by the device's current owner.
    supportGrant: { id: string } | null;
}

export interface DeviceAccessDecision {
    relation: DeviceAccessRelation;
    actions: ReadonlySet<DeviceAction>;
    scope: PositionScope;
    bookingId: string | null;
    // Set when staff reads coordinates under a grant: every such read is audited.
    auditGrantId: string | null;
}

const EPOCH = new Date(0);

export function decideDeviceAccess(f: DeviceAccessFacts): DeviceAccessDecision | null {
    const { user, device } = f;
    const isAdmin = user.platformRole === PlatformRole.ADMIN;
    const isStaff = isAdmin || user.platformRole === PlatformRole.SUPPORT;

    if (device.userId !== null && device.userId === user.id) {
        return {
            relation: DeviceAccessRelation.OWNER,
            actions: new Set([
                DeviceAction.VIEW,
                DeviceAction.VIEW_STATUS,
                DeviceAction.VIEW_POSITIONS,
                DeviceAction.SEND_COMMAND,
                DeviceAction.MANAGE,
                DeviceAction.MANAGE_SUPPORT_ACCESS,
                ...(isAdmin ? [DeviceAction.SEND_CUSTOM_COMMAND] : []),
            ]),
            scope: { windows: [{ from: device.ownedSince ?? EPOCH, to: null }] },
            bookingId: null,
            auditGrantId: null,
        };
    }

    if (f.caretakerBooking && device.type === DeviceType.TRACKER && device.userId !== null && device.petId) {
        const from = later(f.caretakerBooking.startedAt, device.ownedSince);
        return {
            relation: DeviceAccessRelation.CARETAKER,
            actions: new Set([
                DeviceAction.VIEW,
                DeviceAction.VIEW_STATUS,
                DeviceAction.VIEW_POSITIONS,
                DeviceAction.SEND_COMMAND,
                ...(isAdmin ? [DeviceAction.SEND_CUSTOM_COMMAND] : []),
            ]),
            scope: { windows: [{ from, to: null }] },
            bookingId: f.caretakerBooking.id,
            auditGrantId: null,
        };
    }

    if (f.ownerWalk && device.type === DeviceType.PHONE && device.userId !== null) {
        return {
            relation: DeviceAccessRelation.BOOKING_OWNER,
            actions: new Set([DeviceAction.VIEW, DeviceAction.VIEW_POSITIONS]),
            scope: { windows: [{ from: later(f.ownerWalk.startedAt, device.ownedSince), to: null }] },
            bookingId: f.ownerWalk.bookingId,
            auditGrantId: null,
        };
    }

    if (isStaff) {
        const grant = device.userId !== null ? f.supportGrant : null;
        return {
            relation: DeviceAccessRelation.STAFF,
            actions: new Set([
                DeviceAction.VIEW,
                DeviceAction.VIEW_STATUS,
                ...(grant ? [DeviceAction.VIEW_POSITIONS] : []),
                ...(isAdmin ? [DeviceAction.SEND_CUSTOM_COMMAND] : []),
            ]),
            scope: grant ? { windows: [{ from: device.ownedSince ?? EPOCH, to: null }] } : { windows: [] },
            bookingId: null,
            auditGrantId: grant?.id ?? null,
        };
    }

    return null;
}

function later(a: Date, b: Date | null): Date {
    return b && b > a ? b : a;
}
