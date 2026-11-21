// GPS device registry, raw device positions and "toilet" events.
import type { TrackPointSource } from './index';

// TRACKER — worn by the pet (e.g. Mictrack MT710). PHONE — carried by the caretaker.
export enum DeviceType {
    TRACKER = 'TRACKER',
    PHONE = 'PHONE',
}

// Wire protocol the device speaks. Names follow Traccar's protocol names, so a
// future receiver can pick the adapter by this value. New model = new value + adapter.
export enum DeviceProtocol {
    TLT2H = 'tlt2h',
    OSMAND = 'osmand',
}

// Where a raw device position came from.
export enum PositionSource {
    TRACCAR_API = 'TRACCAR_API',
    TRACCAR_FILE = 'TRACCAR_FILE',
    RECEIVER = 'RECEIVER',
    // Synthetic demo walk in Lviv (`pnpm devices demo-walk`, [I]).
    DEMO = 'DEMO',
}

export enum ToiletEventSource {
    // «Туалет» button pressed by the sitter during the walk.
    BUTTON = 'BUTTON',
    // Owner's hand-written notes imported against the device track.
    IMPORT = 'IMPORT',
    // Picked by the sitter after the walk from the detected stops (OI-154). Kept apart from BUTTON:
    // such a toilet lies inside a stop by construction, so it must not count as independent ground truth.
    STOP = 'STOP',
}

// The pet a tracker is on, as anyone who may see the device sees it (no owner data).
export interface DevicePetDto {
    id: string;
    name: string;
    species: string | null;
    breed: string | null;
    photoUrl: string | null;
}

export interface DeviceDto {
    id: string;
    type: DeviceType;
    protocol: DeviceProtocol;
    model: string | null;
    name: string;
    // IMEI for trackers, Traccar Client identifier for phones. Only the owner sees it.
    externalId: string;
    // NULL = a free catalog device waiting to be claimed.
    userId: string | null;
    petId: string | null;
    // Catalog model ([K2]); NULL for devices registered before the catalog.
    modelId: string | null;
    // The pet the tracker is on (NULL for phones and trackers without a pet).
    petSummary: DevicePetDto | null;
    // Positions before this moment belong to an earlier owner and are hidden (NULL = all history).
    ownedSince: string | null;
    isActive: boolean;
    createdAt: string;
}

export interface CreateDeviceRequest {
    type: DeviceType;
    protocol: DeviceProtocol;
    model?: string;
    name: string;
    externalId: string;
    // Required for TRACKER (must be your pet); not allowed for PHONE.
    petId?: string;
}

export interface UpdateDeviceRequest {
    model?: string;
    name?: string;
    petId?: string;
    isActive?: boolean;
}

export interface ToiletEventDto {
    id: string;
    deviceId: string | null;
    sessionId: string | null;
    occurredAt: string;
    latitude: number | null;
    longitude: number | null;
    note: string | null;
    source: ToiletEventSource;
    createdAt: string;
}

export interface CreateToiletEventRequest {
    occurredAt?: string;
    latitude?: number;
    longitude?: number;
    note?: string;
}

// ── Device control ([K1]) ────────────────────────────────────────────────

// Preset commands map to protocol-specific text on the server (MT710: MODE,1,10 …).
// CUSTOM sends the given text as is (admins only).
export enum DeviceCommandType {
    START_WALK = 'START_WALK',
    STOP_WALK = 'STOP_WALK',
    WALK_60_MIN = 'WALK_60_MIN',
    CUSTOM = 'CUSTOM',
}

// PENDING — queued until the device connects; SENT — written to the device connection;
// FAILED — write error or expired in the queue.
export enum DeviceCommandStatus {
    PENDING = 'PENDING',
    SENT = 'SENT',
    FAILED = 'FAILED',
}

export interface CreateDeviceCommandRequest {
    type: DeviceCommandType;
    // Required for CUSTOM, ignored otherwise.
    text?: string;
}

export interface DeviceCommandDto {
    id: string;
    deviceId: string;
    type: DeviceCommandType;
    text: string;
    status: DeviceCommandStatus;
    createdAt: string;
    sentAt: string | null;
    // The device answered "<command>,OK" (MT710 REPLY frame).
    acknowledgedAt: string | null;
    failedAt: string | null;
    error: string | null;
    // OI-196: how many times the command was written to the device (0 = not yet). A SENT command
    // without a reply is written again, up to DEVICE_COMMAND_MAX_ATTEMPTS times.
    attempts: number;
}

// OI-196: a SENT command the device has not answered is re-sent at most this many writes in all,
// then it is FAILED («трекер не відповів»).
export const DEVICE_COMMAND_MAX_ATTEMPTS = 3;

// OI-192: a command sent automatically to the pet's tracker by «Почати / Завершити прогулянку».
// Shown on the walk card; never contains coordinates or the device's IMEI.
export interface WalkTrackerCommandDto {
    deviceName: string;
    command: DeviceCommandDto;
}

// Technical state of a device. Never contains coordinates (serves support diagnostics).
export interface DeviceStatusDto {
    deviceId: string;
    // Open connection, or a message within the last few minutes.
    online: boolean;
    // An open TCP connection right now (trackers; phones talk over HTTP and are never "connected").
    connected: boolean;
    lastMessageAt: string | null;
    // Fix time of the newest stored position (time only).
    lastFixAt: string | null;
    batteryLevel: number | null;
    batteryVoltage: number | null;
    // Not reported by tlt2h / osmand today; kept for future adapters.
    signal: number | null;
    // The device is online but its recent messages carry no new GPS fix.
    waitingForGps: boolean;
    lastCommand: DeviceCommandDto | null;
}

// Owner-only: the newest stored position.
export interface DeviceLastPositionDto {
    deviceId: string;
    fixTime: string;
    latitude: number;
    longitude: number;
    speedKnots: number | null;
    course: number | null;
}

// ── Roles, catalog and access ([K2]) ─────────────────────────────────────

// A supported model in the platform catalog (admin-managed).
export interface DeviceModelDto {
    id: string;
    name: string;
    type: DeviceType;
    protocol: DeviceProtocol;
    isActive: boolean;
    createdAt: string;
    // Admin listing only: how many devices use this model (a used model cannot be deleted).
    deviceCount?: number;
}

export interface CreateDeviceModelRequest {
    name: string;
    type: DeviceType;
    protocol: DeviceProtocol;
}

// Type and protocol can change only while no device uses the model.
export interface UpdateDeviceModelRequest {
    name?: string;
    type?: DeviceType;
    protocol?: DeviceProtocol;
    isActive?: boolean;
}

// The protocol each device type speaks today: tlt2h = Mictrack MT710, osmand = Traccar Client.
export const DEFAULT_PROTOCOL_BY_TYPE: Record<DeviceType, DeviceProtocol> = {
    [DeviceType.TRACKER]: DeviceProtocol.TLT2H,
    [DeviceType.PHONE]: DeviceProtocol.OSMAND,
};

// Admin pre-configures a device and adds it to the catalog as free.
export interface CreateFreeDeviceRequest {
    modelId: string;
    externalId: string;
    name?: string;
}

// The one-time claim code printed on the box / QR (format XXXX-XXXX). Shown once.
export interface DeviceClaimCodeDto {
    deviceId: string;
    claimCode: string;
}

// Owner adds a tracker by the number on the sticker plus the claim code.
export interface ClaimDeviceRequest {
    externalId: string;
    claimCode: string;
    petId: string;
    name?: string;
}

export interface TransferDeviceRequest {
    email: string;
    // Keep positions recorded before the transfer visible to the new owner (OI-068 research devices).
    keepHistory?: boolean;
}

// Why the caller may see a device that is not theirs.
export enum DeviceAccessRelation {
    OWNER = 'OWNER',
    // Caretaker of an active booking for the pet that wears the tracker.
    CARETAKER = 'CARETAKER',
    // Pet owner watching the caretaker's phone during an active walk of their booking.
    BOOKING_OWNER = 'BOOKING_OWNER',
    // Platform admin / support: technical status; coordinates only with an owner grant.
    STAFF = 'STAFF',
}

// A device as a non-owner sees it: the identifier is masked (last 4 chars).
export interface SharedDeviceDto {
    id: string;
    type: DeviceType;
    protocol: DeviceProtocol;
    model: string | null;
    name: string;
    externalIdMasked: string;
    petId: string | null;
    petSummary: DevicePetDto | null;
    isActive: boolean;
    relation: DeviceAccessRelation;
    // Booking that gives access (CARETAKER / BOOKING_OWNER).
    bookingId: string | null;
    canSeePositions: boolean;
    canSendCommands: boolean;
    // BOOKING_OWNER only: first name of the caretaker whose phone it is (nothing else about them).
    caretakerFirstName: string | null;
}

// GET /devices/by-pet/:petId — the tracker on a pet, only for the pet's owner and the caretaker
// of a booking that currently gives device access ([K2]). Everyone else gets `tracker: null`.
export interface PetTrackerDto {
    id: string;
    name: string;
    model: string | null;
    relation: DeviceAccessRelation.OWNER | DeviceAccessRelation.CARETAKER;
}

export interface PetTrackerResponse {
    tracker: PetTrackerDto | null;
}

export interface DeviceTrackPointDto {
    fixTime: string;
    latitude: number;
    longitude: number;
    speedKnots: number | null;
    course: number | null;
}

export interface DeviceTrackDto {
    deviceId: string;
    from: string;
    to: string;
    // Points in the range the caller may see, before downsampling.
    totalPoints: number;
    downsampled: boolean;
    points: DeviceTrackPointDto[];
}

export interface CreateSupportGrantRequest {
    // Default 24 (DEVICE_SUPPORT_GRANT_HOURS), 1..72.
    hours?: number;
}

export interface DeviceSupportGrantDto {
    id: string;
    deviceId: string;
    createdAt: string;
    expiresAt: string;
    revokedAt: string | null;
    active: boolean;
}

export enum DeviceAccessLogAction {
    LAST_POSITION = 'LAST_POSITION',
    TRACK = 'TRACK',
    // Points table in the admin panel.
    POSITIONS = 'POSITIONS',
    // CSV export of points.
    EXPORT = 'EXPORT',
}

// One read of coordinates by platform staff under an owner grant. Never contains coordinates.
export interface DeviceAccessLogEntryDto {
    id: string;
    deviceId: string;
    grantId: string | null;
    actorName: string;
    action: DeviceAccessLogAction;
    rangeFrom: string | null;
    rangeTo: string | null;
    points: number;
    createdAt: string;
}

// ── Caretaker phone during a walk ([M]) ──────────────────────────────────

// Is the caretaker's phone (Traccar Client) sending points? Times only, never coordinates.
export enum PhoneLinkState {
    // The caretaker has no active phone registered.
    NO_PHONE = 'NO_PHONE',
    // Registered, but nothing has ever arrived from it.
    NEVER = 'NEVER',
    // A message arrived within the last few minutes (ONLINE_WINDOW).
    SENDING = 'SENDING',
    // Last message is older than that.
    NOT_SENDING = 'NOT_SENDING',
}

export interface PhoneLinkDto {
    // Only for the caretaker who owns the phone; null for the pet owner.
    deviceId: string | null;
    name: string;
    state: PhoneLinkState;
    lastMessageAt: string | null;
    // When the server last received a GPS point from it (server time).
    lastPointAt: string | null;
}

export interface PhoneWalkStatusDto {
    // The booking of the running walk (or the asked booking).
    bookingId: string | null;
    // The running walk of this caretaker, or null. The pet owner gets phones only while it runs.
    walkStartedAt: string | null;
    // Best of all phones (SENDING if any phone sends).
    state: PhoneLinkState;
    lastMessageAt: string | null;
    lastPointAt: string | null;
    phones: PhoneLinkDto[];
    // Walk running and the phone silent for more than `thresholdMinutes` (rule PHONE_SILENT_DURING_WALK).
    silentDuringWalk: boolean;
    silentMinutes: number | null;
    thresholdMinutes: number;
    // Start of the open PHONE_SILENT_DURING_WALK event, when the minute check has already opened it.
    silentEventSince: string | null;
}

// ── Walk analysis: stops and «туалет» on the track map ([I]) ─────────────

export interface WalkPointDto {
    fixTime: string;
    latitude: number;
    longitude: number;
}

// A place where the dog stood still for at least `minStopS` seconds (ST-DBSCAN, task H).
// A stop is a candidate only: about a quarter of stops are toilets.
export interface WalkStopDto {
    startTime: string;
    endTime: string;
    durationS: number;
    points: number;
    radiusM: number;
    latitude: number;
    longitude: number;
    // Toilet events within ±60 s of the stop.
    toiletIds: string[];
}

export interface WalkToiletDto {
    id: string;
    occurredAt: string;
    // null when no position could be matched to the noted time.
    latitude: number | null;
    longitude: number | null;
    source: ToiletEventSource;
    note: string | null;
    // Index into `stops`, or null when the event is not near any stop.
    stopIndex: number | null;
}

export interface WalkAnalysisParamsDto {
    epsM: number;
    minStopS: number;
    minPoints: number;
    timeEpsS: number;
    intervalS: number;
    vMaxKmh: number;
}

export interface WalkAnalysisDto {
    deviceId: string;
    from: string;
    to: string;
    params: WalkAnalysisParamsDto;
    // Points the caller may see in the range, before cleaning.
    totalPoints: number;
    removedBySpeed: number;
    // Cleaned track split into pieces (at long pauses), in time order.
    segments: WalkPointDto[][];
    stops: WalkStopDto[];
    toilets: WalkToiletDto[];
}

// ── Toilet from a stop after the walk (OI-154) ─────────────────────────────

/** How long after a walk ends its sitter may still mark (or undo) a toilet on one of its stops. */
export const TOILET_FROM_STOP_WINDOW_HOURS = 24;

export interface SegmentToiletDto extends WalkToiletDto {
    // The caller may remove it: a STOP mark of their own while the marking window is open.
    canUndo: boolean;
}

/** Stops of one finished walk of a booking, for its sitter to mark a forgotten «туалет». */
export interface SegmentStopsDto {
    segmentId: string;
    sessionId: string;
    // Walk start and end.
    from: string;
    to: string;
    // Which line of the walk was analysed (tracker > phone > browser); null = no points.
    source: TrackPointSource | null;
    params: WalkAnalysisParamsDto;
    totalPoints: number;
    removedBySpeed: number;
    segments: WalkPointDto[][];
    stops: WalkStopDto[];
    toilets: SegmentToiletDto[];
    // The caller is the sitter and the window is open.
    canMark: boolean;
    // End of the marking window (walk end + TOILET_FROM_STOP_WINDOW_HOURS); null while the walk runs.
    markUntil: string | null;
}

export interface CreateToiletFromStopDto {
    // `startTime` of the chosen stop, as returned by GET /tracking/segments/:id/stops.
    stopStartTime: string;
}
