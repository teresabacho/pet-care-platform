import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { ChevronRight, Loader2, Lock, Unlock } from 'lucide-react'
import { AdminDeviceScope, type AdminDeviceDto } from '@pet-care/shared'
import { Card } from '@/components/ui/card'
import DeviceStatusBadges from '@/components/devices/DeviceStatusBadges'
import { adminService } from '../../services/admin.service'
import { adminErrorMessage } from '@/lib/admin-labels'
import { TYPE_LABELS } from '@/lib/device-labels'

/** Other people's devices: technical status only; coordinates only under the owner's grant. */
export default function AdminOthersPage() {
  const [devices, setDevices] = useState<AdminDeviceDto[] | null>(null)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    adminService
      .listDevices(AdminDeviceScope.OTHERS)
      .then(setDevices)
      .catch((err) => {
        setDevices([])
        setError(adminErrorMessage(err, 'Не вдалося завантажити пристрої'))
      })
  }, [])

  return (
    <div className="flex max-w-4xl flex-col gap-4">
      <div>
        <h1 className="text-2xl font-semibold">Чужі пристрої</h1>
        <p className="text-sm text-muted-foreground">
          Лише технічний стан. Координати — тільки коли власник надав доступ підтримці (на 24 год, усе записується).
        </p>
      </div>
      {error && <p className="rounded-lg bg-red-50 px-4 py-3 text-sm text-red-700">{error}</p>}
      {devices === null ? (
        <Loader2 className="size-6 animate-spin text-muted-foreground" />
      ) : devices.length === 0 ? (
        <Card className="p-4 text-sm text-muted-foreground">Інших пристроїв немає.</Card>
      ) : (
        devices.map((d) => (
          <Link key={d.id} to={`/admin/devices/${d.id}`}>
            <Card className="flex items-center gap-3 p-3 hover:bg-zinc-50">
              <div className="flex min-w-0 flex-1 flex-col gap-1">
                <div className="flex flex-wrap items-baseline gap-x-2">
                  <span className="font-medium">{d.name}</span>
                  <span className="text-xs text-muted-foreground">
                    {TYPE_LABELS[d.type]} · {d.model ?? d.protocol} · {d.externalId}
                  </span>
                </div>
                <span className="text-xs text-muted-foreground">{d.ownerEmail}</span>
                <DeviceStatusBadges status={d.status} />
              </div>
              {d.canSeePositions ? (
                <span className="inline-flex items-center gap-1 text-xs text-amber-700" title="Власник надав доступ">
                  <Unlock className="size-4" /> доступ є
                </span>
              ) : (
                <Lock className="size-4 text-zinc-400" aria-label="Координати приховані" />
              )}
              <ChevronRight className="size-4 text-zinc-400" />
            </Card>
          </Link>
        ))
      )}
    </div>
  )
}
