import { useCallback, useEffect, useMemo, useState } from 'react'
import { EyeOff, RefreshCw } from 'lucide-react'
import type { WalkAnalysisDto } from '@pet-care/shared'
import { Card } from '@/components/ui/card'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { cn } from '@/lib/utils'
import { deviceErrorMessage, formatTime } from '@/lib/device-labels'
import { devicesService } from '@/services/devices.service'
import {
  STOP_COLOR,
  STOP_TOILET_COLOR,
  TOILET_COLOR,
  TOILET_SOURCE_LABELS,
  TRACK_COLOR,
  formatDuration,
} from '@/lib/walk-stops'
import WalkStopsMap from './WalkStopsMap'

interface WalkStopsSectionProps {
  deviceId: string
  // The day chosen on the device page, YYYY-MM-DD (local time).
  day: string
}

function at(day: string, time: string): Date {
  const [y, m, d] = day.split('-').map(Number)
  const [hh, mm] = time.split(':').map(Number)
  return new Date(y, m - 1, d, hh, mm)
}

function LegendDot({ color, round = true, label }: { color: string; round?: boolean; label: string }) {
  return (
    <span className="inline-flex items-center gap-1.5">
      <span
        className="inline-block size-3 border-2 border-white shadow-[0_0_0_1px_rgba(0,0,0,.3)]"
        style={{ background: color, borderRadius: round ? 9999 : '50% 50% 50% 0', transform: round ? undefined : 'rotate(-45deg)' }}
      />
      {label}
    </span>
  )
}

/**
 * [I] Stops and «туалет» on the track of the chosen day (or a part of it): the map, a count,
 * a legend and the list of stops. Stops are only candidates; toilets come from the sitter's
 * button or the owner's journal.
 */
export default function WalkStopsSection({ deviceId, day }: WalkStopsSectionProps) {
  const [fromTime, setFromTime] = useState('00:00')
  const [toTime, setToTime] = useState('23:59')
  const [analysis, setAnalysis] = useState<WalkAnalysisDto | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [active, setActive] = useState<number | null>(null)

  const load = useCallback(async () => {
    const from = at(day, fromTime)
    const to = toTime === '23:59' ? at(day, '00:00') : at(day, toTime)
    if (toTime === '23:59') to.setDate(to.getDate() + 1)
    if (to <= from) {
      setError('Кінець має бути пізніше за початок.')
      return
    }
    setLoading(true)
    setError(null)
    try {
      setAnalysis(await devicesService.getWalkAnalysis(deviceId, from, to))
      setActive(null)
    } catch (e) {
      setAnalysis(null)
      setError(deviceErrorMessage(e, 'Не вдалося знайти зупинки.'))
    } finally {
      setLoading(false)
    }
  }, [deviceId, day, fromTime, toTime])

  useEffect(() => {
    load()
  }, [load])

  const withToilet = useMemo(() => analysis?.stops.filter((s) => s.toiletIds.length > 0).length ?? 0, [analysis])
  const shownPoints = useMemo(() => analysis?.segments.reduce((n, s) => n + s.length, 0) ?? 0, [analysis])
  const toiletsOffMap = analysis?.toilets.filter((t) => t.latitude === null).length ?? 0

  return (
    <Card className="p-4 flex flex-col gap-3" data-testid="walk-stops">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="font-semibold">Зупинки й туалети</h2>
        <div className="flex min-w-0 items-center gap-2 text-sm">
          <label className="flex min-w-0 items-center gap-1">
            з
            <Input type="time" value={fromTime} onChange={(e) => e.target.value && setFromTime(e.target.value)} className="h-9 w-24 sm:w-28" aria-label="Початок" />
          </label>
          <label className="flex min-w-0 items-center gap-1">
            до
            <Input type="time" value={toTime} onChange={(e) => e.target.value && setToTime(e.target.value)} className="h-9 w-24 sm:w-28" aria-label="Кінець" />
          </label>
          <Button variant="outline" size="icon" className="shrink-0" onClick={load} aria-label="Оновити зупинки">
            <RefreshCw className={cn(loading && 'animate-spin')} />
          </Button>
        </div>
      </div>

      <p className="text-sm text-muted-foreground">
        Зупинка — місце, де собака стояла щонайменше 30 с (у колі ~10 м). Це лише «кандидати»: туалет позначає ситер
        кнопкою під час прогулянки чи на зупинці після неї, або власник у журналі.
      </p>

      {analysis && (
        <p className="text-base font-medium" data-testid="walk-stops-count">
          Зупинок: {analysis.stops.length}, з них з туалетом: {withToilet}
          <span className="font-normal text-muted-foreground"> · туалетів: {analysis.toilets.length}</span>
        </p>
      )}

      <WalkStopsMap analysis={analysis} activeStop={active} onPickStop={setActive} />

      <div className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground">
        <span className="inline-flex items-center gap-1.5">
          <span className="inline-block h-1 w-5 rounded" style={{ background: TRACK_COLOR }} /> маршрут (очищений)
        </span>
        <LegendDot color={STOP_COLOR} label="зупинка" />
        <LegendDot color={STOP_TOILET_COLOR} label="зупинка з туалетом" />
        <LegendDot color={TOILET_COLOR} round={false} label="туалет (кнопка / після прогулянки / журнал)" />
      </div>

      {error && <p className="text-sm text-red-700">{error}</p>}

      {analysis && analysis.privacy.applied && (
        <p className="inline-flex items-start gap-1.5 rounded-lg bg-zinc-100 px-3 py-2 text-xs text-zinc-700">
          <EyeOff className="mt-0.5 size-3.5 shrink-0" />
          Приватні місця приховано: не показано {analysis.privacy.hiddenPoints} точок у радіусі {analysis.privacy.radiusM} м
          від приватних адрес і від початку та кінця прогулянки
          {analysis.privacy.hiddenStops > 0 && `, зупинок: ${analysis.privacy.hiddenStops}`}
          {analysis.privacy.hiddenToilets > 0 && `, туалетів: ${analysis.privacy.hiddenToilets}`}.
        </p>
      )}

      {analysis && analysis.totalPoints > 0 && (
        <p className="text-xs text-muted-foreground">
          Точок: {analysis.totalPoints}, на карті {shownPoints}; фільтр швидкості ({analysis.params.vMaxKmh} км/год) прибрав{' '}
          {analysis.removedBySpeed}. Крок запису ≈ {Math.round(analysis.params.intervalS)} с, тому зупинка = від{' '}
          {analysis.params.minPoints} точок поспіль.
          {toiletsOffMap > 0 && ` Туалетів без координат (лише час): ${toiletsOffMap}.`}
        </p>
      )}
      {analysis && analysis.totalPoints === 0 && !loading && (
        <p className="text-sm text-muted-foreground">За цей час точок немає.</p>
      )}

      {analysis && analysis.stops.length > 0 && (
        <div className="max-h-72 overflow-y-auto rounded-lg border border-zinc-200">
          <table className="w-full text-sm">
            <thead className="sticky top-0 bg-zinc-50 text-left text-xs text-muted-foreground">
              <tr>
                <th className="px-3 py-2 font-medium">№</th>
                <th className="px-3 py-2 font-medium">Час</th>
                <th className="px-3 py-2 font-medium text-right">Тривалість</th>
                <th className="px-3 py-2 font-medium">Туалет</th>
              </tr>
            </thead>
            <tbody>
              {analysis.stops.map((s, i) => {
                const toilets = analysis.toilets.filter((t) => t.stopIndex === i)
                return (
                  <tr
                    key={s.startTime}
                    className={cn('cursor-pointer border-t border-zinc-100 hover:bg-amber-50', active === i && 'bg-amber-50')}
                    onClick={() => setActive(i)}
                  >
                    <td className="px-3 py-1.5 tabular-nums">{i + 1}</td>
                    <td className="px-3 py-1.5 tabular-nums">
                      {formatTime(s.startTime)}–{formatTime(s.endTime)}
                    </td>
                    <td className="px-3 py-1.5 text-right tabular-nums">{formatDuration(s.durationS)}</td>
                    <td className="px-3 py-1.5">
                      {toilets.length
                        ? toilets.map((t) => `${formatTime(t.occurredAt)} (${TOILET_SOURCE_LABELS[t.source]})`).join(', ')
                        : '—'}
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
      )}
    </Card>
  )
}
