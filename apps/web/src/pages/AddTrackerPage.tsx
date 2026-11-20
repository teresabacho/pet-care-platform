import { useEffect, useState, type FormEvent } from 'react'
import { Link, useNavigate, useSearchParams } from 'react-router-dom'
import { ArrowLeft, Loader2, PawPrint, Plus } from 'lucide-react'
import { Card } from '@/components/ui/card'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { devicesService } from '../services/devices.service'
import { petsService } from '../services/pets.service'
import { deviceErrorMessage } from '@/lib/device-labels'
import type { Pet } from '../types'

// What the user typed survives a trip to «Додати тварину» and back (this tab only, never in the URL).
const DRAFT_KEY = 'add-tracker-draft'
const ADD_PET_HREF = `/pets/new?redirect=${encodeURIComponent('/devices/add')}`

interface Draft {
  number: string
  code: string
  name: string
}

function takeDraft(): Draft | null {
  try {
    const raw = sessionStorage.getItem(DRAFT_KEY)
    sessionStorage.removeItem(DRAFT_KEY)
    return raw ? (JSON.parse(raw) as Draft) : null
  } catch {
    return null
  }
}

function saveDraft(d: Draft): void {
  try {
    sessionStorage.setItem(DRAFT_KEY, JSON.stringify(d))
  } catch {
    /* storage unavailable: the user retypes */
  }
}

const SELECT_CLASS =
  'h-10 w-full rounded-md border border-input bg-background px-3 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring'

/**
 * «Додати трекер»: the number from the sticker + the one-time code from the box.
 * A QR on the box can simply be a link to this page: /devices/add?number=…&code=… prefills both.
 */
export default function AddTrackerPage() {
  const navigate = useNavigate()
  const [params] = useSearchParams()
  const [draft] = useState(takeDraft)
  const newPetId = params.get('newPetId')
  const [number, setNumber] = useState(params.get('number') ?? draft?.number ?? '')
  const [code, setCode] = useState(params.get('code') ?? draft?.code ?? '')
  const [name, setName] = useState(draft?.name ?? '')
  const [pets, setPets] = useState<Pet[] | null>(null)
  const [petId, setPetId] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    petsService
      .getMyPets()
      .then((p) => {
        setPets(p)
        // Just added on «Додати тварину» → preselected; a single pet → preselected too.
        if (newPetId && p.some((x) => x.id === newPetId)) setPetId(newPetId)
        else if (p.length === 1) setPetId(p[0].id)
      })
      .catch(() => setPets([]))
  }, [newPetId])

  function goAddPet() {
    saveDraft({ number, code, name })
    navigate(ADD_PET_HREF)
  }

  async function submit(e: FormEvent) {
    e.preventDefault()
    setBusy(true)
    setError(null)
    try {
      const device = await devicesService.claim({
        externalId: number.trim(),
        claimCode: code.trim(),
        petId,
        name: name.trim() || undefined,
      })
      navigate(`/devices/${device.id}`)
    } catch (err) {
      setError(deviceErrorMessage(err, 'Невірний номер або код. Перевірте й спробуйте ще раз.'))
    } finally {
      setBusy(false)
    }
  }

  const canSubmit = number.trim().length >= 4 && code.trim().length >= 8 && !!petId && !busy

  return (
    <div className="bg-zinc-50 min-h-[calc(100vh-4rem)]">
      <div className="max-w-lg mx-auto px-4 py-6 flex flex-col gap-4">
        <Link to="/devices" className="inline-flex items-center gap-1 text-sm text-muted-foreground">
          <ArrowLeft className="size-4" /> Пристрої
        </Link>
        <div>
          <h1 className="text-2xl font-semibold">Додати трекер</h1>
          <p className="text-sm text-muted-foreground">
            Номер (IMEI) надруковано на наклейці трекера, одноразовий код — у коробці.
          </p>
        </div>

          <Card className="p-4">
            <form onSubmit={submit} className="flex flex-col gap-4">
              <div className="flex flex-col gap-1.5">
                <Label htmlFor="number">Номер трекера</Label>
                <Input
                  id="number"
                  inputMode="text"
                  autoComplete="off"
                  value={number}
                  onChange={(e) => setNumber(e.target.value)}
                  placeholder="15 цифр з наклейки"
                />
              </div>
              <div className="flex flex-col gap-1.5">
                <Label htmlFor="code">Код з коробки</Label>
                <Input
                  id="code"
                  autoComplete="off"
                  autoCapitalize="characters"
                  value={code}
                  onChange={(e) => setCode(e.target.value.toUpperCase())}
                  placeholder="XXXX-XXXX"
                  className="font-mono tracking-wider"
                />
              </div>
              <div className="flex flex-col gap-1.5">
                <Label htmlFor="pet">Хто носитиме трекер</Label>
                {pets === null ? (
                  <p className="text-sm text-muted-foreground">Завантажуємо ваших тварин…</p>
                ) : pets.length === 0 ? (
                  <div className="flex flex-col items-start gap-3 rounded-lg border border-dashed border-zinc-300 bg-zinc-50 p-4">
                    <div className="flex items-start gap-3">
                      <PawPrint className="mt-0.5 size-5 shrink-0 text-zinc-500" />
                      <p className="text-sm">
                        У вас ще немає жодної тваринки. Трекер носить тварина, тож спершу додайте її — номер і код, які
                        ви вже ввели, збережуться.
                      </p>
                    </div>
                    <Button type="button" variant="outline" onClick={goAddPet}>
                      <Plus /> Додати тварину
                    </Button>
                  </div>
                ) : (
                  <>
                    <select id="pet" className={SELECT_CLASS} value={petId} onChange={(e) => setPetId(e.target.value)}>
                      <option value="">Оберіть тваринку…</option>
                      {pets.map((p) => (
                        <option key={p.id} value={p.id}>
                          {p.name}
                        </option>
                      ))}
                    </select>
                    <button
                      type="button"
                      onClick={goAddPet}
                      className="self-start inline-flex items-center gap-1 text-sm text-zinc-700 underline hover:text-zinc-900"
                    >
                      <Plus className="size-3.5" /> Немає потрібної? Додати тварину
                    </button>
                  </>
                )}
              </div>
              <div className="flex flex-col gap-1.5">
                <Label htmlFor="name">Назва (необов’язково)</Label>
                <Input id="name" value={name} onChange={(e) => setName(e.target.value)} placeholder="Напр. Нашийник Рекса" />
              </div>
              {error && <p className="rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700">{error}</p>}
              <Button type="submit" disabled={!canSubmit}>
                {busy && <Loader2 className="animate-spin" />}
                Додати
              </Button>
            </form>
          </Card>
      </div>
    </div>
  )
}
