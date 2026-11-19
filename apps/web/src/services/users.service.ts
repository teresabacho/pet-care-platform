import { apiClient } from './api'
import type { ServiceType } from '@pet-care/shared'
import type { UserPublic, UserSelf, CaretakerProfile } from '../types'

interface AddressFieldsDto {
  country?: string
  city?: string
  street?: string
  apartment?: string
  floor?: string
  entrance?: string
}

interface UpdateUserDto extends AddressFieldsDto {
  firstName?: string
  lastName?: string
  phone?: string
  avatarUrl?: string
}

interface CaretakerProfileDto extends AddressFieldsDto {
  bio?: string
  experienceYears?: number
  hourlyRate?: number
  serviceTypes?: ServiceType[]
  serviceLatitude?: number
  serviceLongitude?: number
  radiusKm?: number
}

export const usersService = {
  async getById(id: string): Promise<UserPublic> {
    const { data } = await apiClient.get<UserPublic>(`/users/${id}`)
    return data
  },

  // Your own profile: the same endpoint returns the full account to its owner.
  async getOwnProfile(id: string): Promise<UserSelf> {
    const { data } = await apiClient.get<UserSelf>(`/users/${id}`)
    return data
  },

  async updateMe(dto: UpdateUserDto): Promise<UserSelf> {
    const { data } = await apiClient.patch<UserSelf>('/users/me', dto)
    return data
  },

  async createCaretakerProfile(dto: CaretakerProfileDto): Promise<CaretakerProfile> {
    const { data } = await apiClient.post<CaretakerProfile>('/users/me/caretaker-profile', dto)
    return data
  },

  async updateCaretakerProfile(dto: CaretakerProfileDto): Promise<CaretakerProfile> {
    const { data } = await apiClient.patch<CaretakerProfile>('/users/me/caretaker-profile', dto)
    return data
  },
}