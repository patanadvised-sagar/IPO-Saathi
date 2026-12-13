#!/usr/bin/env bash
# IPO Saathi — one-time setup of a fresh Ubuntu 22.04 / 24.04 server (no GitHub needed).
#
#   1. Upload the release file (iposaathi-release-*.tar.gz) to the server, e.g. /root
#   2. tar -xzf iposaathi-release-*.tar.gz -C /root/iposaathi-kit
#   3. sudo bash /root/iposaathi-kit/deploy/manual/install.sh /root/iposaathi-release-*.tar.gz
#
# Asks 4 questions, installs everything, creates the database and the settings file with strong
# generated secrets, sets up nginx + HTTPS, firewall, auto-restart and nightly backups, then deploys
# the release. Safe to re-run: never overwrites the settings file, database or backups.
set -Eeuo pipefail
[ "$EUID" -eq 0 ] || { echo "Run as root:  sudo bash install.sh <release.tar.gz>"; exit 1; }
BUNDLE="${1:-}"
[ -n "$BUNDLE" ] && [ -f "$BUNDLE" ] || { echo "Usage: sudo bash install.sh /path/to/iposaathi-release-XXXX.tar.gz"; exit 1; }
BUNDLE="$(readlink -f "$BUNDLE")"
# The app user must be able to read the bundle (home folders like /root or /home/ubuntu are private).
case "$BUNDLE" in /tmp/*) chmod 644 "$BUNDLE";; *) cp "$BUNDLE" /tmp/ && BUNDLE="/tmp/$(basename "$BUNDLE")" && chmod 644 "$BUNDLE";; esac
KIT="$(cd "$(dirname "$0")" && pwd)"           # …/deploy/manual inside the unpacked release
SRC="$(cd "$KIT/../.." && pwd)"                 # unpacked release root (has lib/, tools/)

APP_USER=iposaathi
BASE=/var/www/iposaathi
OPS=/opt/iposaathi
LOGS=/var/log/iposaathi
PORT=3000
DB=iposaathi
NODE_MAJOR=22
G='\033[1;32m'; Y='\033[1;33m'; B='\033[1m'; N='\033[0m'
step() { echo -e "\n${G}▶ $*${N}"; }

# ── Questions ───────────────────────────────────────────────────────────────────────────────
echo -e "${B}IPO Saathi — server setup${N}  (4 questions, about 10 minutes)\n"
read -rp "1) Domain, e.g. iposaathi.com (leave empty for now: you get a free https address from the server IP): " DOMAIN
DOMAIN="${DOMAIN,,}"; DOMAIN="${DOMAIN#http://}"; DOMAIN="${DOMAIN#https://}"; DOMAIN="${DOMAIN%%/*}"
EMAIL=""; [ -n "$DOMAIN" ] && read -rp "2) Email for HTTPS certificate alerts: " EMAIL
AUTO_DOMAIN=0
if [ -z "$DOMAIN" ]; then
  # No domain yet: <ip-with-dashes>.sslip.io always points to this IP, so a real HTTPS certificate
  # works (secure sign-in cookies need HTTPS). Switch to your own domain later by re-running this script.
  PUBIP=$(curl -4 -fsS -m 5 https://checkip.amazonaws.com 2>/dev/null || curl -4 -fsS -m 5 https://api.ipify.org 2>/dev/null || hostname -I | awk '{print $1}')
  PUBIP=$(echo "$PUBIP" | tr -d '[:space:]')
  DOMAIN="${PUBIP//./-}.sslip.io"; AUTO_DOMAIN=1
  echo "   Using https://$DOMAIN until you have a domain."
fi
read -rp "3) Back-office admin email: " ADMIN_EMAIL
ADMIN_PW=""
if ! grep -qs '^ADMIN_PASSWORD_HASH=.' "$BASE/shared/.env" 2>/dev/null; then
  while :; do
    read -rsp "4) Back-office admin password (12+ characters, not shown): " ADMIN_PW; echo
    [ ${#ADMIN_PW} -ge 12 ] || { echo "   Use at least 12 characters."; continue; }
    read -rsp "   Repeat the password: " P2; echo
    [ "$ADMIN_PW" = "$P2" ] && break; echo "   The passwords do not match."
  done
fi

# ── Packages ────────────────────────────────────────────────────────────────────────────────
step "Installing system packages (nginx, PostgreSQL, Node.js $NODE_MAJOR, PM2, firewall)"
export DEBIAN_FRONTEND=noninteractive
apt-get update -qq
apt-get install -y -qq ca-certificates curl gnupg nginx postgresql postgresql-contrib ufw fail2ban \
  certbot python3-certbot-nginx unattended-upgrades openssl logrotate >/dev/null
if ! command -v node >/dev/null || [ "$(node -v | cut -d. -f1 | tr -d v)" -lt "$NODE_MAJOR" ]; then
  install -d -m 755 /etc/apt/keyrings
  curl -fsSL https://deb.nodesource.com/gpgkey/nodesource-repo.gpg.key | gpg --dearmor --yes -o /etc/apt/keyrings/nodesource.gpg
  echo "deb [signed-by=/etc/apt/keyrings/nodesource.gpg] https://deb.nodesource.com/node_${NODE_MAJOR}.x nodistro main" >/etc/apt/sources.list.d/nodesource.list
  apt-get update -qq && apt-get install -y -qq nodejs >/dev/null
fi
command -v pm2 >/dev/null || npm install -g pm2 --silent >/dev/null
echo "   node $(node -v), pm2 $(pm2 -v 2>/dev/null | tail -1)"

if ! swapon --show | grep -q .; then
  step "Adding 1 GB swap (safety net for small servers)"
  fallocate -l 1G /swapfile && chmod 600 /swapfile && mkswap /swapfile >/dev/null && swapon /swapfile
  grep -q '/swapfile' /etc/fstab || echo '/swapfile none swap sw 0 0' >>/etc/fstab
fi

# ── User, folders, scripts ──────────────────────────────────────────────────────────────────
step "App user '$APP_USER' and folders"
id "$APP_USER" >/dev/null 2>&1 || useradd -m -s /bin/bash "$APP_USER"
passwd -l "$APP_USER" >/dev/null
install -d -m 755 -o "$APP_USER" -g "$APP_USER" "$BASE" "$BASE/releases" "$BASE/shared" "$BASE/shared/uploads"
install -d -m 700 -o "$APP_USER" -g "$APP_USER" "$BASE/backups"
install -d -m 750 -o "$APP_USER" -g "$APP_USER" "$LOGS"
install -d -m 755 "$OPS"
install -m 755 "$KIT/deploy.sh" "$KIT/rollback.sh" "$KIT/backup.sh" "$OPS/"
install -m 644 "$KIT/ecosystem.config.cjs" "$OPS/"

# ── Database ────────────────────────────────────────────────────────────────────────────────
step "PostgreSQL database '$DB' (reachable only from this server)"
ENVF="$BASE/shared/.env"
if grep -qs '^DATABASE_URL=' "$ENVF"; then
  echo "   Settings file already has DATABASE_URL — database left as it is."
else
  DBPASS=$(openssl rand -hex 24)
  sudo -u postgres psql -q -v ON_ERROR_STOP=1 <<SQL
DO \$\$ BEGIN
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = '$DB') THEN CREATE ROLE $DB LOGIN PASSWORD '$DBPASS';
  ELSE ALTER ROLE $DB PASSWORD '$DBPASS'; END IF;
END \$\$;
SQL
  sudo -u postgres psql -tAc "SELECT 1 FROM pg_database WHERE datname='$DB'" | grep -q 1 || sudo -u postgres createdb -O "$DB" "$DB"
fi

# ── Settings file (.env) with generated secrets ─────────────────────────────────────────────
step "Settings file $ENVF"
SITE_URL="https://$DOMAIN"
if [ ! -f "$ENVF" ]; then
  HASH=$(printf '%s' "$ADMIN_PW" | node "$SRC/tools/hash-password.js")
  TOTP=$(node -e "const a='ABCDEFGHIJKLMNOPQRSTUVWXYZ234567',b=require('crypto').randomBytes(20);let o='';for(const x of b)o+=a[x%32];console.log(o)")
  CRM="desk-$(openssl rand -hex 6)"
  umask 077
  {
    echo "# IPO Saathi production settings. Only root and the app user can read this file."
    echo "# Edit:  sudo -u $APP_USER nano $ENVF   then:  sudo bash $OPS/deploy.sh --restart"
    echo "NODE_ENV=production"
    echo "PORT=$PORT"
    echo "HOST=127.0.0.1"
    echo "TRUST_PROXY=1"
    echo "LOG_LEVEL=info"
    echo "DATABASE_URL=postgresql://$DB:$DBPASS@127.0.0.1:5432/$DB"
    echo "PUBLIC_SITE_URL=$SITE_URL"
    echo "UPLOAD_DIR=$BASE/shared/uploads"
    echo "SESSION_SECRET=$(openssl rand -hex 32)"
    echo "PAN_ENC_KEY=$(openssl rand -base64 32)"
    echo "CRM_PATH=$CRM"
    echo "ADMIN_EMAIL=$ADMIN_EMAIL"
    echo "ADMIN_PASSWORD_HASH=$HASH"
    echo "ADMIN_TOTP_SECRET=$TOTP"
    echo ""
    echo "# --- Fill in when you have them, then restart (see above) ---"
    echo "# SMS login codes (MSG91):"
    echo "MSG91_AUTHKEY="
    echo "MSG91_TEMPLATE_ID="
    echo "# IPO data provider (Apify today; BSE once its connector is added):"
    echo "APIFY_TOKEN="
    echo "APIFY_ACTOR_ID="
    echo "# Web push (optional):"
    echo "FEATURE_WEBPUSH="
    echo "VAPID_PUBLIC_KEY="
    echo "VAPID_PRIVATE_KEY="
    echo "VAPID_SUBJECT="
  } >"$ENVF"
  umask 022
  chown "$APP_USER:$APP_USER" "$ENVF"; chmod 600 "$ENVF"
  NEW_ENV=1
else
  echo "   Already exists — not changed."
  NEW_ENV=0
fi
unset ADMIN_PW P2

# ── nginx + HTTPS ───────────────────────────────────────────────────────────────────────────
step "Web server (nginx)"
NAMES="$DOMAIN"; [ "$AUTO_DOMAIN" = 0 ] && NAMES="$DOMAIN www.$DOMAIN"
cat >/etc/nginx/sites-available/iposaathi <<EOF
server {
    listen 80;
    listen [::]:80;
    server_name $NAMES;
    server_tokens off;
    client_max_body_size 5m;
    gzip on;
    gzip_types text/css application/javascript application/json image/svg+xml application/manifest+json;

    add_header X-Content-Type-Options nosniff always;
    add_header Referrer-Policy strict-origin-when-cross-origin always;

    location / {
        proxy_pass http://127.0.0.1:$PORT;
        proxy_http_version 1.1;
        proxy_set_header Host \$host;
        proxy_set_header X-Real-IP \$remote_addr;
        proxy_set_header X-Forwarded-For \$proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto \$scheme;
        proxy_next_upstream error timeout http_502;
    }
}
EOF
ln -sfn /etc/nginx/sites-available/iposaathi /etc/nginx/sites-enabled/iposaathi
rm -f /etc/nginx/sites-enabled/default
nginx -t -q && systemctl reload nginx

step "Firewall (SSH, HTTP, HTTPS only) + fail2ban + automatic security updates"
ufw allow OpenSSH >/dev/null; ufw allow 'Nginx Full' >/dev/null; ufw --force enable >/dev/null
systemctl enable --now fail2ban >/dev/null 2>&1 || true
echo 'APT::Periodic::Update-Package-Lists "1"; APT::Periodic::Unattended-Upgrade "1";' >/etc/apt/apt.conf.d/20auto-upgrades

# ── Auto-start, backups, log rotation ───────────────────────────────────────────────────────
step "Auto-restart after reboot + nightly database backups"
env PATH="$PATH" pm2 startup systemd -u "$APP_USER" --hp "/home/$APP_USER" >/dev/null
cat >/etc/cron.d/iposaathi-backup <<EOF
20 3 * * * $APP_USER $OPS/backup.sh >>$LOGS/backup.log 2>&1
EOF
cat >/etc/logrotate.d/iposaathi <<EOF
$LOGS/*.log { weekly rotate 8 compress missingok notifempty copytruncate }
EOF

# ── First deploy ────────────────────────────────────────────────────────────────────────────
step "Deploying the release"
bash "$OPS/deploy.sh" "$BUNDLE"

if [ -n "$DOMAIN" ]; then
  step "HTTPS certificate"
  DOMS=(-d "$DOMAIN"); [ "$AUTO_DOMAIN" = 0 ] && getent hosts "www.$DOMAIN" >/dev/null && DOMS+=(-d "www.$DOMAIN")
  if [ -n "$EMAIL" ]; then CONTACT=(-m "$EMAIL"); else CONTACT=(--register-unsafely-without-email); fi
  if certbot --nginx "${DOMS[@]}" "${CONTACT[@]}" --agree-tos -n --redirect >/dev/null 2>&1; then echo "   HTTPS active: https://$DOMAIN"
  else
    echo -e "   ${Y}No certificate yet — does the domain's DNS point to this server?${N}"
    echo "   When it does, run:  sudo certbot --nginx -d $DOMAIN -d www.$DOMAIN -m $EMAIL --agree-tos --redirect"
  fi
fi

# ── Summary ─────────────────────────────────────────────────────────────────────────────────
CRM_NOW=$(grep -E '^CRM_PATH=' "$ENVF" | cut -d= -f2)
echo -e "\n${G}✔ IPO Saathi is installed.${N}\n"
echo -e "${B}Website:${N}      $SITE_URL"
echo -e "${B}Back office:${N}  $SITE_URL/$CRM_NOW/   (keep this address private)"
if [ "$NEW_ENV" = 1 ]; then
  TOTP_NOW=$(grep -E '^ADMIN_TOTP_SECRET=' "$ENVF" | cut -d= -f2)
  echo -e "\n${Y}Add the back-office login to your authenticator app NOW (Google Authenticator, Authy…):${N}"
  echo "   Account: $ADMIN_EMAIL    Key (time-based): $TOTP_NOW"
  echo "   This key is also in $ENVF — it is not shown again."
fi
echo -e "\n${B}Settings:${N}     sudo -u $APP_USER nano $ENVF   then  sudo bash $OPS/deploy.sh --restart"
echo -e "${B}New version:${N}  sudo bash $OPS/deploy.sh /path/to/iposaathi-release-XXXX.tar.gz"
echo -e "${B}Undo:${N}         sudo bash $OPS/rollback.sh"
echo -e "${B}Logs:${N}         sudo -u $APP_USER pm2 logs iposaathi --lines 100"
