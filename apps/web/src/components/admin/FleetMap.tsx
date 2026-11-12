import { useEffect, useRef } from 'react'
import L from 'leaflet'
import 'leaflet/dist/leaflet.css'
import type { AdminDeviceDto } from '@pet-care/shared'
import { addBaseTileLayer } from '@/lib/map-tiles'
import { formatAgo } from '@/lib/device-labels'

const LVIV: L.LatLngTuple = [49.8397, 24.0297]

/** Marker colour = status, like Traccar: green online, yellow online without GPS, grey offline. */
function statusColor(d: AdminDeviceDto): string {
  if (!d.status.online) return '#71717a'
  if (d.status.waitingForGps) return '#ca8a04'
  return '#16a34a'
}

function marker(d: AdminDeviceDto): L.DivIcon {
  const color = statusColor(d)
  const label = d.name.replace(/[<>&"]/g, '')
  return L.divIcon({
    className: '',
    html: `<div style="display:flex;align-items:center;gap:4px;width:max-content;transform:translate(-9px,-9px)">
      <span style="display:block;flex:none;width:18px;height:18px;border-radius:9999px;background:${color};border:3px solid white;box-shadow:0 0 0 1px rgba(0,0,0,.3)"></span>
      <span style="background:white;border-radius:4px;padding:0 4px;font-size:11px;white-space:nowrap;box-shadow:0 0 0 1px rgba(0,0,0,.15)">${label}</span>
    </div>`,
    iconSize: [0, 0],
  })
}

interface FleetMapProps {
  devices: AdminDeviceDto[]
  onSelect: (id: string) => void
  className?: string
}

/** Overview map of the staff account's own devices at their last points. */
export default function FleetMap({ devices, onSelect, className }: FleetMapProps) {
  const containerRef = useRef<HTMLDivElement | null>(null)
  const mapRef = useRef<L.Map | null>(null)
  const layerRef = useRef<L.LayerGroup | null>(null)
  const fitted = useRef(false)
  const selectRef = useRef(onSelect)
  useEffect(() => {
    selectRef.current = onSelect
  }, [onSelect])

  useEffect(() => {
    if (!containerRef.current || mapRef.current) return
    const map = L.map(containerRef.current).setView(LVIV, 12)
    addBaseTileLayer(map)
    layerRef.current = L.layerGroup().addTo(map)
    mapRef.current = map
    const t = setTimeout(() => map.invalidateSize(), 100)
    // The panel layout can change the map's width after it was created (menu, window size).
    const ro = new ResizeObserver(() => map.invalidateSize())
    ro.observe(containerRef.current)
    return () => {
      clearTimeout(t)
      ro.disconnect()
      map.remove()
      mapRef.current = null
      layerRef.current = null
    }
  }, [])

  useEffect(() => {
    const map = mapRef.current
    const layer = layerRef.current
    if (!map || !layer) return
    layer.clearLayers()
    const pts: L.LatLng[] = []
    for (const d of devices) {
      if (!d.lastPoint) continue
      const ll = L.latLng(d.lastPoint.latitude, d.lastPoint.longitude)
      pts.push(ll)
      L.marker(ll, { icon: marker(d), title: `${d.name} — ${formatAgo(d.lastPoint.fixTime)}` })
        .on('click', () => selectRef.current(d.id))
        .addTo(layer)
    }
    if (!fitted.current && pts.length) {
      fitted.current = true
      if (pts.length === 1) map.setView(pts[0], 15)
      else map.fitBounds(L.latLngBounds(pts), { padding: [40, 40], maxZoom: 16 })
    }
  }, [devices])

  return <div ref={containerRef} className={className ?? 'h-[420px] w-full rounded-lg border'} />
}
