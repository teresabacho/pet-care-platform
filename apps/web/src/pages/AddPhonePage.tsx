import { useState, type FormEvent } from 'react'
import { Link } from 'react-router-dom'
import { ArrowLeft, Loader2 } from 'lucide-react'
import { Card } from '@/components/ui/card'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { devicesService, type DeviceView } from '../services/devices.service'
import { deviceErrorMessage } from '@/lib/device-labels'
import PhoneSetupGuide from '@/components/devices/PhoneSetupGuide'

/** A random identifier for Traccar Client: "pm" + 10 digits, easy to type on a phone keyboard. */
function randomIdentifier(): string {
  const bytes = new Uint32Array(2)
  crypto.getRandomValues(bytes)
  return `pm${String(bytes[0]).padStart(10, '0').slice(0, 10)}`
}

/**
 * Caretaker: register own phone (Traccar Client app) so the pet owner sees the walk.
 * The identifier is generated here; the same value goes into the app's "Device identifier".
 */
export default function AddPhonePage() {
  const [name, setName] = useState('Мій телефон')
  const [identifier, setIdentifier] = useState(randomIdentifier)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [created, setCreated] = useState<DeviceView | null>(null)

  async function submit(e: FormEvent) {
    e.preventDefault()
    setBusy(true)
    setError(null)
    try {
      setCreated(await devicesService.addPhone(name.trim(), identifier.trim()))
    } catch (err) {
      setError(deviceErrorMessage(err, 'Не вдалося додати телефон.'))
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="bg-zinc-50 min-h-[calc(100vh-4rem)]">
      <div className="max-w-lg mx-auto px-4 py-6 flex flex-col gap-4">
        <Link to="/devices" className="inline-flex items-center gap-1 text-sm text-muted-foreground">
          <ArrowLeft className="size-4" /> Пристрої
        </Link>
        <div>
          <h1 className="text-2xl font-semibold">Додати свій телефон</h1>
          <p className="text-sm text-muted-foreground">
            Телефон доглядальника надсилає точки під час прогулянки. Власник тварини бачить їх лише поки прогулянка
            триває.
          </p>
        </div>

        {!created ? (
          <Card className="p-4">
            <form onSubmit={submit} className="flex flex-col gap-4">
              <div className="flex flex-col gap-1.5">
                <Label htmlFor="phone-name">Назва</Label>
                <Input id="phone-name" value={name} onChange={(e) => setName(e.target.value)} />
              </div>
              <div className="flex flex-col gap-1.5">
                <Label htmlFor="phone-id">Ідентифікатор для Traccar Client</Label>
                <Input
                  id="phone-id"
                  autoComplete="off"
                  value={identifier}
                  onChange={(e) => setIdentifier(e.target.value)}
                  className="font-mono"
                />
                <p className="text-xs text-muted-foreground">
                  Можна залишити цей або вписати той, що вже стоїть у застосунку (латинські літери, цифри, «.», «_»,
                  «-»).
                </p>
              </div>
              {error && <p className="rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700">{error}</p>}
              <Button type="submit" disabled={busy || !name.trim() || identifier.trim().length < 4}>
                {busy && <Loader2 className="animate-spin" />}
                Додати телефон
              </Button>
            </form>
          </Card>
        ) : (
          <Card className="p-4 text-sm text-green-800 bg-green-50">
            Телефон «{created.name}» додано. Тепер налаштуйте застосунок за інструкцією нижче — ідентифікатор уже вписано в крок 2.{' '}
            <Link to={`/devices/${created.id}`} className="font-medium underline">
              Відкрити телефон
            </Link>
          </Card>
        )}

        <PhoneSetupGuide identifier={created?.number ?? (identifier.trim() || null)} />
      </div>
    </div>
  )
}
