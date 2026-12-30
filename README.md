# VE Talent Connector

**Hire Virtual Employee experts without leaving Claude or ChatGPT.**

A buyer types *"I need a Python developer for UK hours"* in Claude or ChatGPT. The assistant searches Virtual Employee's live bench and shows matching people in the chat as an interactive card: photo, name, employee ID, skills, fit score and availability. From the card the buyer can **start a trial**, **shortlist** people and **request their résumés**. The request is emailed straight to VE's sales inbox.

One remote [MCP](https://modelcontextprotocol.io) server, built with **Django**, serves both assistants.

> **New to the project?** Read the [project guide](docs/PROJECT-GUIDE.md): architecture, data flow, search algorithm, security model, design decisions and how to change things.

![Python](https://img.shields.io/badge/python-%E2%89%A53.10-3776AB?logo=python&logoColor=white)
![Django](https://img.shields.io/badge/Django-5.2-092E20?logo=django&logoColor=white)
![MCP](https://img.shields.io/badge/MCP-Streamable%20HTTP-000000)
![Tests](https://img.shields.io/badge/tests-65%20passing-2ea44f)
![Status](https://img.shields.io/badge/status-proof%20of%20concept-orange)

---

## Contents

- [How it works](#how-it-works)
- [Features](#features)
- [Quick start](#quick-start)
- [Project layout](#project-layout)
- [Where profiles come from](#where-profiles-come-from)
- [Tools](#tools)
- [The in-chat card](#the-in-chat-card)
- [Enquiries and email](#enquiries-and-email)
- [Configuration](#configuration)
- [Connect it to Claude, ChatGPT or Gemini](#connect-it-to-claude-chatgpt-or-gemini)
- [Deploy to a server](#deploy-to-a-server)
- [Security and privacy](#security-and-privacy)
- [Development](#development)
- [Status and roadmap](#status-and-roadmap)

---

## How it works

```mermaid
flowchart LR
    B["Buyer in Claude / ChatGPT<br/><i>I need a Python developer</i>"] --> A[AI assistant]
    A -- "MCP over HTTPS<br/>(?key=access key)" --> S["VE Talent Connector<br/>(Django)"]
    S -- "every 30 min" --> BP[(VE Bench Pool API)]
    S --- DB[(SQLite<br/>profiles · enquiries · audit)]
    S -- "interactive card" --> A
    S -- "enquiry email (SMTP)" --> M[VE sales inbox]
    A -. "Start a trial" .-> T[trials.virtualemployee.com]
```

1. The server keeps a copy of VE's bench from the Bench Pool API in SQLite and refreshes it every 30 minutes.
2. The assistant calls `find_experts` with the buyer's words. The server works out the role, skills, seniority, time zone and industry, then ranks every bench profile out of 100.
3. The results come back as an interactive card (MCP Apps), and as plain text for clients without card support.
4. When the buyer requests résumés, the server checks the enquiry (consent, no sensitive data, rate limits), emails it to sales, stores it, and returns a reference such as `VE-ENQ-…`.

## Features

- **Live bench data.** Real VE staff on the bench, refreshed automatically. The last good copy is kept if the API is down.
- **Plain-English search.** *"Bookkeeper who knows Xero"*, *"PHP Laravel developer, UK hours"*, *"AI engineer"*. Synonyms and related titles are understood. Nobody is made up: *"I need a plumber"* returns no match.
- **Explainable ranking.** Each match shows its score, which skills it matched and what's missing.
- **Rich cards.** Photo, name, employee ID, work email, skills, experience, availability and working-hour overlap.
- **Start a trial** button on every card. It opens VE's trial setup page.
- **Shortlist → request résumés**, with a preview of exactly what is sent, a consent checkbox and a reference number.
- **Job-brief writer.** Turns a vague need into a structured brief, and marks which fields were provided, inferred or suggested.
- **Guard-rails enforced on the server,** so the assistant can't skip them: consent, sensitive-data blocking, rate limits, duplicate suppression and an access key.
- **Django admin** for sales and staff: read enquiries, profiles, the audit log and sync status.
- **One server, several assistants.** Works in Claude and ChatGPT, and in the Gemini CLI. Enquiries are tagged with the platform they came from.

## Quick start

Requires **Python 3.10 or newer**.

```bash
git clone <this-repo>
cd Talent-Poc/backend
python -m venv .venv
.venv/Scripts/activate            # Windows (PowerShell: .venv\Scripts\Activate.ps1)
# source .venv/bin/activate       # macOS / Linux
pip install -r requirements.txt
python manage.py migrate
python manage.py test talent       # 65 tests
python manage.py runserver 127.0.0.1:3000
```

Open **http://127.0.0.1:3000/preview** and search for *"I want a Python developer"*. With no Bench Pool key, the server shows 40 clearly labelled **sample** profiles.

To use the real bench, create `Talent-Poc/.env`:

```ini
BP_API_KEY=your-bench-pool-key
```

Then run `python manage.py sync_bench` and restart the server. The server also refreshes the bench by itself every 30 minutes.

## Project layout

```
Talent-Poc/
├── backend/                   Django project (the MCP server)
│   ├── manage.py
│   ├── requirements.txt       Django, WhiteNoise, gunicorn
│   ├── config/                settings (all from .env), urls, wsgi, .env reader
│   └── talent/                the app
│       ├── views.py           /health, /preview, POST /mcp (key, rate limit, header checks)
│       ├── mcp.py             MCP protocol: initialize, tools, resources, JSON-RPC
│       ├── schema.py          tool-argument checking
│       ├── find.py            find_experts: role resolution, scoring, ranking
│       ├── search.py, text.py, infer.py   role search, skill/time-zone/industry reading
│       ├── brief.py           build_role_brief
│       ├── enquiry.py, mailer.py, guards.py   submit_hiring_enquiry, email, sensitive-data checks
│       ├── bench.py           Bench Pool fetch, mapping, background refresh
│       ├── csv_import.py      CSV import
│       ├── pool.py            profiles served to buyers, imports
│       ├── models.py, admin.py   Expert, Enquiry, AuditEvent, SyncState; read-only admin
│       ├── ratelimit.py, audit.py
│       ├── data/              catalogue, process text, samples, tool definitions, instructions
│       ├── ui/studio.html     built in-chat card (generated from ui/)
│       ├── management/commands/   sync_bench, import_experts, test_email
│       └── tests/             65 tests
├── ui/                        React in-chat card (MCP App), built with Vite into one file
├── plugin/                    Claude plugin: manifest, server reference, 3 skills
├── deploy/                    IT setup guide and .env template for a permanent server
└── docs/                      project guide (architecture and internals) and PoC report (PDF)
```

## Where profiles come from

### VE Bench Pool (default)

Set `BP_API_KEY`. The server then:

- refreshes the copy when it is older than `BENCH_REFRESH_MINUTES` (default 30). One worker reloads it in the background, logging counts only;
- **shows** people whose status is *Bench*. Full bench hours show as *Available now*, fewer as *Available now, part-time*. People assigned to clients are hidden unless `BENCH_INCLUDE_ASSIGNED=true`;
- **copies** specialisms, skills, years of experience, shift hours (shown on the card as the real shift, e.g. *Shift 12:00–21:00 IST*, and turned into UK / US / Australia overlap for ranking), a short summary of the job profile, plus the **name, work email, employee ID and photo**. Photos are accepted only from VE's photo store;
- **leaves out** manager, department, video and hours data. A summary is dropped if it names a person or contains contact details;
- keeps the last good copy if the API fails or returns nobody.

```bash
python manage.py sync_bench check   # report only, changes nothing
python manage.py sync_bench         # refresh now
```

### CSV import (optional)

To add people from another system, use a CSV with headings such as *Emp ID*, *Designation*, *Experience*, *Skill Set*, *Notice Period* and *Consent* (or `source_id`, `role_title`, `years_experience`, `skills`, `published`).

```bash
python manage.py import_experts path/to/experts.csv check   # validate only
python manage.py import_experts path/to/experts.csv         # load
python manage.py import_experts path/to/experts.csv sync    # load, and hide people no longer in the file
```

`published` must be `yes` only for people who agreed to be listed. Name, email and phone columns are never stored, and rows containing emails, phone numbers or links are skipped. Bench and CSV profiles live side by side, and neither sync touches the other's rows.

### Sample profiles

40 invented profiles, labelled *Sample data* everywhere. They are served only while no real profile is published. Set `SERVE_SAMPLES=false` in production.

## Tools

| Tool | Writes data | What it does |
|---|---|---|
| `find_experts` | No | Takes the request in plain words and ranks profiles, with reasons and gaps. Returns nobody if nobody fits. |
| `search_roles` | No | Maps plain-English needs to catalogue roles. Returns nothing for work VE doesn't do. |
| `get_role_details` | No | Skills, tasks, experience bands and scoping questions for a role. |
| `get_hiring_process` | No | Steps, engagement models, NDA and security. Never prices. |
| `build_role_brief` | No | Structures a vague need into a brief, with each field marked *provided*, *inferred* or *suggested*, plus open questions. |
| `submit_hiring_enquiry` | **Yes** | Sends the buyer's enquiry (optionally with shortlisted `profile_ids`) to VE sales. |

### How a request is ranked

| Factor | Weight | Notes |
|---|---|---|
| Role | 35 | Exact title (including other specialisms) 100%, same job family 75%, "has the skills for a job nobody holds" 70% |
| Skills | 35 | Matches skills inside longer phrases and titles |
| Seniority | 15 | Junior / mid / senior, from years of experience |
| Working hours | 10 | IST shift overlap of 4+ hours with 9–5 local time (UK, US Eastern/Pacific, Australia). The reason or gap names the shift, e.g. *Shift 08:00–17:00 IST overlaps US Eastern hours by less than 4 hours* |
| Industry | 5 | |

Anything the buyer didn't mention counts half. Right-role profiles come first. People in other roles appear only if they have most of the requested skills, and the card says so.

### Enquiry guard-rails

`submit_hiring_enquiry` enforces these rules on the server:

- refuses the enquiry unless `consent_to_contact` is true;
- rejects card numbers, government IDs (SSN, NI, Aadhaar, PAN), passwords, keys and patient details. The error names the category but never repeats the value;
- rejects disposable email addresses, flags personal ones, and rejects briefs that are too short or stuffed with links;
- returns the first reference for a repeat send within 24 hours instead of creating a second lead;
- applies rate limits per IP and per buyer email, shared by all worker processes;
- tags each enquiry with its platform (`?src=claude` / `chatgpt` / `gemini`);
- writes an audit log of tool, source, outcome and a **hashed** email. It never stores names or brief text in the audit log.

## The in-chat card

`find_experts`, `build_role_brief` and `submit_hiring_enquiry` render an interactive card in hosts that support MCP Apps.

| View | What the buyer sees |
|---|---|
| **Profiles** | Photo, name, employee ID, email, fit score, skills, experience, availability, working hours and gaps. Filters, **Start a trial** and **Shortlist** |
| **Request résumés** | Form, preview of exactly what is sent, required consent, reference number |
| **Job brief** | Full brief with guessed fields marked |

**Preview in a browser:** open `/preview` on the running server. Add `?auto=find,shortlist,form` or `?auto=find,brief` to click through automatically. If `ACCESS_KEY` is set, add `&key=…`.

**Change the card:** edit `ui/src`, then rebuild (needs Node.js):

```bash
cd ui
npm install
npm run build      # writes backend/talent/ui/studio.html; the server picks it up without a restart
```

## Enquiries and email

Each enquiry is stored in the database (readable at `/admin/` → *Enquiries*) and emailed to `ENQUIRY_EMAIL_TO`, with the buyer as *Reply-To* so sales can reply directly.

```ini
ENQUIRY_EMAIL_TO=sales-inbox@example.com
SMTP_HOST=smtp.office365.com
SMTP_PORT=587
SMTP_USER=sending-mailbox@example.com
SMTP_PASS=…
```

```bash
python manage.py test_email        # sends one test message and explains common Microsoft 365 errors
python manage.py createsuperuser   # a sign-in for the admin pages
```

Microsoft 365 error `5.7.139` means SMTP sign-in is disabled for the mailbox. An admin must enable **Authenticated SMTP** for it, or use a relay connector with `SMTP_AUTH=none`. Until email is configured, enquiries are still stored and the card says *Test mode*.

## Configuration

Settings come from environment variables, or from a `.env` file in the repo root (`Talent-Poc/.env`) or in `backend/.env`. Real environment variables win. Relative paths are taken from `backend/`. See [`deploy/env.example`](deploy/env.example) for a fully commented template.

| Variable | Default | Purpose |
|---|---|---|
| `ALLOWED_HOSTS` | — | Public hostname(s), comma-separated. `localhost` and `127.0.0.1` are always allowed |
| `TRUST_PROXY` | `false` | `true` behind nginx or a load balancer: real client IP for rate limits, HTTPS from `X-Forwarded-Proto` |
| `ACCESS_KEY` | — | When set, `/mcp` answers only URLs ending in `key=<this>`. **Always set it on a public server** |
| `DJANGO_SECRET_KEY` | made on first start | Django's secret, kept in `DATA_DIR/.django-secret-key` if not set |
| `DJANGO_DEBUG` | `false` | Never `true` on a public server |
| `DATA_DIR` | `backend/data` | SQLite database and secret key |
| `TALENT_DB` | `DATA_DIR/talent.sqlite3` | Database file |
| `SERVE_SAMPLES` | `true` | `false` in production |
| `BP_API_KEY` | — | Turns on the Bench Pool sync |
| `BENCH_POOL_API_URL` | VE's endpoint | |
| `BENCH_REFRESH_MINUTES` | `30` | `0` loads once only |
| `BENCH_INCLUDE_ASSIGNED` | `false` | Also show staff assigned to clients |
| `BENCH_PHOTO_ORIGIN` | VE's S3 store | The only origin photos are shown from |
| `TRIAL_URL` | VE trial setup page | Target of the **Start a trial** button |
| `ENQUIRY_EMAIL_TO` | — | Inbox(es) for enquiries, comma-separated |
| `SMTP_HOST` / `SMTP_PORT` | — / `587` | Mail server (465 uses SSL, others STARTTLS) |
| `SMTP_USER` / `SMTP_PASS` | — | Sending mailbox. Email turns on when these, `SMTP_HOST` and `ENQUIRY_EMAIL_TO` are set |
| `SMTP_FROM` | `SMTP_USER` | Sender address |
| `SMTP_AUTH` | — | `none` for a relay that needs no sign-in |
| `RATE_RPM` / `RATE_ENQ_IP_HOUR` / `RATE_ENQ_EMAIL_DAY` | `120` / `5` / `3` | Rate limits |
| `AUDIT_LOG` | `true` | Record each tool call |
| `AUTO_MIGRATE` | `true` | Apply pending database migrations when the server starts, so an update is `git pull` plus a restart |
| `ADMIN_URL` | `admin/` | Where the admin pages live; empty turns them off |

## Connect it to Claude, ChatGPT or Gemini

One server and one key serve every assistant. Only the `src` tag changes; it labels enquiries and the audit log with the platform:

```
https://<your-host>/mcp?src=<claude|chatgpt|gemini>&key=<ACCESS_KEY>
```

| Assistant | Status | Card |
|---|---|---|
| Claude.ai | ✅ Tested | Yes |
| ChatGPT (Business, Enterprise, Edu) | 🧪 Supported by the server, not yet tested in a workspace | Yes: ChatGPT implements the same MCP Apps standard |
| Gemini CLI | 🧪 Supported by the server, not yet tested | No, text results |
| Gemini app | ❌ Not supported yet: needs OAuth sign-in; US personal accounts only | — |

**Claude.ai:** Settings → Connectors → **Add custom connector**. Name it *Virtual Employee*, paste the URL with `?src=claude` and choose **No sign-in**. In a new chat, turn it on under **+ → Connectors** and ask *"I need a Python developer"*.

**ChatGPT:** on the web, **Plugins → + → Add custom MCP server**. Paste the URL with `?src=chatgpt`, choose no authentication, tick the risk warning and click **Create as a plugin**. In a new chat, type **@** and pick it. It needs a Business, Enterprise or Edu workspace; on Business only an admin or owner can add it. It isn't available in the mobile app.

**Gemini CLI:** add the server to `~/.gemini/settings.json`:

```json
{
  "mcpServers": {
    "ve-bench": { "httpUrl": "https://<your-host>/mcp?src=gemini&key=<ACCESS_KEY>" }
  }
}
```

**Gemini app:** Google allows custom MCP apps only for personal accounts in the US (18+), and documents OAuth sign-in for them. The server would need OAuth instead of the key in the link (see the roadmap).

Step-by-step instructions for each assistant are in [`deploy/IT-SETUP.md`](deploy/IT-SETUP.md), step 10.

**Claude Code:** the repo's `.mcp.json` registers `http://127.0.0.1:3000/mcp?src=claude` for local development (`runserver 127.0.0.1:3000`).

**MCP Inspector:** `npx @modelcontextprotocol/inspector`, choose *Streamable HTTP*, and enter the local URL.

### Temporary public demo (no server needed)

Claude.ai and ChatGPT need a public HTTPS address. A Cloudflare quick tunnel gives you one without an account:

```bash
# terminal 1: always set an access key on a public link
cd backend
ACCESS_KEY=$(openssl rand -hex 16) TRUST_PROXY=true python manage.py runserver 127.0.0.1:3100

# terminal 2: cloudflared from Cloudflare's GitHub releases, saved in tools/ (git-ignored)
tools/cloudflared tunnel --url http://127.0.0.1:3100 --http-host-header localhost
```

Use the printed `https://<random-words>.trycloudflare.com/mcp?src=claude&key=…` as the connector URL. The address changes every time the tunnel restarts, and stops working when your machine sleeps. Use it for demos only.

## Deploy to a server

[`deploy/IT-SETUP.md`](deploy/IT-SETUP.md) is a complete runbook for a permanent install. In summary:

1. A Linux VM with Python 3.10+, and a dedicated `vemcp` service user under `/opt/ve-mcp`, with a virtual environment.
2. `/opt/ve-mcp/.env` from [`deploy/env.example`](deploy/env.example), mode `600`.
3. `migrate`, `collectstatic`, `test talent`, `sync_bench`.
4. **gunicorn** under a hardened **systemd** unit (`ProtectSystem=strict`, writes only to `DATA_DIR`), with an access log that never records the `?key=` query string.
5. **nginx** + TLS in front, also logging without query strings; `/admin/` limited to office IPs.
6. Checks from outside: `/health` → 200, `/mcp` without the key → 403, with the key → 200.

To build a deployable package (no secrets, data, virtual environment or caches), run from the repo root:

```bash
tar -czf deploy/ve-mcp.tar.gz -C deploy IT-SETUP.md env.example \
    -C .. --exclude='backend/.venv' --exclude='backend/data' --exclude='backend/data-*' \
    --exclude='backend/staticfiles' --exclude='__pycache__' --exclude='*.pyc' backend
```

## Security and privacy

- **Access key.** With `ACCESS_KEY` set, every `/mcp` request must carry `?key=`. The key is compared in constant time; wrong or missing keys get `403`. Treat the connector URL like a password.
- **Host check.** Django rejects any `Host` header not in `ALLOWED_HOSTS` (DNS-rebinding protection).
- **Personal data shown to buyers.** Bench cards show staff name, work email, employee ID and photo. **Legal and HR must approve this before a public launch**, and sales should agree to buyers contacting staff directly.
- **No pricing.** The assistant is told never to quote prices, rates, discounts or trial terms. It points to the trial page instead. A test checks the tool output for this.
- **Secrets** live only in `.env`, which is git-ignored, along with `data/`, `.venv/`, `tools/` and build output. The server never logs keys, and logs only counts from the Bench Pool.
- **Stored data.** The enquiries table holds the buyer's name, email and message. The audit log holds hashed emails only. The admin pages are read-only and need a Django sign-in.

## Development

```bash
cd backend
python manage.py runserver 127.0.0.1:3000   # reloads on code changes
python manage.py test talent                # 65 tests: search, bench mapping, import, tools, card, HTTP, key, email, .env
python manage.py check
```

The tests use fakes (a local HTTP server for the Bench Pool, Django's in-memory mail outbox), so they need no network or secrets.

**Stack:** Python · Django 5.2 · SQLite (WAL) · WhiteNoise · gunicorn · MCP stateless Streamable HTTP (JSON responses), implemented in `talent/mcp.py` · React + Vite single-file card with `@modelcontextprotocol/ext-apps`.

## Status and roadmap

This is a **proof of concept**.

| Item | Status |
|---|---|
| Bench Pool sync, search, card, trial button | ✅ Working |
| Enquiry storage and email | ✅ Built; email needs a mailbox with SMTP enabled |
| Shared rate limits and duplicate detection | ✅ In the database, shared by all workers |
| Permanent hosting | 📋 Runbook ready ([`deploy/IT-SETUP.md`](deploy/IT-SETUP.md)) |
| Role catalogue (`backend/talent/data/catalogue.json`) | ✏️ Draft, 15 roles; recruiting to approve |
| Process, engagement and NDA wording (`backend/talent/data/process.json`) | ✏️ Draft; sales and legal to approve |
| CRM delivery | ⏳ Not built; enquiries go to email and the database. Add it in `submit_enquiry()` in `backend/talent/enquiry.py` |
| ChatGPT as a custom MCP server (Business, Enterprise, Edu) | 🧪 Supported by the server; to be tested in a workspace |
| ChatGPT public plugin listing and domain verification | ⏳ Not built |
| Gemini CLI | 🧪 Supported by the server; text results only |
| Gemini app (needs OAuth sign-in) | ⏳ Not built |
| Plugin privacy policy and support links | ⏳ Legal and marketing |

### Notes on the implementation guide

- **Profiles first.** The guide defers real profiles to phase 2. This PoC shows bench profiles behind a private access key, because the goal is an Upwork-style search.
- **Protocol version.** The guide targets the 2026-07-28 stateless spec. The server negotiates versions up to 2025-11-25 and is already stateless (no sessions), so adding the newer version is a one-line change in `talent/mcp.py` once hosts support it.
- **ChatGPT listing.** It must not mention pricing, discounts or free trials.

---

© Virtual Employee. Internal project, not licensed for redistribution.
