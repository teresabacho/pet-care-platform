import { useState, type ReactNode } from 'react'
import { Card } from '@/components/ui/card'
import { cn } from '@/lib/utils'
import { osmandServerUrl } from '@/lib/api-config'
import CopyValue from './CopyValue'

type Platform = 'ios' | 'android'

// Official store pages of Traccar Client (free, by the Traccar project).
const APP_STORE_URL = 'https://apps.apple.com/app/traccar-client/id843156974'
const GOOGLE_PLAY_URL = 'https://play.google.com/store/apps/details?id=org.traccar.client'

/** Recommended Traccar Client settings; the reasons are in the text below. */
const RECOMMENDED_FREQUENCY_SECONDS = 10
const RECOMMENDED_DISTANCE_METERS = 5

function guessPlatform(): Platform {
  if (typeof navigator === 'undefined') return 'ios'
  return /android/i.test(navigator.userAgent) ? 'android' : 'ios'
}

function Step({ n, title, children }: { n: number; title: string; children: ReactNode }) {
  return (
    <li className="flex gap-3">
      <span className="mt-0.5 flex size-6 shrink-0 items-center justify-center rounded-full bg-zinc-900 text-xs font-semibold text-white">
        {n}
      </span>
      <div className="flex min-w-0 flex-1 flex-col gap-2">
        <p className="font-medium">{title}</p>
        <div className="flex flex-col gap-2 text-zinc-700">{children}</div>
      </div>
    </li>
  )
}

/** App setting name as the user sees it in Traccar Client (the app is in English). */
function Field({ children }: { children: ReactNode }) {
  return <b className="whitespace-nowrap">{children}</b>
}

/**
 * Step-by-step setup of Traccar Client for a caretaker ([M]): install, identifier, server
 * address, frequency, location "Always", battery exceptions, start/stop, what "на зв’язку" means.
 * `identifier` = the phone's identifier registered on our site (null = the phone is not added yet).
 */
export default function PhoneSetupGuide({ identifier }: { identifier: string | null }) {
  const [platform, setPlatform] = useState<Platform>(guessPlatform)
  const serverUrl = osmandServerUrl()
  const ios = platform === 'ios'

  return (
    <Card className="p-4 flex flex-col gap-4 text-sm">
      <div className="flex flex-col gap-1">
        <h2 className="text-base font-semibold">Як налаштувати телефон</h2>
        <p className="text-muted-foreground">
          Записувати прогулянку буде безкоштовний застосунок Traccar Client. Налаштування займає 5 хвилин і робиться
          один раз.
        </p>
      </div>

      <div role="tablist" aria-label="Тип телефона" className="grid grid-cols-2 gap-1 rounded-lg bg-zinc-100 p-1">
        {(
          [
            ['ios', 'iPhone'],
            ['android', 'Android'],
          ] as const
        ).map(([value, label]) => (
          <button
            key={value}
            type="button"
            role="tab"
            aria-selected={platform === value}
            onClick={() => setPlatform(value)}
            className={cn(
              'flex items-center justify-center gap-1.5 rounded-md py-2 font-medium transition-colors',
              platform === value ? 'bg-white shadow-sm' : 'text-zinc-600 hover:text-zinc-900',
            )}
          >
            {label}
          </button>
        ))}
      </div>

      <ol className="flex flex-col gap-5">
        <Step n={1} title="Встановіть Traccar Client">
          <p>
            {ios ? (
              <>
                Відкрийте{' '}
                <a href={APP_STORE_URL} target="_blank" rel="noreferrer" className="font-medium underline">
                  Traccar Client в App Store
                </a>{' '}
                і натисніть «Завантажити».
              </>
            ) : (
              <>
                Відкрийте{' '}
                <a href={GOOGLE_PLAY_URL} target="_blank" rel="noreferrer" className="font-medium underline">
                  Traccar Client у Google Play
                </a>{' '}
                і натисніть «Установити».
              </>
            )}{' '}
            Розробник — Anton Tananaev. Застосунок зазвичай англійською, тому нижче назви полів наведено так, як вони
            написані в ньому.
          </p>
        </Step>

        <Step n={2} title="Впишіть ідентифікатор пристрою">
          <p>
            Відкрийте застосунок і знайдіть налаштування (якщо їх не видно одразу — розділ <Field>Settings</Field>). У
            полі <Field>Device identifier</Field> замініть число на ваш ідентифікатор із нашого сайту:
          </p>
          {identifier ? (
            <CopyValue value={identifier} label="Скопіювати ідентифікатор" />
          ) : (
            <p className="rounded-md bg-amber-50 px-3 py-2 text-amber-800">
              Спершу додайте телефон на сторінці «Додати свій телефон» — там з’явиться ваш ідентифікатор.
            </p>
          )}
          <p className="text-xs text-muted-foreground">
            За цим ідентифікатором сервер розуміє, що точки — саме від вашого телефона. Не повідомляйте його стороннім.
          </p>
        </Step>

        <Step n={3} title="Впишіть адресу сервера">
          <p>
            У полі <Field>Server URL</Field> впишіть:
          </p>
          <CopyValue value={serverUrl} label="Скопіювати адресу сервера" />
        </Step>

        <Step n={4} title="Точність і частота">
          <ul className="flex list-disc flex-col gap-1 pl-5">
            <li>
              <Field>Location accuracy</Field> — <b>High</b> (або <b>Highest</b>, якщо є).
            </li>
            <li>
              <Field>Frequency</Field> — <b>{RECOMMENDED_FREQUENCY_SECONDS}</b> (секунд).
            </li>
            <li>
              <Field>Distance</Field> — <b>{RECOMMENDED_DISTANCE_METERS}</b> (метрів), якщо таке поле є.
            </li>
            <li>
              <Field>Offline buffering</Field> — увімкнено: без інтернету точки зберігаються в телефоні й надсилаються
              пізніше.
            </li>
          </ul>
          <p className="text-xs text-muted-foreground">
            Чому {RECOMMENDED_FREQUENCY_SECONDS} секунд: за цей час собака проходить 10–15 метрів, тож маршрут на карті
            виходить точним, а батарея за годинну прогулянку сідає помірно. Рідше (60 с) — заряду менше витрачається,
            але маршрут «зрізає» повороти. Частіше (1–5 с) — батарея сідає помітно швидше, а карта точнішою майже не
            стає.
          </p>
        </Step>

        <Step n={5} title="Дозвольте геолокацію «Завжди»">
          {ios ? (
            <ul className="flex list-disc flex-col gap-1 pl-5">
              <li>
                Коли застосунок спитає про геолокацію, оберіть «Дозволяти під час використання» (Allow While Using
                App), а коли iPhone спитає вдруге — «Змінити на “Завжди”» (Change to Always Allow).
              </li>
              <li>
                Перевірити можна так: Параметри (Settings) → Traccar Client → Локація (Location) → <b>Завжди</b>{' '}
                (Always), і перемикач <b>Точна локація</b> (Precise Location) увімкнено.
              </li>
            </ul>
          ) : (
            <ul className="flex list-disc flex-col gap-1 pl-5">
              <li>
                Коли застосунок спитає про геолокацію, дозвольте її, а потім у налаштуваннях дозволу оберіть{' '}
                <b>«Дозволяти завжди»</b> і увімкніть <b>«Точне місцезнаходження»</b>.
              </li>
              <li>Дозвольте сповіщення: поки йде запис, Android показує сповіщення Traccar Client — так і має бути.</li>
            </ul>
          )}
          <p className="text-xs text-muted-foreground">
            Без «Завжди» точки зупиняються, щойно ви вимкнете екран або відкриєте інший застосунок.
          </p>
        </Step>

        <Step n={6} title="Не давайте телефону «приспати» застосунок">
          {ios ? (
            <ul className="flex list-disc flex-col gap-1 pl-5">
              <li>
                Параметри → Загальні → <b>Фонове оновлення програм</b> (Background App Refresh) — увімкнено, і для
                Traccar Client теж.
              </li>
              <li>
                На час прогулянки вимкніть <b>режим енергозбереження</b> (Low Power Mode, Параметри → Акумулятор): у
                ньому iPhone надсилає точки рідше.
              </li>
              <li>Не закривайте Traccar Client змахуванням угору в перемикачі програм — інакше запис зупиниться.</li>
            </ul>
          ) : (
            <ul className="flex list-disc flex-col gap-1 pl-5">
              <li>
                Налаштування → Додатки → Traccar Client → Акумулятор → <b>«Без обмежень»</b> (на деяких телефонах:
                «Не оптимізувати»).
              </li>
              <li>
                Samsung: Налаштування → Акумулятор → Обмеження фонового використання — приберіть Traccar Client зі
                «сплячих» застосунків. Xiaomi / Redmi: увімкніть <b>Автозапуск</b> для Traccar Client.
              </li>
              <li>На час прогулянки вимкніть режим енергозбереження.</li>
            </ul>
          )}
        </Step>

        <Step n={7} title="Перед прогулянкою — увімкніть, після — вимкніть">
          <p>
            На головному екрані застосунку перемикач <Field>Continuous tracking</Field>: увімкніть його перед виходом, а
            після повернення вимкніть. Поки він увімкнений, телефон надсилає точки.
          </p>
          <p>
            На нашому сайті в замовленні натисніть «Почати прогулянку» — тоді власник бачитиме маршрут наживо.
          </p>
        </Step>

        <Step n={8} title="Перевірте, що все працює">
          <p>
            Увімкніть Continuous tracking і вийдіть надвір на 1–2 хвилини. На сторінці телефона на нашому сайті з’явиться
            «<b>на зв’язку</b>» і час останньої точки.
          </p>
          <ul className="flex list-disc flex-col gap-1 pl-5">
            <li>
              <b>На зв’язку</b> — сервер отримав повідомлення від телефона за останні 5 хвилин.
            </li>
            <li>
              <b>Не на зв’язку</b> — понад 5 хвилин нічого не надходило: Continuous tracking вимкнено, немає інтернету або
              телефон «приспав» застосунок (див. кроки 5–6).
            </li>
            <li>
              Якщо під час прогулянки телефон мовчить довше за кілька хвилин, ви й власник тварини побачите
              попередження на сторінці замовлення.
            </li>
          </ul>
        </Step>
      </ol>
    </Card>
  )
}
