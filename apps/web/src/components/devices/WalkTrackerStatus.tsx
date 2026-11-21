import { useEffect, useState } from 'react'
import { DeviceCommandType, type WalkTrackerCommandDto } from '@pet-care/shared'
import { commandState, TONE_CLASSES } from '@/lib/device-labels'
import { devicesService } from '@/services/devices.service'

const POLL_MS = 10_000

// [in progress, done once the tracker confirmed]
const ACTION: Partial<Record<DeviceCommandType, [string, string]>> = {
  [DeviceCommandType.START_WALK]: ['вмикаємо режим прогулянки', 'режим прогулянки увімкнено'],
  [DeviceCommandType.STOP_WALK]: ['повертаємо звичайний режим', 'звичайний режим повернено'],
}

interface Props {
  segmentId: string
  /** Keep polling (a running walk or one that has just ended). */
  live: boolean
}

/**
 * OI-192: one line per pet tracker — what «Почати / Завершити прогулянку» asked it to do and
 * whether it got it (same wording as the tracker page). Renders nothing when no command was sent
 * (no tracker, a phone-only walk, or no access).
 */
export default function WalkTrackerStatus({ segmentId, live }: Props) {
  const [result, setResult] = useState<{ segmentId: string; items: WalkTrackerCommandDto[] } | null>(null)

  useEffect(() => {
    let cancelled = false
    const tick = () =>
      devicesService
        .getWalkTrackerCommands(segmentId)
        .then((items) => !cancelled && setResult({ segmentId, items }))
        .catch(() => undefined)
    tick()
    const t = live ? setInterval(tick, POLL_MS) : undefined
    return () => {
      cancelled = true
      if (t) clearInterval(t)
    }
  }, [segmentId, live])

  if (!result || result.segmentId !== segmentId) return null
  // Newest first from the API: keep the latest command of each tracker.
  const latest = new Map<string, WalkTrackerCommandDto>()
  for (const item of result.items) {
    if (!latest.has(item.command.deviceId)) latest.set(item.command.deviceId, item)
  }
  if (latest.size === 0) return null

  return (
    <ul className="mt-1 space-y-0.5">
      {[...latest.values()].map(({ deviceName, command }) => {
        const state = commandState(command)
        const action = ACTION[command.type]
        const text = action ? action[state.tone === 'ok' ? 1 : 0] : 'команда'
        return (
          <li key={command.id} className="text-xs text-zinc-600 flex flex-wrap items-center gap-1.5">
            <span>
              Трекер «{deviceName}»: {text}
            </span>
            <span className={`px-1.5 py-0.5 rounded-full ${TONE_CLASSES[state.tone]}`}>{state.label}</span>
            {state.tone === 'failed' && command.error && <span className="text-red-700">{command.error}</span>}
          </li>
        )
      })}
    </ul>
  )
}
