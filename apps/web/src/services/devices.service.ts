import { apiClient } from './api'
import {
  DeviceAccessRelation,
  DeviceProtocol,
  DeviceType,
  type ClaimDeviceRequest,
  type CreateDeviceModelRequest,
  type CreateFreeDeviceRequest,
  type DeviceAccessLogEntryDto,
  type DeviceClaimCodeDto,
  type DeviceCommandDto,
  type DeviceCommandType,
  type DeviceDto,
  type DeviceLastPositionDto,
  type DeviceModelDto,
  type DeviceStatusDto,
  type DeviceSupportGrantDto,
  type DeviceTrackDto,
  type SharedDeviceDto,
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
  isActive: boolean
  relation: DeviceAccessRelation
  bookingId: string | null
  canSeePositions: boolean
  canSendCommands: boolean
  /** Status panel (online, battery…): owner, caretaker during a booking, staff. */
  canSeeStatus: boolean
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
    isActive: d.isActive,
    relation: DeviceAccessRelation.OWNER,
    bookingId: null,
    canSeePositions: true,
    canSendCommands: true,
    canSeeStatus: true,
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
    isActive: d.isActive,
    relation: d.relation,
    bookingId: d.bookingId,
    canSeePositions: d.canSeePositions,
    canSendCommands: d.canSendCommands,
    // Matches the API policy: BOOKING_OWNER sees only positions during a walk.
    canSeeStatus: d.relation !== DeviceAccessRelation.BOOKING_OWNER,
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

/** Admin list returns raw device rows (full number, userId). */
export type AdminDeviceRow = DeviceDto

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

  async remove(id: string): Promise<void> {
    await apiClient.delete(`/devices/${id}`)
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

  // ── Platform staff ─────────────────────────────────────────────────────

  async adminListDevices(): Promise<AdminDeviceRow[]> {
    const { data } = await apiClient.get<AdminDeviceRow[]>('/admin/devices')
    return data
  },

  async adminListModels(): Promise<DeviceModelDto[]> {
    const { data } = await apiClient.get<DeviceModelDto[]>('/admin/device-models')
    return data
  },

  async adminCreateModel(body: CreateDeviceModelRequest): Promise<DeviceModelDto> {
    const { data } = await apiClient.post<DeviceModelDto>('/admin/device-models', body)
    return data
  },

  async adminCreateFreeDevice(body: CreateFreeDeviceRequest): Promise<DeviceClaimCodeDto> {
    const { data } = await apiClient.post<DeviceClaimCodeDto>('/admin/devices', body)
    return { deviceId: data.deviceId, claimCode: data.claimCode }
  },

  async adminNewClaimCode(id: string): Promise<DeviceClaimCodeDto> {
    const { data } = await apiClient.post<DeviceClaimCodeDto>(`/admin/devices/${id}/claim-code`)
    return data
  },
}
