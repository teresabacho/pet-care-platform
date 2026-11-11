import { apiClient } from './api'

/** Address ↔ point through our API (proxy to OpenStreetMap Nominatim, rate-limited and cached). */
export interface GeocodeResult {
  address: string
  latitude: number
  longitude: number
}

export const geocodingService = {
  async search(q: string): Promise<GeocodeResult[]> {
    const { data } = await apiClient.get<GeocodeResult[]>('/geocoding/search', { params: { q } })
    return data
  },

  async reverse(lat: number, lng: number): Promise<GeocodeResult> {
    const { data } = await apiClient.get<GeocodeResult>('/geocoding/reverse', { params: { lat, lng } })
    return data
  },
}
