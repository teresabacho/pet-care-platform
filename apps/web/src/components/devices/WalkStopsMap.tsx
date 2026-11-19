import { useEffect, useRef } from 'react'
import L from 'leaflet'
import 'leaflet/dist/leaflet.css'
import type { WalkAnalysisDto } from '@pet-care/shared'
import { addLabelFreeBaseLayer } from '@/lib/map-tiles'
import { formatTime } from '@/lib/device-labels'
import {
  STOP_COLOR,
  STOP_TOILET_COLOR,
  TOILET_COLOR,
  TOILET_SOURCE_LABELS,
  TRACK_COLOR,
  formatDuration,
} from '@/lib/walk-stops'

const LVIV: L.LatLngTuple = [49.8397, 24.0297]

function stopIcon(n: number, withToilet: boolean, active: boolean): L.DivIcon {
  const size = active ? 30 : 24
  const bg = withToilet ? STOP_TOILET_COLOR : STOP_COLOR
  return L.divIcon({
    className: '',
    html: `<span style="display:flex;align-items:center;justify-content:center;width:${size}px;height:${size}px;border-radius:9999px;background:${bg};color:white;font:600 12px/1 system-ui,sans-serif;border:2px solid white;box-shadow:0 0 0 ${active ? 3 : 1}px rgba(0,0,0,.35)">${n}</span>`,
    iconSize: [size, size],
    iconAnchor: [size / 2, size / 2],
  })
}

// A small brown "drop" (rotated square) — clearly not a stop circle.
const TOILET_ICON = L.divIcon({
  className: '',
  html: `<span style="display:block;width:14px;height:14px;background:${TOILET_COLOR};border:2px solid white;border-radius:50% 50% 50% 0;transform:rotate(-45deg);box-shadow:0 0 0 1px rgba(0,0,0,.35)"></span>`,
  iconSize: [14, 14],
  // Up and to the right of the place, so a stop number under it stays readable.
  iconAnchor: [-6, 22],
})

// What the map draws: the device page's analysis ([I]) or one walk's stops (OI-154).
export type WalkMapData = Pick<WalkAnalysisDto, 'from' | 'to' | 'segments' | 'stops' | 'toilets'>

interface WalkStopsMapProps {
  analysis: WalkMapData | null
  // Index of the stop picked in the list.
  activeStop: number | null
  onPickStop?: (index: number) => void
  className?: string
}

/**
 * Leaflet map of one walk: track pieces, numbered stops (circle = stop radius) and «туалет» drops.
 * The background never has street or place names: real walks are shown in public (the defense),
 * so the label-free base map is the only one here, not a toggle that could be forgotten.
 */
export default function WalkStopsMap({ analysis, activeStop, onPickStop, className }: WalkStopsMapProps) {
  const containerRef = useRef<HTMLDivElement | null>(null)
  const mapRef = useRef<L.Map | null>(null)
  const layerRef = useRef<L.LayerGroup | null>(null)
  const fittedKey = useRef('')
  const pickRef = useRef(onPickStop)
  useEffect(() => {
    pickRef.current = onPickStop
  }, [onPickStop])

  useEffect(() => {
    if (!containerRef.current || mapRef.current) return
    const map = L.map(containerRef.current, { zoomControl: true }).setView(LVIV, 12)
    let removeBase: (() => void) | null = null
    let disposed = false
    addLabelFreeBaseLayer(map).then((remove) => {
      if (disposed) remove()
      else removeBase = remove
    })
    layerRef.current = L.layerGroup().addTo(map)
    mapRef.current = map
    const t = setTimeout(() => map.invalidateSize(), 100)
    return () => {
      disposed = true
      removeBase?.()
      clearTimeout(t)
      // A new map instance (re-mount) must fit the walk again.
      fittedKey.current = ''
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
    if (!analysis) return
    const all: L.LatLng[] = []
    for (const seg of analysis.segments) {
      const ll = seg.map((p) => L.latLng(p.latitude, p.longitude))
      all.push(...ll)
      if (ll.length > 1) L.polyline(ll, { color: TRACK_COLOR, weight: 4, opacity: 0.75 }).addTo(layer)
    }
    analysis.stops.forEach((s, i) => {
      const withToilet = s.toiletIds.length > 0
      const at = L.latLng(s.latitude, s.longitude)
      all.push(at)
      L.circle(at, {
        radius: Math.max(s.radiusM, 5),
        color: withToilet ? STOP_TOILET_COLOR : STOP_COLOR,
        weight: 1,
        fillOpacity: 0.2,
        interactive: false,
      }).addTo(layer)
      L.marker(at, { icon: stopIcon(i + 1, withToilet, activeStop === i), zIndexOffset: activeStop === i ? 1500 : 500 })
        .bindTooltip(
          `Зупинка ${i + 1}: ${formatTime(s.startTime)}–${formatTime(s.endTime)}, ${formatDuration(s.durationS)}` +
            (withToilet ? ' · з туалетом' : ''),
        )
        .on('click', () => pickRef.current?.(i))
        .addTo(layer)
    })
    for (const t of analysis.toilets) {
      if (t.latitude === null || t.longitude === null) continue
      const at = L.latLng(t.latitude, t.longitude)
      all.push(at)
      // Below the stop numbers: the drop's tip marks the place, its body peeks out above the stop.
      L.marker(at, { icon: TOILET_ICON, zIndexOffset: 400 })
        .bindTooltip(`Туалет: ${formatTime(t.occurredAt)} · ${TOILET_SOURCE_LABELS[t.source]}`)
        .addTo(layer)
    }
    const key = `${analysis.from}|${analysis.to}|${all.length}`
    if (key === fittedKey.current) return
    fittedKey.current = key
    // The card may get its final size only after layout settles (narrow screens): measure first.
    const fit = () => {
      map.invalidateSize()
      // No animation: an interrupted zoom animation (re-fit, base layer loading) can leave the old view.
      if (all.length === 1) map.setView(all[0], 17, { animate: false })
      else if (all.length > 1) map.fitBounds(L.latLngBounds(all), { padding: [24, 24], maxZoom: 18, animate: false })
    }
    fit()
    const t = setTimeout(fit, 200)
    return () => clearTimeout(t)
  }, [analysis, activeStop])

  useEffect(() => {
    const s = activeStop !== null ? analysis?.stops[activeStop] : undefined
    if (s) mapRef.current?.panTo([s.latitude, s.longitude])
  }, [activeStop, analysis])

  return <div ref={containerRef} className={className ?? 'h-96 w-full rounded-xl border border-zinc-200 z-0'} />
}
