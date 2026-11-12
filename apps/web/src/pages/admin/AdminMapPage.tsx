import { useEffect, useState, type FormEvent } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { Bell, ChevronRight, Loader2, Plus } from 'lucide-react'
import { AdminDeviceScope, DEFAULT_PROTOCOL_BY_TYPE, DeviceType, PlatformRole, type AdminDeviceDto } from '@pet-care/shared'
import { Card } from '@/components/ui/card'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import DeviceStatusBadges from '@/components/devices/DeviceStatusBadges'
import FleetMap from '@/components/admin/FleetMap'
import { adminService } from '../../services/admin.service'
import { useAdminAuthStore } from '../../store/adminAuthStore'
import { adminErrorMessage } from '@/lib/admin-labels'
import { TYPE_LABELS } from '@/lib/device-labels'

const SELECT_CLASS =
  'h-10 w-full rounded-md border border-input bg-background px-3 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring'

const PROTOCOL_OF = DEFAULT_PROTOCOL_BY_TYPE

function AddDeviceForm({ onAdded }: { onAdded: () => void }) {
  const [type, setType] = useState<DeviceType>(DeviceType.TRACKER)
  const [name, setName] = useState('')
  const [number, setNumber] = useState('')
  const [model, setModel] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  async function submit(e: FormEvent) {
    e.preventDefault()
    setBusy(true)
    setError(null)
    try {
      await adminService.addDevice({
        type,
        protocol: PROTOCOL_OF[type],
        name: name.trim(),
        externalId: number.trim(),
        model: model.trim() || undefined,
      })
      setName('')
      setNumber('')
      setModel('')
      onAdded()
    } catch (err) {
      setError(adminErrorMessage(err, 'Не вдалося додати пристрій. Перевірте номер.'))
    } finally {
      setBusy(false)
    }
  }

  return (
    <Card className="p-4">
      <h2 className="mb-3 font-semibold">Додати свій пристрій (дослідницький / тестовий)</h2>
      <form onSubmit={submit} className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="add-type">Тип</Label>
          <select id="add-type" className={SELECT_CLASS} value={type} onChange={(e) => setType(e.target.value as DeviceType)}>
            <option value={DeviceType.TRACKER}>Трекер (MT710, tlt2h)</option>
            <option value={DeviceType.PHONE}>Телефон (Traccar Client, osmand)</option>
          </select>
        </div>
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="add-name">Назва</Label>
          <Input id="add-name" value={name} onChange={(e) => setName(e.target.value)} placeholder="mt710_test" />
        </div>
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="add-number">{type === DeviceType.TRACKER ? 'IMEI' : 'Ідентифікатор з Traccar Client'}</Label>
          <Input id="add-number" autoComplete="off" value={number} onChange={(e) => setNumber(e.target.value)} />
        </div>
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="add-model">Модель (необов’язково)</Label>
          <Input id="add-model" value={model} onChange={(e) => setModel(e.target.value)} />
        </div>
        {error && <p className="text-sm text-red-700 sm:col-span-2">{error}</p>}
        <Button type="submit" className="self-start" disabled={busy || !name.trim() || number.trim().length < 4}>
          {busy ? <Loader2 className="animate-spin" /> : <Plus />}
          Додати
        </Button>
      </form>
    </Card>
  )
}

/** Like Traccar's main screen: all own devices on one map, coloured by status, with a list below. */
export default function AdminMapPage() {
  const isAdmin = useAdminAuthStore((s) => s.account?.platformRole === PlatformRole.ADMIN)
  const navigate = useNavigate()
  const [devices, setDevices] = useState<AdminDeviceDto[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [adding, setAdding] = useState(false)

  const [tick, setTick] = useState(0)
  const reload = () => setTick((n) => n + 1)

  useEffect(() => {
    let alive = true
    adminService
      .listDevices(AdminDeviceScope.OWN)
      .then((d) => {
        if (!alive) return
        setDevices(d)
        setError(null)
      })
      .catch((err) => {
        if (!alive) return
        setError(adminErrorMessage(err, 'Не вдалося завантажити пристрої'))
        setDevices((d) => d ?? [])
      })
    return () => {
      alive = false
    }
  }, [tick])

  useEffect(() => {
    const t = setInterval(() => setTick((n) => n + 1), 30_000)
    return () => clearInterval(t)
  }, [])

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-end justify-between gap-2">
        <div>
          <h1 className="text-2xl font-semibold">Мої пристрої</h1>
          <p className="text-sm text-muted-foreground">
            Ваші тестові й дослідницькі пристрої — додаються кнопкою «Додати пристрій». Трекери, які видаються
            власникам тварин, — у розділі{' '}
            <Link to="/admin/catalog" className="font-medium text-zinc-900 underline">
              «Трекери для видачі»
            </Link>
            .
          </p>
          <p className="text-sm text-muted-foreground">Зелений — на зв’язку, жовтий — шукає GPS, сірий — не на зв’язку.</p>
        </div>
        {isAdmin && (
          <Button variant="outline" onClick={() => setAdding((v) => !v)}>
            <Plus /> Додати пристрій
          </Button>
        )}
      </div>

      {error && <p className="rounded-lg bg-red-50 px-4 py-3 text-sm text-red-700">{error}</p>}
      {adding && (
        <AddDeviceForm
          onAdded={() => {
            setAdding(false)
            reload()
          }}
        />
      )}

      <FleetMap devices={devices ?? []} onSelect={(id) => navigate(`/admin/devices/${id}`)} />

      {devices === null ? (
        <Loader2 className="size-6 animate-spin text-muted-foreground" />
      ) : devices.length === 0 ? (
        <Card className="p-4 text-sm text-muted-foreground">У вас ще немає пристроїв. Додайте трекер або телефон.</Card>
      ) : (
        <div className="grid grid-cols-1 gap-2 lg:grid-cols-2">
          {devices.map((d) => (
            <Link key={d.id} to={`/admin/devices/${d.id}`}>
              <Card className="flex items-center gap-3 p-3 hover:bg-zinc-50">
                <div className="flex min-w-0 flex-1 flex-col gap-1">
                  <div className="flex flex-wrap items-baseline gap-x-2">
                    <span className="font-medium">{d.name}</span>
                    <span className="text-xs text-muted-foreground">
                      {TYPE_LABELS[d.type]} · {d.model ?? d.protocol} · {d.externalId}
                    </span>
                  </div>
                  <DeviceStatusBadges status={d.status} />
                  {!d.lastPoint && <span className="text-xs text-muted-foreground">ще немає точок на карті</span>}
                </div>
                {d.unreadEvents > 0 && (
                  <span className="inline-flex items-center gap-1 rounded-full bg-red-100 px-2 py-0.5 text-xs text-red-800">
                    <Bell className="size-3" /> {d.unreadEvents}
                  </span>
                )}
                <ChevronRight className="size-4 text-zinc-400" />
              </Card>
            </Link>
          ))}
        </div>
      )}
    </div>
  )
}
