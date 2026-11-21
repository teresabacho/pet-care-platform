import { Injectable } from '@nestjs/common';

/** An open connection to a device through which commands can be written. */
export interface DeviceConnection {
    readonly openedAt: Date;
    /** Write one command (already in protocol form is the receiver's job); rejects on a write error. */
    send(text: string): Promise<void>;
    /** OI-196: drop a connection whose write failed (dead socket), so a reconnect gets the commands. */
    close?(): void;
}

/**
 * Open device connections by device id. Filled by the receiver (ReceiverServer) when a TCP
 * connection identifies itself; read by the command queue and the status endpoint.
 * In-memory: the receiver and the REST API run in one process (VPS: one `api` container).
 * The devices CLI has no receiver, so there every device is "not connected" and commands stay queued.
 */
@Injectable()
export class DeviceConnections {
    private readonly open = new Map<string, DeviceConnection>();

    set(deviceId: string, connection: DeviceConnection): void {
        this.open.set(deviceId, connection);
    }

    /** Forget a closed connection — only if it is still the current one for this device. */
    delete(deviceId: string, connection: DeviceConnection): void {
        if (this.open.get(deviceId) === connection) this.open.delete(deviceId);
    }

    get(deviceId: string): DeviceConnection | undefined {
        return this.open.get(deviceId);
    }

    isConnected(deviceId: string): boolean {
        return this.open.has(deviceId);
    }
}
