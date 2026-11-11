// GPS device registry, raw device positions and "toilet" events.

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
}

export enum ToiletEventSource {
    BUTTON = 'BUTTON',
    IMPORT = 'IMPORT',
}

export interface DeviceDto {
    id: string;
    type: DeviceType;
    protocol: DeviceProtocol;
    model: string | null;
    name: string;
    // IMEI for trackers, Traccar Client identifier for phones. Only the owner sees it.
    externalId: string;
    userId: string;
    petId: string | null;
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
