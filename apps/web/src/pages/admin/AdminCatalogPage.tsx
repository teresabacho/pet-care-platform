import { useCallback, useEffect, useState, type FormEvent, type ReactNode } from 'react'
import { Link } from 'react-router-dom'
import { ChevronRight, KeyRound, Loader2, Pencil, Trash2 } from 'lucide-react'
import {
  DEFAULT_PROTOCOL_BY_TYPE,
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
import { ConfirmDialog } from '@/components/ui/confirm-dialog'
import { PROTOCOL_LABELS, TYPE_HINTS, adminErrorMessage as deviceErrorMessage } from '@/lib/admin-labels'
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

function Hint({ children }: { children: ReactNode }) {
  return <p className="text-xs text-muted-foreground">{children}</p>
}

interface ModelValues {
  name: string
  type: DeviceType
  protocol: DeviceProtocol
  isActive: boolean
}

/**
 * Add / edit a catalog model (OI-120). Protocol follows the type unless changed by hand.
 * `locked` = devices already use the model: only the name and "supported" can change.
 */
function ModelForm({
  initial,
  locked = 0,
  submitLabel,
  onSubmit,
  onCancel,
}: {
  initial?: ModelValues
  locked?: number
  submitLabel: string
  onSubmit: (v: ModelValues) => Promise<void>
  onCancel?: () => void
}) {
  const editing = !!initial
  const [name, setName] = useState(initial?.name ?? '')
  const [type, setType] = useState<DeviceType>(initial?.type ?? DeviceType.TRACKER)
  const [protocol, setProtocol] = useState<DeviceProtocol>(initial?.protocol ?? DEFAULT_PROTOCOL_BY_TYPE[DeviceType.TRACKER])
  const [isActive, setIsActive] = useState(initial?.isActive ?? true)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const idp = editing ? 'edit-model' : 'new-model'

  async function submit(e: FormEvent) {
    e.preventDefault()
    setBusy(true)
    setError(null)
    try {
      await onSubmit({ name: name.trim(), type, protocol, isActive })
      if (!editing) setName('')
    } catch (err) {
      setError(deviceErrorMessage(err, editing ? 'Не вдалося зберегти модель.' : 'Не вдалося додати модель.'))
    } finally {
      setBusy(false)
    }
  }

  return (
    <form onSubmit={submit} className="flex flex-col gap-3">
      <div className="flex flex-col gap-1.5">
        <Label htmlFor={`${idp}-name`}>Назва моделі</Label>
        <Input id={`${idp}-name`} value={name} onChange={(e) => setName(e.target.value)} placeholder="напр. Mictrack MT710" />
        <Hint>Як модель називається у виробника. Її бачать власники в списку моделей.</Hint>
      </div>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <div className="flex flex-col gap-1.5">
          <Label htmlFor={`${idp}-type`}>Тип пристрою</Label>
          <select
            id={`${idp}-type`}
            className={SELECT_CLASS}
            value={type}
            disabled={locked > 0}
            onChange={(e) => {
              const t = e.target.value as DeviceType
              setType(t)
              setProtocol(DEFAULT_PROTOCOL_BY_TYPE[t])
            }}
          >
            {Object.values(DeviceType).map((t) => (
              <option key={t} value={t}>
                {TYPE_LABELS[t]}
              </option>
            ))}
          </select>
          <Hint>{TYPE_HINTS[type]}</Hint>
        </div>
        <div className="flex flex-col gap-1.5">
          <Label htmlFor={`${idp}-protocol`}>Протокол</Label>
          <select
            id={`${idp}-protocol`}
            className={SELECT_CLASS}
            value={protocol}
            disabled={locked > 0}
            onChange={(e) => setProtocol(e.target.value as DeviceProtocol)}
          >
            {Object.values(DeviceProtocol).map((p) => (
              <option key={p} value={p}>
                {PROTOCOL_LABELS[p]}
              </option>
            ))}
          </select>
          <Hint>
            «Мова», якою пристрій надсилає дані на наш сервер. Підставляється за типом — змінюйте, лише якщо модель
            «говорить» іншою мовою.
          </Hint>
        </div>
      </div>
      {locked > 0 && (
        <Hint>
          Тип і протокол не змінюються: модель уже використовують пристрої ({locked}). Можна змінити назву або позначити
          модель як непідтримувану.
        </Hint>
      )}
      {editing && (
        <label className="flex items-start gap-2 text-sm">
          <input type="checkbox" className="mt-0.5" checked={isActive} onChange={(e) => setIsActive(e.target.checked)} />
          <span>
            Підтримується
            <span className="block text-xs text-muted-foreground">
              Якщо зняти позначку, нові пристрої цієї моделі не додаватимуться; наявні працюють далі.
            </span>
          </span>
        </label>
      )}
      {error && <p className="text-sm text-red-700">{error}</p>}
      <div className="flex flex-wrap gap-2">
        <Button type="submit" variant={editing ? 'default' : 'outline'} disabled={busy || !name.trim()}>
          {busy && <Loader2 className="animate-spin" />}
          {submitLabel}
        </Button>
        {onCancel && (
          <Button type="button" variant="ghost" onClick={onCancel}>
            Скасувати
          </Button>
        )}
      </div>
    </form>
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

  const [editingId, setEditingId] = useState<string | null>(null)
  const [deleting, setDeleting] = useState<DeviceModelDto | null>(null)
  const [modelNote, setModelNote] = useState<{ id: string; text: string } | null>(null)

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

  async function addModel(v: ModelValues) {
    await adminService.createModel({ name: v.name, type: v.type, protocol: v.protocol })
    await load()
  }

  async function saveModel(m: DeviceModelDto, v: ModelValues) {
    const used = (m.deviceCount ?? 0) > 0
    await adminService.updateModel(m.id, {
      name: v.name,
      isActive: v.isActive,
      ...(!used && { type: v.type, protocol: v.protocol }),
    })
    setEditingId(null)
    await load()
  }

  function askDelete(m: DeviceModelDto) {
    setModelNote(null)
    if ((m.deviceCount ?? 0) > 0) {
      setModelNote({
        id: m.id,
        text: `Модель не можна видалити: її використовують пристрої (${m.deviceCount}). Відкрийте «Змінити» і зніміть позначку «Підтримується» — тоді нові пристрої цієї моделі не додаватимуться.`,
      })
      return
    }
    setDeleting(m)
  }

  async function confirmDelete() {
    if (!deleting) return
    try {
      await adminService.deleteModel(deleting.id)
      await load()
    } catch (err) {
      setModelNote({ id: deleting.id, text: deviceErrorMessage(err, 'Не вдалося видалити модель.') })
    }
  }

  const activeModels = models.filter((m) => m.isActive)

  return (
    <div>
      <div className="max-w-3xl flex flex-col gap-4">
        <div>
          <h1 className="text-2xl font-semibold">Трекери для видачі</h1>
          <p className="text-sm text-muted-foreground">
            Трекери, які платформа видає власникам тварин: власник додає трекер за номером і одноразовим кодом з
            коробки. Тут же — список підтримуваних моделей.
          </p>
          <p className="mt-1 text-sm text-muted-foreground">
            Свої тестові чи дослідницькі пристрої додавайте не тут, а в{' '}
            <Link to="/admin/map" className="font-medium text-zinc-900 underline">
              «Мої пристрої» → «Додати пристрій»
            </Link>
            .
          </p>
        </div>

        {error && <p className="rounded-lg bg-red-50 px-4 py-3 text-sm text-red-700">{error}</p>}
        {issued && <ClaimCodeNotice number={issued.number} result={issued.result} onClose={() => setIssued(null)} />}

        {isAdmin && (
          <Card className="p-4">
            <h2 className="font-semibold">Додати трекер для видачі</h2>
            <p className="mb-3 text-sm text-muted-foreground">
              Налаштований трекер, який ще нікому не належить. Після додавання ви отримаєте одноразовий код — його
              кладуть у коробку разом із номером.
            </p>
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
                <Hint>Від моделі залежать тип і протокол пристрою. Немає потрібної — додайте її нижче, у «Моделі».</Hint>
              </div>
              <div className="flex flex-col gap-1.5">
                <Label htmlFor="free-number">Номер пристрою</Label>
                <Input id="free-number" autoComplete="off" value={number} onChange={(e) => setNumber(e.target.value)} />
                <Hint>
                  Для трекера — IMEI (15 цифр на наклейці або на коробці). Для телефона — Device identifier із
                  застосунку Traccar Client.
                </Hint>
              </div>
              <div className="flex flex-col gap-1.5">
                <Label htmlFor="free-name">Назва (необов’язково)</Label>
                <Input id="free-name" value={name} onChange={(e) => setName(e.target.value)} />
                <Hint>Як пристрій називатиметься у списках. Власник зможе змінити назву після додавання.</Hint>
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
          <div>
            <h2 className="font-semibold">Моделі</h2>
            <p className="text-sm text-muted-foreground">
              Які пристрої вміє приймати наш сервер. Модель визначає тип пристрою і протокол — «мову», якою він
              надсилає дані.
            </p>
          </div>
          <ul className="text-sm divide-y divide-zinc-100">
            {models.map((m) => (
              <li key={m.id} className="py-2 flex flex-col gap-2">
                {editingId === m.id ? (
                  <ModelForm
                    initial={{ name: m.name, type: m.type, protocol: m.protocol, isActive: m.isActive }}
                    locked={m.deviceCount ?? 0}
                    submitLabel="Зберегти"
                    onSubmit={(v) => saveModel(m, v)}
                    onCancel={() => setEditingId(null)}
                  />
                ) : (
                  <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                    <span className="font-medium">{m.name}</span>
                    <span className="text-muted-foreground">
                      {TYPE_LABELS[m.type]} · {PROTOCOL_LABELS[m.protocol] ?? m.protocol}
                      {!m.isActive && ' · не підтримується'}
                      {` · пристроїв: ${m.deviceCount ?? 0}`}
                    </span>
                    {isAdmin && (
                      <span className="ml-auto flex gap-1">
                        <Button
                          variant="ghost"
                          size="sm"
                          onClick={() => {
                            setModelNote(null)
                            setEditingId(m.id)
                          }}
                        >
                          <Pencil /> Змінити
                        </Button>
                        <Button variant="ghost" size="sm" className="text-red-700" onClick={() => askDelete(m)}>
                          <Trash2 /> Видалити
                        </Button>
                      </span>
                    )}
                  </div>
                )}
                {modelNote?.id === m.id && (
                  <p className="rounded-md bg-amber-50 px-3 py-2 text-sm text-amber-900">{modelNote.text}</p>
                )}
              </li>
            ))}
          </ul>
          {isAdmin && (
            <div className="border-t border-zinc-100 pt-3">
              <h3 className="mb-2 text-sm font-semibold">Додати модель</h3>
              <ModelForm submitLabel="Додати модель" onSubmit={addModel} />
            </div>
          )}
        </Card>

        <ConfirmDialog
          open={!!deleting}
          onOpenChange={(o) => !o && setDeleting(null)}
          title={`Видалити модель «${deleting?.name ?? ''}»?`}
          description="Модель зникне з каталогу. Жоден пристрій її не використовує, тож нічого більше не зміниться."
          confirmLabel="Видалити"
          variant="destructive"
          onConfirm={confirmDelete}
        />
      </div>
    </div>
  )
}
