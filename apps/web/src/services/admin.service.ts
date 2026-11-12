import { adminApi } from './admin-api'
import {
  AdminDeviceScope,
  type AdminCommandPresetDto,
  type AdminDeviceDto,
  type AdminPositionsPageDto,
  type AdminUserDetailDto,
  type AdminUserListItemDto,
  type CreateAdminDeviceRequest,
  type CreateDeviceModelRequest,
  type CreateFreeDeviceRequest,
  type DeviceClaimCodeDto,
  type DeviceCommandDto,
  type DeviceCommandType,
  type DeviceDto,
  type DeviceEventDto,
  type DeviceModelDto,
  type UpdateDeviceModelRequest,
  type DeviceTrackDto,
  type Paged,
  type StaffAccountDto,
  type StaffInviteInfoDto,
} from '@pet-care/shared'
import type { AuthTokens } from '../types'

export interface Period {
  from: Date
  to: Date
}

const range = (p: Period) => ({ from: p.from.toISOString(), to: p.to.toISOString() })

/** Every call of the admin panel ([L]). Uses the staff session only. */
export const adminService = {
  // ── auth / invite ──
  async login(email: string, password: string): Promise<AuthTokens> {
    const { data } = await adminApi.post<AuthTokens>('/admin/auth/login', { email, password })
    return data
  },
  async me(): Promise<StaffAccountDto> {
    const { data } = await adminApi.get<StaffAccountDto>('/admin/auth/me')
    return data
  },
  async inviteInfo(token: string): Promise<StaffInviteInfoDto> {
    const { data } = await adminApi.get<StaffInviteInfoDto>(`/admin/invites/${encodeURIComponent(token)}`)
    return data
  },
  async acceptInvite(token: string, password: string): Promise<AuthTokens> {
    const { data } = await adminApi.post<AuthTokens>(`/admin/invites/${encodeURIComponent(token)}/accept`, { password })
    return data
  },

  // ── fleet ──
  async listDevices(scope: AdminDeviceScope = AdminDeviceScope.OWN): Promise<AdminDeviceDto[]> {
    const { data } = await adminApi.get<AdminDeviceDto[]>('/admin/fleet', { params: { scope } })
    return data
  },
  async getDevice(id: string): Promise<AdminDeviceDto> {
    const { data } = await adminApi.get<AdminDeviceDto>(`/admin/fleet/${id}`)
    return data
  },
  async addDevice(body: CreateAdminDeviceRequest): Promise<AdminDeviceDto> {
    const { data } = await adminApi.post<AdminDeviceDto>('/admin/fleet', body)
    return data
  },
  async track(id: string, p: Period, maxPoints = 5000): Promise<DeviceTrackDto> {
    const { data } = await adminApi.get<DeviceTrackDto>(`/admin/fleet/${id}/track`, { params: { ...range(p), maxPoints } })
    return data
  },
  async positions(id: string, p: Period, page: number, pageSize: number): Promise<AdminPositionsPageDto> {
    const { data } = await adminApi.get<AdminPositionsPageDto>(`/admin/fleet/${id}/positions`, {
      params: { ...range(p), page, pageSize },
    })
    return data
  },
  /** CSV of the period as a file download (the API streams it; the browser saves it). */
  async downloadCsv(id: string, p: Period): Promise<void> {
    const res = await adminApi.get<Blob>(`/admin/fleet/${id}/positions.csv`, { params: range(p), responseType: 'blob' })
    const disposition = String(res.headers['content-disposition'] ?? '')
    const name = /filename="([^"]+)"/.exec(disposition)?.[1] ?? 'points.csv'
    const url = URL.createObjectURL(res.data)
    const a = document.createElement('a')
    a.href = url
    a.download = name
    document.body.appendChild(a)
    a.click()
    a.remove()
    setTimeout(() => URL.revokeObjectURL(url), 1000)
  },
  async presets(id: string): Promise<AdminCommandPresetDto[]> {
    const { data } = await adminApi.get<AdminCommandPresetDto[]>(`/admin/fleet/${id}/command-presets`)
    return data
  },
  async commands(id: string): Promise<DeviceCommandDto[]> {
    const { data } = await adminApi.get<DeviceCommandDto[]>(`/admin/fleet/${id}/commands`)
    return data
  },
  async sendCommand(id: string, type: DeviceCommandType, text?: string): Promise<DeviceCommandDto> {
    const { data } = await adminApi.post<DeviceCommandDto>(`/admin/fleet/${id}/commands`, { type, text })
    return data
  },

  // ── events ──
  async events(params: { scope?: 'own' | 'all'; unreadOnly?: boolean; deviceId?: string; limit?: number }): Promise<DeviceEventDto[]> {
    const { data } = await adminApi.get<DeviceEventDto[]>('/admin/events', { params })
    return data
  },
  async unreadCount(): Promise<number> {
    const { data } = await adminApi.get<{ count: number }>('/admin/events/unread-count')
    return data.count
  },
  async markRead(ids?: string[], scope?: 'own' | 'all'): Promise<number> {
    const { data } = await adminApi.post<{ marked: number }>('/admin/events/read', { ids, scope })
    return data.marked
  },

  // ── catalog (moved from the member cabinet) ──
  async catalogDevices(): Promise<DeviceDto[]> {
    const { data } = await adminApi.get<DeviceDto[]>('/admin/devices')
    return data
  },
  async models(): Promise<DeviceModelDto[]> {
    const { data } = await adminApi.get<DeviceModelDto[]>('/admin/device-models')
    return data
  },
  async createModel(body: CreateDeviceModelRequest): Promise<DeviceModelDto> {
    const { data } = await adminApi.post<DeviceModelDto>('/admin/device-models', body)
    return data
  },
  async updateModel(id: string, body: UpdateDeviceModelRequest): Promise<DeviceModelDto> {
    const { data } = await adminApi.patch<DeviceModelDto>(`/admin/device-models/${id}`, body)
    return data
  },
  async deleteModel(id: string): Promise<void> {
    await adminApi.delete(`/admin/device-models/${id}`)
  },
  async createFreeDevice(body: CreateFreeDeviceRequest): Promise<DeviceClaimCodeDto> {
    const { data } = await adminApi.post<DeviceClaimCodeDto>('/admin/devices', body)
    return data
  },
  async newClaimCode(id: string): Promise<DeviceClaimCodeDto> {
    const { data } = await adminApi.post<DeviceClaimCodeDto>(`/admin/devices/${id}/claim-code`)
    return data
  },

  // ── users ──
  async users(search: string, page: number, pageSize = 25): Promise<Paged<AdminUserListItemDto>> {
    const { data } = await adminApi.get<Paged<AdminUserListItemDto>>('/admin/users', {
      params: { search: search || undefined, page, pageSize },
    })
    return data
  },
  async user(id: string): Promise<AdminUserDetailDto> {
    const { data } = await adminApi.get<AdminUserDetailDto>(`/admin/users/${id}`)
    return data
  },
}
