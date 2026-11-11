#!/usr/bin/env bash
# Creates /opt/petcare/app-secrets with random passwords. The user runs it once, from the Mac:
#   ssh -i ~/.ssh/hetzner_thesis root@<server> 'bash -s' < deploy/init-secrets.sh
# Prints no secret values. Never commit or copy the generated file anywhere.
set -euo pipefail

FILE=/opt/petcare/app-secrets
if [ -e "$FILE" ]; then
    echo "secrets already exist, nothing changed"
    exit 0
fi

umask 077
mkdir -p "$(dirname "$FILE")"
db_password=$(openssl rand -hex 24)
{
    echo "POSTGRES_PASSWORD=$db_password"
    echo "DB_PASSWORD=$db_password"
    echo "JWT_ACCESS_SECRET=$(openssl rand -hex 32)"
    echo "JWT_REFRESH_SECRET=$(openssl rand -hex 32)"
} > "$FILE"
chmod 600 "$FILE"
echo "secrets created"
