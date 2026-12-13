# IPO Saathi on AWS — simple setup (Lightsail, about 30 minutes)

One AWS Lightsail server runs everything: the website and app, the back office, the broker portal
(`/partner`) and the PostgreSQL database. Backups run every night on the server, and Lightsail
snapshots back up the whole server.

**Cost:** Lightsail Linux "Small" plan, 2 GB RAM, 2 vCPUs, 60 GB SSD: **US$12 a month** (check the
price on the Lightsail pricing page when you create it). The static IP is free while it is attached.

You need:
- an AWS account;
- the release file `iposaathi-release-XXXX.tar.gz`;
- Windows PowerShell on your computer.

---

## 1. Create the server
1. Open the AWS console, then **Lightsail** → **Create instance**.
2. Choose these options:
   - **Region:** Mumbai (`ap-south-1`).
   - **Platform:** Linux/Unix → **OS only** → **Ubuntu 24.04 LTS**.
   - **SSH key:** keep the default key for the region. You download it in step 3.
   - **Plan:** *Small* (2 GB RAM, US$12).
   - **Name:** `iposaathi-prod`.
3. Press **Create instance** and wait until it shows **Running**.

## 2. Fixed IP and open ports
1. Open the instance, then the **Networking** tab.
2. Press **Attach static IP**, create one and attach it. Note the IP, for example `13.233.10.20`.
3. Under **IPv4 Firewall** keep **SSH (22)** and **HTTP (80)**, then press **+ Add rule** → **HTTPS (443)** → **Create**.
4. Optional but recommended: on the **Snapshots** tab turn on **Automatic snapshots**.

## 3. Download the SSH key
1. Go to Lightsail → **Account** (top right) → **SSH keys**.
2. Download the default key for **Mumbai**, for example `LightsailDefaultKey-ap-south-1.pem`.
3. Put it in `C:\aws\`. Then run this in PowerShell so Windows lets `ssh` use the key:
```powershell
$k = "C:\aws\LightsailDefaultKey-ap-south-1.pem"
icacls $k /inheritance:r
icacls $k /grant:r "$($env:USERNAME):(R)"
```

## 4. Upload the release file
In PowerShell, from the folder that holds the release file:
```powershell
scp -i C:\aws\LightsailDefaultKey-ap-south-1.pem .\iposaathi-release-*.tar.gz ubuntu@13.233.10.20:/home/ubuntu/
```
Replace `13.233.10.20` with your static IP. Answer `yes` the first time it asks.

## 5. Install (one time, about 10 minutes)
```powershell
ssh -i C:\aws\LightsailDefaultKey-ap-south-1.pem ubuntu@13.233.10.20
```
Then, on the server:
```bash
mkdir -p ~/kit && tar -xzf ~/iposaathi-release-*.tar.gz -C ~/kit
sudo bash ~/kit/deploy/manual/install.sh ~/iposaathi-release-*.tar.gz
```
The script asks four things:
1. **Domain.** Leave it **empty** if you don't have one yet. You get a free HTTPS address made from the
   IP, for example `https://13-233-10-20.sslip.io`.
2. **Email for certificate alerts.** Only asked when you enter a domain.
3. **Back-office admin email.**
4. **Back-office admin password.** 12+ characters; it isn't shown while you type.

The script then:
- installs Node.js 22, PostgreSQL, nginx, PM2, the firewall and HTTPS;
- creates the database with a random password;
- writes the settings file with strong secrets;
- sets up nightly backups;
- starts the app and runs all database migrations.

At the end it prints:
- the **website** address;
- the private **back-office address**, `https://…/desk-xxxxxxxxxxxx/`. Save it somewhere safe.
- the **authenticator key**. Add it to Google or Microsoft Authenticator right away, because production
  sign-in needs the 6-digit code. The `123456` test code only works on the test server.

## 6. Add your service keys
```bash
sudo -u iposaathi nano /var/www/iposaathi/shared/.env
```
Fill in these values. Never send them in chat.
- **`MSG91_AUTHKEY`, `MSG91_TEMPLATE_ID`:** needed for **customer and broker sign-in**. On the live
  server the one-time code is sent only by SMS and is never shown on screen.
- **`APIFY_TOKEN`, `APIFY_ACTOR_ID`:** live IPO data. Without them, add IPOs in the back office.

Save with `Ctrl+O`, `Enter`, then `Ctrl+X`. Then restart:
```bash
sudo bash /opt/iposaathi/deploy.sh --restart
```

## 7. Check
- Open the website address, which should show the home page with IPOs.
- Open `https://<address>/api/health`, which should show `"ok":true` and `"db":"ok"`.
- Open the back-office address and sign in with your email, password and authenticator code. Then
  add your brokers under **Brokers**.
- Open `https://<address>/partner`, where brokers sign in with their mobile number.

---

## Later
| Task | How |
|---|---|
| New version | Upload the new release file (step 4), then `sudo bash /opt/iposaathi/deploy.sh ~/iposaathi-release-NEW.tar.gz` |
| Undo the last version | `sudo bash /opt/iposaathi/rollback.sh` |
| Your own domain | Point the domain's DNS `A` records (`@` and `www`) to the static IP, then run the install script again and enter the domain. It keeps your settings and database. |
| Logs | `sudo -u iposaathi pm2 logs iposaathi --lines 100` |
| Database backups | `/var/www/iposaathi/backups/`: one every night, kept for 14 days, plus one before every deploy |
| Bigger server | Lightsail → Snapshots → create a new instance from a snapshot on a bigger plan → move the static IP to it |
| Managed database (when traffic grows) | Lightsail managed PostgreSQL or Amazon RDS. Point `DATABASE_URL` in `.env` at it after copying the data with `pg_dump` / `pg_restore`. |

**Security:**
- PostgreSQL listens only inside the server.
- Only ports 22, 80 and 443 are open.
- The settings file can be read only by root and the app user.
- PANs and bank account numbers are stored encrypted.
