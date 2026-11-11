import type { ReactNode } from 'react'
import type { DeviceStatusDto } from '@pet-care/shared'
import { Battery, Satellite, Wifi, WifiOff } from 'lucide-react'
import { cn } from '@/lib/utils'
import { formatAgo } from '@/lib/device-labels'

function Pill({ className, children }: { className: string; children: ReactNode }) {
  return (
    <span className={cn('inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-xs font-medium', className)}>
      {children}
    </span>
  )
}

/** Compact status for list rows: online, «шукає GPS», battery, last point time. */
export default function DeviceStatusBadges({ status }: { status: DeviceStatusDto }) {
  return (
    <div className="flex flex-wrap items-center gap-1.5">
      {status.online ? (
        <Pill className="bg-green-100 text-green-800">
          <Wifi className="size-3" /> на зв’язку
        </Pill>
      ) : (
        <Pill className="bg-zinc-100 text-zinc-600">
          <WifiOff className="size-3" /> не на зв’язку
        </Pill>
      )}
      {status.waitingForGps && (
        <Pill className="bg-yellow-100 text-yellow-800">
          <Satellite className="size-3" /> шукає GPS
        </Pill>
      )}
      {status.batteryLevel != null && (
        <Pill className={status.batteryLevel <= 20 ? 'bg-red-100 text-red-800' : 'bg-zinc-100 text-zinc-700'}>
          <Battery className="size-3" /> {Math.round(status.batteryLevel)}%
        </Pill>
      )}
      <span className="text-xs text-muted-foreground">остання точка: {formatAgo(status.lastFixAt)}</span>
    </div>
  )
}
