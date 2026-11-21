import { apiClient } from './api'
import {
  DeviceAccessRelation,
  DeviceProtocol,
  DeviceType,
  type ClaimDeviceRequest,
  type DeviceAccessLogEntryDto,
  type DeviceCommandDto,
  type DeviceCommandType,
  type DeviceDto,
  type WalkTrackerCommandDto,
  type DeviceLastPositionDto,
  type DevicePetDto,
  type DeviceStatusDto,
  type DeviceSupportGrantDto,
  type DeviceTrackDto,
  type PetTrackerDto,
  type PetTrackerResponse,
  type PhoneWalkStatusDto,
  type SharedDeviceDto,
  type WalkAnalysisDto,
} from '@pet-care/shared'

/**
 * One shape for the cabinet: the owner gets the full device from the API, everyone else a
 * SharedDeviceDto with a masked number and the list of what they may do.
 */
export interface DeviceView {
  id: string
  type: DeviceType
  protocol: DeviceProtocol
  model: string | null
  name: string
  /** Full number for the owner, masked (…1234) for others. */
  number: string
  petId: string | null
  /** The pet the tracker is on: name, breed, photo. */
  pet: DevicePetDto | null
  isActive: boolean
  relation: DeviceAccessRelation
  bookingId: string | null
  canSeePositions: boolean
  canSendCommands: boolean
  /** Status panel (online, battery…): owner, caretaker during a booking, staff. */
  canSeeStatus: boolean
  /** For the pet owner viewing a caretaker's phone: the caretaker's first name. */
  caretakerFirstName: string | null
  isOwner: boolean
}

export function fromOwned(d: DeviceDto): DeviceView {
  return {
    id: d.id,
    type: d.type,
    protocol: d.protocol,
    model: d.model,
    name: d.name,
    number: d.externalId,
    petId: d.petId,
    pet: d.petSummary ?? null,
    isActive: d.isActive,
    relation: DeviceAccessRelation.OWNER,
    bookingId: null,
    canSeePositions: true,
    canSendCommands: true,
    canSeeStatus: true,
    caretakerFirstName: null,
    isOwner: true,
  }
}

export function fromShared(d: SharedDeviceDto): DeviceView {
  return {
    id: d.id,
    type: d.type,
    protocol: d.protocol,
    model: d.model,
    name: d.name,
    number: d.externalIdMasked,
    petId: d.petId,
    pet: d.petSummary ?? null,
    isActive: d.isActive,
    relation: d.relation,
    bookingId: d.bookingId,
    canSeePositions: d.canSeePositions,
    canSendCommands: d.canSendCommands,
    // Matches the API policy: BOOKING_OWNER sees only positions during a walk.
    canSeeStatus: d.relation !== DeviceAccessRelation.BOOKING_OWNER,
    caretakerFirstName: d.caretakerFirstName,
    isOwner: false,
  }
}

function isShared(d: DeviceDto | SharedDeviceDto): d is SharedDeviceDto {
  return 'relation' in d
}

/** Protocols whose adapter has preset commands on the server (tlt2h = MT710). */
export function acceptsCommands(protocol: DeviceProtocol): boolean {
  return protocol === DeviceProtocol.TLT2H
}


export const devicesService = {
  async listMine(): Promise<DeviceView[]> {
    const { data } = await apiClient.get<DeviceDto[]>('/devices')
    return data.map(fromOwned)
  },

  async listShared(): Promise<DeviceView[]> {
    const { data } = await apiClient.get<SharedDeviceDto[]>('/devices/shared')
    return data.map(fromShared)
  },

  async get(id: string): Promise<DeviceView> {
    const { data } = await apiClient.get<DeviceDto | SharedDeviceDto>(`/devices/${id}`)
    return isShared(data) ? fromShared(data) : fromOwned(data)
  },

  async claim(body: ClaimDeviceRequest): Promise<DeviceView> {
    const { data } = await apiClient.post<DeviceDto>('/devices/claim', body)
    return fromOwned(data)
  },

  async addPhone(name: string, externalId: string): Promise<DeviceView> {
    const { data } = await apiClient.post<DeviceDto>('/devices', {
      type: DeviceType.PHONE,
      protocol: DeviceProtocol.OSMAND,
      name,
      externalId,
    })
    return fromOwned(data)
  },

  /** Move the tracker to another of the owner's pets (409 while a walk with either pet runs). */
  async changePet(id: string, petId: string): Promise<DeviceView> {
    const { data } = await apiClient.patch<DeviceDto>(`/devices/${id}`, { petId })
    return fromOwned(data)
  },

  /** The tracker on a pet: only for its owner and the caretaker of an active booking; else null. */
  async getPetTracker(petId: string): Promise<PetTrackerDto | null> {
    const { data } = await apiClient.get<PetTrackerResponse>(`/devices/by-pet/${petId}`)
    return data.tracker
  },

  async remove(id: string): Promise<void> {
    await apiClient.delete(`/devices/${id}`)
  },

  /** Own phone: does it send points, and is it silent during the caretaker's running walk ([M]). */
  async getPhoneWalkStatus(id: string): Promise<PhoneWalkStatusDto> {
    const { data } = await apiClient.get<PhoneWalkStatusDto>(`/devices/${id}/walk-status`)
    return data
  },

  /** Caretaker's phone for a booking (owner: only while a walk runs). Times only. */
  async getBookingPhoneStatus(bookingId: string): Promise<PhoneWalkStatusDto> {
    const { data } = await apiClient.get<PhoneWalkStatusDto>(`/bookings/${bookingId}/phone-status`)
    return data
  },

  /** OI-192: commands «Почати / Завершити прогулянку» sent to the pet's tracker for this walk. */
  async getWalkTrackerCommands(segmentId: string): Promise<WalkTrackerCommandDto[]> {
    const { data } = await apiClient.get<WalkTrackerCommandDto[]>(
      `/tracking/walk-segments/${segmentId}/tracker-commands`,
    )
    return data
  },

  async getStatus(id: string): Promise<DeviceStatusDto> {
    const { data } = await apiClient.get<DeviceStatusDto>(`/devices/${id}/status`)
    return data
  },

  async getCommands(id: string): Promise<DeviceCommandDto[]> {
    const { data } = await apiClient.get<DeviceCommandDto[]>(`/devices/${id}/commands`)
    return data
  },

  async sendCommand(id: string, type: DeviceCommandType): Promise<DeviceCommandDto> {
    const { data } = await apiClient.post<DeviceCommandDto>(`/devices/${id}/commands`, { type })
    return data
  },

  async getLastPosition(id: string): Promise<DeviceLastPositionDto> {
    const { data } = await apiClient.get<DeviceLastPositionDto>(`/devices/${id}/position`)
    return data
  },

  async getTrack(id: string, from: Date, to: Date): Promise<DeviceTrackDto> {
    const { data } = await apiClient.get<DeviceTrackDto>(`/devices/${id}/track`, {
      params: { from: from.toISOString(), to: to.toISOString(), maxPoints: 3000 },
    })
    return data
  },

  /** [I] Cleaned track + stops + «туалет»; private zones are already cut out by the server. */
  async getWalkAnalysis(id: string, from: Date, to: Date): Promise<WalkAnalysisDto> {
    const { data } = await apiClient.get<WalkAnalysisDto>(`/devices/${id}/walk-analysis`, {
      params: { from: from.toISOString(), to: to.toISOString() },
    })
    return data
  },

  async listSupportGrants(id: string): Promise<DeviceSupportGrantDto[]> {
    const { data } = await apiClient.get<DeviceSupportGrantDto[]>(`/devices/${id}/support-access`)
    return data
  },

  async grantSupport(id: string, hours = 24): Promise<DeviceSupportGrantDto> {
    const { data } = await apiClient.post<DeviceSupportGrantDto>(`/devices/${id}/support-access`, { hours })
    return data
  },

  async revokeSupport(id: string): Promise<void> {
    await apiClient.delete(`/devices/${id}/support-access`)
  },

  async getAccessLog(id: string): Promise<DeviceAccessLogEntryDto[]> {
    const { data } = await apiClient.get<DeviceAccessLogEntryDto[]>(`/devices/${id}/access-log`)
    return data
  },
}
