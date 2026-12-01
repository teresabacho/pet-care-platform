#!/usr/bin/env bash
# Build the API image (linux/amd64) and the web site on the Mac, ship both to the VPS and (re)start the stack.
# Usage (repo root):  deploy/deploy.sh <ssh-target> <public-host>
#   e.g.              deploy/deploy.sh root@203.0.113.10 203-0-113-10.sslip.io
# The real server address is never stored in git.
# Optional (written to host.conf on the server; empty = off):
#   FORWARD_TRACCAR_HOST=demo.traccar.org  copy every device message to Traccar (transition period, [K1])
#   SKIP_BUILD=1   reuse the last API image;  SKIP_WEB=1  keep the site that is already on the server
#   MAP_HIDE_LABELS=1  build the site with every map free of street and city names (demo); default 0 = normal maps
# OSRM (booking reachability check) needs the prepared car graph in data/osrm/car (tools/routing/prepare-osrm.sh);
# it is copied to $APP_DIR/osrm with rsync, so only changed files travel (~26 MB the first time).
# The web is built with VITE_API_URL=/api (same origin; Caddy routes /api/* to the API, see Caddyfile).
# Staff accounts (ADMIN / SUPPORT) are invited with the admin CLI on the server:
#   docker compose exec api node dist/scripts/admin-cli.js invite --email <e-mail> --role ADMIN
set -euo pipefail

TARGET=${1:?ssh target, e.g. root@<server ip>}
PUBLIC_HOST=${2:?public host name for HTTPS}
SSH_KEY=${SSH_KEY:-$HOME/.ssh/hetzner_thesis}
SSH=(ssh -i "$SSH_KEY" -o BatchMode=yes "$TARGET")
APP_DIR=/opt/petcare
HERE=$(cd "$(dirname "$0")" && pwd)
FORWARD_TRACCAR_HOST=${FORWARD_TRACCAR_HOST:-}
MAP_HIDE_LABELS=${MAP_HIDE_LABELS:-0}
case "$MAP_HIDE_LABELS" in
    0|1) ;;
    *) echo "MAP_HIDE_LABELS: use 0 or 1" >&2; exit 1 ;;
esac
OSRM_DIR="$HERE/../data/osrm"
if [ ! -s "$OSRM_DIR/car/lviv.osrm.mldgr" ] || [ ! -s "$OSRM_DIR/car/lviv.osrm.cell_metrics" ]; then
    echo "no prepared OSRM car graph in data/osrm/car: run tools/routing/prepare-osrm.sh first" >&2
    exit 1
fi
case "$FORWARD_TRACCAR_HOST" in
    *[!A-Za-z0-9.-]*) echo "FORWARD_TRACCAR_HOST: unexpected characters" >&2; exit 1 ;;
esac

if [ "${SKIP_BUILD:-0}" != "1" ]; then
    docker buildx build --platform linux/amd64 -f "$HERE/api.Dockerfile" -t petcare-api:latest --load "$HERE/.."
fi
if [ "${SKIP_WEB:-0}" != "1" ]; then
    (cd "$HERE/../packages/shared" && pnpm -s run build)
    # Passed explicitly, so a local web env file can never switch the label-free maps on by accident.
    echo "web build: MAP_HIDE_LABELS=$MAP_HIDE_LABELS"
    (cd "$HERE/../apps/web" && VITE_API_URL=/api VITE_MAP_HIDE_LABELS=$MAP_HIDE_LABELS pnpm -s run build)
fi

"${SSH[@]}" 'bash -s' < "$HERE/setup-server.sh"
# Secrets are created once by the user with init-secrets.sh (see the header of that script).
if ! "${SSH[@]}" "test -s $APP_DIR/app-secrets"; then
    echo "no $APP_DIR/app-secrets on the server yet: run deploy/init-secrets.sh there first" >&2
    exit 1
fi
# MinIO keys were added later (OI-070): an older app-secrets needs init-secrets.sh once more.
if ! "${SSH[@]}" "grep -q '^MINIO_ROOT_PASSWORD=' $APP_DIR/app-secrets"; then
    echo "no MinIO keys in $APP_DIR/app-secrets yet: run deploy/init-secrets.sh there again (it only adds them)" >&2
    exit 1
fi

echo "shipping image..."
docker save petcare-api:latest | gzip -1 | "${SSH[@]}" 'gunzip | docker load'

scp -i "$SSH_KEY" -q "$HERE/docker-compose.yml" "$HERE/Caddyfile" "$TARGET:$APP_DIR/"

echo "syncing OSRM car graph..."
# --delete keeps the server copy identical to the prepared one (a re-prepared graph never mixes with old files).
"${SSH[@]}" "mkdir -p $APP_DIR/osrm/car"
OSRM_CHANGES=$(rsync -rti --delete -e "ssh -i $SSH_KEY -o BatchMode=yes" "$OSRM_DIR/car/" "$TARGET:$APP_DIR/osrm/car/")
# osrm-routed reads the graph only at start: restart it when a file was copied or removed.
OSRM_RESTART=":"
if [ -n "$OSRM_CHANGES" ]; then
    echo "OSRM graph changed: $(printf '%s\n' "$OSRM_CHANGES" | wc -l | tr -d ' ') file(s)"
    OSRM_RESTART="docker compose restart osrm >/dev/null"
fi
scp -i "$SSH_KEY" -q "$OSRM_DIR/MANIFEST.txt" "$TARGET:$APP_DIR/osrm/"

if [ "${SKIP_WEB:-0}" != "1" ]; then
    echo "shipping web site..."
    # Unpack next to the live copy, then swap: visitors never see a half-copied site.
    tar -C "$HERE/../apps/web/dist" -czf - . | "${SSH[@]}" "set -e; mkdir -p $APP_DIR/site && cd $APP_DIR/site \
        && rm -rf next old && mkdir next && tar -xzf - -C next \
        && if [ -d current ]; then mv current old; fi && mv next current && rm -rf old"
fi
"${SSH[@]}" "echo 'PUBLIC_HOST=$PUBLIC_HOST' > $APP_DIR/host.conf && echo 'FRONTEND_URL=https://$PUBLIC_HOST' >> $APP_DIR/host.conf \
    && echo 'RECEIVER_FORWARD_TRACCAR_HOST=$FORWARD_TRACCAR_HOST' >> $APP_DIR/host.conf \
    && echo 'S3_PUBLIC_ENDPOINT=https://$PUBLIC_HOST' >> $APP_DIR/host.conf \
    && echo 'S3_PUBLIC_URL_BASE=https://$PUBLIC_HOST/pet-care-public' >> $APP_DIR/host.conf \
    && chown -R petcare:petcare $APP_DIR && cd $APP_DIR && docker compose up -d --remove-orphans && $OSRM_RESTART && docker image prune -f >/dev/null \
    && docker compose ps --format 'table {{.Service}}\t{{.State}}'"
