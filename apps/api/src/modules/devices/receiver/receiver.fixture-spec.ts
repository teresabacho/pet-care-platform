// Test helper (not a test file: the name keeps it out of both the build and the jest run).
import { ConfigService } from '@nestjs/config';
import { DeviceCommandsService } from '../control/device-commands.service';
import { DeviceConnections } from '../control/device-connections';
import { ReceiverServer } from './receiver.server';
import { ReceiverService } from './receiver.service';
import { TraccarRelay } from './traccar-relay';

/** A ReceiverServer with no relay and a command queue that has nothing queued. */
export function makeServer(
    receiver: ReceiverService,
    opts: { config?: Record<string, string>; connections?: DeviceConnections; commands?: Partial<DeviceCommandsService> } = {},
): ReceiverServer {
    const config = new ConfigService(opts.config ?? {});
    return new ReceiverServer(
        receiver,
        config,
        new TraccarRelay(config),
        opts.connections ?? new DeviceConnections(),
        (opts.commands ?? { flush: jest.fn().mockResolvedValue(undefined) }) as DeviceCommandsService,
    );
}
