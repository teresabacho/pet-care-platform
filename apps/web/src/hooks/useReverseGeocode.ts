import { useEffect, useState } from 'react'
import { geocodingService } from '@/services/geocoding.service'

const memCache = new Map<string, string>()
const inflight = new Map<string, Promise<string | null>>()

function coordKey(lat: number, lng: number): string {
  return `${lat.toFixed(4)},${lng.toFixed(4)}`
}

function readPersistent(key: string): string | null {
  try {
    return localStorage.getItem(`geo:${key}`)
  } catch {
    return null
  }
}

function writePersistent(key: string, value: string): void {
  try {
    localStorage.setItem(`geo:${key}`, value)
  } catch {
    /* quota or disabled — ignore */
  }
}

/** "Львів, Сихів" — city and district, via our geocoding proxy (it rate-limits Nominatim). */
async function fetchLabel(lat: number, lng: number): Promise<string | null> {
  try {
    const place = await geocodingService.reverse(lat, lng)
    const city = place.city ?? place.state
    const district = place.district
    if (city && district) return `${city}, ${district}`
    return city ?? district ?? null
  } catch {
    // 404 (nothing there) or geocoder down — the card simply shows no label.
    return null
  }
}

async function geocode(lat: number, lng: number): Promise<string | null> {
  const key = coordKey(lat, lng)

  if (memCache.has(key)) return memCache.get(key)!

  const persisted = readPersistent(key)
  if (persisted) {
    memCache.set(key, persisted)
    return persisted
  }

  const existing = inflight.get(key)
  if (existing) return existing

  const promise = fetchLabel(lat, lng)
    .then((label) => {
      if (label) {
        memCache.set(key, label)
        writePersistent(key, label)
      }
      return label
    })
    .catch(() => null)
    .finally(() => {
      inflight.delete(key)
    })

  inflight.set(key, promise)
  return promise
}

export function useReverseGeocode(lat: number | null | undefined, lng: number | null | undefined): string | null {
  const [label, setLabel] = useState<string | null>(() => {
    if (lat == null || lng == null) return null
    const key = coordKey(lat, lng)
    return memCache.get(key) ?? readPersistent(key)
  })

  useEffect(() => {
    if (lat == null || lng == null) {
      setLabel(null)
      return
    }
    const key = coordKey(lat, lng)
    const cached = memCache.get(key) ?? readPersistent(key)
    if (cached) {
      setLabel(cached)
      return
    }
    let cancelled = false
    geocode(lat, lng).then((res) => {
      if (!cancelled) setLabel(res)
    })
    return () => {
      cancelled = true
    }
  }, [lat, lng])

  return label
}
