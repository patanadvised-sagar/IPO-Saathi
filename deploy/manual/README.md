# IPO Saathi — manual server setup (no GitHub on the server)

You need: a fresh **Ubuntu 22.04 or 24.04** server (2 vCPU / 4 GB recommended, India region), its
IP address and root login, and ideally a **domain** whose DNS `A` records (`@` and `www`) point to
the server. Everything below is copy-paste. From Windows, use **PowerShell** (it has `ssh`/`scp`)
or WinSCP / PuTTY.

> No domain yet? Leave the domain question empty: the site gets a free HTTPS address made from
> the server IP, e.g. `https://13-233-10-20.sslip.io`, so logins work. Re-run the install script
> with your domain later. On AWS see `AWS.md`.

## 1. Upload the release file
From the folder where `iposaathi-release-XXXX.tar.gz` is on your computer:
```
scp iposaathi-release-XXXX.tar.gz root@SERVER-IP:/root/
```

## 2. Install (one time, ~10 minutes)
```
ssh root@SERVER-IP
mkdir -p /root/iposaathi-kit && tar -xzf /root/iposaathi-release-*.tar.gz -C /root/iposaathi-kit
sudo bash /root/iposaathi-kit/deploy/manual/install.sh /root/iposaathi-release-*.tar.gz
```
It asks 4 things: domain, email (for HTTPS alerts), back-office admin email and password.
It then installs Node.js 22, PostgreSQL, nginx, PM2, firewall, HTTPS, nightly backups; creates the
database and the settings file with strong generated secrets; and deploys the app.

At the end it prints:
- the **website** and the private **back-office address** (`https://<domain>/desk-xxxxxx/`);
- the **authenticator key**: add it to Google Authenticator / Authy right away (2-step login).

## 3. Settings (API keys etc.)
```
sudo -u iposaathi nano /var/www/iposaathi/shared/.env
sudo bash /opt/iposaathi/deploy.sh --restart
```
Fill in SMS (MSG91), data provider and push keys when you have them. Never send this file to anyone.

## 4. New version
Upload the new release file (step 1), then:
```
sudo bash /opt/iposaathi/deploy.sh /root/iposaathi-release-NEW.tar.gz
```
It backs up the database, applies database updates (always additive), switches with zero downtime,
checks health and **switches back by itself** if the new version is not healthy.

## Everyday commands
| What | Command |
|---|---|
| Undo the last update | `sudo bash /opt/iposaathi/rollback.sh` |
| App logs | `sudo -u iposaathi pm2 logs iposaathi --lines 100` |
| App status | `sudo -u iposaathi pm2 status` |
| Backup now | `sudo -u iposaathi /opt/iposaathi/backup.sh` |
| Backups | `/var/www/iposaathi/backups/` (nightly at 03:20 server time, kept 14 days, plus one before every deploy) |
| Health | `curl -s http://127.0.0.1:3000/api/health` |

## Where things are
| Path | What |
|---|---|
| `/var/www/iposaathi/current` | the live release (link to `releases/r…`) |
| `/var/www/iposaathi/shared/.env` | settings and secrets (only root + app user can read) |
| `/var/www/iposaathi/shared/uploads` | uploaded IPO logos (kept across releases) |
| `/opt/iposaathi/` | deploy, rollback, backup scripts |
| `/etc/nginx/sites-available/iposaathi` | web server config |

## Note on IPO data
Production never loads the sample IPOs. Until the BSE (or Apify) data feed is configured, add IPOs
in the back office.
