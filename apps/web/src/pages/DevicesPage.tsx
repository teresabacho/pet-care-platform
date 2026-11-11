import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { ChevronRight, Loader2, Plus, Shield, Smartphone, Radio } from 'lucide-react'
import { DeviceType, PlatformRole, UserRole, type DeviceStatusDto } from '@pet-care/shared'
import { Card } from '@/components/ui/card'
import { Button } from '@/components/ui/button'
import DeviceStatusBadges from '@/components/devices/DeviceStatusBadges'
import { devicesService, type DeviceView } from '../services/devices.service'
import { authService } from '../services/auth.service'
import { useAuthStore } from '../store/authStore'
import { RELATION_LABELS, TYPE_LABELS, deviceErrorMessage } from '@/lib/device-labels'

function DeviceRow({ device, status }: { device: DeviceView; status: DeviceStatusDto | undefined }) {
  const Icon = device.type === DeviceType.PHONE ? Smartphone : Radio
  return (
    <Link to={`/devices/${device.id}`} className="block">
      <Card className="p-4 flex items-center gap-3 hover:border-zinc-400 transition-colors">
        <div className="size-10 shrink-0 rounded-full bg-zinc-100 flex items-center justify-center">
          <Icon className="size-5 text-zinc-700" />
        </div>
        <div className="min-w-0 flex-1 flex flex-col gap-1">
          <div className="flex items-baseline gap-2 min-w-0">
            <span className="font-medium truncate">{device.name}</span>
            <span className="text-xs text-muted-foreground shrink-0">
              {TYPE_LABELS[device.type]} · {device.number}
            </span>
          </div>
          {!device.isOwner && <span className="text-xs text-muted-foreground">{RELATION_LABELS[device.relation]}</span>}
          {status ? (
            <DeviceStatusBadges status={status} />
          ) : device.canSeeStatus ? (
            <span className="text-xs text-muted-foreground">стан завантажується…</span>
          ) : null}
        </div>
        <ChevronRight className="size-4 text-zinc-400 shrink-0" />
      </Card>
    </Link>
  )
}

export default function DevicesPage() {
  const { user, setUser } = useAuthStore()
  const [mine, setMine] = useState<DeviceView[]>([])
  const [shared, setShared] = useState<DeviceView[]>([])
  const [statuses, setStatuses] = useState<Record<string, DeviceStatusDto>>({})
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    // Fresh profile: platformRole may have been set on the server after the last sign-in.
    authService.getMe().then(setUser).catch(() => undefined)
  }, [setUser])

  useEffect(() => {
    let cancelled = false
    async function load() {
      try {
        const [m, s] = await Promise.all([devicesService.listMine(), devicesService.listShared()])
        if (cancelled) return
        setMine(m)
        setShared(s)
        setError(null)
        const withStatus = [...m, ...s].filter((d) => d.canSeeStatus)
        const results = await Promise.allSettled(withStatus.map((d) => devicesService.getStatus(d.id)))
        if (cancelled) return
        const next: Record<string, DeviceStatusDto> = {}
        results.forEach((r) => {
          if (r.status === 'fulfilled') next[r.value.deviceId] = r.value
        })
        setStatuses(next)
      } catch (e) {
        if (!cancelled) setError(deviceErrorMessage(e, 'Не вдалося завантажити пристрої.'))
      } finally {
        if (!cancelled) setLoading(false)
      }
    }
    load()
    const t = setInterval(load, 30_000)
    return () => {
      cancelled = true
      clearInterval(t)
    }
  }, [])

  const isStaff = user?.platformRole === PlatformRole.ADMIN || user?.platformRole === PlatformRole.SUPPORT
  const isCaretaker = user?.role === UserRole.CARETAKER || !!user?.caretakerProfile

  return (
    <div className="bg-zinc-50 min-h-[calc(100vh-4rem)]">
      <div className="max-w-3xl mx-auto px-4 py-6 flex flex-col gap-5">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
          <div>
            <h1 className="text-2xl font-semibold">Пристрої</h1>
            <p className="text-sm text-muted-foreground">GPS-трекери ваших тварин і телефони для прогулянок.</p>
          </div>
          <div className="flex flex-wrap gap-2">
            <Button asChild>
              <Link to="/devices/add">
                <Plus /> Додати трекер
              </Link>
            </Button>
            {isCaretaker && (
              <Button asChild variant="outline">
                <Link to="/devices/add-phone">
                  <Smartphone /> Додати свій телефон
                </Link>
              </Button>
            )}
          </div>
        </div>

        {isStaff && (
          <Link
            to="/admin/devices"
            className="flex items-center gap-2 rounded-lg border border-zinc-200 bg-white px-4 py-3 text-sm font-medium hover:border-zinc-400"
          >
            <Shield className="size-4" /> Адміністрування пристроїв
            <ChevronRight className="size-4 ml-auto text-zinc-400" />
          </Link>
        )}

        {error && <p className="rounded-lg bg-red-50 px-4 py-3 text-sm text-red-700">{error}</p>}

        {loading ? (
          <div className="flex justify-center py-16 text-muted-foreground">
            <Loader2 className="size-6 animate-spin" />
          </div>
        ) : (
          <>
            <section className="flex flex-col gap-2">
              <h2 className="text-sm font-semibold text-zinc-700">Мої пристрої</h2>
              {mine.length === 0 ? (
                <Card className="p-6 text-sm text-muted-foreground">
                  Тут поки порожньо. Натисніть «Додати трекер» і введіть номер та код з коробки.
                </Card>
              ) : (
                mine.map((d) => <DeviceRow key={d.id} device={d} status={statuses[d.id]} />)
              )}
            </section>

            {shared.length > 0 && (
              <section className="flex flex-col gap-2">
                <h2 className="text-sm font-semibold text-zinc-700">Доступні мені зараз</h2>
                <p className="text-xs text-muted-foreground">
                  Трекери тварин, яких ви доглядаєте, — поки триває замовлення; телефон доглядальника — лише під час
                  прогулянки.
                </p>
                {shared.map((d) => (
                  <DeviceRow key={d.id} device={d} status={statuses[d.id]} />
                ))}
              </section>
            )}
          </>
        )}
      </div>
    </div>
  )
}
