# VE Talent Connector

**Hire Virtual Employee experts without leaving Claude or ChatGPT.**

A buyer types *"I need a Python developer for UK hours"* in Claude or ChatGPT. The assistant searches Virtual Employee's live bench and shows matching people in the chat as an interactive card: photo, name, employee ID, skills, fit score and availability. From the card the buyer can **start a trial**, **shortlist** people and **request their résumés**. The request is emailed straight to VE's sales inbox.

One remote [MCP](https://modelcontextprotocol.io) server serves both assistants.

> **New to the project?** Read the [project guide](docs/PROJECT-GUIDE.md): architecture, data flow, search algorithm, security model, design decisions and how to change things.

![Node](https://img.shields.io/badge/node-%E2%89%A522.13-339933?logo=node.js&logoColor=white)
![TypeScript](https://img.shields.io/badge/TypeScript-strict-3178C6?logo=typescript&logoColor=white)
![MCP](https://img.shields.io/badge/MCP-Streamable%20HTTP-000000)
![Tests](https://img.shields.io/badge/tests-50%20passing-2ea44f)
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
- [Enquiry email](#enquiry-email)
- [Configuration](#configuration)
- [Connect it to Claude or ChatGPT](#connect-it-to-claude-or-chatgpt)
- [Deploy to a server](#deploy-to-a-server)
- [Security and privacy](#security-and-privacy)
- [Development](#development)
- [Status and roadmap](#status-and-roadmap)

---

## How it works

```mermaid
flowchart LR
    B["Buyer in Claude / ChatGPT<br/><i>I need a Python developer</i>"] --> A[AI assistant]
    A -- "MCP over HTTPS<br/>(?key=access key)" --> S[VE Talent Connector]
    S -- "every 30 min" --> BP[(VE Bench Pool API)]
    S --- DB[(SQLite<br/>talent.db)]
    S -- "interactive card" --> A
    S -- "enquiry email (SMTP)" --> M[VE sales inbox]
    A -. "Start a trial" .-> T[trials.virtualemployee.com]
```

1. The server loads VE's bench from the Bench Pool API at start-up and every 30 minutes, and keeps a copy in SQLite.
2. The assistant calls `find_experts` with the buyer's words. The server works out the role, skills, seniority, time zone and industry, then ranks every bench profile out of 100.
3. The results come back as an interactive card (MCP Apps), and as plain text for clients without card support.
4. When the buyer requests résumés, the server checks the enquiry (consent, no sensitive data, rate limits), emails it to sales and returns a reference such as `VE-ENQ-…`.

## Features

- **Live bench data.** Real VE staff on the bench, refreshed automatically. The last good copy is kept if the API is down.
- **Plain-English search.** *"Bookkeeper who knows Xero"*, *"PHP Laravel developer, UK hours"*, *"AI engineer"*. Synonyms and related titles are understood. Nobody is made up: *"I need a plumber"* returns no match.
- **Explainable ranking.** Each match shows its score, which skills it matched and what's missing.
- **Rich cards.** Photo, name, employee ID, work email, skills, experience, availability and working-hour overlap.
- **Start a trial** button on every card. It opens VE's trial setup page.
- **Shortlist → request résumés**, with a preview of exactly what is sent, a consent checkbox and a reference number.
- **Job-brief writer.** Turns a vague need into a structured brief, and marks which fields were provided, inferred or suggested.
- **Guard-rails enforced on the server,** so the assistant can't skip them: consent, sensitive-data blocking, rate limits, duplicate suppression and an access key.
- **One server, two assistants.** Works in Claude and ChatGPT. Enquiries are tagged with the platform they came from.

## Quick start

Requires **Node.js 22.13 or newer** (it uses the built-in `node:sqlite`).

```bash
git clone <this-repo>
cd Talent-Poc/server
npm install
npm test           # 50 tests
npm run dev        # MCP: http://127.0.0.1:3000/mcp   Preview: http://127.0.0.1:3000/preview
```

Open **http://127.0.0.1:3000/preview** and search for *"I want a Python developer"*. With no Bench Pool key, the server shows 40 clearly labelled **sample** profiles.

To use the real bench, create `Talent-Poc/.env`:

```ini
BP_API_KEY=your-bench-pool-key
```

Restart the server. It loads the bench at start-up and logs how many people are shown.

## Project layout

```
Talent-Poc/
├── server/                 MCP server (TypeScript, official MCP SDK, Express)
│   ├── src/
│   │   ├── server.ts       tool definitions and assistant instructions
│   │   ├── app.ts          HTTP app: /mcp, /health, /preview, access key
│   │   ├── config.ts       settings and .env loading
│   │   ├── db/             SQLite store, Bench Pool sync, CSV import
│   │   ├── lib/            search, ranking, enquiry, mailer, guards, rate limits, audit
│   │   └── data/           role catalogue, hiring process, sample profiles
│   ├── public/studio.html  built in-chat card (generated from ui/)
│   ├── scripts/            sync-bench, test-email, import, demo
│   ├── templates/          CSV template for importing profiles
│   └── test/               node:test suites
├── ui/                     React in-chat card (MCP App), built with Vite into one file
├── plugin/                 Claude plugin: manifest, server reference, 3 skills
├── deploy/                 IT setup guide and .env template for a permanent server
└── docs/                   project guide (architecture and internals) and PoC report (PDF)
```

## Where profiles come from

### VE Bench Pool (default)

Set `BP_API_KEY`. The server then:

- loads every record at start-up and every `BENCH_REFRESH_MINUTES` (default 30), logging counts only;
- **shows** people whose status is *Bench*. Full bench hours show as *Available now*, fewer as *Available now, part-time*. People assigned to clients are hidden unless `BENCH_INCLUDE_ASSIGNED=true`;
- **copies** specialisms, skills, years of experience, shift hours (turned into UK / US / Australia overlap), a short summary of the job profile, plus the **name, work email, employee ID and photo**. Photos are accepted only from VE's photo store;
- **leaves out** manager, department, video and hours data. A summary is dropped if it names a person or contains contact details;
- keeps the last good copy if the API fails or returns nobody.

```bash
npm run sync-bench check   # report only, changes nothing
npm run sync-bench         # refresh now
```

### CSV import (optional)

To add people from another system, start from `server/templates/experts-template.csv`, or keep your own headings: *Designation*, *Experience*, *Skill Set* and *Notice Period* are recognised.

```bash
npm run import path/to/experts.csv check   # validate only
npm run import path/to/experts.csv         # load
npm run import path/to/experts.csv sync    # load, and hide people no longer in the file
```

Required columns: `source_id`, `role_title`, `years_experience`, `skills` (separated by `;` or `,`), and `published` (`yes` only for people who agreed to be listed). The importer skips rows containing emails, phone numbers or links. Bench and CSV profiles live side by side, and neither sync touches the other's rows.

> Options are plain words (`check`, `sync`) rather than `--check`, because PowerShell drops `--` options passed through `npm run`.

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
| Working hours | 10 | IST shift overlap of 4+ hours with 9–5 local time (UK, US Eastern/Pacific, Australia) |
| Industry | 5 | |

Anything the buyer didn't mention counts half. Right-role profiles come first. People in other roles appear only if they have most of the requested skills, and the card says so.

### Enquiry guard-rails

`submit_hiring_enquiry` enforces these rules on the server:

- refuses the enquiry unless `consent_to_contact` is true;
- rejects card numbers, government IDs (SSN, NI, Aadhaar, PAN), passwords, keys and patient details. The error names the category but never repeats the value;
- rejects disposable email addresses, flags personal ones, and rejects briefs that are too short or stuffed with links;
- returns the first reference for a repeat send within 24 hours instead of creating a second lead;
- applies rate limits per IP and per buyer email;
- tags each enquiry with its platform (`?src=claude` / `?src=chatgpt`);
- writes an audit log of tool, source, outcome and a **hashed** email. It never stores names or brief text in the audit log.

## The in-chat card

`find_experts`, `build_role_brief` and `submit_hiring_enquiry` render an interactive card in hosts that support MCP Apps.

| View | What the buyer sees |
|---|---|
| **Profiles** | Photo, name, employee ID, email, fit score, skills, experience, availability, working hours and gaps. Filters, **Start a trial** and **Shortlist** |
| **Request résumés** | Form, preview of exactly what is sent, required consent, reference number |
| **Job brief** | Full brief with guessed fields marked |

**Preview in a browser:** open `/preview` on the running server. Add `?auto=find,shortlist,form` or `?auto=find,brief` to click through automatically. If `ACCESS_KEY` is set, add `&key=…`.

**Change the card:** edit `ui/src`, then rebuild:

```bash
cd ui
npm install
npm run build      # writes server/public/studio.html; the server picks it up without a restart
```

## Enquiry email

Each enquiry is emailed to `ENQUIRY_EMAIL_TO`, with the buyer as *Reply-To*, so sales can reply directly. It is also saved to `DATA_DIR/enquiries.jsonl`.

```ini
ENQUIRY_EMAIL_TO=sales-inbox@example.com
SMTP_HOST=smtp.office365.com
SMTP_PORT=587
SMTP_USER=sending-mailbox@example.com
SMTP_PASS=…
```

```bash
npm run test-email   # sends one test message and explains common Microsoft 365 errors
```

Microsoft 365 error `5.7.139` means SMTP sign-in is disabled for the mailbox. An admin must enable **Authenticated SMTP** for it, or use a relay connector with `SMTP_AUTH=none`. Until email is configured, enquiries are saved locally and the card says *Test mode*.

## Configuration

Settings come from environment variables, or from a `.env` file in the repo root (`Talent-Poc/.env`) or in `server/.env`. Real environment variables win. See [`deploy/env.example`](deploy/env.example) for a fully commented template.

| Variable | Default | Purpose |
|---|---|---|
| `PORT` / `HOST` | `3000` / `127.0.0.1` | Listen address |
| `ALLOWED_HOSTS` | — | Public hostname(s) to accept, comma-separated. Required behind a proxy or custom domain |
| `TRUST_PROXY` | `false` | `true` behind nginx or a load balancer, so rate limits see the real client IP |
| `ACCESS_KEY` | — | When set, `/mcp` answers only URLs ending in `key=<this>`. **Always set it on a public server** |
| `DATA_DIR` | `./data` | `talent.db`, `enquiries.jsonl`, `audit.jsonl` |
| `TALENT_DB` | `DATA_DIR/talent.db` | Profile database file |
| `SERVE_SAMPLES` | `true` | `false` in production |
| `BP_API_KEY` | — | Turns on the Bench Pool sync |
| `BENCH_POOL_API_URL` | VE's endpoint | |
| `BENCH_REFRESH_MINUTES` | `30` | `0` loads once at start |
| `BENCH_INCLUDE_ASSIGNED` | `false` | Also show staff assigned to clients |
| `BENCH_PHOTO_ORIGIN` | VE's S3 store | The only origin photos are shown from |
| `TRIAL_URL` | VE trial setup page | Target of the **Start a trial** button |
| `ENQUIRY_EMAIL_TO` | — | Inbox(es) for enquiries, comma-separated |
| `SMTP_HOST` / `SMTP_PORT` | — / `587` | Mail server |
| `SMTP_USER` / `SMTP_PASS` | — | Sending mailbox. Email turns on when these, `SMTP_HOST` and `ENQUIRY_EMAIL_TO` are set |
| `SMTP_FROM` | `SMTP_USER` | Sender address |
| `SMTP_AUTH` | — | `none` for a relay that needs no sign-in |
| `RATE_RPM` / `RATE_ENQ_IP_HOUR` / `RATE_ENQ_EMAIL_DAY` | `120` / `5` / `3` | Rate limits |
| `AUDIT_LOG` | `true` | Write `audit.jsonl` |

## Connect it to Claude or ChatGPT

The connector URL is:

```
https://<your-host>/mcp?src=claude&key=<ACCESS_KEY>
```

**Claude.ai:** Settings → Connectors → **Add custom connector**. Name it *Virtual Employee*, paste the URL and choose **No sign-in**. In a new chat, turn it on under **+ → Connectors** and ask *"I need a Python developer"*.

**ChatGPT:** add a custom connector in developer mode, with `?src=chatgpt` instead of `?src=claude`.

**Claude Code:** the repo's `.mcp.json` registers `http://127.0.0.1:3000/mcp?src=claude` for local development.

**MCP Inspector:** `npm run inspect`, choose *Streamable HTTP*, and enter the local URL.

### Temporary public demo (no server needed)

Claude.ai needs a public HTTPS address. A Cloudflare quick tunnel gives you one without an account:

```bash
# terminal 1: always set an access key on a public link
cd server
ACCESS_KEY=$(openssl rand -hex 16) PORT=3100 TRUST_PROXY=true npm run dev

# terminal 2: cloudflared from Cloudflare's GitHub releases, saved in tools/ (git-ignored)
tools/cloudflared tunnel --url http://127.0.0.1:3100 --http-host-header localhost
```

Use the printed `https://<random-words>.trycloudflare.com/mcp?src=claude&key=…` as the connector URL. The address changes every time the tunnel restarts, and stops working when your machine sleeps. Use it for demos only.

## Deploy to a server

[`deploy/IT-SETUP.md`](deploy/IT-SETUP.md) is a complete runbook for a permanent install. In summary:

1. A Linux VM with Node 22.13+, and a dedicated `vemcp` service user under `/opt/ve-mcp`.
2. `npm ci && npm run build && npm test` in `server/`.
3. `/opt/ve-mcp/.env` from [`deploy/env.example`](deploy/env.example), mode `600`.
4. A hardened **systemd** unit (`ProtectSystem=strict`, writes only to `DATA_DIR`).
5. **nginx** + TLS in front, with an access-log format that never records the `?key=` query string.
6. Checks from outside: `/health` → 200, `/mcp` without the key → 403, with the key → 200.

To build a deployable package (no secrets, data or `node_modules`):

```bash
cd server && npm run build && cd ..
tar -czf deploy/ve-mcp.tar.gz -C deploy IT-SETUP.md env.example \
    -C . --exclude='server/data' --exclude='server/data-*' --exclude='server/node_modules' \
    server/package.json server/package-lock.json server/tsconfig.json \
    server/dist server/public server/src server/scripts server/templates
```

## Security and privacy

- **Access key.** With `ACCESS_KEY` set, every `/mcp` request must carry `?key=`. The key is compared in constant time; wrong or missing keys get `403`. Treat the connector URL like a password.
- **Host check.** DNS-rebinding protection accepts only `localhost` or the hosts in `ALLOWED_HOSTS`.
- **Personal data shown to buyers.** Bench cards show staff name, work email, employee ID and photo. **Legal and HR must approve this before a public launch**, and sales should agree to buyers contacting staff directly.
- **No pricing.** The assistant is told never to quote prices, rates, discounts or trial terms. It points to the trial page instead. A test checks the tool output for this.
- **Secrets** live only in `.env`, which is git-ignored, along with `data/`, `tools/` and build output. The server never logs keys, and logs only counts from the Bench Pool.
- **Stored data.** `enquiries.jsonl` holds the buyer's name, email and message. `audit.jsonl` holds hashed emails only.

## Development

```bash
cd server
npm run dev          # watch mode
npm test             # node:test, 50 tests: search, bench mapping, import, tools, card, HTTP, key, email, .env
npm run typecheck
npm run build        # compiles to dist/
npm start            # runs dist/
npm run demo         # scripted buyer journey against the running server
npm run demo -- "senior java developer, US hours"
```

The tests use local fakes (an in-process SMTP server, mocked Bench Pool responses), so they need no network or secrets.

**Stack:** TypeScript · `@modelcontextprotocol/sdk` (stateless Streamable HTTP) · `@modelcontextprotocol/ext-apps` · Express 5 · Zod 4 · `node:sqlite` · Nodemailer · React + Vite (single-file build).

## Status and roadmap

This is a **proof of concept**.

| Item | Status |
|---|---|
| Bench Pool sync, search, card, trial button | ✅ Working |
| Enquiry email | ✅ Built; needs a mailbox with SMTP enabled |
| Permanent hosting | 📋 Runbook ready ([`deploy/IT-SETUP.md`](deploy/IT-SETUP.md)) |
| Role catalogue (`server/src/data/catalogue.ts`) | ✏️ Draft, 15 roles; recruiting to approve |
| Process, engagement and NDA wording (`server/src/data/process.ts`) | ✏️ Draft; sales and legal to approve |
| CRM delivery | ⏳ Not built; enquiries go to email and `enquiries.jsonl`. Replace `deliver()` in `server/src/lib/enquiry.ts` |
| Rate-limit and duplicate state | ⚠️ In memory, per instance. Use a shared store (e.g. Redis) before running several instances |
| ChatGPT app package and domain verification | ⏳ Not built |
| Plugin privacy policy and support links | ⏳ Legal and marketing |

### Notes on the implementation guide

- **Profiles first.** The guide defers real profiles to phase 2. This PoC shows bench profiles behind a private access key, because the goal is an Upwork-style search.
- **Protocol version.** The guide targets the 2026-07-28 stateless spec. SDK 1.32.3 negotiates up to 2025-11-25. The server is already stateless (a new server per request, no sessions), so moving up should only need an SDK upgrade.
- **ChatGPT listing.** It must not mention pricing, discounts or free trials.

---

© Virtual Employee. Internal project, not licensed for redistribution.
