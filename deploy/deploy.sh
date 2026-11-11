#!/usr/bin/env bash
# Build the API image on the Mac (linux/amd64), ship it to the VPS and (re)start the stack.
# Usage (repo root):  deploy/deploy.sh <ssh-target> <public-host>
#   e.g.              deploy/deploy.sh root@203.0.113.10 203-0-113-10.sslip.io
# The real server address is never stored in git.
# Optional (written to host.conf on the server; empty = off):
#   FORWARD_TRACCAR_HOST=demo.traccar.org  copy every device message to Traccar (transition period, [K1])
#   DEVICE_ADMIN_EMAILS=a@b.c,d@e.f        accounts allowed to send CUSTOM commands to trackers
set -euo pipefail

TARGET=${1:?ssh target, e.g. root@<server ip>}
PUBLIC_HOST=${2:?public host name for HTTPS}
SSH_KEY=${SSH_KEY:-$HOME/.ssh/hetzner_thesis}
SSH=(ssh -i "$SSH_KEY" -o BatchMode=yes "$TARGET")
APP_DIR=/opt/petcare
HERE=$(cd "$(dirname "$0")" && pwd)
FORWARD_TRACCAR_HOST=${FORWARD_TRACCAR_HOST:-}
DEVICE_ADMIN_EMAILS=${DEVICE_ADMIN_EMAILS:-}
case "$FORWARD_TRACCAR_HOST$DEVICE_ADMIN_EMAILS" in
    *[!A-Za-z0-9.,@_+-]*) echo "FORWARD_TRACCAR_HOST / DEVICE_ADMIN_EMAILS: unexpected characters" >&2; exit 1 ;;
esac

if [ "${SKIP_BUILD:-0}" != "1" ]; then
    docker buildx build --platform linux/amd64 -f "$HERE/api.Dockerfile" -t petcare-api:latest --load "$HERE/.."
fi

"${SSH[@]}" 'bash -s' < "$HERE/setup-server.sh"
# Secrets are created once by the user with init-secrets.sh (see the header of that script).
if ! "${SSH[@]}" "test -s $APP_DIR/app-secrets"; then
    echo "no $APP_DIR/app-secrets on the server yet: run deploy/init-secrets.sh there first" >&2
    exit 1
fi

echo "shipping image..."
docker save petcare-api:latest | gzip -1 | "${SSH[@]}" 'gunzip | docker load'

scp -i "$SSH_KEY" -q "$HERE/docker-compose.yml" "$HERE/Caddyfile" "$TARGET:$APP_DIR/"
"${SSH[@]}" "echo 'PUBLIC_HOST=$PUBLIC_HOST' > $APP_DIR/host.conf && echo 'FRONTEND_URL=https://$PUBLIC_HOST' >> $APP_DIR/host.conf \
    && echo 'RECEIVER_FORWARD_TRACCAR_HOST=$FORWARD_TRACCAR_HOST' >> $APP_DIR/host.conf \
    && echo 'DEVICE_ADMIN_EMAILS=$DEVICE_ADMIN_EMAILS' >> $APP_DIR/host.conf \
    && chown -R petcare:petcare $APP_DIR && cd $APP_DIR && docker compose up -d --remove-orphans && docker image prune -f >/dev/null \
    && docker compose ps --format 'table {{.Service}}\t{{.State}}'"
