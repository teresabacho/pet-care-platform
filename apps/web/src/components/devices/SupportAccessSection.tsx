import { useCallback, useEffect, useState } from 'react'
import { LifeBuoy, Loader2 } from 'lucide-react'
import {
  DeviceAccessLogAction,
  type DeviceAccessLogEntryDto,
  type DeviceSupportGrantDto,
} from '@pet-care/shared'
import { Card } from '@/components/ui/card'
import { Button } from '@/components/ui/button'
import { devicesService } from '@/services/devices.service'
import { deviceErrorMessage, formatDateTime } from '@/lib/device-labels'

const ACTION_LABELS: Record<DeviceAccessLogAction, string> = {
  [DeviceAccessLogAction.LAST_POSITION]: 'переглянув(-ла) останню точку',
  [DeviceAccessLogAction.TRACK]: 'переглянув(-ла) маршрут',
  [DeviceAccessLogAction.POSITIONS]: 'переглянув(-ла) таблицю точок',
  [DeviceAccessLogAction.EXPORT]: 'завантажив(-ла) точки у CSV',
}

/**
 * Owner only: give platform support 24 h of access to the coordinates, take it back, and see
 * who from support looked at them (the log never holds coordinates).
 */
export default function SupportAccessSection({ deviceId }: { deviceId: string }) {
  const [grants, setGrants] = useState<DeviceSupportGrantDto[] | null>(null)
  const [log, setLog] = useState<DeviceAccessLogEntryDto[]>([])
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const load = useCallback(async () => {
    try {
      const [g, l] = await Promise.all([devicesService.listSupportGrants(deviceId), devicesService.getAccessLog(deviceId)])
      setGrants(g)
      setLog(l)
    } catch (e) {
      setError(deviceErrorMessage(e, 'Не вдалося завантажити доступи підтримки.'))
    }
  }, [deviceId])

  useEffect(() => {
    load()
  }, [load])

  const active = grants?.find((g) => g.active) ?? null

  async function run(action: () => Promise<unknown>) {
    setBusy(true)
    setError(null)
    try {
      await action()
      await load()
    } catch (e) {
      setError(deviceErrorMessage(e))
    } finally {
      setBusy(false)
    }
  }

  return (
    <Card className="p-4 flex flex-col gap-3">
      <h2 className="font-semibold inline-flex items-center gap-2">
        <LifeBuoy className="size-4" /> Доступ підтримки
      </h2>
      <p className="text-sm text-muted-foreground">
        Підтримка завжди бачить лише технічний стан (зв’язок, батарея). Якщо щось не так, ви можете на 24 години
        показати їй і координати. Кожен перегляд записується нижче.
      </p>
      {grants === null && !error ? (
        <Loader2 className="size-5 animate-spin text-muted-foreground" />
      ) : active ? (
        <div className="flex flex-col gap-2 rounded-lg bg-green-50 p-3 text-sm sm:flex-row sm:items-center sm:justify-between">
          <span className="text-green-800">Доступ надано до {formatDateTime(active.expiresAt)}</span>
          <Button variant="outline" size="sm" disabled={busy} onClick={() => run(() => devicesService.revokeSupport(deviceId))}>
            Забрати доступ
          </Button>
        </div>
      ) : (
        <Button className="self-start" disabled={busy} onClick={() => run(() => devicesService.grantSupport(deviceId, 24))}>
          {busy && <Loader2 className="animate-spin" />}
          Надати доступ підтримці на 24 год
        </Button>
      )}
      {error && <p className="text-sm text-red-700">{error}</p>}

      <div className="flex flex-col gap-1">
        <h3 className="text-sm font-medium">Журнал переглядів</h3>
        {log.length === 0 ? (
          <p className="text-sm text-muted-foreground">Підтримка ще не дивилася координати цього пристрою.</p>
        ) : (
          <ul className="flex flex-col divide-y divide-zinc-100 text-sm">
            {log.map((e) => (
              <li key={e.id} className="py-1.5">
                <span className="font-medium">{e.actorName}</span> {ACTION_LABELS[e.action]}
                {e.points > 0 && ` (${e.points} точок)`}
                <span className="block text-xs text-muted-foreground">{formatDateTime(e.createdAt)}</span>
              </li>
            ))}
          </ul>
        )}
      </div>
    </Card>
  )
}
