import { useEffect, useState } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { ArrowLeft, Smartphone } from 'lucide-react'
import { DeviceType } from '@pet-care/shared'
import { Button } from '@/components/ui/button'
import PhoneSetupGuide from '@/components/devices/PhoneSetupGuide'
import { devicesService } from '../services/devices.service'

/**
 * Traccar Client setup guide on its own page ([M]). `?device=<id>` = one of the caretaker's
 * phones: its identifier is filled into step 2. Without it, the first own phone is used.
 */
export default function PhoneGuidePage() {
  const [params] = useSearchParams()
  const deviceId = params.get('device')
  const [identifier, setIdentifier] = useState<string | null>(null)
  const [backTo, setBackTo] = useState('/devices')
  const [loaded, setLoaded] = useState(false)

  useEffect(() => {
    let cancelled = false
    const load = deviceId
      ? devicesService.get(deviceId).then((d) => (d.isOwner && d.type === DeviceType.PHONE ? d : null))
      : devicesService.listMine().then((all) => all.find((d) => d.type === DeviceType.PHONE) ?? null)
    load
      .then((phone) => {
        if (cancelled || !phone) return
        setIdentifier(phone.number)
        setBackTo(`/devices/${phone.id}`)
      })
      .catch(() => undefined)
      .finally(() => !cancelled && setLoaded(true))
    return () => {
      cancelled = true
    }
  }, [deviceId])

  return (
    <div className="bg-zinc-50 min-h-[calc(100vh-4rem)]">
      <div className="max-w-lg mx-auto px-4 py-6 flex flex-col gap-4">
        <Link to={backTo} className="inline-flex items-center gap-1 text-sm text-muted-foreground">
          <ArrowLeft className="size-4" /> {backTo === '/devices' ? 'Пристрої' : 'Мій телефон'}
        </Link>
        <div>
          <h1 className="text-2xl font-semibold">Інструкція: телефон для прогулянок</h1>
          <p className="text-sm text-muted-foreground">
            Ваш телефон записує маршрут прогулянки, а власник тварини бачить його наживо — лише поки прогулянка триває.
          </p>
        </div>
        {loaded && !identifier && (
          <Button asChild variant="outline" className="self-start">
            <Link to="/devices/add-phone">
              <Smartphone /> Спершу додайте свій телефон
            </Link>
          </Button>
        )}
        <PhoneSetupGuide identifier={identifier} />
      </div>
    </div>
  )
}
