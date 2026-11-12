import { useCallback, useEffect, useState, type FormEvent } from 'react'
import { Link } from 'react-router-dom'
import { ChevronRight, KeyRound, Loader2 } from 'lucide-react'
import {
  DeviceProtocol,
  DeviceType,
  PlatformRole,
  type DeviceClaimCodeDto,
  type DeviceDto,
  type DeviceModelDto,
} from '@pet-care/shared'
import { Card } from '@/components/ui/card'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { adminService } from '../../services/admin.service'
import { useAdminAuthStore } from '../../store/adminAuthStore'
import { adminErrorMessage as deviceErrorMessage } from '@/lib/admin-labels'
import { TYPE_LABELS } from '@/lib/device-labels'

const SELECT_CLASS =
  'h-10 w-full rounded-md border border-input bg-background px-3 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring'

/** Link a QR on the box can point to: the add-tracker form with both fields filled. */
function claimLink(number: string, code: string): string {
  const q = new URLSearchParams({ number, code })
  return `${window.location.origin}/devices/add?${q}`
}

function ClaimCodeNotice({ number, result, onClose }: { number: string; result: DeviceClaimCodeDto; onClose: () => void }) {
  return (
    <Card className="p-4 flex flex-col gap-2 border-amber-300 bg-amber-50 text-sm">
      <p className="font-semibold">Код для коробки — показується лише зараз</p>
      <p className="font-mono text-2xl tracking-widest">{result.claimCode}</p>
      <p className="text-muted-foreground">
        Номер: <span className="font-mono">{number}</span>. Запишіть код або зробіть QR з посилання:
      </p>
      <code className="break-all rounded bg-white px-2 py-1 text-xs">{claimLink(number, result.claimCode)}</code>
      <Button variant="outline" size="sm" className="self-start" onClick={onClose}>
        Я записав(-ла) код
      </Button>
    </Card>
  )
}

/**
 * Catalog ([K2], moved into the admin panel in [L]): supported models, free pre-configured
 * devices waiting to be claimed and their one-time claim codes. No coordinates here.
 */
export default function AdminCatalogPage() {
  const isAdmin = useAdminAuthStore((s) => s.account?.platformRole === PlatformRole.ADMIN)
  const [devices, setDevices] = useState<DeviceDto[] | null>(null)
  const [models, setModels] = useState<DeviceModelDto[]>([])
  const [error, setError] = useState<string | null>(null)

  const [modelId, setModelId] = useState('')
  const [number, setNumber] = useState('')
  const [name, setName] = useState('')
  const [busy, setBusy] = useState(false)
  const [formError, setFormError] = useState<string | null>(null)
  const [issued, setIssued] = useState<{ number: string; result: DeviceClaimCodeDto } | null>(null)

  const [modelName, setModelName] = useState('')
  const [modelType, setModelType] = useState<DeviceType>(DeviceType.TRACKER)
  const [modelProtocol, setModelProtocol] = useState<DeviceProtocol>(DeviceProtocol.TLT2H)

  const load = useCallback(async () => {
    try {
      const [d, m] = await Promise.all([adminService.catalogDevices(), adminService.models()])
      setDevices(d.filter((x) => !x.userId))
      setModels(m)
      setError(null)
    } catch (e) {
      setDevices([])
      setError(deviceErrorMessage(e, 'Не вдалося завантажити пристрої.'))
    }
  }, [])

  useEffect(() => {
    load()
  }, [load])

  async function addFree(e: FormEvent) {
    e.preventDefault()
    setBusy(true)
    setFormError(null)
    try {
      const result = await adminService.createFreeDevice({
        modelId,
        externalId: number.trim(),
        name: name.trim() || undefined,
      })
      setIssued({ number: number.trim(), result })
      setNumber('')
      setName('')
      await load()
    } catch (err) {
      setFormError(deviceErrorMessage(err, 'Не вдалося додати пристрій. Перевірте номер.'))
    } finally {
      setBusy(false)
    }
  }

  async function newCode(device: DeviceDto) {
    try {
      setIssued({ number: device.externalId, result: await adminService.newClaimCode(device.id) })
    } catch (err) {
      setError(deviceErrorMessage(err))
    }
  }

  async function addModel(e: FormEvent) {
    e.preventDefault()
    try {
      await adminService.createModel({ name: modelName.trim(), type: modelType, protocol: modelProtocol })
      setModelName('')
      await load()
    } catch (err) {
      setError(deviceErrorMessage(err, 'Не вдалося додати модель.'))
    }
  }

  const activeModels = models.filter((m) => m.isActive)

  return (
    <div>
      <div className="max-w-3xl flex flex-col gap-4">
        <div>
          <h1 className="text-2xl font-semibold">Каталог</h1>
          <p className="text-sm text-muted-foreground">
            Моделі й вільні налаштовані пристрої. Власник додає трекер за номером і одноразовим кодом з коробки.
          </p>
        </div>

        {error && <p className="rounded-lg bg-red-50 px-4 py-3 text-sm text-red-700">{error}</p>}
        {issued && <ClaimCodeNotice number={issued.number} result={issued.result} onClose={() => setIssued(null)} />}

        {isAdmin && (
          <Card className="p-4">
            <h2 className="mb-3 font-semibold">Додати вільний пристрій</h2>
            <form onSubmit={addFree} className="flex flex-col gap-3">
              <div className="flex flex-col gap-1.5">
                <Label htmlFor="free-model">Модель</Label>
                <select id="free-model" className={SELECT_CLASS} value={modelId} onChange={(e) => setModelId(e.target.value)}>
                  <option value="">Оберіть модель…</option>
                  {activeModels.map((m) => (
                    <option key={m.id} value={m.id}>
                      {m.name} ({TYPE_LABELS[m.type]}, {m.protocol})
                    </option>
                  ))}
                </select>
              </div>
              <div className="flex flex-col gap-1.5">
                <Label htmlFor="free-number">Номер (IMEI або ідентифікатор телефона)</Label>
                <Input id="free-number" autoComplete="off" value={number} onChange={(e) => setNumber(e.target.value)} />
              </div>
              <div className="flex flex-col gap-1.5">
                <Label htmlFor="free-name">Назва (необов’язково)</Label>
                <Input id="free-name" value={name} onChange={(e) => setName(e.target.value)} />
              </div>
              {formError && <p className="text-sm text-red-700">{formError}</p>}
              <Button type="submit" className="self-start" disabled={busy || !modelId || number.trim().length < 4}>
                {busy && <Loader2 className="animate-spin" />}
                Додати й отримати код
              </Button>
            </form>
          </Card>
        )}

        <section className="flex flex-col gap-2">
          <h2 className="text-sm font-semibold text-zinc-700">Вільні пристрої</h2>
          {devices === null ? (
            <Loader2 className="size-6 animate-spin text-muted-foreground" />
          ) : devices.length === 0 ? (
            <Card className="p-4 text-sm text-muted-foreground">Вільних пристроїв немає.</Card>
          ) : (
            devices.map((d) => (
              <Card key={d.id} className="p-3 flex items-center gap-3">
                <Link to={`/admin/devices/${d.id}`} className="min-w-0 flex-1 flex flex-col gap-1">
                  <div className="flex flex-wrap items-baseline gap-x-2">
                    <span className="font-medium">{d.name}</span>
                    <span className="text-xs text-muted-foreground">
                      {TYPE_LABELS[d.type]} · {d.model ?? d.protocol} · {d.externalId}
                    </span>
                  </div>
                  <span className="text-xs text-muted-foreground">вільний, чекає на власника</span>
                </Link>
                {isAdmin && !d.userId ? (
                  <Button variant="outline" size="sm" onClick={() => newCode(d)}>
                    <KeyRound /> Новий код
                  </Button>
                ) : (
                  <ChevronRight className="size-4 text-zinc-400" />
                )}
              </Card>
            ))
          )}
        </section>

        <Card className="p-4 flex flex-col gap-3">
          <h2 className="font-semibold">Моделі</h2>
          <ul className="text-sm divide-y divide-zinc-100">
            {models.map((m) => (
              <li key={m.id} className="py-1.5 flex justify-between gap-2">
                <span>{m.name}</span>
                <span className="text-muted-foreground">
                  {TYPE_LABELS[m.type]} · {m.protocol}
                  {!m.isActive && ' · не підтримується'}
                </span>
              </li>
            ))}
          </ul>
          {isAdmin && (
            <form onSubmit={addModel} className="grid grid-cols-1 gap-2 sm:grid-cols-[1fr_auto_auto_auto]">
              <Input placeholder="Назва моделі" value={modelName} onChange={(e) => setModelName(e.target.value)} aria-label="Назва моделі" />
              <select className={SELECT_CLASS} value={modelType} onChange={(e) => setModelType(e.target.value as DeviceType)} aria-label="Тип">
                {Object.values(DeviceType).map((t) => (
                  <option key={t} value={t}>
                    {TYPE_LABELS[t]}
                  </option>
                ))}
              </select>
              <select
                className={SELECT_CLASS}
                value={modelProtocol}
                onChange={(e) => setModelProtocol(e.target.value as DeviceProtocol)}
                aria-label="Протокол"
              >
                {Object.values(DeviceProtocol).map((p) => (
                  <option key={p} value={p}>
                    {p}
                  </option>
                ))}
              </select>
              <Button type="submit" variant="outline" disabled={!modelName.trim()}>
                Додати модель
              </Button>
            </form>
          )}
        </Card>
      </div>
    </div>
  )
}
