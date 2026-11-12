#!/usr/bin/env bash
# Creates /opt/petcare/app-secrets with random passwords. The user runs it, from the Mac:
#   ssh -i ~/.ssh/hetzner_thesis root@<server> 'bash -s' < deploy/init-secrets.sh
# Safe to run again: keys that already exist are kept, only missing ones are added
# (e.g. the MinIO keys on a server set up before MinIO was part of the stack).
# Prints only key NAMES, never values. Never commit or copy the generated file anywhere.
set -euo pipefail

FILE=/opt/petcare/app-secrets
umask 077
mkdir -p "$(dirname "$FILE")"
touch "$FILE"
chmod 600 "$FILE"

has() { grep -q "^$1=" "$FILE"; }
add() {
    echo "$1=$2" >> "$FILE"
    echo "added $1"
}

if ! has POSTGRES_PASSWORD; then
    db_password=$(openssl rand -hex 24)
    add POSTGRES_PASSWORD "$db_password"
    add DB_PASSWORD "$db_password"
fi
has JWT_ACCESS_SECRET || add JWT_ACCESS_SECRET "$(openssl rand -hex 32)"
has JWT_REFRESH_SECRET || add JWT_REFRESH_SECRET "$(openssl rand -hex 32)"

# MinIO: the root account doubles as the API's S3 key (one small private server).
if ! has MINIO_ROOT_PASSWORD; then
    minio_user="petcare-$(openssl rand -hex 4)"
    minio_password=$(openssl rand -hex 24)
    add MINIO_ROOT_USER "$minio_user"
    add MINIO_ROOT_PASSWORD "$minio_password"
    add S3_ACCESS_KEY "$minio_user"
    add S3_SECRET_KEY "$minio_password"
fi

echo "secrets ready in $FILE"
