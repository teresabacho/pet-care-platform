#!/usr/bin/env bash
# One-time preparation of a fresh Ubuntu VPS (run as root ON THE SERVER; deploy.sh does it over SSH).
# Idempotent: safe to run again.
set -euo pipefail

APP_DIR=/opt/petcare
APP_USER=petcare

# 1 GB RAM: a 2 GB swap file keeps PostgreSQL + Node from being OOM-killed.
if ! swapon --show | grep -q /swapfile; then
    fallocate -l 2G /swapfile
    chmod 600 /swapfile
    mkswap /swapfile >/dev/null
    swapon /swapfile
    grep -q '^/swapfile' /etc/fstab || echo '/swapfile none swap sw 0 0' >> /etc/fstab
    sysctl -q vm.swappiness=10
    echo 'vm.swappiness=10' > /etc/sysctl.d/99-swappiness.conf
fi

# Docker Engine + compose plugin (official convenience script).
if ! command -v docker >/dev/null; then
    curl -fsSL https://get.docker.com | sh
fi

# Non-root account that owns the app folder and may run docker compose.
id "$APP_USER" >/dev/null 2>&1 || useradd --create-home --shell /bin/bash "$APP_USER"
usermod -aG docker "$APP_USER"
mkdir -p "$APP_DIR"
chown "$APP_USER:$APP_USER" "$APP_DIR"

# Firewall: SSH, HTTP/HTTPS (Caddy), MT710 (5030/tcp), phone (5055/tcp). Nothing else.
# Note: ports published by Docker bypass ufw; the compose file publishes only 80, 443, 5030, 5055.
apt-get install -y -qq ufw >/dev/null
ufw default deny incoming >/dev/null
ufw default allow outgoing >/dev/null
for rule in OpenSSH 80/tcp 443/tcp 5030/tcp 5055/tcp; do ufw allow "$rule" >/dev/null; done
ufw --force enable >/dev/null

echo "server ready: swap $(swapon --show --noheadings | awk '{print $3}'), $(docker --version | cut -d, -f1), ufw $(ufw status | head -1 | awk '{print $2}')"
