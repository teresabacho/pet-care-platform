import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react'
import { Link, useNavigate, useParams } from 'react-router-dom'
import { ArrowLeft, Battery, BookOpen, Loader2, MapPin, Play, RefreshCw, Satellite, Square, Timer, Trash2 } from 'lucide-react'
import {
  DeviceAccessRelation,
  DeviceCommandType,
  DeviceType,
  type DeviceCommandDto,
  type DeviceLastPositionDto,
  type DeviceStatusDto,
  type DeviceTrackDto,
} from '@pet-care/shared'
import { Card } from '@/components/ui/card'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { ConfirmDialog } from '@/components/ui/confirm-dialog'
import { cn } from '@/lib/utils'
import DeviceMap, { type MapPoint } from '@/components/devices/DeviceMap'
import SupportAccessSection from '@/components/devices/SupportAccessSection'
import WalkStopsSection from '@/components/devices/WalkStopsSection'
import PhoneLinkStatus from '@/components/devices/PhoneLinkStatus'
import DevicePetCard from '@/components/devices/DevicePetCard'
import { usePhoneWalkStatus } from '@/hooks/usePhoneWalkStatus'
import { acceptsCommands, devicesService, type DeviceView } from '../services/devices.service'
import {
  COMMAND_LABELS,
  RELATION_LABELS,
  TONE_CLASSES,
  TYPE_LABELS,
  commandState,
  dayRange,
  deviceDisplayName,
  deviceErrorMessage,
  errorStatus,
  formatAgo,
  formatDateTime,
  formatSpeed,
  formatTime,
  toDateInput,
} from '@/lib/device-labels'

const PRESETS: { type: DeviceCommandType; icon: typeof Play; hint: string }[] = [
  { type: DeviceCommandType.START_WALK, icon: Play, hint: 'точка кожні 10 с' },
  { type: DeviceCommandType.WALK_60_MIN, icon: Timer, hint: 'на годину, потім сам вимкнеться' },
  { type: DeviceCommandType.STOP_WALK, icon: Square, hint: 'повернутися в режим очікування' },
]

const POINTS_PAGE = 100

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex items-center justify-between gap-3 py-1.5 text-sm">
      <span className="text-muted-foreground">{label}</span>
      <span className="text-right font-medium">{children}</span>
    </div>
  )
}

function StatusPanel({ status }: { status: DeviceStatusDto | null }) {
  if (!status) return <p className="text-sm text-muted-foreground">Завантажуємо стан…</p>
  return (
    <div className="divide-y divide-zinc-100">
      <Row label="Зв’язок">
        {status.online ? (
          <span className="text-green-700">на зв’язку{status.connected ? ' (з’єднання відкрите)' : ''}</span>
        ) : (
          <span className="text-zinc-500">не на зв’язку</span>
        )}
      </Row>
      <Row label="Останнє повідомлення">{formatAgo(status.lastMessageAt)}</Row>
      <Row label="Остання точка GPS">{formatAgo(status.lastFixAt)}</Row>
      <Row label="GPS">
        {status.waitingForGps ? (
          <span className="inline-flex items-center gap-1 text-yellow-700">
            <Satellite className="size-4" /> шукає GPS
          </span>
        ) : (
          'гаразд'
        )}
      </Row>
      <Row label="Батарея">
        {status.batteryLevel != null ? (
          <span className="inline-flex items-center gap-1">
            <Battery className="size-4" /> {Math.round(status.batteryLevel)}%
          </span>
        ) : status.batteryVoltage != null ? (
          `${status.batteryVoltage.toFixed(2)} В`
        ) : (
          '—'
        )}
      </Row>
    </div>
  )
}

function CommandsPanel({
  device,
  commands,
  onSent,
}: {
  device: DeviceView
  commands: DeviceCommandDto[]
  onSent: (c: DeviceCommandDto) => void
}) {
  const [busy, setBusy] = useState<DeviceCommandType | null>(null)
  const [error, setError] = useState<string | null>(null)

  async function send(type: DeviceCommandType) {
    setBusy(type)
    setError(null)
    try {
      onSent(await devicesService.sendCommand(device.id, type))
    } catch (e) {
      setError(deviceErrorMessage(e, 'Команду не вдалося надіслати.'))
    } finally {
      setBusy(null)
    }
  }

  return (
    <div className="flex flex-col gap-3">
      <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
        {PRESETS.map(({ type, icon: Icon, hint }) => (
          <Button
            key={type}
            variant={type === DeviceCommandType.STOP_WALK ? 'outline' : 'default'}
            className="h-auto flex-col items-start gap-0.5 py-3 text-left whitespace-normal"
            disabled={busy !== null}
            onClick={() => send(type)}
          >
            <span className="inline-flex items-center gap-2">
              {busy === type ? <Loader2 className="animate-spin" /> : <Icon />}
              {COMMAND_LABELS[type]}
            </span>
            <span className="text-xs font-normal opacity-75">{hint}</span>
          </Button>
        ))}
      </div>
      {error && <p className="text-sm text-red-700">{error}</p>}
      {commands.length > 0 && (
        <ul className="flex flex-col gap-1.5">
          {commands.slice(0, 5).map((c) => {
            const st = commandState(c)
            return (
              <li key={c.id} className="flex flex-wrap items-center gap-2 text-sm">
                <span className="font-medium">{COMMAND_LABELS[c.type]}</span>
                <span className={cn('rounded-full px-2 py-0.5 text-xs', TONE_CLASSES[st.tone])}>{st.label}</span>
                <span className="text-xs text-muted-foreground">{formatDateTime(c.createdAt)}</span>
                {c.error && st.tone === 'failed' && <span className="w-full text-xs text-red-700">{c.error}</span>}
              </li>
            )
          })}
        </ul>
      )}
    </div>
  )
}

export default function DeviceDetailPage() {
  const { id = '' } = useParams()
  const navigate = useNavigate()
  const [device, setDevice] = useState<DeviceView | null>(null)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [status, setStatus] = useState<DeviceStatusDto | null>(null)
  const [commands, setCommands] = useState<DeviceCommandDto[]>([])
  const [position, setPosition] = useState<DeviceLastPositionDto | null>(null)
  const [positionNote, setPositionNote] = useState<string | null>(null)
  const [day, setDay] = useState(() => toDateInput(new Date()))
  const [track, setTrack] = useState<DeviceTrackDto | null>(null)
  const [trackLoading, setTrackLoading] = useState(false)
  const [trackError, setTrackError] = useState<string | null>(null)
  const [picked, setPicked] = useState<MapPoint | null>(null)
  const [shown, setShown] = useState(POINTS_PAGE)
  const [confirmDelete, setConfirmDelete] = useState(false)

  useEffect(() => {
    devicesService
      .get(id)
      .then(setDevice)
      .catch((e) => setLoadError(deviceErrorMessage(e, 'Не вдалося відкрити пристрій.')))
  }, [id])

  const showCommands = !!device && device.canSendCommands && acceptsCommands(device.protocol)
  const ownPhone = !!device && device.isOwner && device.type === DeviceType.PHONE
  const loadPhoneStatus = useCallback(() => devicesService.getPhoneWalkStatus(id), [id])
  const phoneStatus = usePhoneWalkStatus(ownPhone ? loadPhoneStatus : null)

  // Status + commands: every 10 s (MT710 in sleep mode answers only now and then).
  useEffect(() => {
    if (!device?.canSeeStatus) return
    let cancelled = false
    const load = () => {
      devicesService
        .getStatus(device.id)
        .then((s) => !cancelled && setStatus(s))
        .catch(() => undefined)
      if (showCommands) {
        devicesService
          .getCommands(device.id)
          .then((c) => !cancelled && setCommands(c))
          .catch(() => undefined)
      }
    }
    load()
    const t = setInterval(load, 10_000)
    return () => {
      cancelled = true
      clearInterval(t)
    }
  }, [device, showCommands])

  // "Де зараз": every 15 s.
  useEffect(() => {
    if (!device?.canSeePositions) return
    let cancelled = false
    const load = () =>
      devicesService
        .getLastPosition(device.id)
        .then((p) => {
          if (cancelled) return
          setPosition(p)
          setPositionNote(null)
        })
        .catch((e) => {
          if (cancelled) return
          setPosition(null)
          setPositionNote(
            errorStatus(e) === 404 ? 'Від пристрою ще немає точок.' : deviceErrorMessage(e, 'Не вдалося отримати точку.'),
          )
        })
    load()
    // Every staff read under a grant is written to the owner's access log: no polling for staff.
    if (device.relation === DeviceAccessRelation.STAFF) return () => {
      cancelled = true
    }
    const t = setInterval(load, 15_000)
    return () => {
      cancelled = true
      clearInterval(t)
    }
  }, [device])

  const loadTrack = useCallback(async () => {
    if (!device?.canSeePositions) return
    const { from, to } = dayRange(day)
    setTrackLoading(true)
    setTrackError(null)
    try {
      setTrack(await devicesService.getTrack(device.id, from, to))
    } catch (e) {
      setTrack(null)
      setTrackError(deviceErrorMessage(e, 'Не вдалося завантажити маршрут.'))
    } finally {
      setTrackLoading(false)
    }
  }, [device, day])

  useEffect(() => {
    setPicked(null)
    setShown(POINTS_PAGE)
    loadTrack()
  }, [loadTrack])

  // Today's route keeps growing: reload it whenever "де зараз" brings a newer point.
  const newestFix = position?.fixTime
  useEffect(() => {
    if (!newestFix || day !== toDateInput(new Date())) return
    const last = track?.points[track.points.length - 1]?.fixTime
    if (!last || new Date(newestFix) > new Date(last)) loadTrack()
    // eslint-disable-next-line react-hooks/exhaustive-deps -- only a newer fix should trigger this
  }, [newestFix])

  const trackPoints = useMemo<MapPoint[]>(
    () => (track?.points ?? []).map((p) => ({ lat: p.latitude, lng: p.longitude })),
    [track],
  )
  const current = useMemo<MapPoint | null>(
    () => (position ? { lat: position.latitude, lng: position.longitude } : null),
    [position],
  )
  const newestFirst = useMemo(() => [...(track?.points ?? [])].reverse(), [track])

  async function handleDelete() {
    if (!device) return
    await devicesService.remove(device.id)
    navigate('/devices')
  }

  if (loadError) {
    return (
      <div className="max-w-3xl mx-auto px-4 py-6 flex flex-col gap-4">
        <Link to="/devices" className="inline-flex items-center gap-1 text-sm text-muted-foreground">
          <ArrowLeft className="size-4" /> Пристрої
        </Link>
        <p className="rounded-lg bg-red-50 px-4 py-3 text-sm text-red-700">{loadError}</p>
      </div>
    )
  }
  if (!device) {
    return (
      <div className="flex justify-center py-16 text-muted-foreground">
        <Loader2 className="size-6 animate-spin" />
      </div>
    )
  }

  return (
    <div className="bg-zinc-50 min-h-[calc(100vh-4rem)]">
      <div className="max-w-3xl mx-auto px-4 py-6 flex flex-col gap-4">
        <Link to="/devices" className="inline-flex items-center gap-1 text-sm text-muted-foreground">
          <ArrowLeft className="size-4" /> Пристрої
        </Link>
        <div>
          <h1 className="text-2xl font-semibold break-words">{deviceDisplayName(device)}</h1>
          <p className="text-sm text-muted-foreground">
            {TYPE_LABELS[device.type]}
            {device.model ? ` · ${device.model}` : ''} · № {device.number}
            {!device.isOwner && ` · ${RELATION_LABELS[device.relation]}`}
          </p>
        </div>

        {device.type === DeviceType.TRACKER && <DevicePetCard device={device} onChanged={setDevice} />}

        {device.canSeeStatus && (
          <Card className="p-4">
            <h2 className="mb-1 font-semibold">Стан</h2>
            <StatusPanel status={status} />
          </Card>
        )}

        {ownPhone && (
          <Card className="p-4 flex flex-col gap-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="font-semibold">Запис прогулянок</h2>
              <Button asChild variant="outline" size="sm">
                <Link to={`/devices/phone-guide?device=${device.id}`}>
                  <BookOpen /> Інструкція з налаштування
                </Link>
              </Button>
            </div>
            {phoneStatus ? (
              <PhoneLinkStatus status={phoneStatus} viewer="caretaker" guideDeviceId={device.id} />
            ) : (
              <p className="text-sm text-muted-foreground">Завантажуємо…</p>
            )}
          </Card>
        )}

        {device.canSendCommands && (
          <Card className="p-4">
            <h2 className="mb-3 font-semibold">Керування</h2>
            {showCommands ? (
              <CommandsPanel device={device} commands={commands} onSent={(c) => setCommands((prev) => [c, ...prev])} />
            ) : (
              <p className="text-sm text-muted-foreground">
                Цей пристрій не приймає команд із сайту. На телефоні прогулянку вмикають і вимикають у застосунку
                Traccar Client (перемикач «Continuous tracking»).
              </p>
            )}
          </Card>
        )}

        <Card className="p-4 flex flex-col gap-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="font-semibold">Карта</h2>
            {device.canSeePositions && (
              <div className="flex items-center gap-2">
                <Input
                  type="date"
                  value={day}
                  max={toDateInput(new Date())}
                  onChange={(e) => e.target.value && setDay(e.target.value)}
                  className="h-9 w-40"
                  aria-label="День маршруту"
                />
                <Button variant="outline" size="icon" onClick={loadTrack} aria-label="Оновити маршрут">
                  <RefreshCw className={cn(trackLoading && 'animate-spin')} />
                </Button>
              </div>
            )}
          </div>

          {device.canSeePositions ? (
            <>
              <DeviceMap track={trackPoints} current={current} highlighted={picked} />
              <div className="text-sm">
                {position ? (
                  <span className="inline-flex items-center gap-1">
                    <MapPin className="size-4 text-green-600" /> Де зараз: точка від {formatDateTime(position.fixTime)} (
                    {formatAgo(position.fixTime)})
                  </span>
                ) : (
                  positionNote && <span className="text-muted-foreground">{positionNote}</span>
                )}
              </div>
              {trackError && <p className="text-sm text-red-700">{trackError}</p>}
              {track && (
                <p className="text-xs text-muted-foreground">
                  За цей день точок: {track.totalPoints}
                  {track.downsampled && ` (на карті показано ${track.points.length})`}
                </p>
              )}
              {newestFirst.length > 0 && (
                <div className="max-h-80 overflow-y-auto rounded-lg border border-zinc-200">
                  <table className="w-full text-sm">
                    <thead className="sticky top-0 bg-zinc-50 text-left text-xs text-muted-foreground">
                      <tr>
                        <th className="px-3 py-2 font-medium">Час</th>
                        <th className="px-3 py-2 font-medium text-right">Швидкість</th>
                      </tr>
                    </thead>
                    <tbody>
                      {newestFirst.slice(0, shown).map((p) => (
                        <tr
                          key={p.fixTime}
                          className="cursor-pointer border-t border-zinc-100 hover:bg-blue-50"
                          onClick={() => setPicked({ lat: p.latitude, lng: p.longitude })}
                        >
                          <td className="px-3 py-1.5 tabular-nums">{formatTime(p.fixTime)}</td>
                          <td className="px-3 py-1.5 text-right tabular-nums">{formatSpeed(p.speedKnots)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                  {newestFirst.length > shown && (
                    <Button variant="ghost" className="w-full" onClick={() => setShown((n) => n + POINTS_PAGE)}>
                      Показати ще
                    </Button>
                  )}
                </div>
              )}
              {track && track.totalPoints === 0 && !trackLoading && (
                <p className="text-sm text-muted-foreground">За цей день маршруту немає.</p>
              )}
            </>
          ) : (
            <p className="text-sm text-muted-foreground">
              {device.relation === DeviceAccessRelation.STAFF
                ? 'Координати недоступні: власник не надав підтримці доступу. Видно лише технічний стан.'
                : 'Координати цього пристрою зараз недоступні.'}
            </p>
          )}
        </Card>

        {device.canSeePositions && <WalkStopsSection deviceId={device.id} day={day} />}

        {device.isOwner && <SupportAccessSection deviceId={device.id} />}

        {device.isOwner && device.type === DeviceType.PHONE && (
          <Button variant="outline" className="self-start text-red-700" onClick={() => setConfirmDelete(true)}>
            <Trash2 /> Видалити телефон
          </Button>
        )}
      </div>

      <ConfirmDialog
        open={confirmDelete}
        onOpenChange={setConfirmDelete}
        title="Видалити телефон?"
        description="Телефон зникне зі списку разом з усіма його точками. Відновити не можна."
        confirmLabel="Видалити"
        onConfirm={handleDelete}
      />
    </div>
  )
}
