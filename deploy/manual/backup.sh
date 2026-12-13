#!/usr/bin/env bash
# IPO Saathi — database backup (runs nightly from cron as the app user, and before every deploy).
#   sudo -u iposaathi /opt/iposaathi/backup.sh            → nightly backup, keeps 14 days
# Restore (owner only, overwrites the database!):
#   sudo -u iposaathi pg_restore --clean --if-exists -d "$(grep ^DATABASE_URL= /var/www/iposaathi/shared/.env | cut -d= -f2-)" /var/www/iposaathi/backups/<file>.dump
set -Eeuo pipefail
cd /
BASE=/var/www/iposaathi
DIR="$BASE/backups"
KIND="${1:-nightly}"
URL=$(grep -E '^DATABASE_URL=' "$BASE/shared/.env" | cut -d= -f2-)
[ -n "$URL" ] || { echo "DATABASE_URL missing in $BASE/shared/.env"; exit 1; }
F="$DIR/db-$KIND-$(date -u +%Y%m%d-%H%M%S).dump"
umask 077
pg_dump --format=custom --no-owner "$URL" >"$F"
find "$DIR" -name 'db-*.dump' -mtime +14 -delete
echo "backup ok: $F ($(du -h "$F" | cut -f1))"
