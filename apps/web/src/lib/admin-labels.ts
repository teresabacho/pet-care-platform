import axios from 'axios'
import {
  DeviceEventType,
  DeviceProtocol,
  DeviceType,
  PlatformRole,
  UserRole,
  type AdminUserListItemDto,
  type DeviceEventDto,
} from '@pet-care/shared'

/** Protocol = the "language" a device speaks when it sends data to our server. */
export const PROTOCOL_LABELS: Record<DeviceProtocol, string> = {
  [DeviceProtocol.TLT2H]: 'tlt2h — трекер Mictrack MT710',
  [DeviceProtocol.OSMAND]: 'osmand — застосунок Traccar Client на телефоні',
}

export const TYPE_HINTS: Record<DeviceType, string> = {
  [DeviceType.TRACKER]: 'GPS-трекер на нашийнику тварини; власник додає його за номером і кодом з коробки.',
  [DeviceType.PHONE]: 'Телефон доглядальника із застосунком Traccar Client, який записує прогулянку.',
}

export const ROLE_LABELS: Record<PlatformRole, string> = {
  [PlatformRole.ADMIN]: 'Адміністратор',
  [PlatformRole.SUPPORT]: 'Підтримка',
}

export const USER_ROLE_LABELS: Record<UserRole, string> = {
  [UserRole.OWNER]: 'Власник',
  [UserRole.CARETAKER]: 'Доглядальник',
}

export const EVENT_LABELS: Record<DeviceEventType, string> = {
  [DeviceEventType.OFFLINE]: 'Не на зв’язку',
  [DeviceEventType.LOW_BATTERY]: 'Низький заряд батареї',
  [DeviceEventType.NO_GPS_FIX]: 'Довго без GPS',
  [DeviceEventType.PHONE_SILENT_DURING_WALK]: 'Телефон ситера мовчить під час прогулянки',
}

export const EVENT_TONES: Record<DeviceEventType, string> = {
  [DeviceEventType.OFFLINE]: 'bg-zinc-200 text-zinc-800',
  [DeviceEventType.LOW_BATTERY]: 'bg-red-100 text-red-800',
  [DeviceEventType.NO_GPS_FIX]: 'bg-yellow-100 text-yellow-800',
  [DeviceEventType.PHONE_SILENT_DURING_WALK]: 'bg-orange-100 text-orange-800',
}

/** One short line with the numbers of the event (no coordinates ever reach the panel here). */
export function eventDetails(e: DeviceEventDto): string {
  const d = e.details
  switch (e.type) {
    case DeviceEventType.OFFLINE:
      return d.minutesSilent != null ? `тиша ${d.minutesSilent} хв` : ''
    case DeviceEventType.LOW_BATTERY:
      return d.batteryLevel != null ? `${d.batteryLevel}% (поріг ${d.threshold}%)` : ''
    case DeviceEventType.NO_GPS_FIX:
      return d.minutesWithoutFix != null ? `без нової точки ${d.minutesWithoutFix} хв` : 'ще жодної точки з GPS'
    case DeviceEventType.PHONE_SILENT_DURING_WALK:
      return d.minutesSilent != null ? `тиша ${d.minutesSilent} хв (поріг ${d.threshold} хв)` : ''
  }
}

/** Ukrainian message for an API error of the admin panel. */
export function adminErrorMessage(err: unknown, fallback = 'Щось пішло не так. Спробуйте ще раз.'): string {
  if (axios.isAxiosError(err)) {
    const status = err.response?.status
    const msg = (err.response?.data as { message?: string | string[] } | undefined)?.message
    const text = Array.isArray(msg) ? msg[0] : msg
    if (status === 403) return text && /[а-яієї]/i.test(text) ? text : 'Немає доступу'
    if (status === 404) return text && /[а-яієї]/i.test(text) ? text : 'Не знайдено'
    if (status === 409) return 'Пристрій з таким номером уже є'
    if (status === 400 && text && /[а-яієї]/i.test(text)) return text
    if (!err.response) return 'Немає зв’язку з сервером'
  }
  return fallback
}

/** Local value for <input type="datetime-local">. */
export function toLocalInput(d: Date): string {
  const p = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`
}

export function fromLocalInput(v: string): Date | null {
  const d = new Date(v)
  return Number.isNaN(d.getTime()) ? null : d
}

export function userRoleText(u: AdminUserListItemDto): string {
  if (u.role === null) return u.platformRole ? ROLE_LABELS[u.platformRole] : 'Видалений акаунт адміністрації'
  // An owner may also have a caretaker profile.
  return u.role === UserRole.OWNER && u.isCaretaker ? 'Власник · доглядальник' : USER_ROLE_LABELS[u.role]
}
