// ── Platform staff accounts and the admin panel ([L]) ─────────────────────
//
// A staff account (ADMIN / SUPPORT) is a separate kind of account: users.role is NULL, so it
// can never own pets, book, or offer services. It is created only by an invite that the
// platform owner makes with the admin CLI, and it signs in only on the /admin page.

import type { DeviceProtocol, DeviceStatusDto, DeviceType, DeviceAccessRelation } from './devices';
import type { PlatformRole, UserRole } from './index';

export interface StaffAccountDto {
    id: string;
    email: string;
    platformRole: PlatformRole;
    firstName: string | null;
    lastName: string | null;
    createdAt: string;
}

// What the invite page shows before the password is set.
export interface StaffInviteInfoDto {
    email: string;
    platformRole: PlatformRole;
    expiresAt: string;
}

export interface AcceptStaffInviteRequest {
    password: string;
}

// ── Devices in the panel ─────────────────────────────────────────────────

export enum AdminDeviceScope {
    // Devices the staff account owns (research / test devices): full Traccar-like view.
    OWN = 'own',
    // Everyone else's devices: technical status only, coordinates under an owner grant.
    OTHERS = 'others',
}

export interface AdminLastPointDto {
    fixTime: string;
    latitude: number;
    longitude: number;
}

export interface AdminDeviceDto {
    id: string;
    type: DeviceType;
    protocol: DeviceProtocol;
    model: string | null;
    name: string;
    // Full identifier for own devices, masked (last 4 chars) for others'.
    externalId: string;
    isActive: boolean;
    createdAt: string;
    // Owner e-mail for others' devices, null for own / free devices.
    ownerEmail: string | null;
    free: boolean;
    relation: DeviceAccessRelation | null;
    canSeePositions: boolean;
    canSendCommands: boolean;
    canSendCustomCommands: boolean;
    status: DeviceStatusDto;
    // Only when the caller may see coordinates (own device or an active owner grant).
    lastPoint: AdminLastPointDto | null;
    unreadEvents: number;
}

export interface CreateAdminDeviceRequest {
    type: DeviceType;
    protocol: DeviceProtocol;
    externalId: string;
    name: string;
    model?: string;
}

// One row of the points table (Traccar "Route" report).
export interface AdminPositionRowDto {
    fixTime: string;
    serverTime: string | null;
    latitude: number;
    longitude: number;
    speedKmh: number | null;
    course: number | null;
    batteryLevel: number | null;
    batteryVoltage: number | null;
    gpsValid: boolean;
    source: string;
}

export interface AdminPositionsPageDto {
    deviceId: string;
    from: string;
    to: string;
    page: number;
    pageSize: number;
    total: number;
    rows: AdminPositionRowDto[];
}

export interface AdminCommandPresetDto {
    type: string;
    text: string;
}

// ── Device events / notifications ────────────────────────────────────────

export enum DeviceEventType {
    // No message from the device for longer than DEVICE_EVENT_OFFLINE_MINUTES.
    OFFLINE = 'OFFLINE',
    // Battery at or below DEVICE_EVENT_LOW_BATTERY_PERCENT.
    LOW_BATTERY = 'LOW_BATTERY',
    // Online, but no new GPS fix for longer than DEVICE_EVENT_NO_GPS_MINUTES.
    NO_GPS_FIX = 'NO_GPS_FIX',
    // A caretaker's phone sent nothing for DEVICE_EVENT_PHONE_SILENT_MINUTES during an active walk.
    PHONE_SILENT_DURING_WALK = 'PHONE_SILENT_DURING_WALK',
}

// An event is a condition with a start and (once it is over) an end. Never contains coordinates.
export interface DeviceEventDto {
    id: string;
    deviceId: string;
    deviceName: string;
    type: DeviceEventType;
    startedAt: string;
    resolvedAt: string | null;
    // Booking of the walk for PHONE_SILENT_DURING_WALK.
    bookingId: string | null;
    // Small numbers that explain the event (battery %, minutes silent…).
    details: Record<string, number | string | null>;
    read: boolean;
    ownDevice: boolean;
}

// ── Users ────────────────────────────────────────────────────────────────

export interface AdminUserListItemDto {
    id: string;
    email: string;
    firstName: string | null;
    lastName: string | null;
    // NULL for staff accounts.
    role: UserRole | null;
    platformRole: PlatformRole | null;
    isCaretaker: boolean;
    createdAt: string;
    devicesCount: number;
    bookingsCount: number;
}

export interface AdminUserDetailDto extends AdminUserListItemDto {
    city: string | null;
    petsCount: number;
    bookingsAsOwner: number;
    bookingsAsCaretaker: number;
    devices: Array<{ id: string; name: string; type: DeviceType; externalIdMasked: string; isActive: boolean }>;
    // Staff only: the invite is still waiting for a password.
    invitePending: boolean;
}

export interface Paged<T> {
    items: T[];
    total: number;
    page: number;
    pageSize: number;
}
