import { useEffect, useRef, useState } from 'react'
import L from 'leaflet'
import 'leaflet/dist/leaflet.css'
import { Loader2, MapPin } from 'lucide-react'
import { Input } from '@/components/ui/input'
import { geocodingService, type GeocodeResult } from '@/services/geocoding.service'

// Fix Leaflet default marker icon (Vite asset bundling).
delete (L.Icon.Default.prototype as unknown as Record<string, unknown>)._getIconUrl
L.Icon.Default.mergeOptions({
  iconRetinaUrl: 'https://unpkg.com/leaflet@1.9.4/dist/images/marker-icon-2x.png',
  iconUrl: 'https://unpkg.com/leaflet@1.9.4/dist/images/marker-icon.png',
  shadowUrl: 'https://unpkg.com/leaflet@1.9.4/dist/images/marker-shadow.png',
})

// Lviv centre — the platform's pilot city.
const DEFAULT_CENTER: [number, number] = [49.8419, 24.0315]
const DEFAULT_ZOOM = 13
const SEARCH_DEBOUNCE_MS = 600

export type BookingLocation = GeocodeResult

interface BookingLocationPickerProps {
  value: BookingLocation | null
  onChange: (next: BookingLocation | null) => void
}

function apiErrorMessage(err: unknown, fallback: string): string {
  const msg = (err as { response?: { data?: { message?: unknown } } })?.response?.data?.message
  return typeof msg === 'string' ? msg : fallback
}

/**
 * Where the service happens. The owner never types coordinates: either types an address
 * (→ suggestions from the geocoder → point on the map) or clicks the map (→ address by
 * reverse geocoding). Both the address text and the point go to the booking.
 */
export function BookingLocationPicker({ value, onChange }: BookingLocationPickerProps) {
  const [query, setQuery] = useState(value?.address ?? '')
  const [suggestions, setSuggestions] = useState<GeocodeResult[]>([])
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState<string | null>(null)

  const mapRef = useRef<HTMLDivElement>(null)
  const mapInstance = useRef<L.Map | null>(null)
  const markerRef = useRef<L.Marker | null>(null)
  // Skip the search effect when the query text was set by picking, not by typing.
  const skipNextSearch = useRef(false)
  const onChangeRef = useRef(onChange)
  onChangeRef.current = onChange

  function select(result: GeocodeResult) {
    skipNextSearch.current = true
    setQuery(result.address)
    setSuggestions([])
    setMessage(null)
    onChangeRef.current(result)
  }

  // Init map once.
  useEffect(() => {
    if (!mapRef.current || mapInstance.current) return
    const map = L.map(mapRef.current).setView(
      value ? [value.latitude, value.longitude] : DEFAULT_CENTER,
      DEFAULT_ZOOM,
    )
    L.tileLayer(
      'https://{s}.basemaps.cartocdn.com/rastertiles/voyager_labels_under/{z}/{x}/{y}{r}.png',
      {
        attribution:
          '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> &copy; <a href="https://carto.com/attributions">CARTO</a>',
        subdomains: 'abcd',
        maxZoom: 20,
      },
    ).addTo(map)

    map.on('click', async (e: L.LeafletMouseEvent) => {
      const { lat, lng } = e.latlng
      setBusy(true)
      setMessage(null)
      try {
        select(await geocodingService.reverse(lat, lng))
      } catch (err) {
        // The booking stores address + point together, so without an address nothing is selected.
        setMessage(apiErrorMessage(err, 'Не вдалося визначити адресу цієї точки'))
      } finally {
        setBusy(false)
      }
    })

    mapInstance.current = map
    const t = setTimeout(() => map.invalidateSize(), 150)
    return () => {
      clearTimeout(t)
      map.remove()
      mapInstance.current = null
      markerRef.current = null
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // Marker follows the value.
  useEffect(() => {
    const map = mapInstance.current
    if (!map || !value) return
    const pos = L.latLng(value.latitude, value.longitude)
    if (!markerRef.current) markerRef.current = L.marker(pos).addTo(map)
    else markerRef.current.setLatLng(pos)
    map.panTo(pos)
  }, [value])

  // Debounced address search while typing.
  useEffect(() => {
    if (skipNextSearch.current) {
      skipNextSearch.current = false
      return
    }
    const q = query.trim()
    if (q.length < 3) {
      setSuggestions([])
      return
    }
    let cancelled = false
    const timer = setTimeout(async () => {
      setBusy(true)
      setMessage(null)
      try {
        const results = await geocodingService.search(q)
        if (cancelled) return
        setSuggestions(results)
        if (results.length === 0) {
          setMessage('Адресу не знайдено — уточніть її або клацніть на карті')
        }
      } catch (err) {
        if (!cancelled) setMessage(apiErrorMessage(err, 'Не вдалося знайти адресу'))
      } finally {
        if (!cancelled) setBusy(false)
      }
    }, SEARCH_DEBOUNCE_MS)
    return () => {
      cancelled = true
      clearTimeout(timer)
    }
  }, [query])

  return (
    <div className="flex flex-col gap-2">
      <div className="relative">
        <Input
          id="bk-address"
          value={query}
          onChange={(e) => {
            setQuery(e.target.value)
            // Typed text no longer matches the chosen point.
            if (value) onChangeRef.current(null)
          }}
          placeholder="Вулиця, будинок, місто — або клацніть на карті"
          autoComplete="off"
        />
        {busy && (
          <Loader2 className="absolute right-3 top-1/2 -translate-y-1/2 w-4 h-4 animate-spin text-zinc-400" />
        )}
        {suggestions.length > 0 && (
          <ul className="absolute z-[1100] mt-1 w-full rounded-md border border-zinc-200 bg-white shadow-md">
            {suggestions.map((s) => (
              <li key={`${s.latitude},${s.longitude}`}>
                <button
                  type="button"
                  className="w-full text-left px-3 py-2 text-sm hover:bg-zinc-50"
                  onClick={() => select(s)}
                >
                  {s.address}
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>
      <div ref={mapRef} className="h-56 w-full rounded-lg border border-zinc-200" />
      {value ? (
        <p className="flex items-center gap-1.5 text-xs text-zinc-600">
          <MapPin className="w-3.5 h-3.5" />
          {value.address}
        </p>
      ) : (
        <p className="text-xs text-zinc-500">
          Потрібно, щоб перевірити, чи встигне ситер доїхати з попереднього замовлення.
        </p>
      )}
      {message && <p className="text-xs text-rose-600">{message}</p>}
    </div>
  )
}
