import { GeoPoint } from './routing.types';

export interface ResidentialArea {
  /** Neighbourhood name (transliterated). */
  name: string;
  /** Administrative district of Lviv. */
  district: string;
  center: GeoPoint;
  /** Sampling radius around the center, metres. */
  radius: number;
}

/**
 * Residential neighbourhoods of Lviv used to sample synthetic clients (approximate centers,
 * all six city districts covered). Sampled points are snapped to the road graph via OSRM `/nearest`.
 */
export const LVIV_RESIDENTIAL_AREAS: ResidentialArea[] = [
  {
    name: 'Tsentr',
    district: 'Halytskyi',
    center: { lat: 49.8419, lng: 24.0315 },
    radius: 600,
  },
  {
    name: 'Sykhiv',
    district: 'Sykhivskyi',
    center: { lat: 49.7955, lng: 24.0555 },
    radius: 900,
  },
  {
    name: 'Riasne',
    district: 'Shevchenkivskyi',
    center: { lat: 49.8665, lng: 23.9555 },
    radius: 700,
  },
  {
    name: 'Zamarstyniv',
    district: 'Shevchenkivskyi',
    center: { lat: 49.864, lng: 24.029 },
    radius: 700,
  },
  {
    name: 'Levandivka',
    district: 'Zaliznychnyi',
    center: { lat: 49.842, lng: 23.962 },
    radius: 700,
  },
  {
    name: 'Bohdanivka',
    district: 'Zaliznychnyi',
    center: { lat: 49.833, lng: 23.99 },
    radius: 600,
  },
  {
    name: 'Novyi Lviv',
    district: 'Frankivskyi',
    center: { lat: 49.82, lng: 23.986 },
    radius: 700,
  },
  {
    name: 'Kulparkiv',
    district: 'Frankivskyi',
    center: { lat: 49.811, lng: 24.001 },
    radius: 700,
  },
  {
    name: 'Lychakiv',
    district: 'Lychakivskyi',
    center: { lat: 49.837, lng: 24.06 },
    radius: 700,
  },
  {
    name: 'Pasichna',
    district: 'Lychakivskyi',
    center: { lat: 49.826, lng: 24.078 },
    radius: 600,
  },
];
