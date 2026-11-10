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
