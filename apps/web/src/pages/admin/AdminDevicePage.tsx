import { useCallback, useEffect, useState, type FormEvent } from 'react'
import { Link, useParams } from 'react-router-dom'
import { ArrowLeft, Download, Loader2, Lock, Send } from 'lucide-react'
import {
  DeviceAccessRelation,
  DeviceCommandType,
  type AdminCommandPresetDto,
  type AdminDeviceDto,
  type AdminPositionRowDto,
  type AdminPositionsPageDto,
  type DeviceCommandDto,
  type DeviceEventDto,
  type DeviceTrackDto,
} from '@pet-care/shared'
import { Card } from '@/components/ui/card'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import DeviceStatusBadges from '@/components/devices/DeviceStatusBadges'
import DeviceMap, { type MapPoint } from '@/components/devices/DeviceMap'
import EventList from '@/components/admin/EventList'
import { adminService, type Period } from '../../services/admin.service'
import { adminErrorMessage, fromLocalInput, toLocalInput } from '@/lib/admin-labels'
import { COMMAND_LABELS, TONE_CLASSES, TYPE_LABELS, commandState, formatAgo, formatDateTime } from '@/lib/device-labels'
import { cn } from '@/lib/utils'

const PAGE_SIZE = 50
// Same rule as the API: printable ASCII, up to 100 characters.
const CUSTOM_COMMAND = /^[\x20-\x7E]{1,100}$/

function presetPeriod(kind: 'hour' | 'today' | 'yesterday' | 'week'): Period {
  const now = new Date()
  const midnight = new Date(now.getFullYear(), now.getMonth(), now.getDate())
  switch (kind) {
    case 'hour':
      return { from: new Date(now.getTime() - 3600_000), to: now }
    case 'today':
      return { from: midnight, to: now }
    case 'yesterday':
      return { from: new Date(midnight.getTime() - 86400_000), to: midnight }
    case 'week':
      return { from: new Date(now.getTime() - 7 * 86400_000), to: now }
  }
}

const timeFmt = new Intl.DateTimeFormat('uk-UA', {
  day: '2-digit',
  month: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
})

function RouteSection({ device }: { device: AdminDeviceDto }) {
  const [period, setPeriod] = useState<Period>(() => presetPeriod('today'))
  const [fromInput, setFromInput] = useState(() => toLocalInput(period.from))
  const [toInput, setToInput] = useState(() => toLocalInput(period.to))
  const [track, setTrack] = useState<DeviceTrackDto | null>(null)
  const [page, setPage] = useState<AdminPositionsPageDto | null>(null)
  const [picked, setPicked] = useState<AdminPositionRowDto | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const load = useCallback(
    async (p: Period, pageNo: number, withTrack: boolean) => {
      setBusy(true)
      setError(null)
      try {
        const [t, rows] = await Promise.all([
          withTrack ? adminService.track(device.id, p) : Promise.resolve(null),
          adminService.positions(device.id, p, pageNo, PAGE_SIZE),
        ])
        if (t) setTrack(t)
        setPage(rows)
      } catch (err) {
        setError(adminErrorMessage(err, 'Не вдалося завантажити точки'))
      } finally {
        setBusy(false)
      }
    },
    [device.id],
  )

  useEffect(() => {
    load(period, 1, true)
  }, [load, period])

  function apply(p: Period) {
    setFromInput(toLocalInput(p.from))
    setToInput(toLocalInput(p.to))
    setPicked(null)
    setPeriod(p)
  }

  function submit(e: FormEvent) {
    e.preventDefault()
    const from = fromLocalInput(fromInput)
    const to = fromLocalInput(toInput)
    if (!from || !to || to <= from) {
      setError('Кінець періоду має бути пізніше за початок')
      return
    }
    apply({ from, to })
  }

  async function csv() {
    try {
      await adminService.downloadCsv(device.id, period)
    } catch (err) {
      setError(adminErrorMessage(err, 'Не вдалося завантажити CSV'))
    }
  }

  const route: MapPoint[] = (track?.points ?? []).map((p) => ({ lat: p.latitude, lng: p.longitude }))
  const current = device.lastPoint ? { lat: device.lastPoint.latitude, lng: device.lastPoint.longitude } : null
  const pages = page ? Math.max(1, Math.ceil(page.total / page.pageSize)) : 1

  return (
    <Card className="flex flex-col gap-3 p-4">
      <h2 className="font-semibold">Маршрут і точки</h2>
      <div className="flex flex-wrap gap-2">
        <Button size="sm" variant="outline" onClick={() => apply(presetPeriod('hour'))}>
          Остання година
        </Button>
        <Button size="sm" variant="outline" onClick={() => apply(presetPeriod('today'))}>
          Сьогодні
        </Button>
        <Button size="sm" variant="outline" onClick={() => apply(presetPeriod('yesterday'))}>
          Учора
        </Button>
        <Button size="sm" variant="outline" onClick={() => apply(presetPeriod('week'))}>
          7 днів
        </Button>
      </div>
      <form onSubmit={submit} className="flex flex-wrap items-end gap-2">
        <div className="flex flex-col gap-1">
          <Label htmlFor="p-from">Від</Label>
          <Input id="p-from" type="datetime-local" value={fromInput} onChange={(e) => setFromInput(e.target.value)} />
        </div>
        <div className="flex flex-col gap-1">
          <Label htmlFor="p-to">До</Label>
          <Input id="p-to" type="datetime-local" value={toInput} onChange={(e) => setToInput(e.target.value)} />
        </div>
        <Button type="submit" disabled={busy}>
          {busy && <Loader2 className="animate-spin" />}
          Показати
        </Button>
        <Button type="button" variant="outline" onClick={csv} disabled={!page?.total}>
          <Download /> CSV
        </Button>
      </form>
      {error && <p className="text-sm text-red-700">{error}</p>}

      <DeviceMap
        track={route}
        current={current}
        highlighted={picked ? { lat: picked.latitude, lng: picked.longitude } : null}
        className="h-[380px] w-full rounded-lg border"
      />
      {track && (
        <p className="text-xs text-muted-foreground">
          {track.totalPoints} точок за період{track.downsampled ? ` (на карті ${track.points.length}, проріджено)` : ''}
        </p>
      )}

      <div className="overflow-x-auto">
        <table className="w-full text-left text-sm">
          <thead className="border-b text-xs text-muted-foreground">
            <tr>
              <th className="py-2 pr-3 font-medium">Час</th>
              <th className="py-2 pr-3 font-medium">Швидкість</th>
              <th className="py-2 pr-3 font-medium">Батарея</th>
              <th className="py-2 pr-3 font-medium">GPS</th>
              <th className="py-2 pr-3 font-medium">Координати</th>
            </tr>
          </thead>
          <tbody>
            {page?.rows.map((r) => (
              <tr
                key={r.fixTime}
                onClick={() => setPicked(r)}
                className={cn('cursor-pointer border-b border-zinc-100 hover:bg-zinc-50', picked?.fixTime === r.fixTime && 'bg-blue-50')}
              >
                <td className="py-1.5 pr-3 whitespace-nowrap">{timeFmt.format(new Date(r.fixTime))}</td>
                <td className="py-1.5 pr-3 whitespace-nowrap">{r.speedKmh == null ? '—' : `${r.speedKmh.toFixed(1)} км/год`}</td>
                <td className="py-1.5 pr-3">{r.batteryLevel == null ? '—' : `${Math.round(r.batteryLevel)}%`}</td>
                <td className="py-1.5 pr-3">
                  <span className={cn('rounded px-1.5 text-xs', r.gpsValid ? 'bg-green-100 text-green-800' : 'bg-yellow-100 text-yellow-800')}>
                    {r.gpsValid ? 'так' : 'ні'}
                  </span>
                </td>
                <td className="py-1.5 pr-3 font-mono text-xs text-muted-foreground">
                  {r.latitude.toFixed(5)}, {r.longitude.toFixed(5)}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        {page && page.total === 0 && <p className="py-3 text-sm text-muted-foreground">За цей період точок немає.</p>}
      </div>
      {page && page.total > page.pageSize && (
        <div className="flex items-center gap-2 text-sm">
          <Button size="sm" variant="outline" disabled={busy || page.page <= 1} onClick={() => load(period, page.page - 1, false)}>
            Назад
          </Button>
          <span>
            Сторінка {page.page} з {pages} · усього {page.total}
          </span>
          <Button size="sm" variant="outline" disabled={busy || page.page >= pages} onClick={() => load(period, page.page + 1, false)}>
            Далі
          </Button>
        </div>
      )}
    </Card>
  )
}

function CommandsSection({ device }: { device: AdminDeviceDto }) {
  const [presets, setPresets] = useState<AdminCommandPresetDto[]>([])
  const [commands, setCommands] = useState<DeviceCommandDto[]>([])
  const [text, setText] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const load = useCallback(async () => {
    try {
      const [p, c] = await Promise.all([adminService.presets(device.id), adminService.commands(device.id)])
      setPresets(p)
      setCommands(c)
    } catch (err) {
      setError(adminErrorMessage(err))
    }
  }, [device.id])

  useEffect(() => {
    load()
    const t = setInterval(load, 10_000)
    return () => clearInterval(t)
  }, [load])

  async function send(type: DeviceCommandType, custom?: string) {
    setBusy(true)
    setError(null)
    try {
      await adminService.sendCommand(device.id, type, custom)
      if (custom) setText('')
      await load()
    } catch (err) {
      setError(adminErrorMessage(err, 'Не вдалося надіслати команду'))
    } finally {
      setBusy(false)
    }
  }

  const customOk = CUSTOM_COMMAND.test(text.trim())

  return (
    <Card className="flex flex-col gap-3 p-4">
      <h2 className="font-semibold">Команди</h2>
      {device.canSendCommands && presets.length > 0 && (
        <div className="flex flex-wrap gap-2">
          {presets.map((p) => (
            <Button key={p.type} variant="outline" size="sm" disabled={busy} onClick={() => send(p.type as DeviceCommandType)}>
              {COMMAND_LABELS[p.type as DeviceCommandType] ?? p.type}
              <span className="font-mono text-xs text-muted-foreground">{p.text}</span>
            </Button>
          ))}
        </div>
      )}
      {device.canSendCustomCommands && (
        <form
          onSubmit={(e) => {
            e.preventDefault()
            if (customOk) send(DeviceCommandType.CUSTOM, text.trim())
          }}
          className="flex flex-col gap-1.5"
        >
          <Label htmlFor="custom-cmd">Довільна команда (як Custom Command у Traccar)</Label>
          <div className="flex gap-2">
            <Input
              id="custom-cmd"
              className="font-mono"
              placeholder="RCONF,1"
              maxLength={100}
              value={text}
              onChange={(e) => setText(e.target.value)}
            />
            <Button type="submit" disabled={busy || !customOk}>
              <Send /> Надіслати
            </Button>
          </div>
          <span className={cn('text-xs', text && !customOk ? 'text-red-700' : 'text-muted-foreground')}>
            Латиниця, цифри й знаки, до 100 символів. Кожна команда записується (хто, коли, текст).
          </span>
        </form>
      )}
      {error && <p className="text-sm text-red-700">{error}</p>}
      {commands.length > 0 && (
        <ul className="divide-y divide-zinc-100 text-sm">
          {commands.map((c) => {
            const s = commandState(c)
            return (
              <li key={c.id} className="flex flex-wrap items-center gap-2 py-1.5">
                <span>{COMMAND_LABELS[c.type]}</span>
                <span className="font-mono text-xs text-muted-foreground">{c.text}</span>
                <span className={cn('rounded-full px-2 py-0.5 text-xs', TONE_CLASSES[s.tone])}>{s.label}</span>
                <span className="ml-auto text-xs text-muted-foreground">{formatDateTime(c.createdAt)}</span>
              </li>
            )
          })}
        </ul>
      )}
    </Card>
  )
}

/** One device: status, route + points table + CSV (own or granted), commands, events. */
export default function AdminDevicePage() {
  const { id = '' } = useParams()
  const [device, setDevice] = useState<AdminDeviceDto | null>(null)
  const [events, setEvents] = useState<DeviceEventDto[]>([])
  const [error, setError] = useState<string | null>(null)

  const [eventsTick, setEventsTick] = useState(0)

  useEffect(() => {
    adminService
      .getDevice(id)
      .then(setDevice)
      .catch((err) => setError(adminErrorMessage(err, 'Не вдалося завантажити пристрій')))
  }, [id])

  useEffect(() => {
    let alive = true
    adminService
      .events({ scope: 'all', deviceId: id, limit: 50 })
      .then((e) => alive && setEvents(e))
      .catch(() => undefined)
    return () => {
      alive = false
    }
  }, [id, eventsTick])

  async function read(eventId: string) {
    await adminService.markRead([eventId]).catch(() => undefined)
    setEventsTick((n) => n + 1)
  }

  if (error) return <p className="rounded-lg bg-red-50 px-4 py-3 text-sm text-red-700">{error}</p>
  if (!device) return <Loader2 className="size-6 animate-spin text-muted-foreground" />

  const own = device.relation === DeviceAccessRelation.OWNER
  return (
    <div className="flex max-w-5xl flex-col gap-4">
      <Link to={own ? '/admin/map' : '/admin/others'} className="inline-flex items-center gap-1 text-sm text-muted-foreground">
        <ArrowLeft className="size-4" /> {own ? 'Мої пристрої' : 'Чужі пристрої'}
      </Link>
      <Card className="flex flex-col gap-2 p-4">
        <div className="flex flex-wrap items-baseline gap-x-2">
          <h1 className="text-2xl font-semibold">{device.name}</h1>
          <span className="text-sm text-muted-foreground">
            {TYPE_LABELS[device.type]} · {device.model ?? device.protocol} · {device.externalId}
          </span>
        </div>
        {!own && device.ownerEmail && <p className="text-sm text-muted-foreground">Власник: {device.ownerEmail}</p>}
        <DeviceStatusBadges status={device.status} />
        <p className="text-xs text-muted-foreground">
          Останнє повідомлення: {formatAgo(device.status.lastMessageAt)}
          {device.status.batteryVoltage != null && ` · ${device.status.batteryVoltage} В`}
        </p>
      </Card>

      {device.canSeePositions ? (
        <>
          {!own && (
            <p className="rounded-lg bg-amber-50 px-4 py-3 text-sm text-amber-900">
              Власник надав доступ підтримці — кожен перегляд координат записується в його журнал.
            </p>
          )}
          <RouteSection device={device} />
        </>
      ) : (
        <Card className="flex items-start gap-3 p-4 text-sm">
          <Lock className="mt-0.5 size-4 shrink-0" />
          <p>
            Координати чужого пристрою приховані. Їх видно лише тоді, коли власник у своєму кабінеті натисне «Надати
            доступ підтримці» (на 24 год).
          </p>
        </Card>
      )}

      {(device.canSendCommands || device.canSendCustomCommands) && <CommandsSection device={device} />}

      <Card className="p-4">
        <h2 className="font-semibold">Події пристрою</h2>
        <EventList events={events} onRead={read} showDevice={false} />
      </Card>
    </div>
  )
}
