import { useEffect, useRef } from 'react'
import L from 'leaflet'
import 'leaflet/dist/leaflet.css'
import { addBaseTileLayer } from '@/lib/map-tiles'

export interface MapPoint {
  lat: number
  lng: number
}

interface DeviceMapProps {
  /** Route of the chosen day, in time order. */
  track: MapPoint[]
  /** "Де зараз": the newest point the caller may see. */
  current: MapPoint | null
  /** Point picked in the list below the map. */
  highlighted: MapPoint | null
  className?: string
}

const LVIV: L.LatLngTuple = [49.8397, 24.0297]

function dot(color: string, size: number): L.DivIcon {
  return L.divIcon({
    className: '',
    html: `<span style="display:block;width:${size}px;height:${size}px;border-radius:9999px;background:${color};border:3px solid white;box-shadow:0 0 0 1px rgba(0,0,0,.25)"></span>`,
    iconSize: [size, size],
    iconAnchor: [size / 2, size / 2],
  })
}

const CURRENT_ICON = dot('#16a34a', 20)
const START_ICON = dot('#71717a', 14)
const PICKED_ICON = dot('#2563eb', 16)

/**
 * Leaflet map of one device: the day's route as a line, the current position as a green dot.
 * Fits the view to the data whenever the route or the current point changes.
 */
export default function DeviceMap({ track, current, highlighted, className }: DeviceMapProps) {
  const containerRef = useRef<HTMLDivElement | null>(null)
  const mapRef = useRef<L.Map | null>(null)
  const dataLayer = useRef<L.LayerGroup | null>(null)
  const pickedLayer = useRef<L.LayerGroup | null>(null)
  const fittedKey = useRef('')

  useEffect(() => {
    if (!containerRef.current || mapRef.current) return
    const map = L.map(containerRef.current, { zoomControl: true }).setView(LVIV, 12)
    addBaseTileLayer(map)
    dataLayer.current = L.layerGroup().addTo(map)
    pickedLayer.current = L.layerGroup().addTo(map)
    mapRef.current = map
    const t = setTimeout(() => map.invalidateSize(), 100)
    return () => {
      clearTimeout(t)
      map.remove()
      mapRef.current = null
      dataLayer.current = null
      pickedLayer.current = null
    }
  }, [])

  useEffect(() => {
    const map = mapRef.current
    const layer = dataLayer.current
    if (!map || !layer) return
    layer.clearLayers()
    const latLngs = track.map((p) => L.latLng(p.lat, p.lng))
    if (latLngs.length > 1) {
      L.polyline(latLngs, { color: '#2563eb', weight: 4, opacity: 0.8 }).addTo(layer)
      L.marker(latLngs[0], { icon: START_ICON, title: 'Початок' }).addTo(layer)
    }
    if (current) {
      L.marker([current.lat, current.lng], { icon: CURRENT_ICON, title: 'Де зараз', zIndexOffset: 1000 }).addTo(layer)
    }
    // Fit once per route (a new day or the first data); live updates keep the user's zoom.
    const all = current ? [...latLngs, L.latLng(current.lat, current.lng)] : latLngs
    const key = all.length ? `${all[0].lat},${all[0].lng}` : ''
    if (key === fittedKey.current) return
    fittedKey.current = key
    if (all.length === 1) map.setView(all[0], 16)
    else if (all.length > 1) map.fitBounds(L.latLngBounds(all), { padding: [24, 24], maxZoom: 17 })
  }, [track, current])

  useEffect(() => {
    const layer = pickedLayer.current
    if (!layer) return
    layer.clearLayers()
    if (highlighted) {
      L.marker([highlighted.lat, highlighted.lng], { icon: PICKED_ICON, zIndexOffset: 2000 }).addTo(layer)
      mapRef.current?.panTo([highlighted.lat, highlighted.lng])
    }
  }, [highlighted])

  return <div ref={containerRef} className={className ?? 'h-72 w-full rounded-xl border border-zinc-200 z-0'} />
}
