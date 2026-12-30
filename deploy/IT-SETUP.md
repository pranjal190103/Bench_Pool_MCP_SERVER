# VE Talent connector: server setup

**For:** VE IT / infrastructure
**Package:** `ve-mcp.tar.gz` (this guide and `env.example` are inside it)

## What this is

A small **Django** web service that AI assistants use as a "custom connector": Claude.ai, ChatGPT and the Gemini CLI. When a buyer asks the assistant for, say, "a Python developer for UK hours", the assistant calls this service. The service:

- reads VE's Bench Pool API every 30 minutes and keeps a copy in a local SQLite database;
- returns matching bench staff (name, work email, employee ID, photo, skills) as a card inside the chat;
- emails buyer enquiries to the sales inbox over SMTP, and keeps them in the database (readable in Django admin).

It runs under gunicorn. It needs no separate database server: everything is in one SQLite file in one folder.

## What we need from IT

1. A Linux server (the TIG VM is fine) with Python 3.10 or newer.
2. A public **HTTPS** hostname for it, for example `talent-mcp.virtualemployee.com`, with a valid certificate.
3. nginx in front of it, and the service running under systemd so it restarts by itself.
4. A Microsoft 365 mailbox for sending enquiries, with **Authenticated SMTP** turned on (or a relay connector; see the `.env` section).
5. Send the hostname and access key (step 9) back to the project owner **over a secure channel**. The connector links contain the key.

## Requirements

| Item | Value |
|---|---|
| OS | Ubuntu 22.04 / 24.04 or similar (any Linux with systemd) |
| Size | 1 vCPU, 1 GB RAM, 1 GB disk is plenty |
| Runtime | Python ≥ 3.10 with `venv`; Django 5.2, WhiteNoise and gunicorn are installed from `requirements.txt` |
| Inbound | TCP 443 from the internet. Claude.ai and ChatGPT connect from their providers' clouds (Anthropic, OpenAI), not from the office, so don't limit 443 to office IPs. |
| Outbound | TCP 443 to `d4u8k6edt3njs.cloudfront.net` (Bench Pool API); TCP 587 to `smtp.office365.com` (email); PyPI during install |
| Local port | 3100 on 127.0.0.1 only; never open it in the firewall |

## Setup

### 1. Install Python tools (skip if `python3 -m venv --help` works)

```bash
sudo apt-get update
sudo apt-get install -y python3 python3-venv
python3 --version        # 3.10 or newer
```

### 2. Create a service user and unpack

```bash
sudo useradd --system --create-home --home-dir /opt/ve-mcp --shell /usr/sbin/nologin vemcp
sudo tar -xzf ve-mcp.tar.gz -C /opt/ve-mcp
sudo mkdir -p /opt/ve-mcp/data
sudo chown -R vemcp:vemcp /opt/ve-mcp
```

Layout after this step:

```
/opt/ve-mcp/
├── IT-SETUP.md     ← this guide
├── env.example     ← settings template
├── .env            ← settings (step 4)
├── venv/           ← Python virtual environment (step 3)
├── data/           ← written by the service: talent.sqlite3, .django-secret-key
└── backend/        ← the Django project (manage.py, config/, talent/)
```

### 3. Install the Python packages

```bash
sudo -u vemcp python3 -m venv /opt/ve-mcp/venv
sudo -u vemcp /opt/ve-mcp/venv/bin/pip install --upgrade pip
sudo -u vemcp /opt/ve-mcp/venv/bin/pip install -r /opt/ve-mcp/backend/requirements.txt
```

### 4. Create the settings file

```bash
sudo cp /opt/ve-mcp/env.example /opt/ve-mcp/.env
sudo chown vemcp:vemcp /opt/ve-mcp/.env
sudo chmod 600 /opt/ve-mcp/.env
openssl rand -hex 24          # use the output as ACCESS_KEY
openssl rand -base64 48       # use the output as DJANGO_SECRET_KEY
sudo nano /opt/ve-mcp/.env
```

The service reads `/opt/ve-mcp/.env` (the folder above `backend/`). Here is the format, with what each setting does:

```ini
# ---------- Required ----------
BP_API_KEY=                     # Bench Pool API key; the project owner shares it securely
ACCESS_KEY=                     # output of: openssl rand -hex 24
DJANGO_SECRET_KEY=              # output of: openssl rand -base64 48
ALLOWED_HOSTS=talent-mcp.example.com   # the public hostname, same as nginx server_name
TRUST_PROXY=true                # real client IP and HTTPS from nginx
DATA_DIR=/opt/ve-mcp/data       # the only folder the service writes to
SERVE_SAMPLES=false             # never show made-up sample profiles

# ---------- Enquiry email (Microsoft 365) ----------
ENQUIRY_EMAIL_TO=enquiries-inbox@virtualemployee.com   # inbox for enquiries; comma-separated for several
SMTP_HOST=smtp.office365.com
SMTP_PORT=587                   # STARTTLS
SMTP_USER=                      # sending mailbox
SMTP_PASS=                      # its password (or app password)
SMTP_FROM=                      # optional; defaults to SMTP_USER

# ---------- Optional (defaults) ----------
# BENCH_REFRESH_MINUTES=30
# BENCH_INCLUDE_ASSIGNED=false
# TRIAL_URL=https://trials.virtualemployee.com/trial-setup
# RATE_RPM=120
# RATE_ENQ_IP_HOUR=5
# RATE_ENQ_EMAIL_DAY=3
# AUDIT_LOG=true
# AUTO_MIGRATE=true              # apply database updates when the service starts
# ADMIN_URL=admin/              # empty turns the admin pages off
```

Rules: one `KEY=value` per line, no spaces around `=`, no quotes needed. Comments start with `#`.

**Email:** sending is on only when `ENQUIRY_EMAIL_TO`, `SMTP_HOST`, `SMTP_USER` and `SMTP_PASS` are all set. If the tenant blocks SMTP sign-in (error `5.7.139`), either enable Authenticated SMTP for that one mailbox (Microsoft 365 admin centre → Users → the mailbox → Mail → Manage email apps → Authenticated SMTP), or use a relay connector for this server's IP and set `SMTP_AUTH=none` (see `env.example`).

### 5. Prepare the database and check everything

Run these from the project folder. Each line is one command:

```bash
cd /opt/ve-mcp/backend
M="sudo -u vemcp /opt/ve-mcp/venv/bin/python manage.py"

$M check --deploy --fail-level ERROR   # settings sanity check
$M migrate                             # creates data/talent.sqlite3 (profiles, enquiries, audit, rate limits)
$M collectstatic --noinput             # styles for the admin pages
$M test talent                         # should end with "OK" (59 tests; no network or secrets needed)
$M sync_bench check                    # reads the Bench Pool and reports, changes nothing
$M sync_bench                          # loads it: "Buyers see 2xx profiles from the Bench Pool."
$M test_email                          # sends one test message to ENQUIRY_EMAIL_TO
```

`check --deploy` lists two warnings, `security.W004` (HSTS) and `security.W008` (HTTPS redirect). They're expected: nginx and certbot handle HTTPS in front of Django (step 7).

Optional: create a sign-in for the admin pages, where sales can read enquiries:

```bash
$M createsuperuser
```

### 6. Run it under systemd

Create `/etc/systemd/system/ve-mcp.service`:

```ini
[Unit]
Description=VE Talent connector (Django MCP server for Claude and ChatGPT)
After=network-online.target
Wants=network-online.target

[Service]
User=vemcp
Group=vemcp
WorkingDirectory=/opt/ve-mcp/backend
ExecStart=/opt/ve-mcp/venv/bin/gunicorn config.wsgi:application \
    --bind 127.0.0.1:3100 --workers 3 --threads 4 --timeout 60 \
    --access-logfile - --access-logformat '%(h)s "%(m)s %(U)s" %(s)s %(b)s %(L)ss'
Environment=PYTHONDONTWRITEBYTECODE=1
Restart=always
RestartSec=5

# Hardening: the service can write only to its data folder.
NoNewPrivileges=true
ProtectSystem=strict
ProtectHome=true
PrivateTmp=true
ReadWritePaths=/opt/ve-mcp/data

[Install]
WantedBy=multi-user.target
```

The access-log format records the path (`%(U)s`) but never the query string, so the access key stays out of the logs.

```bash
sudo systemctl daemon-reload
sudo systemctl enable --now ve-mcp
systemctl status ve-mcp --no-pager
curl -s http://127.0.0.1:3100/health
```

`/health` should answer `{"status": "ok", "version": "0.3.0", "email": true, "data_source": "live", "profiles": 2xx, …}`. `email` is `false` until SMTP is filled in.

The Bench Pool refreshes by itself: on a request, if the copy is older than `BENCH_REFRESH_MINUTES`, one worker reloads it in the background.

### 7. nginx and HTTPS

The connector link carries the secret key in its query string (`?key=…`), so nginx must **not** write query strings to its access log. Create `/etc/nginx/conf.d/ve-mcp-log.conf`:

```nginx
log_format ve_mcp_nokey '$remote_addr - [$time_local] "$request_method $uri" $status $body_bytes_sent "$http_user_agent"';
```

Create `/etc/nginx/sites-available/ve-mcp` (replace the hostname):

```nginx
server {
    listen 80;
    server_name talent-mcp.example.com;

    access_log /var/log/nginx/ve-mcp.access.log ve_mcp_nokey;
    client_max_body_size 1m;

    # Admin pages: allow the office only (replace with VE's public IPs), or remove this block to leave them open.
    location /admin/ {
        allow 203.0.113.10;
        deny all;
        proxy_pass http://127.0.0.1:3100;
        proxy_set_header Host $host;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
    }

    location / {
        proxy_pass http://127.0.0.1:3100;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_read_timeout 120s;
    }
}
```

Enable it and add a certificate (Let's Encrypt shown; use VE's own certificate if you prefer):

```bash
sudo ln -s /etc/nginx/sites-available/ve-mcp /etc/nginx/sites-enabled/
sudo nginx -t && sudo systemctl reload nginx
sudo certbot --nginx -d talent-mcp.example.com
```

**No spare hostname?** You can put it under a path of an existing HTTPS site instead. Add this inside that site's `listen 443` server block, and set `ALLOWED_HOSTS` to that site's hostname:

```nginx
location /ve-mcp/ {
    proxy_pass http://127.0.0.1:3100/;      # trailing slash strips /ve-mcp
    proxy_http_version 1.1;
    proxy_set_header Host $host;
    proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
    proxy_set_header X-Forwarded-Proto $scheme;
    proxy_read_timeout 120s;
    access_log /var/log/nginx/ve-mcp.access.log ve_mcp_nokey;
}
```

The link then becomes `https://<site>/ve-mcp/mcp?src=claude&key=…`. (The admin pages expect to live at the site root, so with a path prefix set `ADMIN_URL=` to turn them off.)

### 8. Check it from outside

Replace the hostname and key:

```bash
H=https://talent-mcp.example.com
K=the-access-key

curl -s -o /dev/null -w "health:   %{http_code}\n" $H/health            # expect 200
curl -s -o /dev/null -w "no key:   %{http_code}\n" -X POST $H/mcp       # expect 403
curl -s -o /dev/null -w "with key: %{http_code}\n" -X POST "$H/mcp?src=claude&key=$K" \
  -H "Content-Type: application/json" -H "Accept: application/json, text/event-stream" \
  -d '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18","capabilities":{},"clientInfo":{"name":"check","version":"1"}}}'
                                                                         # expect 200
```

A `400` means `ALLOWED_HOSTS` doesn't match the hostname. A `403` *with* the key means the key is wrong.

### 9. Hand over

Send the project owner the hostname and `ACCESS_KEY` **over a secure channel** (not plain email or chat). To read both on the server:

```bash
sudo grep -E '^(ALLOWED_HOSTS|ACCESS_KEY)=' /opt/ve-mcp/.env
```

One server and one key serve every assistant. Only the `src` tag changes; it records which assistant each enquiry came from:

| Assistant | Connector link |
|---|---|
| Claude | `https://talent-mcp.example.com/mcp?src=claude&key=<ACCESS_KEY>` |
| ChatGPT | `https://talent-mcp.example.com/mcp?src=chatgpt&key=<ACCESS_KEY>` |
| Gemini CLI | `https://talent-mcp.example.com/mcp?src=gemini&key=<ACCESS_KEY>` |

### 10. Connect the assistants

Done by the project owner, or for ChatGPT by the workspace admin. First open `https://talent-mcp.example.com/preview?key=<ACCESS_KEY>` in a browser: the search page should load. Always paste the `/mcp?…` link into the assistant, never the `/preview` one.

#### Claude.ai

1. **Settings → Connectors → Add custom connector**.
2. Name: `Virtual Employee Bench Pool`. URL: the Claude link. Choose **No sign-in**.
3. In a new chat, turn it on under **+ → Connectors** and ask *"I need a Python developer"*.

#### ChatGPT

Needs a ChatGPT **Business, Enterprise or Edu** workspace, on the web (not the mobile app). On Business only an admin or owner can add it. On Enterprise and Edu an admin can also give a member the **Create plugins with MCPs** permission.

1. Go to chatgpt.com → **Plugins**.
2. Click **+** → **Add custom MCP server**.
3. Name: `Virtual Employee Bench Pool`. Under **Connection**, paste the ChatGPT link.
4. Authentication: choose no authentication (the key is already in the link).
5. Tick **I understand and want to continue**, then click **Create as a plugin**. It should list 6 tools.
6. Start a new chat, type **@**, choose the plugin and ask *"I need a Python developer"*.
7. An admin or owner can then publish it for the whole workspace.

ChatGPT may ask for confirmation before the résumé-request tool sends an enquiry. OpenAI has renamed these menus several times; if they differ, follow OpenAI's help article *Connecting custom MCP servers in ChatGPT*.

#### Gemini

- **Gemini app (gemini.google.com): not supported yet.** Google allows custom apps only for personal Google accounts of users aged 18+ in the US (not work accounts), and documents OAuth sign-in for them. This server uses a key in the link instead, so supporting it needs OAuth added to the server.
- **Gemini Enterprise:** no documented way to add a custom MCP server was found (December 2026).
- **Gemini CLI** (for developers and testing; text results, no card). Add this to `~/.gemini/settings.json`, then run `gemini`. `/mcp` lists the server and its tools.

```json
{
  "mcpServers": {
    "ve-bench": {
      "httpUrl": "https://talent-mcp.example.com/mcp?src=gemini&key=<ACCESS_KEY>"
    }
  }
}
```

## Running it

`M` below is `sudo -u vemcp /opt/ve-mcp/venv/bin/python /opt/ve-mcp/backend/manage.py`.

| Task | Command |
|---|---|
| Status | `systemctl status ve-mcp` |
| Logs | `journalctl -u ve-mcp -f` |
| After editing `.env` | `sudo systemctl restart ve-mcp` |
| Refresh the bench now | `$M sync_bench` |
| Test email | `$M test_email` |
| Read enquiries | `https://<host>/admin/` → Enquiries (sign in with the superuser) |
| Change the access key | Edit `ACCESS_KEY`, restart, send the new link. The old link stops working at once. |

**Updating:** the service applies any database migrations itself when it starts (`AUTO_MIGRATE`, on by default), so for a git checkout `git pull` followed by `systemctl restart ve-mcp` is enough. The log shows `Applying database updates: …` when it does. The steps below are for a package, and still run `migrate` by hand.

**Updating to a new package:**

```bash
sudo systemctl stop ve-mcp
sudo -u vemcp /opt/ve-mcp/venv/bin/python -c "import sqlite3; s=sqlite3.connect('/opt/ve-mcp/data/talent.sqlite3'); s.backup(sqlite3.connect('/opt/ve-mcp/data/backup-before-update.sqlite3'))"
sudo rm -rf /opt/ve-mcp/backend
sudo tar -xzf ve-mcp.tar.gz -C /opt/ve-mcp
sudo chown -R vemcp:vemcp /opt/ve-mcp
cd /opt/ve-mcp/backend
sudo -u vemcp /opt/ve-mcp/venv/bin/pip install -r requirements.txt
M="sudo -u vemcp /opt/ve-mcp/venv/bin/python manage.py"
$M migrate && $M collectstatic --noinput && $M test talent
sudo systemctl start ve-mcp
```

**Backups:** back up `/opt/ve-mcp/data/talent.sqlite3`. It holds the enquiries and the audit log; the profiles in it are rebuilt from the Bench Pool API. Copy it safely while the service runs with SQLite's backup API (same one-liner as above, with a dated file name), not with a plain `cp`.

## Security notes

- **Who can see profiles:** anyone holding the connector link sees bench staff names, work emails, employee IDs and photos. Treat the link like a password, and change `ACCESS_KEY` if it leaks. Legal/HR should confirm that showing these details to buyers is approved before launch.
- **Secrets:** `/opt/ve-mcp/.env` holds the Bench Pool key, the access key, the Django secret and the SMTP password. Keep it mode 600, owned by `vemcp`, and out of widely readable backups.
- **Stored data:** the enquiries table holds the buyer's name, email and message. The audit log stores buyer emails only as hashes.
- **Built-in checks:** requests without the key get `403`; Django rejects any `Host` header not in `ALLOWED_HOSTS`; rate limits per IP and per buyer email are shared by all workers; photos load only from the Bench Pool's S3 address.
- **Admin pages:** read-only, behind Django sign-in. Limit `/admin/` to office IPs in nginx, or set `ADMIN_URL=` to turn them off.
- **Exposure:** gunicorn listens on 127.0.0.1 only; nginx is the only way in. `DJANGO_DEBUG` must stay off.
