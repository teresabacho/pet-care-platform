import { useEffect, useState, type FormEvent } from 'react'
import { Link, useNavigate, useSearchParams } from 'react-router-dom'
import { ArrowLeft, Loader2 } from 'lucide-react'
import { Card } from '@/components/ui/card'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { devicesService } from '../services/devices.service'
import { petsService } from '../services/pets.service'
import { deviceErrorMessage } from '@/lib/device-labels'
import type { Pet } from '../types'

const SELECT_CLASS =
  'h-10 w-full rounded-md border border-input bg-background px-3 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring'

/**
 * «Додати трекер»: the number from the sticker + the one-time code from the box.
 * A QR on the box can simply be a link to this page: /devices/add?number=…&code=… prefills both.
 */
export default function AddTrackerPage() {
  const navigate = useNavigate()
  const [params] = useSearchParams()
  const [number, setNumber] = useState(params.get('number') ?? '')
  const [code, setCode] = useState(params.get('code') ?? '')
  const [name, setName] = useState('')
  const [pets, setPets] = useState<Pet[] | null>(null)
  const [petId, setPetId] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    petsService
      .getMyPets()
      .then((p) => {
        setPets(p)
        if (p.length === 1) setPetId(p[0].id)
      })
      .catch(() => setPets([]))
  }, [])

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

        {pets !== null && pets.length === 0 ? (
          <Card className="p-4 text-sm">
            Спершу додайте тваринку, яка носитиме трекер.{' '}
            <Link to="/pets/new" className="font-medium underline">
              Додати тваринку
            </Link>
          </Card>
        ) : (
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
                <select id="pet" className={SELECT_CLASS} value={petId} onChange={(e) => setPetId(e.target.value)}>
                  <option value="">Оберіть тваринку…</option>
                  {(pets ?? []).map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name}
                    </option>
                  ))}
                </select>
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
        )}
      </div>
    </div>
  )
}
