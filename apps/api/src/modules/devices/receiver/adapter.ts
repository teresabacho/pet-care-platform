import { DeviceCommandType, DeviceProtocol } from '@pet-care/shared';
import { RawPosition } from '../import/raw-position';

// "New tracker = new adapter": every device protocol the receiver understands is one
// adapter that turns the device's wire format into RawPosition rows. Everything after
// that (device lookup, cleaning, storage) is shared — see ReceiverService.

/** What one decoded message (TCP frame or HTTP request) carried. */
export interface DecodedMessage {
    // IMEI / client identifier exactly as the device sent it. Data only: never log it unmasked.
    externalId: string;
    // May be empty: heartbeats, command replies, rows without coordinates.
    positions: RawPosition[];
    // Text of a command reply, e.g. "MODE,OK" (MT710 "#<IMEI>#REPLY#MODE,OK##": only the command
    // keyword, then OK or FS). Multi-line replies (RCONF) keep their lines, joined with "\n".
    reply?: string;
}

/** Preset command texts a protocol understands (device control, [K1]). */
export type CommandPresets = Partial<Record<Exclude<DeviceCommandType, DeviceCommandType.CUSTOM>, string>>;

interface AdapterBase {
    // Traccar protocol name, the same value as Device.protocol.
    readonly protocol: DeviceProtocol;
    // Port the device is configured to send to (Traccar's port for this protocol).
    readonly defaultPort: number;
}

/** Stream protocol: the adapter cuts frames out of the byte stream and decodes each one. */
export interface TcpAdapter extends AdapterBase {
    readonly transport: 'tcp';
    /** Split buffered text into complete frames; `rest` is the incomplete tail kept for the next chunk. */
    splitFrames(buffer: string): { frames: string[]; rest: string };
    /** Decode one frame. null = not a message of this protocol (it is dropped). */
    decode(frame: string, receivedAt: Date): DecodedMessage | null;
    /** Optional reply written back to the device after a decoded frame. */
    ack?(message: DecodedMessage): string | null;
    /** Present when the device accepts downlink commands over its open connection. */
    readonly commandPresets?: CommandPresets;
    /** Command text → exact string written to the socket (latin1). */
    encodeCommand?(text: string): string;
}

export interface HttpRequestData {
    method: string;
    // Path without the query string, e.g. "/".
    path: string;
    query: URLSearchParams;
    // Raw request body as text ('' when there is none).
    body: string;
    contentType: string | null;
}

/** Request/response protocol: one HTTP request = one message. */
export interface HttpAdapter extends AdapterBase {
    readonly transport: 'http';
    decode(request: HttpRequestData, receivedAt: Date): DecodedMessage | null;
}

export type ProtocolAdapter = TcpAdapter | HttpAdapter;

/** Last 4 characters only — the form in which a device id may appear in logs. */
export function maskId(externalId: string): string {
    return `…${externalId.slice(-4)}`;
}

/** A RawPosition with every optional field empty; adapters fill what their protocol has. */
export function emptyPosition(fixTime: Date, receivedAt: Date): RawPosition {
    return {
        fixTime,
        deviceTime: fixTime,
        serverTime: receivedAt,
        latitude: Number.NaN,
        longitude: Number.NaN,
        valid: false,
        speedKnots: null,
        course: null,
        altitude: null,
        accuracy: null,
        batteryVoltage: null,
        batteryLevel: null,
        alarm: null,
        motion: null,
        sourcePositionId: null,
    };
}

/** Parse a decimal field; '' or garbage → null. */
export function num(value: string | null | undefined): number | null {
    if (value === null || value === undefined || value.trim() === '') return null;
    const n = Number(value);
    return Number.isFinite(n) ? n : null;
}

export const KNOTS_PER_MPS = 1 / 0.514444;
