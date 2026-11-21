import {
  DEVICE_COMMAND_MAX_ATTEMPTS,
  DeviceAccessRelation,
  DeviceCommandStatus,
  DeviceCommandType,
  DeviceType,
  type DeviceCommandDto,
} from '@pet-care/shared'
import type { DeviceView } from '@/services/devices.service'

export const RELATION_LABELS: Record<DeviceAccessRelation, string> = {
  [DeviceAccessRelation.OWNER]: 'Мій пристрій',
  [DeviceAccessRelation.CARETAKER]: 'Трекер тварини під час замовлення',
  [DeviceAccessRelation.BOOKING_OWNER]: 'Телефон доглядальника під час прогулянки',
  [DeviceAccessRelation.STAFF]: 'Підтримка',
}

export const TYPE_LABELS: Record<DeviceType, string> = {
  [DeviceType.TRACKER]: 'Трекер',
  [DeviceType.PHONE]: 'Телефон',
}

export const COMMAND_LABELS: Record<DeviceCommandType, string> = {
  [DeviceCommandType.START_WALK]: 'Почати прогулянку',
  [DeviceCommandType.STOP_WALK]: 'Завершити прогулянку',
  [DeviceCommandType.WALK_60_MIN]: 'Прогулянка 60 хв',
  [DeviceCommandType.CUSTOM]: 'Довільна команда',
}

export interface CommandState {
  label: string
  tone: 'pending' | 'sent' | 'ok' | 'failed'
}

/** pending → sent → acknowledged, or failed. */
export function commandState(c: DeviceCommandDto): CommandState {
  if (c.status === DeviceCommandStatus.FAILED) return { label: 'не вдалося', tone: 'failed' }
  if (c.acknowledgedAt && c.error) return { label: 'трекер відповів помилкою', tone: 'failed' }
  if (c.acknowledgedAt) return { label: 'трекер підтвердив', tone: 'ok' }
  // OI-196: the tracker did not answer, so the command is being written again.
  if (c.status === DeviceCommandStatus.SENT && c.attempts > 1) {
    return {
      label: `повторюємо (спроба ${c.attempts} з ${DEVICE_COMMAND_MAX_ATTEMPTS}), чекаємо відповіді`,
      tone: 'sent',
    }
  }
  if (c.status === DeviceCommandStatus.SENT) return { label: 'надіслано, чекаємо відповіді', tone: 'sent' }
  return { label: 'у черзі — трекер отримає, коли вийде на зв’язок', tone: 'pending' }
}

export const TONE_CLASSES: Record<CommandState['tone'], string> = {
  pending: 'bg-yellow-100 text-yellow-800',
  sent: 'bg-blue-100 text-blue-800',
  ok: 'bg-green-100 text-green-800',
  failed: 'bg-red-100 text-red-800',
}

const KNOTS_TO_KMH = 1.852

export function knotsToKmh(knots: number | null): number | null {
  return knots == null ? null : knots * KNOTS_TO_KMH
}

export function formatSpeed(knots: number | null): string {
  const kmh = knotsToKmh(knots)
  return kmh == null ? '—' : `${kmh.toFixed(1)} км/год`
}

const dateTime = new Intl.DateTimeFormat('uk-UA', {
  day: '2-digit',
  month: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
})
const timeOnly = new Intl.DateTimeFormat('uk-UA', { hour: '2-digit', minute: '2-digit', second: '2-digit' })

export function formatDateTime(iso: string | null): string {
  return iso ? dateTime.format(new Date(iso)) : '—'
}

export function formatTime(iso: string): string {
  return timeOnly.format(new Date(iso))
}

/** "5 хв тому" style, for status rows. */
export function formatAgo(iso: string | null, now: number = Date.now()): string {
  if (!iso) return 'ще не було'
  const s = Math.max(0, Math.round((now - new Date(iso).getTime()) / 1000))
  if (s < 60) return 'щойно'
  // Whole minutes passed (like the silent-phone warning), so «8 хв тому» never shows as 9.
  const m = Math.floor(s / 60)
  if (m < 60) return `${m} хв тому`
  const h = Math.round(m / 60)
  if (h < 48) return `${h} год тому`
  return formatDateTime(iso)
}

/** yyyy-mm-dd of a local date (for <input type="date">). */
export function toDateInput(d: Date): string {
  const p = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`
}

/** Local midnight … next local midnight for a yyyy-mm-dd value. */
export function dayRange(value: string): { from: Date; to: Date } {
  const [y, m, d] = value.split('-').map(Number)
  const from = new Date(y, m - 1, d)
  const to = new Date(y, m - 1, d + 1)
  return { from, to }
}

interface ErrorLike {
  response?: { status?: number; data?: { message?: unknown } }
}

/**
 * Ukrainian message for a failed devices request. The API's own message (already Ukrainian for
 * devices) wins for 400/409; 403/404/429 get fixed texts so the user never sees English.
 */
export function deviceErrorMessage(err: unknown, fallback = 'Щось пішло не так. Спробуйте ще раз.'): string {
  const res = (err as ErrorLike)?.response
  if (!res) return 'Немає зв’язку із сервером. Перевірте інтернет.'
  const raw = res.data?.message
  const joined = Array.isArray(raw) ? raw.join('. ') : typeof raw === 'string' ? raw : null
  // Only Ukrainian API messages are shown as is (class-validator ones are English).
  const apiMessage = joined && /[а-яіїєґ]/i.test(joined) ? joined : null
  switch (res.status) {
    case 403:
      return apiMessage ?? 'Немає доступу до цього пристрою.'
    case 404:
      return apiMessage ?? 'Не знайдено.'
    case 429:
      return 'Забагато спроб. Зачекайте 15 хвилин і спробуйте ще раз.'
    case 400:
    case 409:
      return apiMessage ?? fallback
    default:
      return fallback
  }
}

export function errorStatus(err: unknown): number | undefined {
  return (err as ErrorLike)?.response?.status
}

/**
 * Name shown in lists. The pet owner sees a caretaker's phone as «Телефон доглядальника · Ім'я»,
 * not under the name the caretaker gave it (e.g. «Мій телефон»).
 */
export function deviceDisplayName(d: Pick<DeviceView, 'name' | 'relation' | 'caretakerFirstName'>): string {
  if (d.relation !== DeviceAccessRelation.BOOKING_OWNER) return d.name
  return d.caretakerFirstName ? `Телефон доглядальника · ${d.caretakerFirstName}` : 'Телефон доглядальника'
}
