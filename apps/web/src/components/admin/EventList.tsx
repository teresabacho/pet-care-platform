import { Link } from 'react-router-dom'
import { Check } from 'lucide-react'
import type { DeviceEventDto } from '@pet-care/shared'
import { Button } from '@/components/ui/button'
import { EVENT_LABELS, EVENT_TONES, eventDetails } from '@/lib/admin-labels'
import { formatDateTime } from '@/lib/device-labels'
import { cn } from '@/lib/utils'

interface EventListProps {
  events: DeviceEventDto[]
  onRead?: (id: string) => void
  showDevice?: boolean
}

/** Device events: unread ones are bold with a dot; an ongoing one has no end time yet. */
export default function EventList({ events, onRead, showDevice = true }: EventListProps) {
  if (!events.length) return <p className="py-3 text-sm text-muted-foreground">Подій немає.</p>
  return (
    <ul className="divide-y divide-zinc-100">
      {events.map((e) => (
        <li key={e.id} className={cn('flex items-start gap-3 py-2.5', !e.read && 'font-medium')}>
          <span className={cn('mt-1.5 size-2 shrink-0 rounded-full', e.read ? 'bg-transparent' : 'bg-red-500')} />
          <div className="flex min-w-0 flex-1 flex-col gap-0.5">
            <div className="flex flex-wrap items-center gap-2">
              <span className={cn('rounded-full px-2 py-0.5 text-xs', EVENT_TONES[e.type])}>{EVENT_LABELS[e.type]}</span>
              {showDevice && (
                <Link to={`/admin/devices/${e.deviceId}`} className="text-sm underline-offset-2 hover:underline">
                  {e.deviceName}
                </Link>
              )}
              {!e.ownDevice && <span className="text-xs text-muted-foreground">(чужий пристрій)</span>}
            </div>
            <span className="text-xs font-normal text-muted-foreground">
              {formatDateTime(e.startedAt)} — {e.resolvedAt ? formatDateTime(e.resolvedAt) : 'триває'}
              {eventDetails(e) && ` · ${eventDetails(e)}`}
            </span>
          </div>
          {!e.read && onRead && (
            <Button variant="ghost" size="sm" onClick={() => onRead(e.id)} aria-label="Позначити прочитаною">
              <Check />
            </Button>
          )}
        </li>
      ))}
    </ul>
  )
}
