import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Link, useParams } from 'react-router-dom'
import L from 'leaflet'
import 'leaflet/dist/leaflet.css'
import { addBaseLayer } from '@/lib/map-tiles'
import {
  ArrowLeft,
  Loader2,
  Play,
  StopCircle,
  Droplets,
} from 'lucide-react'
import {
  BookingStatus,
  WalkSegmentStatus,
  TrackPointSource,
  TRACK_SOURCE_PRIORITY,
  pickMainSource,
  type ToiletEventDto,
  PhoneLinkState,
  type PhoneWalkStatusDto,
} from '@pet-care/shared'
import { Button } from '@/components/ui/button'
import { bookingsService } from '../services/bookings.service'
import {
  trackingService,
  type TrackingSession,
  type WalkSegment,
  type TrackPoint,
} from '../services/tracking.service'
import { useTrackingSocket, type LivePoint } from '../hooks/useTrackingSocket'
import { useAuthStore } from '../store/authStore'
import type { Booking } from '../types'
import { cn } from '@/lib/utils'
import PhoneLinkStatus from '@/components/devices/PhoneLinkStatus'
import { hasPhoneLinkContent } from '@/lib/phone-link'
import SegmentStopsCard from '@/components/devices/SegmentStopsCard'
import WalkTrackerStatus from '@/components/devices/WalkTrackerStatus'
import { usePhoneWalkStatus } from '@/hooks/usePhoneWalkStatus'
import { devicesService } from '../services/devices.service'

delete (L.Icon.Default.prototype as unknown as Record<string, unknown>)._getIconUrl
L.Icon.Default.mergeOptions({
  iconRetinaUrl: 'https://unpkg.com/leaflet@1.9.4/dist/images/marker-icon-2x.png',
  iconUrl: 'https://unpkg.com/leaflet@1.9.4/dist/images/marker-icon.png',
  shadowUrl: 'https://unpkg.com/leaflet@1.9.4/dist/images/marker-shadow.png',
})

const KYIV_FALLBACK: [number, number] = [50.4501, 30.5234]

function formatTime(d: string | Date): string {
  return new Date(d).toLocaleTimeString('uk-UA', {
    hour: '2-digit',
    minute: '2-digit',
  })
}

function formatDay(d: string | Date): string {
  return new Date(d).toLocaleDateString('uk-UA', { day: '2-digit', month: '2-digit' })
}

/** «18.11 · 22:24 — 22:57»; a walk past midnight: «18.11 · 23:40 — 19.11 · 00:20». */
function formatWalkRange(startIso: string, endIso: string | null): string {
  const start = `${formatDay(startIso)} · ${formatTime(startIso)}`
  if (!endIso) return start
  const sameDay = formatDay(startIso) === formatDay(endIso)
  return `${start} — ${sameDay ? '' : `${formatDay(endIso)} · `}${formatTime(endIso)}`
}

function formatDuration(startIso: string, endIso: string | null): string {
  const start = new Date(startIso).getTime()
  const end = endIso ? new Date(endIso).getTime() : Date.now()
  const totalMin = Math.max(0, Math.round((end - start) / 60000))
  if (totalMin < 60) return `${totalMin} хв`
  const h = Math.floor(totalMin / 60)
  const m = totalMin % 60
  return m === 0 ? `${h} год` : `${h} год ${m} хв`
}

// One line per source: the tracker on the pet and the caretaker's phone are drawn side by side.
const SOURCE_STYLE: Record<
  TrackPointSource,
  { label: string; mainLabel: string; color: string; dashArray?: string }
> = {
  [TrackPointSource.TRACKER]: {
    label: 'Трекер тварини',
    mainLabel: 'за трекером тварини',
    color: 'hsl(221, 83%, 53%)',
  },
  [TrackPointSource.PHONE]: {
    label: 'Телефон доглядальника',
    mainLabel: 'за телефоном доглядальника',
    color: 'hsl(25, 95%, 53%)',
  },
  [TrackPointSource.BROWSER]: {
    label: 'Браузер / емулятор',
    mainLabel: 'за браузером / емулятором',
    color: 'hsl(240, 4%, 46%)',
    dashArray: '6 6',
  },
}

interface SourceLine {
  source: TrackPointSource
  points: Array<{ lat: number; lng: number }>
  distanceMeters: number
}

// Haversine on the mean Earth radius — for walks still in progress. A finished walk shows the
// server's PostGIS lengths (distanceBySource).
function lineLength(points: Array<{ lat: number; lng: number }>): number {
  const R = 6_371_008.8
  const rad = (d: number) => (d * Math.PI) / 180
  let total = 0
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1]
    const b = points[i]
    const h =
      Math.sin(rad(b.lat - a.lat) / 2) ** 2 +
      Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(rad(b.lng - a.lng) / 2) ** 2
    total += 2 * R * Math.asin(Math.sqrt(h))
  }
  return total
}

function formatDistance(meters: number | null): string {
  if (meters == null) return '—'
  if (meters < 1000) return `${Math.round(meters)} м`
  return `${(meters / 1000).toFixed(2)} км`
}

export default function BookingTrackingPage() {
  const { id: bookingId } = useParams<{ id: string }>()
  const user = useAuthStore((s) => s.user)
  const [booking, setBooking] = useState<Booking | null>(null)
  const [session, setSession] = useState<TrackingSession | null>(null)
  const [segments, setSegments] = useState<WalkSegment[]>([])
  const [livePoints, setLivePoints] = useState<LivePoint[]>([])
  const [pointsBySegment, setPointsBySegment] = useState<
    Record<string, TrackPoint[]>
  >({})
  const [userSelectedId, setUserSelectedId] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)
  const [actionBusy, setActionBusy] = useState(false)
  const [toiletEvents, setToiletEvents] = useState<ToiletEventDto[]>([])
  const [toiletBusy, setToiletBusy] = useState(false)
  const [toiletError, setToiletError] = useState<string | null>(null)

  const mapRef = useRef<HTMLDivElement | null>(null)
  const mapInstance = useRef<L.Map | null>(null)
  const trackLayer = useRef<L.LayerGroup | null>(null)
  const marker = useRef<L.Marker | null>(null)

  const activeSegment = useMemo(
    () => segments.find((s) => s.status === WalkSegmentStatus.ACTIVE) ?? null,
    [segments],
  )

  const isCaretaker = user?.id === booking?.caretakerId
  const isOwner = user?.id === booking?.ownerId

  // [M] Caretaker's phone: the caretaker sees it during the booking, the pet owner only while a walk runs.
  const bookingActive =
    booking?.status === BookingStatus.HANDOVER_PENDING ||
    booking?.status === BookingStatus.IN_PROGRESS ||
    booking?.status === BookingStatus.RETURN_PENDING
  const watchPhone = !!bookingId && bookingActive && (isCaretaker || (isOwner && !!activeSegment))
  const loadPhoneStatus = useCallback(
    () => devicesService.getBookingPhoneStatus(bookingId as string),
    // A new walk refreshes the status at once.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [bookingId, activeSegment?.id],
  )
  const phoneStatus = usePhoneWalkStatus(watchPhone ? loadPhoneStatus : null)
  const walkHint = walkPointsHint(phoneStatus)

  // Default: активна > остання за часом. Користувач може перебити кліком.
  const defaultSegmentId = useMemo<string | null>(() => {
    if (activeSegment) return activeSegment.id
    if (segments.length === 0) return null
    return segments[segments.length - 1].id
  }, [activeSegment, segments])

  const selectedSegmentId =
    userSelectedId && segments.some((s) => s.id === userSelectedId)
      ? userSelectedId
      : defaultSegmentId

  const selectedSegment = useMemo(
    () => segments.find((s) => s.id === selectedSegmentId) ?? null,
    [segments, selectedSegmentId],
  )

  const defaultCenter: [number, number] = useMemo(() => {
    const cp = booking?.caretaker?.caretakerProfile
    if (cp?.serviceLatitude != null && cp?.serviceLongitude != null) {
      return [cp.serviceLatitude, cp.serviceLongitude]
    }
    return KYIV_FALLBACK
  }, [booking])

  // ── Initial load ───────────────────────────────────────────────────────
  useEffect(() => {
    if (!bookingId) return
    let cancelled = false
    setLoading(true)
    Promise.all([
      bookingsService.getOne(bookingId),
      trackingService.getSessionByBookingId(bookingId),
    ])
      .then(([bk, sess]) => {
        if (cancelled) return
        setBooking(bk)
        setSession(sess)
        if (sess) {
          setSegments(sess.segments ?? [])
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [bookingId])

  // OI-192: tracker walk-mode status — the running walk, or the one that ended within the last hour
  // (so «повертаємо звичайний режим» stays visible after «Завершити»).
  const trackerSegment = useMemo(() => {
    if (activeSegment) return activeSegment
    const last = segments[segments.length - 1]
    if (!last?.endedAt) return null
    return Date.now() - new Date(last.endedAt).getTime() < 3600_000 ? last : null
  }, [activeSegment, segments])

  // ── «Туалетні» події поточної прогулянки (лічильник у панелі доглядальника) ──
  // OI-191: лише від початку активної прогулянки, не за всю перетримку.
  const activeSegmentId = activeSegment?.id ?? null
  useEffect(() => {
    setToiletEvents([])
    if (!activeSegmentId) return
    let cancelled = false
    trackingService
      .getSegmentToiletEvents(activeSegmentId)
      .then((list) => {
        if (!cancelled) setToiletEvents(list)
      })
      .catch(() => {})
    return () => {
      cancelled = true
    }
  }, [activeSegmentId])

  // ── WS handlers ────────────────────────────────────────────────────────
  const handleLivePoint = useCallback((p: LivePoint) => {
    setLivePoints((prev) => [...prev, p])
  }, [])

  const refetchSegments = useCallback(async () => {
    if (!session) return
    const fresh = await trackingService
      .getSessionByBookingId(session.bookingId)
      .catch(() => null)
    if (fresh) setSegments(fresh.segments ?? [])
  }, [session])

  const handleWalkStarted = useCallback(async () => {
    await refetchSegments()
    setLivePoints([])
  }, [refetchSegments])

  const handleWalkEnded = useCallback(async () => {
    await refetchSegments()
    setLivePoints([])
  }, [refetchSegments])

  useTrackingSocket({
    sessionId: session?.id ?? null,
    onPoint: handleLivePoint,
    onWalkStarted: handleWalkStarted,
    onWalkEnded: handleWalkEnded,
  })

  // ── Завантаження точок обраного сегменту ────────────────────────────────
  // Кеш в `pointsBySegment` — щоб клік по старій прогулянці не робив зайвий запит.
  useEffect(() => {
    if (!session || !selectedSegmentId) return
    if (pointsBySegment[selectedSegmentId]) return
    let cancelled = false
    trackingService
      .getPoints(session.id, selectedSegmentId)
      .then((pts) => {
        if (cancelled) return
        setPointsBySegment((prev) => ({ ...prev, [selectedSegmentId]: pts }))
      })
      .catch(() => {})
    return () => {
      cancelled = true
    }
  }, [session, selectedSegmentId, pointsBySegment])

  // ── Polling для активного сегменту (фолбек якщо WS не доставляє) ────────
  useEffect(() => {
    if (!session || !activeSegment) return
    const segId = activeSegment.id
    const timer = window.setInterval(async () => {
      try {
        const pts = await trackingService.getPoints(session.id, segId)
        setPointsBySegment((prev) => ({ ...prev, [segId]: pts }))
      } catch {
        /* ignore */
      }
    }, 3000)
    return () => window.clearInterval(timer)
  }, [session, activeSegment])

  // Точки для рендеру: кешовані з БД + live (тільки якщо обраний = активний),
  // без повторів (polling перечитує точки, що вже прийшли наживо), по лінії на кожне джерело.
  const sourceLines = useMemo<SourceLine[]>(() => {
    if (!selectedSegmentId) return []
    const all: Array<{ lat: number; lng: number; timestamp: string; source: TrackPointSource }> = [
      ...(pointsBySegment[selectedSegmentId] ?? []),
    ]
    if (activeSegment && selectedSegmentId === activeSegment.id) all.push(...livePoints)
    const seen = new Set<string>()
    const bySource = new Map<TrackPointSource, Array<{ lat: number; lng: number; t: number }>>()
    for (const p of all) {
      const source = p.source ?? TrackPointSource.BROWSER
      const t = new Date(p.timestamp).getTime()
      const key = `${source}|${t}`
      if (seen.has(key)) continue
      seen.add(key)
      const list = bySource.get(source) ?? []
      list.push({ lat: p.lat, lng: p.lng, t })
      bySource.set(source, list)
    }
    const stored = selectedSegment?.distanceBySource ?? null
    return TRACK_SOURCE_PRIORITY.filter((s) => bySource.has(s)).map((source) => {
      const points = bySource
        .get(source)!
        .sort((a, b) => a.t - b.t)
        .map(({ lat, lng }) => ({ lat, lng }))
      return { source, points, distanceMeters: stored?.[source] ?? lineLength(points) }
    })
  }, [selectedSegmentId, selectedSegment, pointsBySegment, livePoints, activeSegment])

  // Основне джерело прогулянки (дистанція в підсумку): трекер, якщо є, інакше телефон.
  const mainSource = useMemo<TrackPointSource | null>(
    () =>
      selectedSegment?.mainSource ??
      pickMainSource(
        Object.fromEntries(sourceLines.map((l) => [l.source, l.points.length])),
      ),
    [selectedSegment, sourceLines],
  )
  const mainLine = useMemo(
    () => sourceLines.find((l) => l.source === mainSource) ?? null,
    [sourceLines, mainSource],
  )
  const renderPoints = useMemo(() => mainLine?.points ?? [], [mainLine])
  const totalPoints = sourceLines.reduce((n, l) => n + l.points.length, 0)

  // ── Map init ───────────────────────────────────────────────────────────
  useEffect(() => {
    if (loading || !booking || !session) return
    if (!mapRef.current || mapInstance.current) return
    const map = L.map(mapRef.current).setView(defaultCenter, 13)
    addBaseLayer(map)
    trackLayer.current = L.layerGroup().addTo(map)
    mapInstance.current = map
    setTimeout(() => map.invalidateSize(), 100)
    return () => {
      map.remove()
      mapInstance.current = null
      trackLayer.current = null
    }
  }, [loading, booking, session, defaultCenter])

  // ── Render polyline + marker (або порожній стейт) ──────────────────────
  useEffect(() => {
    if (!mapInstance.current || !trackLayer.current) return
    trackLayer.current.clearLayers()
    if (marker.current) {
      marker.current.remove()
      marker.current = null
    }

    if (totalPoints === 0) {
      // Порожньо — повертаємо мапу до приблизної локації доглядальника.
      mapInstance.current.setView(defaultCenter, 13)
      return
    }

    const bounds = L.latLngBounds([])
    for (const line of sourceLines) {
      const style = SOURCE_STYLE[line.source]
      const latLngs = line.points.map((p) => L.latLng(p.lat, p.lng))
      latLngs.forEach((ll) => bounds.extend(ll))
      L.polyline(latLngs, {
        color: style.color,
        weight: line.source === mainSource ? 4 : 3,
        opacity: 0.85,
        dashArray: style.dashArray,
      }).addTo(trackLayer.current)
      // Кружечок — де зараз кожне джерело; маркер — на основному.
      L.circleMarker(latLngs[latLngs.length - 1], {
        radius: 5,
        color: style.color,
        fillColor: style.color,
        fillOpacity: 1,
      }).addTo(trackLayer.current)
    }

    if (renderPoints.length > 0) {
      const last = renderPoints[renderPoints.length - 1]
      marker.current = L.marker([last.lat, last.lng]).addTo(mapInstance.current)
    }
    mapInstance.current.fitBounds(bounds, {
      padding: [40, 40],
      maxZoom: 16,
    })
  }, [sourceLines, mainSource, renderPoints, totalPoints, defaultCenter])

  // ── Caretaker actions ─────────────────────────────────────────────────
  async function handleStartWalk() {
    if (!session) return
    setActionBusy(true)
    try {
      await trackingService.startWalkSegment(session.id)
      await refetchSegments()
      setLivePoints([])
      setUserSelectedId(null) // повернутись на дефолт = новий активний
    } finally {
      setActionBusy(false)
    }
  }

  // Позначка «туалет»: беремо останню відому точку активної прогулянки;
  // якщо її ще немає, сервер підбере найближчу за часом точку треку.
  async function handleToilet() {
    if (!session) return
    setToiletBusy(true)
    setToiletError(null)
    try {
      const last =
        activeSegment && selectedSegmentId === activeSegment.id
          ? renderPoints[renderPoints.length - 1]
          : undefined
      const event = await trackingService.createToiletEvent(
        session.id,
        last ? { latitude: last.lat, longitude: last.lng } : {},
      )
      setToiletEvents((prev) => [...prev, event])
    } catch {
      setToiletError('Не вдалося зберегти позначку. Спробуйте ще раз.')
    } finally {
      setToiletBusy(false)
    }
  }

  async function handleEndWalk() {
    if (!activeSegment || !session) return
    setActionBusy(true)
    try {
      await trackingService.completeWalkSegment(activeSegment.id)
      // Інвалідовуємо кеш точок щойно завершеного сегменту, щоб підтягнути
      // фінальну версію з БД (після flush).
      setPointsBySegment((prev) => {
        const next = { ...prev }
        delete next[activeSegment.id]
        return next
      })
      await refetchSegments()
      setLivePoints([])
    } finally {
      setActionBusy(false)
    }
  }

  if (loading) {
    return (
      <div className="flex justify-center py-16">
        <Loader2 className="w-6 h-6 animate-spin text-zinc-400" />
      </div>
    )
  }

  if (!booking) {
    return (
      <div className="max-w-2xl mx-auto py-12 text-center">
        <p className="text-zinc-500 mb-4">Замовлення не знайдено.</p>
        <Link to="/bookings" className="text-zinc-900 underline">
          ← До замовлень
        </Link>
      </div>
    )
  }

  if (
    booking.status !== BookingStatus.IN_PROGRESS &&
    booking.status !== BookingStatus.COMPLETED &&
    booking.status !== BookingStatus.RETURN_PENDING
  ) {
    return (
      <div className="max-w-2xl mx-auto py-12 text-center">
        <p className="text-zinc-500 mb-2">
          Маршрут стає доступним після того, як замовлення розпочате.
        </p>
        <p className="text-xs text-zinc-400 mb-4">
          Поточний статус: {booking.status}
        </p>
        <Link to="/bookings" className="text-zinc-900 underline">
          ← До замовлень
        </Link>
      </div>
    )
  }

  if (!session) {
    return (
      <div className="max-w-2xl mx-auto py-12 text-center">
        <p className="text-zinc-500 mb-4">Tracking-сесія ще не створена.</p>
        <Link to="/bookings" className="text-zinc-900 underline">
          ← До замовлень
        </Link>
      </div>
    )
  }

  const selectedIsActive =
    selectedSegment?.status === WalkSegmentStatus.ACTIVE

  return (
    <div className="max-w-5xl mx-auto py-6 px-4">
      <Link
        to="/bookings"
        className="inline-flex items-center gap-1 text-sm text-zinc-700 hover:text-zinc-900 mb-3"
      >
        <ArrowLeft className="w-4 h-4" />
        До замовлень
      </Link>
      <h1 className="text-2xl font-semibold text-zinc-900 mb-1">
        {booking.status === BookingStatus.COMPLETED
          ? 'Маршрут прогулянки'
          : 'Live-трекінг'}
      </h1>
      <p className="text-sm text-zinc-500 mb-4">
        {booking.pet?.name ?? 'Тваринка'} ·{' '}
        {new Date(
          selectedSegment?.startedAt ?? booking.scheduledStart,
        ).toLocaleString('uk-UA')}
      </p>

      {/* Деталі обраної прогулянки */}
      <div className="rounded-lg border border-zinc-200 bg-white p-4 mb-3">
        {selectedSegment ? (
          <div className="flex flex-wrap items-center gap-x-6 gap-y-1">
            <div>
              <p className="text-xs text-zinc-500">Прогулянка</p>
              <p className="text-sm font-medium text-zinc-900">
                {formatWalkRange(
                  selectedSegment.startedAt,
                  selectedSegment.endedAt,
                )}
                {selectedSegment.endedAt ? '' : ' — триває…'}
              </p>
            </div>
            <div>
              <p className="text-xs text-zinc-500">Тривалість</p>
              <p className="text-sm font-medium text-zinc-900">
                {formatDuration(
                  selectedSegment.startedAt,
                  selectedSegment.endedAt,
                )}
              </p>
            </div>
            <div>
              <p className="text-xs text-zinc-500">
                Дистанція
                {mainSource && sourceLines.length > 1
                  ? ` (${SOURCE_STYLE[mainSource].mainLabel})`
                  : ''}
              </p>
              <p className="text-sm font-medium text-zinc-900">
                {formatDistance(
                  selectedSegment.distanceMeters ?? mainLine?.distanceMeters ?? null,
                )}
              </p>
            </div>
            <div>
              <p className="text-xs text-zinc-500">Точок</p>
              <p className="text-sm font-medium text-zinc-900">{totalPoints}</p>
            </div>
            {selectedIsActive && (
              <span className="ml-auto text-[11px] px-2 py-0.5 rounded-full bg-emerald-100 text-emerald-700">
                наживо
              </span>
            )}
          </div>
        ) : (
          <p className="text-sm text-zinc-600">
            Прогулянок ще не було. Коли доглядальник запустить першу — її
            маршрут зʼявиться на цій карті.
          </p>
        )}
      </div>

      {/* [M] Is the caretaker's phone sending points? */}
      {phoneStatus &&
        (isCaretaker || phoneStatus.walkStartedAt) &&
        hasPhoneLinkContent(phoneStatus, isCaretaker ? 'caretaker' : 'owner') && (
        <div className="rounded-lg border border-zinc-200 bg-white p-4 mb-3">
          <h2 className="text-sm font-semibold text-zinc-900 mb-2">
            {isCaretaker ? 'Ваш телефон' : 'Телефон доглядальника'}
          </h2>
          <PhoneLinkStatus
            status={phoneStatus}
            viewer={isCaretaker ? 'caretaker' : 'owner'}
            guideDeviceId={phoneStatus.phones[0]?.deviceId ?? null}
          />
        </div>
      )}

      {/* OI-192: the owner sees whether the pet's tracker switched to walk mode */}
      {isOwner && activeSegment && (
        <div className="mb-3">
          <WalkTrackerStatus segmentId={activeSegment.id} live={bookingActive} />
        </div>
      )}

      <div className="rounded-lg overflow-hidden border border-zinc-200 mb-2">
        <div ref={mapRef} className="w-full h-[480px]" />
      </div>

      {/* Легенда: окрема лінія й дистанція для кожного джерела */}
      {sourceLines.length > 0 && (
        <ul className="flex flex-wrap gap-x-5 gap-y-1 mb-4 text-xs text-zinc-700">
          {sourceLines.map((line) => {
            const style = SOURCE_STYLE[line.source]
            return (
              <li key={line.source} className="flex items-center gap-1.5">
                <span
                  className="inline-block w-5 h-1 rounded-full"
                  style={{ backgroundColor: style.color }}
                />
                <span className="font-medium">{style.label}</span>
                <span className="text-zinc-500">
                  {formatDistance(line.distanceMeters)} · {line.points.length} точ.
                </span>
                {line.source === mainSource && sourceLines.length > 1 && (
                  <span className="text-[10px] px-1.5 py-0.5 rounded-full bg-zinc-100 text-zinc-600">
                    основне
                  </span>
                )}
              </li>
            )
          })}
        </ul>
      )}

      {/* Caretaker control panel */}
      {isCaretaker && booking.status === BookingStatus.IN_PROGRESS && (
        <div className="rounded-lg border border-zinc-200 bg-white p-4 mb-4 flex items-center justify-between gap-3">
          <div>
            <p className="text-sm font-medium text-zinc-900">
              {activeSegment ? 'Прогулянка триває' : 'Прогулянка не розпочата'}
            </p>
            {activeSegment ? (
              <p className={`text-xs ${walkHint.warn ? 'text-amber-700' : 'text-zinc-500'}`}>
                {walkHint.text} Натисніть «Завершити», коли повернетесь.
              </p>
            ) : (
              <p className="text-xs text-zinc-500">Натисніть «Почати прогулянку», щоб записувати маршрут.</p>
            )}
            {activeSegment && toiletEvents.length > 0 && (
              <p className="text-xs text-amber-700 mt-1">
                Позначок «туалет»: {toiletEvents.length}, остання о{' '}
                {formatTime(toiletEvents[toiletEvents.length - 1].occurredAt)}
              </p>
            )}
            {toiletError && (
              <p className="text-xs text-red-600 mt-1">{toiletError}</p>
            )}
            {trackerSegment && <WalkTrackerStatus segmentId={trackerSegment.id} live={bookingActive} />}
          </div>
          {activeSegment ? (
            <div className="flex items-center gap-2">
            <Button
              type="button"
              variant="outline"
              onClick={handleToilet}
              disabled={toiletBusy}
              className="border-amber-300 text-amber-800 hover:bg-amber-50"
              title="Позначити, що тварина сходила в туалет"
            >
              {toiletBusy ? (
                <Loader2 className="w-4 h-4 animate-spin" />
              ) : (
                <>
                  <Droplets className="w-4 h-4 mr-1" />
                  Туалет
                </>
              )}
            </Button>
            <Button
              type="button"
              onClick={handleEndWalk}
              disabled={actionBusy}
              className="bg-red-600 hover:bg-red-700 text-white"
            >
              {actionBusy ? (
                <Loader2 className="w-4 h-4 animate-spin" />
              ) : (
                <>
                  <StopCircle className="w-4 h-4 mr-1" />
                  Завершити прогулянку
                </>
              )}
            </Button>
            </div>
          ) : (
            <Button
              type="button"
              onClick={handleStartWalk}
              disabled={actionBusy}
              className="bg-emerald-600 hover:bg-emerald-700 text-white"
            >
              {actionBusy ? (
                <Loader2 className="w-4 h-4 animate-spin" />
              ) : (
                <>
                  <Play className="w-4 h-4 mr-1" />
                  Почати прогулянку
                </>
              )}
            </Button>
          )}
        </div>
      )}

      {/* OI-154: stops of the chosen finished walk; the sitter can mark a forgotten «туалет» */}
      {selectedSegment && selectedSegment.status === WalkSegmentStatus.COMPLETED && (
        <SegmentStopsCard key={selectedSegment.id} segmentId={selectedSegment.id} />
      )}

      {/* Walks list */}
      <div className="rounded-lg border border-zinc-200 bg-white p-4">
        <h2 className="text-sm font-semibold text-zinc-900 mb-2">
          Прогулянки ({segments.length})
        </h2>
        {segments.length === 0 ? (
          <p className="text-sm text-zinc-500">Поки що жодної прогулянки.</p>
        ) : (
          <ul className="divide-y divide-zinc-100">
            {segments.map((s) => {
              const isSelected = s.id === selectedSegmentId
              const isActive = s.status === WalkSegmentStatus.ACTIVE
              return (
                <li key={s.id}>
                  <button
                    type="button"
                    onClick={() => setUserSelectedId(s.id)}
                    className={cn(
                      'w-full py-2.5 px-2 -mx-2 rounded-md flex items-center justify-between gap-3 text-left transition-colors',
                      isSelected ? 'bg-zinc-100' : 'hover:bg-zinc-50',
                    )}
                  >
                    <div>
                      <p className="text-sm text-zinc-900">
                        {formatWalkRange(s.startedAt, s.endedAt)}
                      </p>
                      <p className="text-xs text-zinc-500">
                        {formatDuration(s.startedAt, s.endedAt)}
                        {' · '}
                        {formatDistance(s.distanceMeters)}
                      </p>
                    </div>
                    <span
                      className={cn(
                        'text-[11px] px-2 py-0.5 rounded-full',
                        isActive
                          ? 'bg-emerald-100 text-emerald-700'
                          : 'bg-zinc-100 text-zinc-600',
                      )}
                    >
                      {isActive ? 'триває' : 'завершено'}
                    </span>
                  </button>
                </li>
              )
            })}
          </ul>
        )}

        {isOwner &&
          booking.status === BookingStatus.IN_PROGRESS &&
          !activeSegment && (
            <p className="text-xs text-zinc-500 mt-3">
              Доглядальник ще не розпочав прогулянку. Коли натисне «Почати»,
              точки почнуть надходити сюди в реальному часі.
            </p>
          )}
      </div>
    </div>
  )
}

/**
 * OI-126: the caretaker panel line under «Прогулянка триває». Says «надходять» only when the phone
 * is on air (same rule as the silent-phone warning), so it never contradicts the warning above.
 */
function walkPointsHint(status: PhoneWalkStatusDto | null): { text: string; warn: boolean } {
  if (!status) return { text: 'Перевіряємо зв’язок із телефоном…', warn: false }
  if (status.silentDuringWalk) {
    return status.state === PhoneLinkState.NO_PHONE
      ? { text: 'Телефон для запису не додано — маршрут з телефона не записується.', warn: true }
      : { text: 'Точки з телефона не надходять — див. попередження вище.', warn: true }
  }
  switch (status.state) {
    case PhoneLinkState.SENDING:
      return { text: 'GPS-точки з телефона надходять.', warn: false }
    case PhoneLinkState.NO_PHONE:
      return { text: 'Телефон для запису не додано.', warn: false }
    default:
      return { text: 'Чекаємо на точки з телефона.', warn: false }
  }
}
