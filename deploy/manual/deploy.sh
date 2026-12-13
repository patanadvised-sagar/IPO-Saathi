#!/usr/bin/env bash
# IPO Saathi — deploy a release file, or restart the current one.
#   sudo bash /opt/iposaathi/deploy.sh /root/iposaathi-release-XXXX.tar.gz
#   sudo bash /opt/iposaathi/deploy.sh --restart      (after editing the settings file)
# Steps: unpack → link settings → database update (additive) → switch → zero-downtime reload →
# health check. If the health check fails it switches back to the previous release by itself.
set -Eeuo pipefail
[ "$EUID" -eq 0 ] || { echo "Run as root (sudo)."; exit 1; }
cd /   # the app user cannot read root's home; never run steps from there
APP_USER=iposaathi
BASE=/var/www/iposaathi
OPS=/opt/iposaathi
KEEP=5
ENVF="$BASE/shared/.env"
PORT=$(grep -E '^PORT=' "$ENVF" 2>/dev/null | cut -d= -f2); PORT=${PORT:-3000}
as_app() { sudo -u "$APP_USER" -H env PATH="$PATH" "$@"; }

health() { # $1 = expected release id
  for _ in $(seq 1 30); do
    body=$(curl -fsS -m 3 "http://127.0.0.1:$PORT/api/health" 2>/dev/null || true)
    if [ -n "$body" ] && grep -q '"ok":true' <<<"$body" && { [ -z "${1:-}" ] || grep -q "\"release\":\"$1\"" <<<"$body"; }; then return 0; fi
    sleep 1
  done
  return 1
}

reload_app() { as_app pm2 startOrReload "$OPS/ecosystem.config.cjs" --update-env >/dev/null; as_app pm2 save >/dev/null; }

if [ "${1:-}" = "--restart" ]; then
  [ -L "$BASE/current" ] || { echo "Nothing deployed yet."; exit 1; }
  REL=$(basename "$(readlink -f "$BASE/current")")
  echo "▶ Restarting release $REL"
  reload_app
  health "$REL" && echo "✔ Healthy." || { echo "✖ Health check failed — see: sudo -u $APP_USER pm2 logs iposaathi"; exit 1; }
  exit 0
fi

BUNDLE="${1:-}"
[ -n "$BUNDLE" ] && [ -f "$BUNDLE" ] || { echo "Usage: sudo bash deploy.sh /path/to/iposaathi-release-XXXX.tar.gz | --restart"; exit 1; }
[ -f "$ENVF" ] || { echo "Settings file $ENVF is missing — run install.sh first."; exit 1; }

REL="r$(date -u +%Y%m%d-%H%M%S)"
DIR="$BASE/releases/$REL"
echo "▶ Unpacking $(basename "$BUNDLE") → $REL"
install -d -m 755 -o "$APP_USER" -g "$APP_USER" "$DIR"
tar -xzf "$BUNDLE" -C "$DIR" --no-same-owner
[ -f "$DIR/server.js" ] && [ -f "$DIR/lib/migrate.js" ] || { echo "✖ Not an IPO Saathi release file."; rm -rf "$DIR"; exit 1; }
ln -sfn "$ENVF" "$DIR/.env"
chown -R "$APP_USER:$APP_USER" "$DIR"

echo "▶ Backing up the database before the update"
as_app "$OPS/backup.sh" predeploy >/dev/null || { echo "✖ Backup failed — nothing changed."; rm -rf "$DIR"; exit 1; }

echo "▶ Database update"
( cd "$DIR" && as_app node lib/migrate.js ) | sed 's/^/   /' || { echo "✖ Database update failed — nothing switched."; exit 1; }

PREV=""; [ -L "$BASE/current" ] && PREV=$(readlink -f "$BASE/current")
echo "▶ Switching to $REL"
ln -sfn "$DIR" "$BASE/current.tmp" && mv -Tf "$BASE/current.tmp" "$BASE/current"
reload_app

echo "▶ Health check"
if health "$REL"; then
  echo "✔ $REL is live."
else
  echo "✖ $REL did not become healthy."
  if [ -n "$PREV" ]; then
    echo "▶ Switching back to $(basename "$PREV")"
    ln -sfn "$PREV" "$BASE/current.tmp" && mv -Tf "$BASE/current.tmp" "$BASE/current"
    reload_app; health "$(basename "$PREV")" && echo "✔ Previous release restored." || echo "✖ Previous release also unhealthy."
    rm -rf "$DIR" && echo "   Removed the failed release $REL."
  fi
  echo "   Logs: sudo -u $APP_USER pm2 logs iposaathi --lines 100"
  exit 1
fi

# keep the newest $KEEP releases
ls -1dt "$BASE/releases"/r* 2>/dev/null | tail -n +$((KEEP + 1)) | while read -r old; do
  [ "$(readlink -f "$BASE/current")" = "$old" ] || rm -rf "$old"
done
