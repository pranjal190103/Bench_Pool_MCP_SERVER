# VE Talent connector: server setup

**For:** VE IT / infrastructure
**Package:** `ve-mcp.tar.gz` (this guide and `env.example` are inside it)

## What this is

A small Node.js web service that Claude.ai uses as a "custom connector". When a buyer asks Claude for, say, "a Python developer for UK hours", Claude calls this service. The service:

- reads VE's Bench Pool API every 30 minutes and keeps a copy in a local SQLite file;
- returns matching bench staff (name, work email, employee ID, photo, skills) as a card inside Claude;
- emails buyer enquiries to the sales inbox over SMTP.

It is one process and needs no separate database server. All data it writes goes into one folder.

## What we need from IT

1. A Linux server (the TIG VM is fine) with Node.js 22.13 or newer.
2. A public **HTTPS** hostname for it, for example `talent-mcp.virtualemployee.com`, with a valid certificate.
3. nginx in front of it, and the service running under systemd so it restarts by itself.
4. A Microsoft 365 mailbox for sending enquiries, with **Authenticated SMTP** turned on (or a relay connector; see the `.env` section).
5. Send the final connector link (step 8) back to the project owner **over a secure channel**. The link contains a secret key.

## Requirements

| Item | Value |
|---|---|
| OS | Ubuntu 22.04 / 24.04 or similar (any Linux with systemd) |
| Size | 1 vCPU, 512 MB RAM, 1 GB disk is plenty |
| Runtime | Node.js ≥ 22.13 (uses the built-in `node:sqlite`) |
| Inbound | TCP 443 from the internet. Claude.ai connects from Anthropic's cloud, not from the office, so don't limit 443 to office IPs. |
| Outbound | TCP 443 to `d4u8k6edt3njs.cloudfront.net` (Bench Pool API); TCP 587 to `smtp.office365.com` (email); the npm registry during install |
| Local port | 3100 on 127.0.0.1 only; never open it in the firewall |

## Setup

### 1. Install Node.js (skip if `node -v` shows v22.13 or newer)

```bash
curl -fsSL https://deb.nodesource.com/setup_22.x | sudo -E bash -
sudo apt-get install -y nodejs
node -v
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
├── data/           ← written by the service: talent.db, enquiries.jsonl, audit.jsonl
└── server/         ← the application
```

### 3. Install dependencies, build, test

```bash
cd /opt/ve-mcp/server
sudo -u vemcp npm ci
sudo -u vemcp npm run build
sudo -u vemcp npm test
```

`npm test` should finish with every test passing (`# fail 0`).

### 4. Create the settings file

```bash
sudo cp /opt/ve-mcp/env.example /opt/ve-mcp/.env
sudo chown vemcp:vemcp /opt/ve-mcp/.env
sudo chmod 600 /opt/ve-mcp/.env
openssl rand -hex 24          # use the output as ACCESS_KEY
sudo nano /opt/ve-mcp/.env
```

The service reads `/opt/ve-mcp/.env` (the folder above `server/`). Here is the format, with what each setting does:

```ini
# ---------- Required ----------
BP_API_KEY=                     # Bench Pool API key; the project owner shares it securely
ACCESS_KEY=                     # output of: openssl rand -hex 24
ALLOWED_HOSTS=talent-mcp.example.com   # the public hostname, same as nginx server_name
HOST=127.0.0.1                  # listen locally; nginx is the only way in
PORT=3100
TRUST_PROXY=true                # real client IP from nginx, used for rate limits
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
```

Rules: one `KEY=value` per line, no spaces around `=`, no quotes needed. Comments start with `#`.

**Email:** sending is on only when `ENQUIRY_EMAIL_TO`, `SMTP_HOST`, `SMTP_USER` and `SMTP_PASS` are all set. If the tenant blocks SMTP sign-in (error `5.7.139`), either enable Authenticated SMTP for that one mailbox (Microsoft 365 admin centre → Users → the mailbox → Mail → Manage email apps → Authenticated SMTP), or use a relay connector for this server's IP and set `SMTP_AUTH=none` (see `env.example`).

Check the settings before going further. This runs the server in the foreground once:

```bash
cd /opt/ve-mcp/server
sudo -u vemcp node --disable-warning=ExperimentalWarning dist/index.js
```

Expect `VE MCP server on http://127.0.0.1:3100/mcp …` and, a few seconds later, `Bench Pool: 806 records, 2xx shown …`. Press Ctrl+C.

Test email (sends one test message to `ENQUIRY_EMAIL_TO`):

```bash
sudo -u vemcp npm run test-email
```

### 5. Run it under systemd

Check the Node path with `which node` and use it in `ExecStart`. Create `/etc/systemd/system/ve-mcp.service`:

```ini
[Unit]
Description=VE Talent connector (MCP server for Claude.ai)
After=network-online.target
Wants=network-online.target

[Service]
User=vemcp
Group=vemcp
WorkingDirectory=/opt/ve-mcp/server
ExecStart=/usr/bin/node --disable-warning=ExperimentalWarning dist/index.js
Environment=NODE_ENV=production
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

```bash
sudo systemctl daemon-reload
sudo systemctl enable --now ve-mcp
systemctl status ve-mcp --no-pager
curl -s http://127.0.0.1:3100/health
```

`/health` should answer `{"status":"ok","version":"0.2.0",…}`, ending in `"email":true` once SMTP is filled in.

### 6. nginx and HTTPS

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

    location / {
        proxy_pass http://127.0.0.1:3100;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_buffering off;          # responses may stream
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
    proxy_buffering off;
    proxy_read_timeout 120s;
    access_log /var/log/nginx/ve-mcp.access.log ve_mcp_nokey;
}
```

The link then becomes `https://<site>/ve-mcp/mcp?src=claude&key=…`.

### 7. Check it from outside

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

A `403` *with* the key means `ALLOWED_HOSTS` doesn't match the hostname, or the key is wrong.

### 8. Hand over

Send the project owner this link **over a secure channel** (not plain email or chat):

```
https://talent-mcp.example.com/mcp?src=claude&key=<ACCESS_KEY>
```

It is added in Claude.ai under Settings → Connectors → Add custom connector, with **No sign-in**.

## Running it

| Task | Command |
|---|---|
| Status | `systemctl status ve-mcp` |
| Logs | `journalctl -u ve-mcp -f` |
| After editing `.env` | `sudo systemctl restart ve-mcp` |
| Test email | `cd /opt/ve-mcp/server && sudo -u vemcp npm run test-email` |
| Change the access key | Edit `ACCESS_KEY`, restart, send the new link. The old link stops working at once. |

**Updating to a new package:**

```bash
sudo systemctl stop ve-mcp
sudo cp -a /opt/ve-mcp/data /opt/ve-mcp/data.bak-$(date +%F)
sudo rm -rf /opt/ve-mcp/server
sudo tar -xzf ve-mcp.tar.gz -C /opt/ve-mcp
sudo chown -R vemcp:vemcp /opt/ve-mcp/server
cd /opt/ve-mcp/server && sudo -u vemcp npm ci && sudo -u vemcp npm run build && sudo -u vemcp npm test
sudo systemctl start ve-mcp
```

**Backups:** back up `/opt/ve-mcp/data/enquiries.jsonl` and `audit.jsonl`. `talent.db` is rebuilt from the Bench Pool API on every start, so it doesn't need a backup.

## Security notes

- **Who can see profiles:** anyone holding the connector link sees bench staff names, work emails, employee IDs and photos. Treat the link like a password, and change `ACCESS_KEY` if it leaks. Legal/HR should confirm that showing these details to buyers is approved before launch.
- **Secrets:** `/opt/ve-mcp/.env` holds the Bench Pool key, the access key and the SMTP password. Keep it mode 600, owned by `vemcp`, and out of widely readable backups.
- **Stored data:** `enquiries.jsonl` holds the buyer's name, email and message. `audit.jsonl` stores buyer emails only as hashes.
- **Built-in checks:** requests without the key get `403`; the service checks the `Host` header against `ALLOWED_HOSTS`; rate limits apply per IP and per buyer email; photos load only from the Bench Pool's S3 address.
- **Exposure:** the service listens on 127.0.0.1 only; nginx is the only way in.
