import { ToiletEventSource } from '@pet-care/shared'

// [I] Colours shared by the stops map and its legend.
export const STOP_COLOR = '#f59e0b'
export const STOP_TOILET_COLOR = '#b45309'
export const TOILET_COLOR = '#7c2d12'
export const TRACK_COLOR = '#2563eb'

export const TOILET_SOURCE_LABELS: Record<ToiletEventSource, string> = {
  [ToiletEventSource.BUTTON]: 'кнопка ситера',
  [ToiletEventSource.IMPORT]: 'журнал',
  [ToiletEventSource.STOP]: 'позначено після прогулянки',
}

export function formatDuration(seconds: number): string {
  const s = Math.round(seconds)
  if (s < 60) return `${s} с`
  const m = Math.floor(s / 60)
  const r = s % 60
  return r ? `${m} хв ${r} с` : `${m} хв`
}
