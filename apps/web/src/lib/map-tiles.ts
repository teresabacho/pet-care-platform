import L from 'leaflet'

/**
 * Base map for every Leaflet map in the app — change the tile source here only.
 * OpenStreetMap's standard tiles: no API key; their tile usage policy asks for the
 * attribution below and no bulk downloading (normal interactive use is fine).
 */
export const BASE_TILE_URL = 'https://tile.openstreetmap.org/{z}/{x}/{y}.png'

export const BASE_TILE_OPTIONS: L.TileLayerOptions = {
  attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors',
  maxZoom: 19,
}

/** Adds the app's base tile layer to `map` and returns it. */
export function addBaseTileLayer(map: L.Map): L.TileLayer {
  return L.tileLayer(BASE_TILE_URL, BASE_TILE_OPTIONS).addTo(map)
}
