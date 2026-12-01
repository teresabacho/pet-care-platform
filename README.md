# PawMate — Pet Care Platform

**Мова:** Українська | [English](./README.en.md)

Інформаційна система для організації послуг догляду за тваринами з геопросторовим аналізом маршрутів.

> Магістерська дипломна робота на тему «Розробка інформаційної системи для організації послуг догляду за тваринами з геопросторовим аналізом маршрутів».

**Робоча версія:** <https://pawmate.duckdns.org>

PawMate — вебплатформа, де власники тварин знаходять доглядальників (вигул, догляд удома, перетримка, грумінг, візит до ветеринара), бронюють послуги й стежать за прогулянкою наживо. Позиції надходять від GPS-трекера на тварині та від телефона доглядальника через власний GPS-приймач платформи. Треки очищуються, на них знаходяться зупинки, а під час бронювання сервер перевіряє, чи встигне доглядальник доїхати між замовленнями (OSRM). Окремо в репозиторії є дослідження маршрутизації денного графіка доглядальника (жадібний алгоритм і OR-Tools VRPTW).

## Зміст

- [Ключові можливості](#ключові-можливості)
- [Модель трекінгу](#модель-трекінгу)
- [Технологічний стек](#технологічний-стек)
- [Архітектура](#архітектура)
- [Структура репозиторію](#структура-репозиторію)
- [Розгортання](#розгортання)
- [Локальний запуск](#локальний-запуск)
- [Змінні оточення](#змінні-оточення)
- [Тестування](#тестування)
- [Конвенції](#конвенції)

## Ключові можливості

### Маркетплейс послуг

- **Пошук доглядальників** — публічний каталог із фільтрами за типом послуги, місцем і радіусом (PostGIS), ціною та кількістю тварин; карта пропозицій (один маркер на доглядальника).
- **Профілі доглядальників** — біографія, навички, сертифікати, мови, фотогалерея, тарифи з вихідними та святковими днями, доплати за розмір тварини, додаткові послуги, правила скасування для кожного типу послуги.
- **Бронювання** — створення замовлень, двостороннє підтвердження передачі та повернення тварини, розрахунок ціни з урахуванням свят.
- **Перевірка досяжності під час бронювання** — сервер бере найближчі до нового замовлення активні бронювання доглядальника і через OSRM рахує час дороги між ними (за замовчуванням автомобілем) плюс запас. Якщо доглядальник не встигає, API відповідає `409 Conflict` і пише, скільки хвилин бракує. Якщо OSRM недоступний, перевірка пропускається, і бронювання дозволяється.
- **Геокодування** — адреса ↔ точка на карті через OpenStreetMap Nominatim (запити йдуть через API з обмеженням частоти).
- **Відгуки та рейтинги** — один відгук на завершене бронювання, оцінка 1–5.
- **Чат** — особисті повідомлення між власниками й доглядальниками (WebSocket `/chat`).
- **Медіа** — пресайн-URL до MinIO (S3), обробка зображень через `sharp`, спільний реєстр `MediaItem`.
- **Оплата** — заглушка платіжного потоку: замовлення позначається оплаченим без реальних платежів.

### GPS-трекери та телефони

- **Два джерела позицій:**
  - GPS-трекер **Mictrack MT710** (LTE Cat M1) на тварині — протокол `tlt2h` по TCP, порт **5030**;
  - **телефон доглядальника** із застосунком **Traccar Client** — протокол `osmand` по HTTP, порт **5055** (або `https://<host>/osmand`).
- **Власний GPS-приймач** (`modules/devices/receiver/`). Кожен протокол — окремий адаптер (`TcpAdapter` або `HttpAdapter`), який перетворює формат пристрою на спільний формат позиції. Пошук пристрою, очищення і збереження спільні для всіх. **Новий трекер = новий адаптер.** Приймач увімкнено лише при `RECEIVER_ENABLED=1`. На перехідний період можна дублювати сирі повідомлення на сервер Traccar (`RECEIVER_FORWARD_TRACCAR_*`).
- **Команди трекеру** — пресети «Почати прогулянку» (частий режим), «Завершити прогулянку» (енергоощадний режим), «Режим на 60 хв» і довільні команди (лише адміністратор). Команди стоять у черзі й надсилаються, щойно трекер виходить на зв'язок. Відповідь трекера (`…,OK`) позначає команду як підтверджену. Команду без відповіді сервер надсилає повторно (`DEVICE_COMMAND_RESEND_SECONDS`, до 3 спроб), після чого позначає як невдалу.
- **Режим прогулянки автоматично** — коли доглядальник натискає «Почати прогулянку», трекер тварини перемикається в частий режим. Коли прогулянка завершується (кнопкою або разом із бронюванням), трекер повертається в енергоощадний режим, якщо його не використовує інша активна прогулянка.
- **Моделі пристроїв і прив'язка за кодом** — адміністратор додає трекер до каталогу. Система генерує одноразовий код (8 символів, зберігається лише як bcrypt-хеш). Власник прив'язує трекер до своєї тварини за номером пристрою і цим кодом. Невдалі спроби обмежені за кількістю (відповідь `429`).
- **Кабінет пристроїв** (`/devices`) — додавання трекера чи телефона (з інструкцією для iPhone та Android), стан (на зв'язку, заряд, «чекає GPS»), команди, трек за період, тимчасовий доступ для підтримки з журналом переглядів.
- **Правила доступу** — одна чиста функція `decideDeviceAccess` (`modules/devices/access/device-access.policy.ts`) вирішує, хто що може робити з пристроєм:
  - власник — усе, позиції від моменту, коли став власником;
  - доглядальник — стан, пресет-команди і позиції трекера тварини лише поки триває бронювання цієї тварини;
  - власник тварини бачить телефон доглядальника лише під час активної прогулянки;
  - персонал (ADMIN / SUPPORT) бачить стан без координат, а позиції — лише з дозволу власника, і кожен такий перегляд записується в журнал.
- **Події пристроїв** — «не на зв'язку», «низький заряд», «немає GPS», «телефон мовчить під час прогулянки». Сервер перевіряє умови щохвилини.

### Прогулянки та аналіз треків

- **Live-прогулянки** — позиції трекера, телефона доглядальника або браузера потрапляють у прогулянку бронювання і транслюються власнику через WebSocket `/tracking`. Видно, чи надсилає телефон доглядальника дані, а якщо телефон мовчить довше за поріг, показується попередження.
- **Очищення треку** (`modules/devices/analysis/track-cleaning.ts`) — відкидання недійсних фіксів, неможливих координат, повторів часу й фіксів із поганою точністю, а також фільтр швидкості (понад 20 км/год від останньої прийнятої точки). Варіант із медіанним згладжуванням порівнювався в експерименті (`tools/walks-analysis`).
- **Виявлення зупинок** (`stop-detection.ts`) — ST-DBSCAN: дві точки є сусідами, лише якщо близькі і в просторі, і в часі. Кластери розбиваються на окремі візити. Типові параметри: 10 м, щонайменше 30 с, 60 с.
- **Позначки «туалет»** — кнопка під час прогулянки, позначка із виявленої зупинки або імпорт рукописних нотаток. Ці позначки слугують еталоном для оцінювання виявлення зупинок.
- **Геопросторовий аналіз** — PostGIS: довжина маршруту, статистика прогулянки і сесії, геозони (API), перевірки через `ST_DWithin`.

### Дослідження маршрутизації

- **Жадібний розв'язувач** денного маршруту доглядальника з часовими вікнами — `apps/api/src/modules/routing/` (чистий TypeScript без Nest і БД: генератор днів, оцінювання маршруту, клієнт OSRM).
- **Експеримент OR-Tools (VRPTW)** — `tools/routing/ortools/` (Python): одна машина, жорсткий початок вікна, м'які штрафи за запізнення й понаднормовий час, Guided Local Search. Для n ≤ 8 є точний перебір як еталон. Порівняльні таблиці й графіки будує `tools/routing/run-comparison.sh`.

### Адмін-панель

- `/admin` — окремий вхід для персоналу. Облікові записи ADMIN / SUPPORT створюються лише за одноразовим запрошенням (`pnpm admin invite`).
- Розділи: пристрої (стан, трек, експорт CSV, команди), «Трекери для видачі» (моделі, вільні трекери, коди прив'язки, передача), події пристроїв, користувачі, карта.

## Модель трекінгу

Трекінг прогулянок має **чотирирівневу** ієрархію:

```
Booking ─1:1─ TrackingSession ─1:N─ WalkSegment ─1:N─ TrackPoint
(бронювання)  (сесія трекінгу)      (прогулянка)      (точка)
```

- `TrackingSession` — одна на бронювання, від початку до завершення догляду.
- `WalkSegment` — окрема прогулянка в межах сесії. Після завершення в ній зберігаються довжина маршруту (PostGIS `ST_Length`), основне джерело (`TRACKER` > `PHONE` > `BROWSER`) і довжина за кожним джерелом.
- `TrackPoint` — точка з позначкою джерела. Точки без `walk_segment_id` — фонові (тварина вдома між прогулянками), вони зберігаються `BACKGROUND_POINTS_TTL_HOURS` годин. Точки спершу буферизуються в Redis і пакетно записуються в PostgreSQL.

Окремо від бронювань зберігаються **сирі позиції пристроїв** (`device_positions`, geography 4326, унікальні за пристроєм і часом фіксу). З них будуються треки в кабінеті пристроїв і дослідницький аналіз. Під час прогулянки позиції трекера чи телефона учасника бронювання також потрапляють у `TrackPoint` цієї прогулянки.

## Технологічний стек

### Backend (`apps/api`)
- Node.js 20+ · NestJS · TypeScript (strict)
- TypeORM · PostgreSQL 16 + PostGIS · Redis
- JWT (access + refresh) · bcrypt · class-validator
- WebSocket (Socket.IO через `@nestjs/websockets`)
- `@nestjs/schedule` (cron) · `@nestjs/event-emitter` · Swagger
- MinIO (S3-сумісне сховище) · `sharp` · `multer`
- Власний TCP/HTTP-приймач GPS (Node `net` / `http`)
- OSRM (час і відстань по дорогах)

### Frontend (`apps/web`)
- React 18+ · TypeScript (strict) · Vite
- React Router v7 · Zustand · Axios
- Tailwind CSS · shadcn/ui · Leaflet

### Shared (`packages/shared`)
- Спільні типи, enum-и, DTO та константи для backend і frontend

### Дослідницькі інструменти
- Python 3: NumPy, scikit-learn, Matplotlib, pytest (`tools/walks-analysis`)
- Google OR-Tools (`tools/routing/ortools`)

### Інфраструктура
- pnpm workspaces (monorepo) · Docker Compose
- Caddy (HTTPS, Let's Encrypt) · DuckDNS

## Архітектура

Модульний моноліт: уся серверна логіка — в одному NestJS-застосунку, розділеному на модулі.

```
apps/api/src/modules/
├── admin/       — адмін-панель: облікові записи персоналу за запрошенням, пристрої, події, користувачі
├── auth/        — реєстрація, вхід, JWT
├── bookings/    — замовлення, статуси, ціна, перевірка досяжності (reachability/)
├── chat/        — особисті повідомлення (REST + WebSocket /chat)
├── devices/     — трекери й телефони:
│   ├── receiver/   — власний GPS-приймач і протокольні адаптери (tlt2h, osmand)
│   ├── control/    — черга команд, стан пристрою, режим прогулянки
│   ├── access/     — правила доступу (decideDeviceAccess), доступ для підтримки
│   ├── catalog/    — моделі, вільні трекери, коди прив'язки
│   ├── analysis/   — очищення треку, ST-DBSCAN-зупинки
│   ├── events/     — події пристроїв, стан телефона доглядальника
│   └── import/     — імпорт сирих позицій (Traccar API, файли, сервер)
├── geo/         — геопросторовий аналіз (PostGIS), геозони
├── geocoding/   — адреса ↔ точка (Nominatim)
├── media/       — реєстр медіафайлів
├── payments/    — заглушка платіжного потоку
├── pets/        — картки тварин
├── reviews/     — відгуки та рейтинги
├── routing/     — алгоритми маршрутизації (жадібний розв'язувач, OSRM-клієнт)
├── services/    — послуги доглядальника: тарифи, доплати, додатки, правила
├── storage/     — клієнт MinIO/S3
├── tracking/    — сесії, прогулянки, точки, WebSocket /tracking
└── users/       — профілі користувачів і доглядальників, сертифікати, доступність
```

**Комунікація:** REST для CRUD; WebSocket-неймспейси `/tracking` (GPS-стрім) і `/chat`; TCP 5030 і HTTP 5055 — для пристроїв.

**Дані:** repository-патерн; усі геодані — PostGIS `geometry`/`geography`, SRID 4326 (WGS 84), порядок координат `longitude, latitude`.

## Структура репозиторію

```
pet-care-platform/
├── apps/
│   ├── api/                 — NestJS backend (+ src/scripts: CLI для пристроїв і адміністрування)
│   └── web/                 — React frontend
├── packages/
│   └── shared/              — спільні типи, enum-и, DTO
├── tools/
│   ├── gps-emulator/        — емулятор GPS для тестів і демо (WebSocket /tracking)
│   ├── routing/             — експерименти маршрутизації: підготовка OSRM, генератор днів,
│   │   └── ortools/           жадібний алгоритм, порівняння; розв'язувач OR-Tools VRPTW (Python)
│   └── walks-analysis/      — аналіз прогулянок (Python): очищення треку, зупинки, графіки
├── deploy/                  — розгортання на VPS: docker-compose, Caddyfile, Dockerfile, скрипти
├── docker-compose.yml       — локальна інфраструктура: Postgres+PostGIS, Redis, MinIO, OSRM
├── .env.example             — назви змінних оточення з безпечними локальними значеннями
└── pnpm-workspace.yaml
```

## Розгортання

Робоча версія працює на одному VPS (Ubuntu) у Docker Compose (`deploy/docker-compose.yml`):

| Сервіс | Призначення | Доступ ззовні |
|---|---|---|
| `caddy` | HTTPS із сертифікатом Let's Encrypt для домену DuckDNS; віддає сайт, проксіює `/api/*` (REST і Socket.IO), `/osmand*` (телефони) і бакети MinIO | **80, 443** |
| `api` | NestJS API + GPS-приймач | **5030/tcp** (MT710, `tlt2h`), **5055/tcp** (Traccar Client, `osmand`) |
| `postgres` | PostgreSQL 16 + PostGIS | лише внутрішня мережа |
| `redis` | буфер GPS-точок | лише внутрішня мережа |
| `minio` + `minio-init` | S3-сховище медіа (без вебконсолі), створення бакетів | через Caddy |
| `osrm` | OSRM (автомобільний граф) для перевірки досяжності | лише внутрішня мережа |

Скрипти в `deploy/`:
- `setup-server.sh` — одноразова підготовка сервера (swap, Docker, окремий користувач, firewall лише для SSH, 80, 443, 5030, 5055);
- `init-secrets.sh` — генерує файл секретів на сервері з випадковими паролями (у git секретів немає);
- `deploy.sh <ssh-target> <public-host>` — збирає образ API (linux/amd64) і сайт локально (`VITE_API_URL=/api`), копіює їх і підготовлений граф OSRM на сервер і перезапускає стек;
- `send-test-points.mjs` — надсилає синтетичні точки на приймач для перевірки.

## Локальний запуск

### Вимоги

- Node.js 20+, pnpm 10+
- Docker і Docker Compose
- Python 3 (лише для дослідницьких інструментів)

### 1. Залежності

```bash
git clone https://github.com/teresabacho/pet-care-platform.git
cd pet-care-platform
pnpm install
```

### 2. Змінні оточення

```bash
cp .env.example .env
```

Заповніть порожні значення (паролі, JWT-секрети, ключі S3) власними. Опис — у розділі [Змінні оточення](#змінні-оточення).

### 3. Інфраструктура

```bash
docker compose up -d
```

Підніме PostgreSQL+PostGIS (`:5432`), Redis (`:6379`), MinIO (`:9000` API, `:9001` консоль). `minio-init` створить бакети `pet-care-public` і `pet-care-private`.

### 4. (Опційно) OSRM для перевірки досяжності й маршрутизації

```bash
tools/routing/prepare-osrm.sh
docker compose --profile routing up -d osrm osrm-foot
```

Скрипт завантажує дані OpenStreetMap для України з Geofabrik, вирізає район Львова і готує графи для автомобіля й пішохода в `data/osrm/` (не в git). OSRM працює на портах `:5100` (автомобіль) і `:5101` (пішки). Без OSRM бронювання працюють, лише без перевірки досяжності.

### 5. Спільний пакет

```bash
cd packages/shared && pnpm run build
```

Збирайте після кожної зміни в `packages/shared/src/`.

### 6. Backend і frontend

```bash
cd apps/api && pnpm run start:dev    # http://localhost:3000, Swagger: http://localhost:3000/api
```

```bash
cd apps/web && pnpm run dev          # http://localhost:5173
```

Адресу API frontend бере з `VITE_API_URL` (за замовчуванням `http://localhost:3000`).

### 7. CLI для пристроїв і адміністрування

Команди запускаються з кореня репозиторію. Вивід містить лише кількості й час, без координат і повних ідентифікаторів.

```bash
pnpm devices list                                   # зареєстровані пристрої
pnpm devices add --email <user> --type TRACKER --protocol tlt2h --external-id <id> --name <name>
pnpm devices models                                 # моделі в каталозі
pnpm devices free-add --model "Mictrack MT710" --external-id <id>   # вільний трекер + одноразовий код
pnpm devices command --device <name> --type START_WALK|STOP_WALK|WALK_60_MIN
pnpm devices status --device <name>
pnpm devices import-files <file.csv|file.xlsx|folder>               # імпорт сирих позицій
pnpm admin invite --email <e-mail> --role ADMIN|SUPPORT             # запрошення для персоналу
```

На сервері: `docker compose exec api node dist/scripts/devices-cli.js …` і `… admin-cli.js …`.

### 8. (Опційно) GPS-емулятор

```bash
cd tools/gps-emulator && pnpm run start -- --session <trackingSessionId> --scenario park-walk --token <caretakerAccessToken>
```

`--token` — access-токен доглядальника цього бронювання (`POST /auth/login`). Надсилати точки може лише виконавець, підписатися — власник і виконавець. Окремий вбудований емулятор (фейкові точки при «Почати прогулянку») вмикається через `ENABLE_GPS_EMULATOR=1`.

## Змінні оточення

Повний шаблон — у [`.env.example`](./.env.example). Нижче — значення для локальної розробки або значення за замовчуванням. Секрети залишено порожніми.

```bash
# База даних
DB_HOST=localhost
DB_PORT=5432
DB_NAME=petcare
DB_USERNAME=postgres
DB_PASSWORD=

# Redis
REDIS_HOST=localhost
REDIS_PORT=6379
REDIS_DB=0

# JWT
JWT_ACCESS_SECRET=
JWT_REFRESH_SECRET=
JWT_ACCESS_EXPIRATION=15m
JWT_REFRESH_EXPIRATION=7d

# Застосунок
APP_PORT=3000
FRONTEND_URL=http://localhost:5173

# GPS-трекінг
BACKGROUND_POINTS_TTL_HOURS=12
ENABLE_GPS_EMULATOR=0

# Власний GPS-приймач (на сервері RECEIVER_ENABLED=1)
RECEIVER_ENABLED=0
RECEIVER_PORT_TLT2H=5030
RECEIVER_PORT_OSMAND=5055
RECEIVER_FORWARD_TRACCAR_HOST=              # порожньо = не дублювати в Traccar
RECEIVER_FORWARD_TRACCAR_PORT_TLT2H=
RECEIVER_FORWARD_TRACCAR_PORT_OSMAND=

# Команди, доступ і події пристроїв
DEVICE_COMMAND_TTL_HOURS=24
DEVICE_COMMAND_RESEND_SECONDS=45
DEVICE_SUPPORT_GRANT_HOURS=24
DEVICE_EVENTS_ENABLED=1
DEVICE_EVENT_OFFLINE_MINUTES=30
DEVICE_EVENT_LOW_BATTERY_PERCENT=20
DEVICE_EVENT_NO_GPS_MINUTES=15
DEVICE_EVENT_PHONE_SILENT_MINUTES=5
STAFF_INVITE_TTL_HOURS=24

# Імпорт сирих позицій
TRACCAR_URL=https://demo.traccar.org
TRACCAR_TOKEN=
TRACCAR_AUTO_IMPORT=0
EXPORT_TIME_ZONE=Europe/Kyiv                 # часовий пояс файлів експорту без зміщення

# OSRM і перевірка досяжності
OSRM_URL=http://localhost:5100
OSRM_FOOT_URL=http://localhost:5101
OSRM_TIMEOUT_MS=3000
BOOKING_REACHABILITY_CHECK=true
BOOKING_TRAVEL_MODE=car
BOOKING_TRAVEL_BUFFER_MIN=10
BOOKING_TIMEZONE=Europe/Kyiv

# Геокодування (Nominatim)
GEOCODER_URL=https://nominatim.openstreetmap.org
GEOCODER_USER_AGENT=pet-care-platform/0.1 (university prototype)
GEOCODER_COUNTRY_CODES=ua
GEOCODER_MIN_GAP_MS=1100
GEOCODER_TIMEOUT_MS=5000

# Оплата (заглушка)
PAYMENTS_PROVIDER=stub

# MinIO / S3
S3_ENDPOINT=http://localhost:9000
S3_REGION=us-east-1
S3_ACCESS_KEY=
S3_SECRET_KEY=
S3_PUBLIC_BUCKET=pet-care-public
S3_PRIVATE_BUCKET=pet-care-private
S3_PUBLIC_URL_BASE=http://localhost:9000/pet-care-public
S3_PUBLIC_ENDPOINT=                          # порожньо = S3_ENDPOINT
S3_FORCE_PATH_STYLE=true
PRESIGNED_UPLOAD_TTL_SECONDS=900
PRESIGNED_DOWNLOAD_TTL_SECONDS=3600

# Ліміти медіа (байти)
MEDIA_MAX_AVATAR_BYTES=5242880
MEDIA_MAX_CERTIFICATE_BYTES=10485760
MEDIA_MAX_GALLERY_IMAGE_BYTES=10485760
MEDIA_MAX_GALLERY_VIDEO_BYTES=78643200
MEDIA_MAX_REVIEW_IMAGE_BYTES=5242880
MEDIA_MAX_MESSAGE_IMAGE_BYTES=10485760
MEDIA_MAX_MESSAGE_VIDEO_BYTES=104857600
MEDIA_MAX_MESSAGE_DOC_BYTES=20971520

# e2e-тести (окрема БД і окрема БД Redis)
DB_NAME_TEST=petcare_test
REDIS_DB_TEST=1
```

Frontend (`apps/web`, на етапі збірки): `VITE_API_URL`, `VITE_OSMAND_URL` (адреса для Traccar Client; за замовчуванням `<origin>/osmand`), `VITE_MAP_HIDE_LABELS` (`1` — карти без підписів).

## Тестування

```bash
# Unit-тести backend (Jest)
cd apps/api && pnpm run test

# E2E-тести backend: потрібні PostgreSQL і Redis із docker compose.
# Використовують окрему БД petcare_test (DB_NAME_TEST) і Redis DB 1; при першому запуску БД створюється з PostGIS.
cd apps/api && pnpm run test:e2e

# Python: аналіз прогулянок
cd tools/walks-analysis && python3 -m venv .venv && .venv/bin/pip install -r requirements.txt && .venv/bin/python -m pytest -q

# Python: розв'язувач OR-Tools
cd tools/routing/ortools && python3 -m venv .venv && .venv/bin/pip install -r requirements.txt && .venv/bin/python -m pytest -q
```

Поточний стан (листопад 2026):

| Набір | Файлів | Тестів |
|---|---|---|
| Unit (Jest, `apps/api/src`) | 23 | 227 |
| E2E (Jest + реальні PostgreSQL/Redis, `apps/api/test`) | 25 | 345 |
| Python, `tools/walks-analysis` | 5 | 38 |
| Python, `tools/routing/ortools` | 1 | 16 |

Тести використовують лише синтетичні точки та вигадані ідентифікатори пристроїв.

## Конвенції

- TypeScript у strict-режимі; без `any` (за потреби — `unknown`)
- Код, коментарі, назви змінних і git-коміти — англійською; тексти інтерфейсу — українською
- Conventional Commits (`feat:`, `fix:`, `refactor:`, `docs:`, `test:`, `chore:`)
- PostGIS-координати завжди в порядку `longitude, latitude` (SRID 4326)
- Новий тип трекера додається новим протокольним адаптером у `modules/devices/receiver/`

## Автор

Тереза Бачо · магістерська робота
