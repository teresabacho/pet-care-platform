import { useCallback, useEffect, useState } from 'react'
import { Droplets, Loader2, Undo2 } from 'lucide-react'
import type { SegmentStopsDto } from '@pet-care/shared'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/utils'
import { MAP_HIDE_LABELS } from '@/lib/map-tiles'
import { deviceErrorMessage, formatTime } from '@/lib/device-labels'
import { STOP_COLOR, STOP_TOILET_COLOR, TOILET_COLOR, TOILET_SOURCE_LABELS, formatDuration } from '@/lib/walk-stops'
import { trackingService } from '@/services/tracking.service'
import WalkStopsMap from './WalkStopsMap'

interface SegmentStopsCardProps {
  // A finished walk of the booking.
  segmentId: string
}

const dayTime = new Intl.DateTimeFormat('uk-UA', { day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit' })

function Dot({ color, round = true }: { color: string; round?: boolean }) {
  return (
    <span
      className="inline-block size-3 border-2 border-white shadow-[0_0_0_1px_rgba(0,0,0,.3)]"
      style={{ background: color, borderRadius: round ? 9999 : '50% 50% 50% 0', transform: round ? undefined : 'rotate(-45deg)' }}
    />
  )
}

/**
 * OI-154: stops of a finished walk on the booking page. The sitter who forgot the «Туалет» button
 * picks the stop where the pet relieved itself (for 24 h after the walk) and may undo it; the owner
 * sees the same stops and toilets read-only.
 */
export default function SegmentStopsCard({ segmentId }: SegmentStopsCardProps) {
  const [data, setData] = useState<SegmentStopsDto | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState<string | null>(null)
  const [active, setActive] = useState<number | null>(null)

  const load = useCallback(async () => {
    try {
      setData(await trackingService.getSegmentStops(segmentId))
      setError(null)
    } catch (e) {
      setData(null)
      setError(deviceErrorMessage(e, 'Не вдалося знайти зупинки.'))
    } finally {
      setLoading(false)
    }
  }, [segmentId])

  useEffect(() => {
    setLoading(true)
    setActive(null)
    load()
  }, [load])

  async function act(key: string, action: () => Promise<unknown>, fallback: string) {
    setBusy(key)
    setError(null)
    try {
      await action()
      await load()
    } catch (e) {
      setError(deviceErrorMessage(e, fallback))
      await load()
    } finally {
      setBusy(null)
    }
  }

  const withToilet = data?.stops.filter((s) => s.toiletIds.length > 0).length ?? 0

  return (
    <div className="rounded-lg border border-zinc-200 bg-white p-4 mb-4 flex flex-col gap-3" data-testid="segment-stops">
      <div>
        <h2 className="text-sm font-semibold text-zinc-900">Зупинки цієї прогулянки</h2>
        {data?.canMark ? (
          <p className="text-xs text-zinc-600 mt-1">
            Забули натиснути «Туалет»? Оберіть зупинку, де тварина сходила в туалет. Позначити або скасувати можна до{' '}
            {data.markUntil && dayTime.format(new Date(data.markUntil))}.
          </p>
        ) : (
          <p className="text-xs text-zinc-600 mt-1">
            Зупинка — місце, де тварина стояла щонайменше 30 с. Туалет позначає доглядальник: кнопкою під час прогулянки
            або на зупинці впродовж доби після неї.
          </p>
        )}
      </div>

      {loading && !data && (
        <p className="inline-flex items-center gap-2 text-sm text-zinc-500">
          <Loader2 className="size-4 animate-spin" /> Шукаємо зупинки…
        </p>
      )}

      {data && (
        <p className="text-sm font-medium text-zinc-900" data-testid="segment-stops-count">
          Зупинок: {data.stops.length}, з них з туалетом: {withToilet}
        </p>
      )}

      {data && data.totalPoints > 0 && (
        <WalkStopsMap analysis={data} activeStop={active} onPickStop={setActive} className="h-80 w-full rounded-lg border border-zinc-200 z-0" />
      )}

      {data && data.totalPoints > 0 && (
        <div className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-zinc-500">
          <span className="inline-flex items-center gap-1.5"><Dot color={STOP_COLOR} /> зупинка</span>
          <span className="inline-flex items-center gap-1.5"><Dot color={STOP_TOILET_COLOR} /> зупинка з туалетом</span>
          <span className="inline-flex items-center gap-1.5"><Dot color={TOILET_COLOR} round={false} /> туалет</span>
          {MAP_HIDE_LABELS && <span>карта без назв вулиць</span>}
        </div>
      )}

      {data && data.totalPoints === 0 && <p className="text-sm text-zinc-500">На цій прогулянці немає точок маршруту.</p>}
      {data && data.totalPoints > 0 && data.stops.length === 0 && (
        <p className="text-sm text-zinc-500">Тварина ніде не стояла довше за 30 с — зупинок немає.</p>
      )}
      {error && <p className="text-sm text-red-700">{error}</p>}

      {data && data.privacy.applied && data.privacy.hiddenStops > 0 && (
        <p className="text-xs text-zinc-500">Зупинки біля приватних місць не показано: {data.privacy.hiddenStops}.</p>
      )}

      {data && data.stops.length > 0 && (
        <ul className="divide-y divide-zinc-100 rounded-lg border border-zinc-200 text-sm">
          {data.stops.map((s, i) => {
            const toilets = data.toilets.filter((t) => t.stopIndex === i)
            const undoable = toilets.find((t) => t.canUndo)
            return (
              <li
                key={s.startTime}
                className={cn(
                  'flex cursor-pointer flex-wrap items-center justify-between gap-x-3 gap-y-1.5 px-3 py-2 hover:bg-amber-50',
                  active === i && 'bg-amber-50',
                )}
                onClick={() => setActive(i)}
              >
                <div className="min-w-0">
                  <p className="tabular-nums text-zinc-900">
                    <span className="font-medium">Зупинка {i + 1}</span> · {formatTime(s.startTime)}–{formatTime(s.endTime)} ·{' '}
                    {formatDuration(s.durationS)}
                  </p>
                  {toilets.length > 0 && (
                    <p className="text-xs text-amber-800">
                      Туалет: {toilets.map((t) => `${formatTime(t.occurredAt)} (${TOILET_SOURCE_LABELS[t.source]})`).join(', ')}
                    </p>
                  )}
                </div>
                {toilets.length === 0 && data.canMark && (
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    className="h-8 border-amber-300 text-amber-800 hover:bg-amber-50"
                    disabled={busy !== null}
                    onClick={(e) => {
                      e.stopPropagation()
                      setActive(i)
                      act(s.startTime, () => trackingService.markToiletAtStop(segmentId, s.startTime), 'Не вдалося зберегти позначку.')
                    }}
                  >
                    {busy === s.startTime ? <Loader2 className="size-4 animate-spin" /> : <Droplets className="size-4" />}
                    Туалет тут
                  </Button>
                )}
                {undoable && (
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    className="h-8 text-zinc-600"
                    disabled={busy !== null}
                    onClick={(e) => {
                      e.stopPropagation()
                      act(undoable.id, () => trackingService.undoToiletAtStop(segmentId, undoable.id), 'Не вдалося скасувати позначку.')
                    }}
                  >
                    {busy === undoable.id ? <Loader2 className="size-4 animate-spin" /> : <Undo2 className="size-4" />}
                    Скасувати
                  </Button>
                )}
              </li>
            )
          })}
        </ul>
      )}
    </div>
  )
}
