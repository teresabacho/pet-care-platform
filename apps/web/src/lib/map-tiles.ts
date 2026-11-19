import L from 'leaflet'
import type { StyleSpecification } from 'maplibre-gl'

/**
 * Base map for every Leaflet map in the app. Every map calls `addBaseLayer(map)` and nothing else,
 * so the background is chosen in one place.
 *
 * Switch (build time): `VITE_MAP_HIDE_LABELS=1` → label-free base map on ALL maps (for showing real
 * walk tracks in public, e.g. the defense). Unset / anything else → normal OpenStreetMap tiles with
 * street and city names (the product default).
 */
export function isHideLabelsOn(value: string | undefined): boolean {
  return value === '1' || value?.toLowerCase() === 'true'
}

export const MAP_HIDE_LABELS: boolean = isHideLabelsOn(import.meta.env.VITE_MAP_HIDE_LABELS)

/**
 * Adds the app's base map to `map`: OpenStreetMap with labels by default, the label-free map when
 * the switch is on. The label-free map arrives asynchronously; `map.remove()` cleans up either one.
 */
export function addBaseLayer(map: L.Map): void {
  if (MAP_HIDE_LABELS) void addLabelFreeBaseLayer(map)
  else addBaseTileLayer(map)
}

/**
 * OpenStreetMap's standard tiles: no API key; their tile usage policy asks for the
 * attribution below and no bulk downloading (normal interactive use is fine).
 */
export const BASE_TILE_URL = 'https://tile.openstreetmap.org/{z}/{x}/{y}.png'

export const BASE_TILE_OPTIONS: L.TileLayerOptions = {
  attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors',
  maxZoom: 19,
}

/** Adds the labelled OpenStreetMap tile layer to `map` and returns it. Use `addBaseLayer` in maps. */
export function addBaseTileLayer(map: L.Map): L.TileLayer {
  return L.tileLayer(BASE_TILE_URL, BASE_TILE_OPTIONS).addTo(map)
}

/**
 * Label-free base map, used on every map when the switch is on (walk maps shown in public): no street, city or place names,
 * no icons. OpenFreeMap's Positron vector style with every `symbol` layer (all text and icons)
 * removed, drawn by MapLibre GL inside Leaflet. OpenFreeMap needs no key or account and has no
 * usage limits; the data is OpenStreetMap (ODbL) in the OpenMapTiles schema (CC-BY), so the
 * attribution below is required. CARTO's `light_nolabels` raster now needs an API key.
 * Coordinates are never shifted: only the background changes.
 */
export const LABEL_FREE_STYLE_URL = 'https://tiles.openfreemap.org/styles/positron'

export const LABEL_FREE_ATTRIBUTION =
  '<a href="https://openfreemap.org" target="_blank" rel="noreferrer">OpenFreeMap</a> ' +
  '<a href="https://www.openmaptiles.org/" target="_blank" rel="noreferrer">&copy; OpenMapTiles</a> ' +
  '&copy; <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noreferrer">OpenStreetMap</a> contributors'

let styleCache: Promise<StyleSpecification> | null = null

/** The Positron style without any label or icon layer. */
export function withoutLabels(style: StyleSpecification): StyleSpecification {
  return { ...style, layers: style.layers.filter((l) => l.type !== 'symbol') }
}

/**
 * Adds the label-free base map to `map`. MapLibre is loaded only here, on demand, so with the
 * switch off it is never downloaded. If WebGL or the
 * style is unavailable the map stays without a background — never falls back to labelled tiles.
 * Returns a function that removes the layer.
 */
export async function addLabelFreeBaseLayer(map: L.Map): Promise<() => void> {
  // The map may be removed while MapLibre and the style load (e.g. React re-mounts it).
  let removed = false
  map.once('unload', () => {
    removed = true
  })
  try {
    styleCache ??= fetch(LABEL_FREE_STYLE_URL).then((r) => {
      if (!r.ok) throw new Error(`style ${r.status}`)
      return r.json() as Promise<StyleSpecification>
    })
    const [style, { maplibreGL }] = await Promise.all([
      styleCache,
      import('@maplibre/maplibre-gl-leaflet'),
      import('maplibre-gl/dist/maplibre-gl.css'),
    ])
    if (removed) return () => undefined
    const layer = maplibreGL({
      style: withoutLabels(style),
      attributionControl: false,
    }).addTo(map)
    map.attributionControl?.addAttribution(LABEL_FREE_ATTRIBUTION)
    return () => {
      map.attributionControl?.removeAttribution(LABEL_FREE_ATTRIBUTION)
      layer.remove()
    }
  } catch (err) {
    console.warn('Label-free base map unavailable:', err)
    styleCache = null
    return () => undefined
  }
}
