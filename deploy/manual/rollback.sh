#!/usr/bin/env bash
# IPO Saathi — switch back to the previous release (database updates are additive, so no restore needed).
#   sudo bash /opt/iposaathi/rollback.sh            → previous release
#   sudo bash /opt/iposaathi/rollback.sh r2026…     → a specific release (see: ls /var/www/iposaathi/releases)
set -Eeuo pipefail
[ "$EUID" -eq 0 ] || { echo "Run as root (sudo)."; exit 1; }
BASE=/var/www/iposaathi
CUR=$(readlink -f "$BASE/current" 2>/dev/null || true)
if [ -n "${1:-}" ]; then TARGET="$BASE/releases/$1"
else # the newest release that is OLDER than the live one (release names sort by time: rYYYYMMDD-HHMMSS)
  CN=$(basename "$CUR"); TARGET=""
  for d in $(ls -1d "$BASE/releases"/r* 2>/dev/null | sort -r); do [[ "$(basename "$d")" < "$CN" ]] && { TARGET="$d"; break; }; done
fi
[ -n "$TARGET" ] && [ -d "$TARGET" ] || { echo "No other release to switch to."; ls -1t "$BASE/releases"; exit 1; }
echo "▶ $(basename "$CUR") → $(basename "$TARGET")"
ln -sfn "$TARGET" "$BASE/current.tmp" && mv -Tf "$BASE/current.tmp" "$BASE/current"
bash /opt/iposaathi/deploy.sh --restart
