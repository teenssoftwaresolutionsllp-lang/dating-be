# Step-by-Step Guide: Deploy `dating-be` Backend to AWS

---

## Step 1: Set Up AWS Account and Region

1. Open https://console.aws.amazon.com and sign in (create an account if you don't have one, or ask your team lead for access).
2. Click the region dropdown at the **top-right corner** and select **Asia Pacific (Mumbai) `ap-south-1`**.
3. Search **Billing and Cost Management** → **Budgets** → **Create budget**.
4. Select **Use a template (simplified)** → **Monthly cost budget**.
5. Set amount to **$5** (or **$10**), enter your email, and click **Create budget**.

---

## Step 2: Push Your Latest Code to GitHub

Open **PowerShell** inside `c:\Users\PC\OneDrive\Desktop\Dating-App\dating-be` and run:

```powershell
git status
npm run typecheck
npm run build
git add .
git commit -m "Ready for AWS deployment"
git push origin main
```

Confirm `.env` and `serviceAccountKey.json` are **not** shown in `git status`.

---

## Step 3: Create an EC2 Server (Ubuntu)

1. In AWS Console, search **EC2** → click **Launch instance**.
2. Enter **Name:** `dating-be-server`.
3. Under **Application and OS Images**, select **Ubuntu** → **Ubuntu Server 24.04 LTS (HVM)**, **64-bit (x86)**.
4. Under **Instance type**, select **`t3.micro`** (or `t2.micro` Free Tier).
5. Under **Key pair (login)**:
   - Click **Create new key pair**.
   - **Key pair name:** `dating-be-key`
   - **Key pair type:** RSA
   - **Private key file format:** `.pem`
   - Click **Create key pair** (this downloads `dating-be-key.pem` to your `Downloads` folder).
6. Under **Firewall (security groups)**, select **Create security group**, name it `dating-be-sg`, and add these inbound rules:
   - **SSH** | Port `22` | Source: `0.0.0.0/0` (or `My IP`)
   - **HTTP** | Port `80` | Source: `0.0.0.0/0`
   - **HTTPS** | Port `443` | Source: `0.0.0.0/0`
   - **Custom TCP** | Port `5000` | Source: `0.0.0.0/0` *(temporary, remove in Step 11)*
7. Under **Configure storage**, change `8` GiB to **`20` GiB** (`gp3`).
8. Click **Launch instance** → **View all instances**.
9. Wait until **Instance state** is **Running** and **Status check** is **2/2 checks passed**.

---

## Step 4: Assign a Permanent IP (Elastic IP)

1. In EC2 left menu, click **Network & Security** → **Elastic IPs**.
2. Click **Allocate Elastic IP address** → **Allocate**.
3. Select the new Elastic IP → **Actions** → **Associate Elastic IP address**.
4. Select **Instance** → choose **`dating-be-server`** → click **Associate**.
5. Copy this IP address. Use it wherever `<ELASTIC_IP>` appears below.

---

## Step 5: Connect to Your EC2 Server

### Option A: Browser (Easiest)
1. Go to **EC2** → **Instances** → select **`dating-be-server`**.
2. Click **Connect** → tab **EC2 Instance Connect** → Username: `ubuntu` → click **Connect**.

### Option B: Windows PowerShell
```powershell
$keyPath = "$env:USERPROFILE\Downloads\dating-be-key.pem"
icacls $keyPath /inheritance:r
icacls $keyPath /grant:r "$($env:USERNAME):(R)"
ssh -i $keyPath ubuntu@<ELASTIC_IP>
```
Type `yes` and press Enter when prompted.

---

## Step 6: Install Required Software on the Server

Run these commands one by one inside the EC2 terminal:

```bash
# 1. Update Ubuntu
sudo apt update && sudo apt upgrade -y

# 2. Create 2 GB Swap Memory (prevents out-of-memory crash on 1 GB RAM)
sudo fallocate -l 2G /swapfile
sudo chmod 600 /swapfile
sudo mkswap /swapfile
sudo swapon /swapfile
echo '/swapfile none swap sw 0 0' | sudo tee -a /etc/fstab

# 3. Install Node.js 24 LTS
curl -fsSL https://deb.nodesource.com/setup_24.x | sudo -E bash -
sudo apt install -y nodejs

# 4. Install Git, Nginx, and PM2
sudo apt install -y git nginx
sudo npm install -g pm2

# 5. Verify installation
node -v && npm -v && git --version && pm2 -v && nginx -v
```

---

## Step 7: Clone Code and Install Dependencies

```bash
cd ~
git clone https://github.com/teenssoftwaresolutionsllp-lang/dating-be.git
cd ~/dating-be
npm ci
```

*(If the repo is private and asks for a password, create a GitHub **Personal Access Token (classic)** with `repo` permission under GitHub → Settings → Developer settings → Personal access tokens, and paste that token as the password.)*

*(Do NOT use `--omit=dev` because `tsx` is required for `npm run db:migrate`.)*

---

## Step 8: Add `.env` and `serviceAccountKey.json`

### 8.1 Create `.env` on EC2

```bash
cd ~/dating-be
nano .env
```

Paste your real values (copy them from your local `.env` or Render dashboard):

```env
NODE_ENV=production
PORT=5000
CORS_ORIGIN=*

DATABASE_URL=postgresql://USER:PASSWORD@HOST:5432/DB_NAME?sslmode=require

JWT_SECRET=<YOUR_JWT_SECRET>
JWT_ACCESS_EXPIRES_IN=1d
JWT_REFRESH_EXPIRES_IN=7d

OTP_EXPIRY_MINUTES=5
OTP_RESEND_COOLDOWN_SECONDS=30
OTP_DEFAULT_DEV_CODE=
MSG91_AUTH_KEY=<YOUR_MSG91_AUTH_KEY>
MSG91_TEMPLATE_ID=<YOUR_MSG91_TEMPLATE_ID>

CLOUDINARY_CLOUD_NAME=<YOUR_CLOUD_NAME>
CLOUDINARY_API_KEY=<YOUR_CLOUDINARY_API_KEY>
CLOUDINARY_API_SECRET=<YOUR_CLOUDINARY_API_SECRET>

AWS_REGION=ap-south-1
AWS_ACCESS_KEY_ID=<YOUR_AWS_ACCESS_KEY_ID>
AWS_SECRET_ACCESS_KEY=<YOUR_AWS_SECRET_ACCESS_KEY>
AWS_REKOGNITION_MIN_CONFIDENCE=80

FIREBASE_SERVICE_ACCOUNT_PATH=./serviceAccountKey.json

AGORA_APP_ID=<YOUR_AGORA_APP_ID>
AGORA_APP_CERTIFICATE=<YOUR_AGORA_APP_CERTIFICATE>

GOOGLE_MAPS_API_KEY=<YOUR_GOOGLE_MAPS_API_KEY>
```

Save and exit `nano`: press `Ctrl + O` → `Enter` → `Ctrl + X`.

Lock permissions:
```bash
chmod 600 ~/dating-be/.env
```

### 8.2 Upload `serviceAccountKey.json`

Open a **new PowerShell window on your laptop** and run:

```powershell
scp -i "$env:USERPROFILE\Downloads\dating-be-key.pem" "c:\Users\PC\OneDrive\Desktop\Dating-App\dating-be\serviceAccountKey.json" ubuntu@<ELASTIC_IP>:/home/ubuntu/dating-be/serviceAccountKey.json
```

Back in EC2 terminal:
```bash
chmod 600 ~/dating-be/serviceAccountKey.json
```

---

## Step 9: Configure Database and Run Migrations

### Option A: Keep Your Existing PostgreSQL DB (Neon / Render)
1. Leave your existing `DATABASE_URL` in `~/dating-be/.env`.
2. Go to **Run Migrations** below.

### Option B: Create a New AWS RDS PostgreSQL Database
1. AWS Console (`ap-south-1`) → search **RDS** → click **Create database**.
2. Choose **Standard create** → **PostgreSQL** → Template: **Free tier**.
3. Set:
   - **DB instance identifier:** `dating-be-db`
   - **Master username:** `postgres`
   - **Master password:** *(create a strong password)*
   - **Public access:** **No**
   - **VPC security group:** Create new → `dating-be-rds-sg`
   - **Initial database name:** `dating_app`
4. Click **Create database** and wait until status is **Available**.
5. Open `dating-be-db` → **Connectivity & security** → click **`dating-be-rds-sg`** → **Edit inbound rules** → **Add rule**:
   - **Type:** PostgreSQL (`5432`)
   - **Source:** Custom → select **`dating-be-sg`**
   - Click **Save rules**.
6. Copy the RDS **Endpoint** and update `DATABASE_URL` in `~/dating-be/.env`:
   ```env
   DATABASE_URL=postgresql://postgres:YOUR_PASSWORD@YOUR_RDS_ENDPOINT:5432/dating_app?sslmode=require
   ```
7. *(Optional: copy old data to RDS)*
   ```bash
   sudo apt install -y postgresql-client
   pg_dump "OLD_DATABASE_URL" --no-owner --no-acl -Fc -f backup.dump
   pg_restore --no-owner --no-acl -d "NEW_RDS_DATABASE_URL" backup.dump
   rm backup.dump
   ```

### Run Migrations

```bash
cd ~/dating-be
npm run db:migrate
```

---

## Step 10: Build and Start the Backend with PM2

```bash
cd ~/dating-be
npm run build
pm2 start npm --name "dating-be" -- start
pm2 logs dating-be --lines 40
```

Press `Ctrl + C` to exit logs. Then enable auto-start on server reboot:

```bash
pm2 save
pm2 startup
```

Copy and run the `sudo env PATH=...` command that `pm2 startup` prints, then run:

```bash
pm2 save
```

Test the running server:

```bash
curl http://localhost:5000/api/v1/health
```

---

## Step 11: Configure Nginx (API + Socket.IO WebSockets)

1. Create Nginx config file:

```bash
sudo nano /etc/nginx/sites-available/dating-be
```

2. Paste:

```nginx
server {
    listen 80;
    server_name _;

    client_max_body_size 25M;

    location / {
        proxy_pass http://127.0.0.1:5000;
        proxy_http_version 1.1;

        proxy_set_header Upgrade $http_upgrade;
        proxy_set_header Connection "upgrade";

        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;

        proxy_read_timeout 86400;
        proxy_send_timeout 86400;
        proxy_cache_bypass $http_upgrade;
    }
}
```

Save (`Ctrl + O` → `Enter`) and exit (`Ctrl + X`).

3. Enable and restart Nginx:

```bash
sudo ln -sf /etc/nginx/sites-available/dating-be /etc/nginx/sites-enabled/dating-be
sudo rm -f /etc/nginx/sites-enabled/default
sudo nginx -t
sudo systemctl restart nginx
sudo systemctl enable nginx
```

4. Test in your browser:
   - `http://<ELASTIC_IP>/api/v1/health`
   - `http://<ELASTIC_IP>/api-docs`
5. Go to **EC2** → **Security Groups** → **`dating-be-sg`** → **Edit inbound rules** → delete the temporary port **`5000`** rule → **Save rules**.

---

## Step 12: Add Domain Name and Free HTTPS (SSL)

1. In your domain provider DNS settings, add an **`A` record**:
   - **Type:** `A`
   - **Name:** `api`
   - **Value:** `<ELASTIC_IP>`
2. Wait 2–5 minutes, then edit Nginx config:
   ```bash
   sudo nano /etc/nginx/sites-available/dating-be
   ```
   Replace `server_name _;` with `server_name api.yourdomain.com;` and save.
3. Reload Nginx and enable HTTPS:
   ```bash
   sudo nginx -t && sudo systemctl reload nginx
   sudo apt install -y certbot python3-certbot-nginx
   sudo certbot --nginx -d api.yourdomain.com
   sudo certbot renew --dry-run
   ```
4. Verify in browser:
   - `https://api.yourdomain.com/api/v1/health`
   - `https://api.yourdomain.com/api-docs`

---

## Step 13: Update Frontend (`dating-app`) and Swagger

1. Update `dating-app/.env`:
   ```env
   EXPO_PUBLIC_API_URL=https://api.yourdomain.com
   ```
2. Update `dating-be/src/swagger.ts` server list to include `https://api.yourdomain.com`.
3. Rebuild/restart your Expo app.
4. Test all features: Health check, OTP login, photo upload, AWS Rekognition KYC, Socket.IO chat, Agora calls, and push notifications.
5. After confirming everything works for a few days, pause or delete the old Render service.

---

## Step 14: Deploy Future Code Updates

1. **On your laptop (PowerShell):**
   ```powershell
   git add .
   git commit -m "Describe your change"
   git push origin main
   ```

2. **On AWS EC2:**
   ```bash
   cd ~/dating-be
   git pull origin main
   npm ci
   npm run build
   npm run db:migrate
   pm2 restart dating-be --update-env
   pm2 logs dating-be --lines 30
   ```
