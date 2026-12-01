# PawMate — Pet Care Platform

**Language:** English | [Українська](./README.md)

An information system for organising pet-care services with geospatial route analysis.

> Master's thesis: "Development of an information system for organising pet-care services with geospatial route analysis."

**Live site:** <https://pawmate.duckdns.org>

PawMate is a web platform where pet owners find caretakers (dog-walking, pet-sitting at home, boarding, grooming, vet visits), book services and follow a walk live. Positions come from a GPS tracker on the pet and from the caretaker's phone, through the platform's own GPS receiver. Tracks are cleaned, stops are detected on them, and when a booking is made the server checks whether the caretaker can get from one booking to the next in time (OSRM). The repository also contains research on routing a caretaker's day (a greedy solver and an OR-Tools VRPTW experiment).

## Contents

- [Key features](#key-features)
- [Tracking model](#tracking-model)
- [Tech stack](#tech-stack)
- [Architecture](#architecture)
- [Repository structure](#repository-structure)
- [Deployment](#deployment)
- [Local setup](#local-setup)
- [Environment variables](#environment-variables)
- [Testing](#testing)
- [Conventions](#conventions)

## Key features

### Service marketplace

- **Caretaker search** — public catalogue with filters by service type, place and radius (PostGIS), price and number of pets; offers on a map (one marker per caretaker).
- **Caretaker profiles** — bio, skills, certificates, languages, photo gallery, rates with weekend and holiday days, pet-size surcharges, add-on services, cancellation policy per service type.
- **Bookings** — order creation, two-sided confirmation of handover and return, price calculation that accounts for public holidays.
- **Reachability check on booking** — the server takes the caretaker's active bookings right before and after the new one and asks OSRM for the travel time between them (by car by default) plus a buffer. If the caretaker cannot make it, the API answers `409 Conflict` and says how many minutes are missing. If OSRM is unavailable, the check is skipped and the booking is allowed.
- **Geocoding** — address ↔ map point via OpenStreetMap Nominatim (requests go through the API, rate-limited).
- **Reviews & ratings** — one review per completed booking, 1–5 stars.
- **Chat** — direct messages between owners and caretakers (WebSocket `/chat`).
- **Media** — presigned URLs to MinIO (S3), image processing with `sharp`, a shared `MediaItem` registry.
- **Payments** — a stub payment flow: the booking is marked as paid without real payments.

### GPS trackers and phones

- **Two position sources:**
  - a **Mictrack MT710** GPS tracker (LTE Cat M1) on the pet — protocol `tlt2h` over TCP, port **5030**;
  - the **caretaker's phone** with the **Traccar Client** app — protocol `osmand` over HTTP, port **5055** (or `https://<host>/osmand`).
- **Own GPS receiver** (`modules/devices/receiver/`). Each protocol is a separate adapter (`TcpAdapter` or `HttpAdapter`) that turns the device's wire format into one common position format. Device lookup, cleaning and storage are shared. **New tracker = new adapter.** The receiver runs only with `RECEIVER_ENABLED=1`. For a transition period, raw messages can be copied to a Traccar server (`RECEIVER_FORWARD_TRACCAR_*`).
- **Tracker commands** — presets "Start walk" (frequent reporting), "End walk" (power-saving mode), "60-minute mode" and custom commands (admin only). Commands are queued and written as soon as the tracker connects. The tracker's reply (`…,OK`) marks a command as acknowledged. A command with no reply is written again (`DEVICE_COMMAND_RESEND_SECONDS`, up to 3 attempts) and then marked as failed.
- **Automatic walk mode** — when the caretaker presses "Start walk", the pet's tracker switches to frequent reporting. When the walk ends (by the button or together with the booking), the tracker goes back to power-saving mode, unless another active walk still uses it.
- **Device models and claiming by code** — an admin adds a tracker to the catalogue. The system generates a one-time code (8 characters, stored only as a bcrypt hash). The owner links the tracker to their pet with the device number and this code. Failed attempts are rate-limited (`429`).
- **Device cabinet** (`/devices`) — add a tracker or a phone (with a setup guide for iPhone and Android), status (online, battery, "waiting for GPS"), commands, track for a period, temporary support access with an access log.
- **Access rules** — one pure function `decideDeviceAccess` (`modules/devices/access/device-access.policy.ts`) decides who may do what with a device:
  - the owner — everything, positions from the moment they became the owner;
  - the caretaker — status, preset commands and the pet tracker's positions only while a booking of that pet is in progress;
  - the pet owner sees the caretaker's phone only during an active walk;
  - staff (ADMIN / SUPPORT) see status without coordinates, and positions only with the owner's permission; every such read is logged.
- **Device events** — "offline", "low battery", "no GPS fix", "phone silent during a walk". The server checks the conditions every minute.

### Walks and track analysis

- **Live walks** — positions from the tracker, the caretaker's phone or the browser go into the booking's walk and stream to the owner over WebSocket `/tracking`. The owner sees whether the caretaker's phone is sending data; if the phone is silent longer than a threshold, a warning is shown.
- **Track cleaning** (`modules/devices/analysis/track-cleaning.ts`) — drops invalid fixes, impossible coordinates, repeated timestamps and fixes with poor accuracy, plus a speed filter (over 20 km/h from the last accepted point). A median-smoothing variant was compared in an experiment (`tools/walks-analysis`).
- **Stop detection** (`stop-detection.ts`) — ST-DBSCAN: two points are neighbours only if they are close both in space and in time. Clusters are split into separate visits. Default parameters: 10 m, at least 30 s, 60 s.
- **"Toilet" marks** — a button during the walk, a mark created from a detected stop, or imported hand-written notes. These marks serve as ground truth for evaluating stop detection.
- **Geospatial analysis** — PostGIS: route length, walk and session statistics, geofences (API), checks via `ST_DWithin`.

### Routing research

- **Greedy solver** for a caretaker's day route with time windows — `apps/api/src/modules/routing/` (pure TypeScript without Nest or a DB: day generator, route evaluation, OSRM client).
- **OR-Tools experiment (VRPTW)** — `tools/routing/ortools/` (Python): one vehicle, hard window start, soft penalties for lateness and overtime, Guided Local Search. For n ≤ 8 an exact enumeration serves as a reference. `tools/routing/run-comparison.sh` builds the comparison tables and charts.

### Admin panel

- `/admin` — a separate sign-in for staff. ADMIN / SUPPORT accounts are created only through a one-time invite (`pnpm admin invite`).
- Sections: devices (status, track, CSV export, commands), "Trackers for issuing" (models, free trackers, claim codes, transfer), device events, users, map.

## Tracking model

Walk tracking has a **four-level** hierarchy:

```
Booking ─1:1─ TrackingSession ─1:N─ WalkSegment ─1:N─ TrackPoint
(booking)     (tracking session)    (walk)            (point)
```

- `TrackingSession` — one per booking, from the start to the end of the care period.
- `WalkSegment` — a single walk within the session. On completion it stores the route length (PostGIS `ST_Length`), the main source (`TRACKER` > `PHONE` > `BROWSER`) and the length per source.
- `TrackPoint` — a point tagged with its source. Points without `walk_segment_id` are background points (the pet at home between walks) and are kept for `BACKGROUND_POINTS_TTL_HOURS` hours. Points are buffered in Redis first and batch-inserted into PostgreSQL.

**Raw device positions** are stored separately from bookings (`device_positions`, geography 4326, unique per device and fix time). They feed the device cabinet tracks and the research analysis. During a walk, positions of the booking participants' tracker or phone also go into that walk's `TrackPoint` rows.

## Tech stack

### Backend (`apps/api`)
- Node.js 20+ · NestJS · TypeScript (strict)
- TypeORM · PostgreSQL 16 + PostGIS · Redis
- JWT (access + refresh) · bcrypt · class-validator
- WebSocket (Socket.IO via `@nestjs/websockets`)
- `@nestjs/schedule` (cron) · `@nestjs/event-emitter` · Swagger
- MinIO (S3-compatible storage) · `sharp` · `multer`
- Own TCP/HTTP GPS receiver (Node `net` / `http`)
- OSRM (road travel time and distance)

### Frontend (`apps/web`)
- React 18+ · TypeScript (strict) · Vite
- React Router v7 · Zustand · Axios
- Tailwind CSS · shadcn/ui · Leaflet

### Shared (`packages/shared`)
- Shared types, enums, DTOs and constants for backend and frontend

### Research tools
- Python 3: NumPy, scikit-learn, Matplotlib, pytest (`tools/walks-analysis`)
- Google OR-Tools (`tools/routing/ortools`)

### Infrastructure
- pnpm workspaces (monorepo) · Docker Compose
- Caddy (HTTPS, Let's Encrypt) · DuckDNS

## Architecture

A modular monolith: all server logic lives in one NestJS application split into modules.

```
apps/api/src/modules/
├── admin/       — admin panel: invite-only staff accounts, devices, events, users
├── auth/        — registration, sign-in, JWT
├── bookings/    — orders, statuses, pricing, reachability check (reachability/)
├── chat/        — direct messages (REST + WebSocket /chat)
├── devices/     — trackers and phones:
│   ├── receiver/   — own GPS receiver and protocol adapters (tlt2h, osmand)
│   ├── control/    — command queue, device state, walk mode
│   ├── access/     — access rules (decideDeviceAccess), support access
│   ├── catalog/    — models, free trackers, claim codes
│   ├── analysis/   — track cleaning, ST-DBSCAN stops
│   ├── events/     — device events, caretaker phone status
│   └── import/     — raw position import (Traccar API, files, server)
├── geo/         — geospatial analysis (PostGIS), geofences
├── geocoding/   — address ↔ point (Nominatim)
├── media/       — media file registry
├── payments/    — stub payment flow
├── pets/        — pet cards
├── reviews/     — reviews and ratings
├── routing/     — routing algorithms (greedy solver, OSRM client)
├── services/    — caretaker services: rates, surcharges, add-ons, policies
├── storage/     — MinIO/S3 client
├── tracking/    — sessions, walks, points, WebSocket /tracking
└── users/       — user and caretaker profiles, certificates, availability
```

**Communication:** REST for CRUD; WebSocket namespaces `/tracking` (GPS stream) and `/chat`; TCP 5030 and HTTP 5055 for devices.

**Data:** repository pattern; all geodata as PostGIS `geometry`/`geography`, SRID 4326 (WGS 84), coordinate order `longitude, latitude`.

## Repository structure

```
pet-care-platform/
├── apps/
│   ├── api/                 — NestJS backend (+ src/scripts: device and admin CLIs)
│   └── web/                 — React frontend
├── packages/
│   └── shared/              — shared types, enums, DTOs
├── tools/
│   ├── gps-emulator/        — GPS emulator for tests and demos (WebSocket /tracking)
│   ├── routing/             — routing experiments: OSRM preparation, day generator,
│   │   └── ortools/           greedy runs, comparison; OR-Tools VRPTW solver (Python)
│   └── walks-analysis/      — walk analysis (Python): track cleaning, stops, charts
├── deploy/                  — VPS deployment: docker-compose, Caddyfile, Dockerfile, scripts
├── docker-compose.yml       — local infrastructure: Postgres+PostGIS, Redis, MinIO, OSRM
├── .env.example             — environment variable names with safe local values
└── pnpm-workspace.yaml
```

## Deployment

The live site runs on one VPS (Ubuntu) with Docker Compose (`deploy/docker-compose.yml`):

| Service | Purpose | Public access |
|---|---|---|
| `caddy` | HTTPS with a Let's Encrypt certificate for the DuckDNS domain; serves the site, proxies `/api/*` (REST and Socket.IO), `/osmand*` (phones) and the MinIO buckets | **80, 443** |
| `api` | NestJS API + GPS receiver | **5030/tcp** (MT710, `tlt2h`), **5055/tcp** (Traccar Client, `osmand`) |
| `postgres` | PostgreSQL 16 + PostGIS | internal network only |
| `redis` | GPS point buffer | internal network only |
| `minio` + `minio-init` | S3 media storage (no web console), bucket creation | through Caddy |
| `osrm` | OSRM (car graph) for the reachability check | internal network only |

Scripts in `deploy/`:
- `setup-server.sh` — one-time server preparation (swap, Docker, a dedicated user, firewall open only for SSH, 80, 443, 5030, 5055);
- `init-secrets.sh` — generates the secrets file on the server with random passwords (no secrets in git);
- `deploy.sh <ssh-target> <public-host>` — builds the API image (linux/amd64) and the site locally (`VITE_API_URL=/api`), copies them and the prepared OSRM graph to the server and restarts the stack;
- `send-test-points.mjs` — sends synthetic points to the receiver for a check.

## Local setup

### Requirements

- Node.js 20+, pnpm 10+
- Docker and Docker Compose
- Python 3 (only for the research tools)

### 1. Dependencies

```bash
git clone https://github.com/teresabacho/pet-care-platform.git
cd pet-care-platform
pnpm install
```

### 2. Environment variables

```bash
cp .env.example .env
```

Fill in the empty values (passwords, JWT secrets, S3 keys) with your own. See [Environment variables](#environment-variables).

### 3. Infrastructure

```bash
docker compose up -d
```

Starts PostgreSQL+PostGIS (`:5432`), Redis (`:6379`), MinIO (`:9000` API, `:9001` console). `minio-init` creates the `pet-care-public` and `pet-care-private` buckets.

### 4. (Optional) OSRM for the reachability check and routing

```bash
tools/routing/prepare-osrm.sh
docker compose --profile routing up -d osrm osrm-foot
```

The script downloads OpenStreetMap data for Ukraine from Geofabrik, cuts out the Lviv area and prepares car and foot graphs in `data/osrm/` (not in git). OSRM listens on `:5100` (car) and `:5101` (foot). Without OSRM bookings still work, just without the reachability check.

### 5. Shared package

```bash
cd packages/shared && pnpm run build
```

Rebuild after every change in `packages/shared/src/`.

### 6. Backend and frontend

```bash
cd apps/api && pnpm run start:dev    # http://localhost:3000, Swagger: http://localhost:3000/api
```

```bash
cd apps/web && pnpm run dev          # http://localhost:5173
```

The frontend takes the API address from `VITE_API_URL` (default `http://localhost:3000`).

### 7. Device and admin CLIs

Run from the repository root. Output contains counts and times only, never coordinates or full identifiers.

```bash
pnpm devices list                                   # registered devices
pnpm devices add --email <user> --type TRACKER --protocol tlt2h --external-id <id> --name <name>
pnpm devices models                                 # catalogue models
pnpm devices free-add --model "Mictrack MT710" --external-id <id>   # free tracker + one-time code
pnpm devices command --device <name> --type START_WALK|STOP_WALK|WALK_60_MIN
pnpm devices status --device <name>
pnpm devices import-files <file.csv|file.xlsx|folder>               # raw position import
pnpm admin invite --email <e-mail> --role ADMIN|SUPPORT             # staff invite
```

On the server: `docker compose exec api node dist/scripts/devices-cli.js …` and `… admin-cli.js …`.

### 8. (Optional) GPS emulator

```bash
cd tools/gps-emulator && pnpm run start -- --session <trackingSessionId> --scenario park-walk --token <caretakerAccessToken>
```

`--token` is the access token of the booking's caretaker (`POST /auth/login`). Only the caretaker may send points; the owner and the caretaker may subscribe. A separate in-app emulator (fake points on "Start walk") is enabled with `ENABLE_GPS_EMULATOR=1`.

## Environment variables

The full template is [`.env.example`](./.env.example). Below are local development values or defaults. Secrets are left empty.

```bash
# Database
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

# App
APP_PORT=3000
FRONTEND_URL=http://localhost:5173

# GPS tracking
BACKGROUND_POINTS_TTL_HOURS=12
ENABLE_GPS_EMULATOR=0

# Own GPS receiver (RECEIVER_ENABLED=1 on the server)
RECEIVER_ENABLED=0
RECEIVER_PORT_TLT2H=5030
RECEIVER_PORT_OSMAND=5055
RECEIVER_FORWARD_TRACCAR_HOST=              # empty = no copy to Traccar
RECEIVER_FORWARD_TRACCAR_PORT_TLT2H=
RECEIVER_FORWARD_TRACCAR_PORT_OSMAND=

# Device commands, access and events
DEVICE_COMMAND_TTL_HOURS=24
DEVICE_COMMAND_RESEND_SECONDS=45
DEVICE_SUPPORT_GRANT_HOURS=24
DEVICE_EVENTS_ENABLED=1
DEVICE_EVENT_OFFLINE_MINUTES=30
DEVICE_EVENT_LOW_BATTERY_PERCENT=20
DEVICE_EVENT_NO_GPS_MINUTES=15
DEVICE_EVENT_PHONE_SILENT_MINUTES=5
STAFF_INVITE_TTL_HOURS=24

# Raw position import
TRACCAR_URL=https://demo.traccar.org
TRACCAR_TOKEN=
TRACCAR_AUTO_IMPORT=0
EXPORT_TIME_ZONE=Europe/Kyiv                 # time zone of export files without an offset

# OSRM and reachability check
OSRM_URL=http://localhost:5100
OSRM_FOOT_URL=http://localhost:5101
OSRM_TIMEOUT_MS=3000
BOOKING_REACHABILITY_CHECK=true
BOOKING_TRAVEL_MODE=car
BOOKING_TRAVEL_BUFFER_MIN=10
BOOKING_TIMEZONE=Europe/Kyiv

# Geocoding (Nominatim)
GEOCODER_URL=https://nominatim.openstreetmap.org
GEOCODER_USER_AGENT=pet-care-platform/0.1 (university prototype)
GEOCODER_COUNTRY_CODES=ua
GEOCODER_MIN_GAP_MS=1100
GEOCODER_TIMEOUT_MS=5000

# Payments (stub)
PAYMENTS_PROVIDER=stub

# MinIO / S3
S3_ENDPOINT=http://localhost:9000
S3_REGION=us-east-1
S3_ACCESS_KEY=
S3_SECRET_KEY=
S3_PUBLIC_BUCKET=pet-care-public
S3_PRIVATE_BUCKET=pet-care-private
S3_PUBLIC_URL_BASE=http://localhost:9000/pet-care-public
S3_PUBLIC_ENDPOINT=                          # empty = S3_ENDPOINT
S3_FORCE_PATH_STYLE=true
PRESIGNED_UPLOAD_TTL_SECONDS=900
PRESIGNED_DOWNLOAD_TTL_SECONDS=3600

# Media limits (bytes)
MEDIA_MAX_AVATAR_BYTES=5242880
MEDIA_MAX_CERTIFICATE_BYTES=10485760
MEDIA_MAX_GALLERY_IMAGE_BYTES=10485760
MEDIA_MAX_GALLERY_VIDEO_BYTES=78643200
MEDIA_MAX_REVIEW_IMAGE_BYTES=5242880
MEDIA_MAX_MESSAGE_IMAGE_BYTES=10485760
MEDIA_MAX_MESSAGE_VIDEO_BYTES=104857600
MEDIA_MAX_MESSAGE_DOC_BYTES=20971520

# e2e tests (separate database and separate Redis DB)
DB_NAME_TEST=petcare_test
REDIS_DB_TEST=1
```

Frontend (`apps/web`, at build time): `VITE_API_URL`, `VITE_OSMAND_URL` (address for Traccar Client; default `<origin>/osmand`), `VITE_MAP_HIDE_LABELS` (`1` = maps without labels).

## Testing

```bash
# Backend unit tests (Jest)
cd apps/api && pnpm run test

# Backend e2e tests: need PostgreSQL and Redis from docker compose.
# They use a separate database petcare_test (DB_NAME_TEST) and Redis DB 1; the database is created with PostGIS on the first run.
cd apps/api && pnpm run test:e2e

# Python: walk analysis
cd tools/walks-analysis && python3 -m venv .venv && .venv/bin/pip install -r requirements.txt && .venv/bin/python -m pytest -q

# Python: OR-Tools solver
cd tools/routing/ortools && python3 -m venv .venv && .venv/bin/pip install -r requirements.txt && .venv/bin/python -m pytest -q
```

Current state (November 2026):

| Suite | Files | Tests |
|---|---|---|
| Unit (Jest, `apps/api/src`) | 23 | 227 |
| E2E (Jest + real PostgreSQL/Redis, `apps/api/test`) | 25 | 345 |
| Python, `tools/walks-analysis` | 5 | 38 |
| Python, `tools/routing/ortools` | 1 | 16 |

Tests use only synthetic points and made-up device identifiers.

## Conventions

- TypeScript in strict mode; no `any` (use `unknown` when needed)
- Code, comments, variable names and git commits in English; UI text in Ukrainian
- Conventional Commits (`feat:`, `fix:`, `refactor:`, `docs:`, `test:`, `chore:`)
- PostGIS coordinates always in `longitude, latitude` order (SRID 4326)
- A new tracker type is added as a new protocol adapter in `modules/devices/receiver/`

## Author

Teresa Bacho · Master's thesis
