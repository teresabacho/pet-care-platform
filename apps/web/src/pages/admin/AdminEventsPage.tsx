import { useEffect, useState } from 'react'
import { CheckCheck, Loader2 } from 'lucide-react'
import type { DeviceEventDto } from '@pet-care/shared'
import { Card } from '@/components/ui/card'
import { Button } from '@/components/ui/button'
import EventList from '@/components/admin/EventList'
import { adminService } from '../../services/admin.service'
import { adminErrorMessage } from '@/lib/admin-labels'
import { cn } from '@/lib/utils'

type Scope = 'own' | 'all'

/** Events & notifications: offline, low battery, long without GPS, sitter's phone silent during a walk. */
export default function AdminEventsPage() {
  const [scope, setScope] = useState<Scope>('own')
  const [unreadOnly, setUnreadOnly] = useState(false)
  const [events, setEvents] = useState<DeviceEventDto[] | null>(null)
  const [error, setError] = useState<string | null>(null)

  const [tick, setTick] = useState(0)
  const reload = () => setTick((n) => n + 1)

  useEffect(() => {
    let alive = true
    adminService
      .events({ scope, unreadOnly, limit: 200 })
      .then((e) => {
        if (!alive) return
        setEvents(e)
        setError(null)
      })
      .catch((err) => {
        if (!alive) return
        setError(adminErrorMessage(err, 'Не вдалося завантажити події'))
        setEvents((e) => e ?? [])
      })
    return () => {
      alive = false
    }
  }, [scope, unreadOnly, tick])

  useEffect(() => {
    const t = setInterval(() => setTick((n) => n + 1), 30_000)
    return () => clearInterval(t)
  }, [])

  async function read(id: string) {
    await adminService.markRead([id]).catch(() => undefined)
    reload()
  }

  async function readAll() {
    await adminService.markRead(undefined, scope).catch(() => undefined)
    reload()
  }

  const tab = (value: Scope, label: string) => (
    <button
      onClick={() => setScope(value)}
      className={cn('rounded-md px-3 py-1.5 text-sm', scope === value ? 'bg-zinc-900 text-white' : 'bg-white text-zinc-700 border')}
    >
      {label}
    </button>
  )

  return (
    <div className="flex max-w-4xl flex-col gap-4">
      <div>
        <h1 className="text-2xl font-semibold">Події</h1>
        <p className="text-sm text-muted-foreground">
          Не на зв’язку, низький заряд, довго без GPS, телефон ситера мовчить під час прогулянки. Пороги — у налаштуваннях
          сервера.
        </p>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        {tab('own', 'Мої пристрої')}
        {tab('all', 'Усі пристрої')}
        <label className="ml-2 inline-flex items-center gap-2 text-sm">
          <input type="checkbox" checked={unreadOnly} onChange={(e) => setUnreadOnly(e.target.checked)} />
          лише непрочитані
        </label>
        <Button variant="outline" size="sm" className="ml-auto" onClick={readAll}>
          <CheckCheck /> Прочитати всі
        </Button>
      </div>
      {error && <p className="rounded-lg bg-red-50 px-4 py-3 text-sm text-red-700">{error}</p>}
      <Card className="px-4 py-1">
        {events === null ? <Loader2 className="my-3 size-6 animate-spin text-muted-foreground" /> : <EventList events={events} onRead={read} />}
      </Card>
    </div>
  )
}
