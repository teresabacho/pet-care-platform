import { Link } from 'react-router-dom'
import { AlertTriangle, Smartphone } from 'lucide-react'
import { PhoneLinkState, type PhoneWalkStatusDto } from '@pet-care/shared'
import { cn } from '@/lib/utils'
import { formatAgo } from '@/lib/device-labels'

const STATE_TEXT: Record<PhoneLinkState, string> = {
  [PhoneLinkState.SENDING]: 'на зв’язку — надсилає точки',
  [PhoneLinkState.NOT_SENDING]: 'не на зв’язку — точки не надходять',
  [PhoneLinkState.NEVER]: 'ще не надіслав жодної точки',
  [PhoneLinkState.NO_PHONE]: 'телефон не додано',
}

const STATE_DOT: Record<PhoneLinkState, string> = {
  [PhoneLinkState.SENDING]: 'bg-emerald-500',
  [PhoneLinkState.NOT_SENDING]: 'bg-zinc-400',
  [PhoneLinkState.NEVER]: 'bg-zinc-300',
  [PhoneLinkState.NO_PHONE]: 'bg-zinc-300',
}

interface Props {
  status: PhoneWalkStatusDto
  /** caretaker = the phone's owner (gets setup hints); owner = the pet owner (only during a walk). */
  viewer: 'caretaker' | 'owner'
  /** Phone id for the guide link (caretaker). */
  guideDeviceId?: string | null
  className?: string
}

/** "Phone sends / doesn't send" + the silent-during-walk warning. Times only, no coordinates. */
export default function PhoneLinkStatus({ status, viewer, guideDeviceId, className }: Props) {
  const caretaker = viewer === 'caretaker'
  const walk = !!status.walkStartedAt
  const guideHref = guideDeviceId ? `/devices/phone-guide?device=${guideDeviceId}` : '/devices/phone-guide'

  return (
    <div className={cn('flex flex-col gap-2 text-sm', className)}>
      {status.silentDuringWalk && (
        <div role="alert" className="flex gap-2 rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-amber-900">
          <AlertTriangle className="mt-0.5 size-4 shrink-0" />
          <div className="flex flex-col gap-1">
            <p className="font-medium">
              {status.state === PhoneLinkState.NO_PHONE
                ? caretaker
                  ? 'Прогулянка триває, але телефон для запису не додано'
                  : 'Доглядальник не підключив телефон — маршрут з телефона не записується'
                : caretaker
                  ? `Телефон мовчить уже ${status.silentMinutes} хв, хоча прогулянка триває`
                  : `Телефон доглядальника не надсилає точки вже ${status.silentMinutes} хв`}
            </p>
            {caretaker ? (
              <p>
                Перевірте Traccar Client: перемикач Continuous tracking увімкнено, є інтернет, геолокація дозволена
                «Завжди», режим енергозбереження вимкнено.{' '}
                {status.state === PhoneLinkState.NO_PHONE ? (
                  <Link to="/devices/add-phone" className="font-medium underline">
                    Додати телефон
                  </Link>
                ) : (
                  <Link to={guideHref} className="font-medium underline">
                    Інструкція
                  </Link>
                )}
              </p>
            ) : (
              <p>
                Маршрут на карті може бути неповним. Можливо, зник інтернет або сів телефон; можна написати
                доглядальнику в повідомленнях.
              </p>
            )}
          </div>
        </div>
      )}

      {status.phones.length === 0 ? (
        !status.silentDuringWalk &&
        caretaker && (
          <p className="text-muted-foreground">
            Телефон для прогулянок не додано.{' '}
            <Link to="/devices/add-phone" className="font-medium text-zinc-900 underline">
              Додати свій телефон
            </Link>
          </p>
        )
      ) : (
        <ul className="flex flex-col gap-1.5">
          {status.phones.map((p, i) => (
            <li key={p.deviceId ?? i} className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
              <Smartphone className="size-4 text-zinc-500" />
              <span className="font-medium">{caretaker ? p.name : 'Телефон доглядальника'}</span>
              <span className="inline-flex items-center gap-1.5">
                <span className={cn('inline-block size-2 rounded-full', STATE_DOT[p.state])} />
                {STATE_TEXT[p.state]}
              </span>
              <span className="w-full pl-6 text-xs text-muted-foreground">
                Остання точка: {formatAgo(p.lastPointAt)}
                {p.lastMessageAt && p.lastMessageAt !== p.lastPointAt && ` · останнє повідомлення: ${formatAgo(p.lastMessageAt)}`}
              </span>
            </li>
          ))}
        </ul>
      )}

      {caretaker && status.phones.length > 0 && !walk && status.state !== PhoneLinkState.SENDING && (
        <p className="text-xs text-muted-foreground">
          Поза прогулянкою це нормально: увімкніть Continuous tracking у Traccar Client перед виходом.{' '}
          <Link to={guideHref} className="underline">
            Як налаштувати
          </Link>
        </p>
      )}
      {caretaker && walk && !status.silentDuringWalk && (
        <p className="text-xs text-muted-foreground">
          Якщо телефон мовчатиме понад {status.thresholdMinutes} хв, тут і у власника тварини з’явиться попередження.
        </p>
      )}
    </div>
  )
}
