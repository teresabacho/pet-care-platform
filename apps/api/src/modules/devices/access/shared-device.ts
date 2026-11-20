import { SharedDeviceDto } from '@pet-care/shared';
import { maskId } from '../receiver/adapter';
import { DeviceAccess } from './device-access.service';
import { DeviceAction } from './device-access.policy';

/** A device as someone other than its owner sees it: identifier masked, plus what they may do. */
export function toSharedDevice(access: DeviceAccess): SharedDeviceDto {
    const d = access.device;
    return {
        id: d.id,
        type: d.type,
        protocol: d.protocol,
        model: d.model,
        name: d.name,
        // Only the owner (and the admin device list) sees the full identifier.
        externalIdMasked: maskId(d.externalId),
        petId: d.petId,
        // Whoever may see the device may see which pet it is on (set by DevicesService.withPets).
        petSummary: d.petSummary ?? null,
        isActive: d.isActive,
        relation: access.relation,
        bookingId: access.bookingId,
        canSeePositions: access.actions.has(DeviceAction.VIEW_POSITIONS),
        canSendCommands: access.actions.has(DeviceAction.SEND_COMMAND),
        caretakerFirstName: access.caretakerFirstName ?? null,
    };
}
