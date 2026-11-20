import { useState } from 'react'
import { Link } from 'react-router-dom'
import { ChevronRight, Loader2, PawPrint } from 'lucide-react'
import type { DevicePetDto } from '@pet-care/shared'
import { Card } from '@/components/ui/card'
import { Button } from '@/components/ui/button'
import { SPECIES_EMOJI, SPECIES_LABEL, breedDisplay } from '@/lib/pet-display'
import { deviceErrorMessage } from '@/lib/device-labels'
import { petsService } from '@/services/pets.service'
import { devicesService, type DeviceView } from '@/services/devices.service'
import type { Pet } from '@/types'

const SELECT_CLASS =
  'h-10 w-full rounded-md border border-input bg-background px-3 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring'

export function PetAvatar({ pet, size = 'size-14' }: { pet: Pick<DevicePetDto, 'name' | 'species' | 'photoUrl'>; size?: string }) {
  const emoji = SPECIES_EMOJI[(pet.species ?? 'other').toLowerCase()] ?? '🐾'
  return (
    <div className={`${size} shrink-0 overflow-hidden rounded-full bg-zinc-100 flex items-center justify-center text-2xl`}>
      {pet.photoUrl ? <img src={pet.photoUrl} alt={pet.name} className="size-full object-cover" /> : emoji}
    </div>
  )
}

/** «На тварині»: which pet wears the tracker, with a link to its page; the owner may move it to another pet. */
export default function DevicePetCard({ device, onChanged }: { device: DeviceView; onChanged: (d: DeviceView) => void }) {
  const [editing, setEditing] = useState(false)
  const [pets, setPets] = useState<Pet[] | null>(null)
  const [petId, setPetId] = useState(device.petId ?? '')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const pet = device.pet

  function startEditing() {
    setEditing(true)
    setError(null)
    setPetId(device.petId ?? '')
    if (pets === null) petsService.getMyPets().then(setPets).catch(() => setPets([]))
  }

  async function save() {
    setBusy(true)
    setError(null)
    try {
      onChanged(await devicesService.changePet(device.id, petId))
      setEditing(false)
    } catch (e) {
      setError(deviceErrorMessage(e, 'Не вдалося змінити тварину.'))
    } finally {
      setBusy(false)
    }
  }

  const speciesKey = (pet?.species ?? 'other').toLowerCase()
  const subtitle = pet ? [SPECIES_LABEL[speciesKey] ?? 'Тваринка', breedDisplay(pet.breed)].filter(Boolean).join(' · ') : ''

  return (
    <Card className="p-4 flex flex-col gap-3">
      <div className="flex items-center justify-between gap-2">
        <h2 className="font-semibold">На тварині</h2>
        {device.isOwner && !editing && (
          <Button variant="outline" size="sm" onClick={startEditing}>
            Змінити тварину
          </Button>
        )}
      </div>

      {pet ? (
        <Link
          to={`/pets/${pet.id}`}
          className="flex items-center gap-3 rounded-lg border border-zinc-200 p-3 hover:border-zinc-400 transition-colors"
        >
          <PetAvatar pet={pet} />
          <div className="min-w-0 flex-1">
            <p className="font-medium truncate">{pet.name}</p>
            <p className="text-sm text-muted-foreground truncate">{subtitle}</p>
          </div>
          <span className="hidden sm:inline text-sm text-muted-foreground">Профіль тварини</span>
          <ChevronRight className="size-4 text-zinc-400 shrink-0" />
        </Link>
      ) : (
        <p className="flex items-center gap-2 text-sm text-muted-foreground">
          <PawPrint className="size-4" /> Трекер зараз не прив’язаний до тварини.
        </p>
      )}

      {editing && (
        <div className="flex flex-col gap-2 border-t border-zinc-100 pt-3">
          <label htmlFor="device-pet" className="text-sm font-medium">
            Хто носитиме трекер
          </label>
          {pets === null ? (
            <p className="text-sm text-muted-foreground">Завантажуємо ваших тварин…</p>
          ) : (
            <select id="device-pet" className={SELECT_CLASS} value={petId} onChange={(e) => setPetId(e.target.value)}>
              <option value="" disabled>
                Оберіть тваринку…
              </option>
              {pets.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
          )}
          <p className="text-xs text-muted-foreground">
            Під час прогулянки змінити тварину не можна. Якщо тварина зараз у доглядальника, після зміни він більше
            не бачитиме цей трекер.
          </p>
          {error && <p className="rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700">{error}</p>}
          <div className="flex gap-2">
            <Button onClick={save} disabled={busy || !petId || petId === device.petId}>
              {busy && <Loader2 className="animate-spin" />}
              Зберегти
            </Button>
            <Button variant="ghost" onClick={() => setEditing(false)} disabled={busy}>
              Скасувати
            </Button>
          </div>
        </div>
      )}
    </Card>
  )
}
