import { COUNTRY_NOMINATIM_CODES, SUPPORTED_COUNTRIES, type Country } from '@pet-care/shared'
import { apiClient } from './api'

/**
 * Address ↔ point through our API (proxy to OpenStreetMap Nominatim, rate-limited and cached).
 * The browser never calls Nominatim directly: the public instance allows 1 request/s per
 * application, which only the backend can guarantee.
 */
export interface GeocodeResult {
  /** Short address: "вулиця Городоцька, 15, Львів". */
  address: string
  latitude: number
  longitude: number
  /** Nominatim's full place name. */
  displayName: string
  /** "вулиця Городоцька, 15" or null. */
  street: string | null
  city: string | null
  /** Suburb / neighbourhood / city district. */
  district: string | null
  state: string | null
  /** ISO code, upper case ("UA"). */
  countryCode: string | null
}

export interface GeocodeSearchOptions {
  /** 'city' → settlements only. Default 'address'. */
  type?: 'address' | 'city'
  /** Countries to search in; omitted → the backend default (Ukraine). */
  countries?: readonly Country[]
}

/** All countries the platform works in. */
export const ALL_COUNTRIES: readonly Country[] = SUPPORTED_COUNTRIES

/** `countryCode` from a result → one of the platform's countries, or null. */
export function supportedCountry(code: string | null | undefined): Country | null {
  if (!code) return null
  const upper = code.toUpperCase()
  return (SUPPORTED_COUNTRIES as string[]).includes(upper) ? (upper as Country) : null
}

export const geocodingService = {
  async search(q: string, options: GeocodeSearchOptions = {}): Promise<GeocodeResult[]> {
    const params: Record<string, string> = { q }
    if (options.type) params.type = options.type
    if (options.countries?.length) {
      params.countries = options.countries.map((c) => COUNTRY_NOMINATIM_CODES[c]).join(',')
    }
    const { data } = await apiClient.get<GeocodeResult[]>('/geocoding/search', { params })
    return data
  },

  async reverse(lat: number, lng: number): Promise<GeocodeResult> {
    const { data } = await apiClient.get<GeocodeResult>('/geocoding/reverse', { params: { lat, lng } })
    return data
  },
}
