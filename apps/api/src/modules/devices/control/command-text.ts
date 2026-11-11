import { DeviceCommandType, DeviceProtocol } from '@pet-care/shared';
import { TcpAdapter } from '../receiver/adapter';
import { RECEIVER_ADAPTERS } from '../receiver/adapters';

// Printable ASCII only: MT710 commands are short comma-separated text (e.g. "RCONF,1").
const CUSTOM_COMMAND = /^[\x20-\x7E]{1,100}$/;

/** The adapter of a protocol if it accepts downlink commands, else null (phones, unknown protocols). */
export function commandAdapter(protocol: DeviceProtocol): TcpAdapter | null {
    const adapter = RECEIVER_ADAPTERS.find((a) => a.protocol === protocol);
    return adapter && adapter.transport === 'tcp' && adapter.commandPresets ? adapter : null;
}

/** Command text for a device: preset by protocol, or the validated custom text. null = not available. */
export function commandText(protocol: DeviceProtocol, type: DeviceCommandType, custom?: string): string | null {
    const adapter = commandAdapter(protocol);
    if (!adapter) return null;
    if (type === DeviceCommandType.CUSTOM) {
        const text = custom?.trim() ?? '';
        return CUSTOM_COMMAND.test(text) ? text : null;
    }
    return adapter.commandPresets?.[type] ?? null;
}
