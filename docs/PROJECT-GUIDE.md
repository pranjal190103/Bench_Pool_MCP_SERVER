# VE Talent Connector: project guide

This guide explains the whole project: why it exists, how the parts fit together, how each part works inside, and how to change it safely. Read it before you change anything. For installing and running, see the [README](../README.md); for a permanent server, see [deploy/IT-SETUP.md](../deploy/IT-SETUP.md).

---

## Contents

1. [Why this project exists](#1-why-this-project-exists)
2. [Glossary](#2-glossary)
3. [The big picture](#3-the-big-picture)
4. [One request, end to end](#4-one-request-end-to-end)
5. [Repository map](#5-repository-map)
6. [Server internals](#6-server-internals)
7. [The in-chat card](#7-the-in-chat-card)
8. [The Claude plugin](#8-the-claude-plugin)
9. [Configuration and secrets](#9-configuration-and-secrets)
10. [Tests](#10-tests)
11. [Environments](#11-environments)
12. [Security and privacy model](#12-security-and-privacy-model)
13. [Design decisions](#13-design-decisions)
14. [Known limitations](#14-known-limitations)
15. [How to change things](#15-how-to-change-things)
16. [Troubleshooting](#16-troubleshooting)
17. [FAQ](#17-faq)

---

## 1. Why this project exists

**The business idea.** More and more buyers start a hiring search by asking an AI assistant, not by browsing a website. Upwork shows freelancers right inside Claude and ChatGPT. VE wants the same: a buyer types *"I want a Python developer"*, and real VE professionals appear in the chat, ready to trial or shortlist.

**What the PoC proves:**

| Question | Answer in this project |
|---|---|
| Can VE's own people appear inside Claude / ChatGPT? | Yes. Live bench profiles from the Bench Pool API, shown as a card |
| Can plain-English requests find the right people? | Yes. Role, skill, seniority, time zone and industry matching, scored out of 100 |
| Can a buyer act without leaving the chat? | Yes. **Start a trial**, **Shortlist**, **Request résumés** |
| Do leads reach sales? | Yes. Each enquiry is emailed to the sales inbox and stored (readable in Django admin) |
| Is it safe enough to demo? | Access key, consent, sensitive-data blocking, rate limits and an audit log |

**Where it came from.** VE's AI Plugin and MCP Server implementation guide (16 Dec 2026) defines six "version 1" tools (roles, process, brief, enquiry). This project builds those, then adds the profile search the guide had left for a later phase (see [Design decisions](#13-design-decisions)).

**History.** The first version was a Node.js/TypeScript server. It was rewritten in Django (version 0.3.0) so VE's Python team can own it next to the Talent Intelligence backend. Before the switch, the Django version was checked against the Node one with 110 identical requests on live bench data: every answer matched, apart from the version number. Enquiries made with the Node server were imported into the Django database.

## 2. Glossary

| Term | Meaning |
|---|---|
| **MCP** | Model Context Protocol, an open standard for AI assistants to call outside tools. This project is an MCP **server**; Claude and ChatGPT are MCP **clients** (hosts). |
| **Tool** | A function the assistant may call, with a name, description, input schema and safety hints. E.g. `find_experts`. |
| **Streamable HTTP** | The MCP transport used here: each call is an HTTP `POST /mcp` with a JSON-RPC body; the answer is JSON. |
| **Stateless** | The server keeps no session between calls, so any worker process can answer any request. |
| **Connector** | Claude.ai's name for a remote MCP server added by URL. |
| **Plugin** | A Claude package (manifest + skills + server reference) that bundles this connector with instructions. |
| **Skill** | A Markdown file in the plugin that teaches Claude *when* and *how* to use the tools. |
| **MCP App** | An HTML page that a tool result can show as an interactive card inside the chat. Ours is `ui://virtual-employee/studio.html`. |
| **Bench / Bench Pool** | VE staff free for new work. The Bench Pool API lists every employee with skills, shift and status (*Bench* or *Assigned*). |
| **Profile** | One person as stored in the `Expert` table and shown on a card. |
| **`public_id` / `profile_id`** | The code a buyer sees for a profile (e.g. `VE-3F9A12C4`). Stable across refreshes. |
| **`source_id`** | VE's own record ID (`bp:57` for Bench Pool profile 57). Saved with an enquiry for sales; never returned to the assistant. |
| **Access key** | Secret in the connector URL (`?key=…`). Without it, `/mcp` answers 403. |
| **Enquiry** | A buyer's request for résumés or an interview, sent through `submit_hiring_enquiry`. Gets a `VE-ENQ-…` reference. |
| **Sample data** | 40 invented profiles used until real ones exist. Always labelled. |

## 3. The big picture

```mermaid
flowchart TB
    subgraph Buyer side
        U[Buyer] --> H["Claude.ai / ChatGPT<br/>(MCP host)"]
        H --> C["In-chat card<br/>(MCP App, React)"]
    end

    subgraph VE Talent Connector ["VE Talent Connector (Django, gunicorn)"]
        V["views.py<br/>/mcp · /health · /preview"]
        P["mcp.py<br/>JSON-RPC · 6 tools · UI resource"]
        L["Logic<br/>find · brief · enquiry<br/>guards · rate limits · audit"]
        DB[("SQLite<br/>Expert · Enquiry<br/>AuditEvent · SyncState · cache")]
        S["bench.py<br/>background refresh"]
        M["mailer.py<br/>Django email"]
        A["Django admin<br/>(read-only)"]
    end

    H -- "POST /mcp?src=claude&key=…" --> V
    C -- "tool calls via host" --> H
    V --> P --> L --> DB
    S -- "every 30 min" --> BP[(VE Bench Pool API)]
    S --> DB
    L --> M -- SMTP --> INBOX[VE sales inbox]
    A --> DB
    C -. "Start a trial (openLink)" .-> TRIAL[trials.virtualemployee.com]
```

There are four deliverables:

| Part | Folder | What it is |
|---|---|---|
| **MCP server** | `backend/` | The Django project: tools, search, data, enquiries, admin. Everything else depends on it. |
| **In-chat card** | `ui/` | React app built into one HTML file (`backend/talent/ui/studio.html`), which the server hands to the host. |
| **Claude plugin** | `plugin/` | Manifest, server reference and 3 skills, for listing the connector as a Claude plugin. |
| **Ops and docs** | `deploy/`, `docs/` | IT runbook, `.env` template, PoC report, this guide. |

## 4. One request, end to end

The buyer types *"I need a PHP Laravel developer for UK hours"*:

```mermaid
sequenceDiagram
    autonumber
    actor B as Buyer
    participant H as Claude (host)
    participant S as VE server (/mcp)
    participant D as SQLite
    participant UI as Card (MCP App)
    participant M as Sales inbox

    B->>H: "I need a PHP Laravel developer for UK hours"
    Note over H: Server instructions say:<br/>call find_experts straight away
    H->>S: tools/call find_experts {request}
    S->>S: Host header · rate limit · access key · Accept / version headers
    S->>S: bench refresh due? one worker reloads in the background
    S->>D: get_pool() (cached until the table changes)
    S->>S: resolve role · detect skills, seniority, time zone · score · rank
    S-->>H: result (matches, criteria, trial_url) + link to UI resource
    H->>S: resources/read ui://virtual-employee/studio.html
    S-->>H: studio.html (text/html;profile=mcp-app)
    H->>UI: render card, pass tool input + result
    B->>UI: clicks Start a trial
    UI->>H: openLink(trial_url) · updateModelContext("buyer opened trial for …")
    B->>UI: Shortlist 2 → Request résumés → fill form → Send
    UI->>H: callServerTool submit_hiring_enquiry
    H->>S: tools/call submit_hiring_enquiry
    S->>S: consent · email · brief · sensitive data · duplicates · rate limit
    S->>M: email (Reply-To = buyer)
    S->>D: Enquiry row · AuditEvent row
    S-->>UI: {reference: VE-ENQ-…}
```

Every tool call is a separate stateless HTTP request. Inside a chat, the card never talks to the server directly; it asks the host to call the tool for it.

## 5. Repository map

```
Talent-Poc/
├── README.md                    overview, quick start, configuration
├── .gitignore                   keeps .env, data/, .venv/, tools/, builds out of git
├── .mcp.json                    registers the local server (port 3000) for Claude Code
├── backend/                     Django project
│   ├── manage.py
│   ├── requirements.txt         Django 5.2, WhiteNoise, gunicorn (Linux)
│   ├── config/
│   │   ├── settings.py          every setting from .env / environment; VE = connector settings
│   │   ├── envfile.py           tolerant KEY=value reader (no extra package)
│   │   ├── urls.py              /health, /preview, /mcp, /admin/
│   │   └── wsgi.py              gunicorn entry point
│   └── talent/                  the app
│       ├── views.py             HTTP layer: health, preview, mcp_endpoint
│       ├── mcp.py               MCP protocol: initialize, tools/list, tools/call, resources, JSON-RPC errors
│       ├── schema.py            checks tool arguments against the tools' JSON Schemas
│       ├── find.py              find_experts: role resolution, scoring, ranking
│       ├── search.py            search_roles: catalogue matching
│       ├── text.py              normalising; skill / time-zone / industry detection
│       ├── infer.py             seniority and engagement model from free text
│       ├── brief.py             build_role_brief
│       ├── enquiry.py           submit_hiring_enquiry pipeline
│       ├── mailer.py            enquiry email (Django's email framework)
│       ├── guards.py            sensitive-data detection
│       ├── ratelimit.py         sliding-window limiter on Django's cache (database)
│       ├── audit.py             AuditEvent rows, email hashing
│       ├── pool.py              profiles served to buyers; import_profiles(); samples
│       ├── bench.py             Bench Pool fetch, mapping, background refresh
│       ├── csv_import.py        CSV parser, column mapping, contact-detail checks
│       ├── catalogue.py         loads data/*.json
│       ├── conf.py              VERSION; accessors for settings.VE
│       ├── ui.py                UI resource URI, MIME type, CSP, loads ui/studio.html
│       ├── models.py            Expert, Enquiry, AuditEvent, SyncState
│       ├── admin.py             read-only admin pages
│       ├── migrations/          0001 tables, 0002 cache table
│       ├── data/
│       │   ├── catalogue.json   15 VE roles: titles, aliases, skills, tasks, bands, questions
│       │   ├── process.json     hiring steps, engagement models, NDA/security (no prices)
│       │   ├── samples.json     40 invented profiles
│       │   ├── tools.json       tool names, titles, descriptions, input schemas, annotations
│       │   └── instructions.txt the instructions sent to the assistant on connect
│       ├── ui/studio.html       built card (from ui/), served as the MCP App
│       ├── management/commands/ sync_bench, import_experts, test_email
│       └── tests/               65 tests
├── ui/
│   ├── src/main.tsx             entry: HostRoot (inside chat) or PreviewRoot (browser)
│   ├── src/Studio.tsx           the card: profiles, brief, enquiry form, sent view
│   ├── src/bridge.ts            host bridge (MCP Apps SDK) and preview bridge (fetch /mcp)
│   ├── src/types.ts             result types matching the server's output
│   ├── src/icons.tsx, styles.css
│   └── vite.config.ts           single-file build into ../backend/talent/ui
├── plugin/
│   ├── .claude-plugin/plugin.json
│   ├── .mcp.json                production connector URL
│   └── skills/                  find-an-expert, scope-a-hire, interview-kit
├── deploy/
│   ├── IT-SETUP.md              permanent install runbook (gunicorn + systemd + nginx + TLS)
│   └── env.example              commented settings template
└── docs/
    ├── PROJECT-GUIDE.md         this file
    └── VE-AI-Plugin-PoC.pdf     PoC report for managers
```

## 6. Server internals

### 6.1 Settings and start-up (`config/settings.py`)

1. `load_env_files()` reads `Talent-Poc/.env`, then `backend/.env`, filling in only variables not already set in the environment.
2. `DATA_DIR` (default `backend/data`) is created; the SQLite file defaults to `DATA_DIR/talent.sqlite3`. SQLite runs in WAL mode with `IMMEDIATE` transactions and a 20-second lock timeout, so several gunicorn workers can share it.
3. `DJANGO_SECRET_KEY` comes from the environment, or is generated once and kept in `DATA_DIR/.django-secret-key`.
4. `ALLOWED_HOSTS` is `localhost`, `127.0.0.1`, `[::1]` plus the env list. `TRUST_PROXY=true` also trusts `X-Forwarded-Proto` and makes cookies secure.
5. Connector settings live in one dict, `settings.VE`. Code reads them through `talent.conf` at call time, so tests can override them with `override_settings(VE=…)`.
6. Email settings map to Django's `EMAIL_*` settings (`SMTP_PORT=465` → SSL, otherwise STARTTLS).

There is no long-running start-up job: the Bench Pool refresh is triggered by requests (6.5).

### 6.2 HTTP layer (`talent/views.py`)

| Route | Purpose |
|---|---|
| `GET /health` | `{status, version, email, data_source, profiles, bench_synced_at}`. For monitoring and deploy checks. Needs no key. |
| `GET /preview` | Serves the card as a normal web page, for testing without Claude. |
| `POST /mcp` | The MCP endpoint (CSRF-exempt). |
| `GET /mcp`, other methods | 405 with `Allow: POST`: there are no streams or sessions in stateless mode. |
| `/admin/` | Django admin, read-only, behind sign-in (`ADMIN_URL`). |

For each `POST /mcp`, in this order:

1. **Host check.** Django returns 400 for any `Host` header not in `ALLOWED_HOSTS` (DNS-rebinding protection).
2. **Rate limit.** `RATE_RPM` requests a minute per IP, otherwise 429. Behind a proxy, `TRUST_PROXY=true` takes the first `X-Forwarded-For` address.
3. **Access key.** If `ACCESS_KEY` is set, `?key=` must match, otherwise 403. Both sides are SHA-256 hashed and compared with `hmac.compare_digest`.
4. **Headers.** `Accept` must include `application/json` and `text/event-stream` (406). `Content-Type` must be JSON (415). An unknown `Mcp-Protocol-Version` header gets 400. Invalid JSON gets 400 with JSON-RPC `-32700`.
5. **Bench refresh.** `bench.maybe_refresh()` may start a background reload (6.5).
6. **Source.** `?src=claude|chatgpt|preview` (else `other`) is recorded on enquiries and audit rows.
7. Each message (or each message in a batch) goes to `mcp.dispatch()`. Notifications only (no `id`) get `202` with no body.

### 6.3 MCP protocol (`talent/mcp.py`)

| Method | Answer |
|---|---|
| `initialize` | Echoes the client's protocol version if supported (`2025-11-25`, `2025-06-18`, `2025-03-26`, `2024-11-05`, `2024-10-07`), else the latest; capabilities `tools` and `resources`; `serverInfo`; the **instructions** from `data/instructions.txt` |
| `ping` | `{}` |
| `tools/list` | The six tools from `data/tools.json`, with `role_id` and `engagement_model` lists filled in from the catalogue |
| `tools/call` | Argument check (`schema.py`), then the handler. Unknown tool or bad arguments → a tool result with `isError` and `MCP error -32602: …` |
| `resources/list`, `resources/read` | The card resource; an unknown URI → JSON-RPC error `-32602` |
| `resources/templates/list` | `[]` |
| anything else | JSON-RPC error `-32601 Method not found` |

**Tool results** carry the data twice: `structuredContent` (an object) and `content[0].text` (the same object as indented JSON), for clients that read only text. Errors are `{"isError": true, "content": [{"type": "text", "text": "{\"error_code\":…,\"message\":…}"}]}`.

**Instructions.** They tell the model to call `find_experts` straight away, to show only returned profiles and never invent any, to say when data is sample data, never to quote prices or trial terms (point to `trial_url` instead), to send an enquiry only after the buyer has seen it and agreed, and not to resend an enquiry the card already sent.

**Tools.**

| Tool | Input (main fields) | Output | Hints | Card |
|---|---|---|---|---|
| `find_experts` | `request`, `role_id?`, `skills?`, `seniority?`, `timezone?`, `industry?`, `available_now?`, `limit?` (1–10, default 5) | `matches[]`, `criteria`, `trial_url`, `data_source`, `notice` | read-only | ✅ |
| `search_roles` | `query`, `limit?` | catalogue roles with match reasons | read-only | |
| `get_role_details` | `role_id` | skills, tasks, bands, scoping questions | read-only | |
| `get_hiring_process` | `topic?`: `all` / `steps` / `engagement_models` / `confidentiality` | steps, engagement models, NDA/security | read-only | |
| `build_role_brief` | `need` + optional fields | brief with each field marked *provided* / *inferred* / *suggested*, open questions | read-only | ✅ |
| `submit_hiring_enquiry` | `name`, `work_email`, `company?`, `country?`, `role_brief`, `consent_to_contact`, `profile_ids?` | `reference`, `test_mode`, `warnings` | **destructive**, not idempotent | ✅ |

`call_tool()` wraps every handler: an unexpected exception becomes a tool error (`internal_error`, no stack trace to the client, full trace in the server log), and one `AuditEvent` row is written.

**UI resource.** `ui://virtual-employee/studio.html`, MIME `text/html;profile=mcp-app`. Its metadata allows images only from `BENCH_PHOTO_ORIGIN` (CSP `resourceDomains`). Tools that show the card carry `_meta.ui.resourceUri`.

### 6.4 Data model (`talent/models.py`, `talent/pool.py`)

| Model | Holds | Notes |
|---|---|---|
| `Expert` | Profiles | `source_id` (unique: `bp:<id>` bench, or a CSV ID), `public_id` (unique, buyers see it), `role_title`, `role_id`, `other_titles`, `headline`, `years_experience` (nullable), JSON lists `skills`, `industries`, `timezones`, `highlights`, `availability` (`immediate`, `part_time`, `2_weeks`, `1_month`), bench-only `name`, `email`, `employee_id`, `photo_url`, `published`, `updated_at` |
| `Enquiry` | Buyer enquiries | `reference`, `received_at`, `source`, buyer details, `role_brief`, `profiles_requested` (JSON: `profile_id`, `source_id`, `role_title`), `emailed` (true / false / null = email off), `fingerprint` for duplicate detection |
| `AuditEvent` | One row per tool call | `tool`, `source`, `ok`, `ms`, `error_code`, `reference`, `email_hash` (SHA-256, 16 hex) |
| `SyncState` | Refresh bookkeeping | `last_attempt`, `last_success`, `last_result` per source (`bench`) |
| cache table `ve_cache` | Rate-limit windows | Created by migration `0002` |

Key behaviours:

- **Samples vs live.** If at least one real profile is published, only real ones are served. Otherwise the 40 samples from `samples.json` are served (from memory, never stored), unless `SERVE_SAMPLES=false`.
- **Cache.** `get_pool()` keeps the profile list per process and reloads it when the count or newest `updated_at` of published rows changes. Imports from another process (a command, another worker) are picked up on the next request.
- **Sources don't collide.** `import_profiles(items, sync, source)`: a bench sync deletes bench rows that disappeared; a CSV `sync` unpublishes CSV rows that disappeared. Neither touches the other's rows. Writes use `bulk_create` / `bulk_update` in one transaction.
- **Codes are random and stable.** New profiles get `VE-` + 8 random hex characters; existing ones keep theirs.

### 6.5 Bench Pool sync (`talent/bench.py`)

`fetch_bench()` pages through `GET {BENCH_POOL_API_URL}?limit=500&offset=n` with header `x-api-key`. Redirects are refused (the key must never go to another host). A refused key or bad response raises `BenchError` with a clear message ("Bench Pool API answered 401: …").

`map_bench()` turns each record into a profile:

| Bench Pool field | Becomes | Rule |
|---|---|---|
| `profile_id` | `source_id = bp:<id>` | |
| `skills_json` {category → specialism → group → skills} | `role_title`, `other_titles`, `skills` | The specialism with the most skills is the title, ignoring generic tool lists (*tools / platforms / software / proficiency*). Falls back to `skill_category_name`. Skills are tidied (the API cuts them at 50 characters, so they're trimmed to the last whole word) and capped at 40. |
| `total_experience_years` | `years_experience` | `None` if missing or outside 0–60 |
| `shift_from` / `shift_to` (IST) | `shift`, `timezones` | `shift` is the text shown on the card and in reasons/gaps, e.g. `12:00–21:00 IST`. `timezones` (used for ranking only) lists the regions with ≥ 4 hours overlap with 9:00–17:00 local: UK, US Eastern, US Pacific, Australia. A missing shift gives "Shift timing not listed" |
| `availability_status` + `bench_hours` | `availability`, `published` | Bench + ≥160 h → `immediate`; Bench + fewer → `part_time`; Assigned → hidden (or shown as "on request" with `BENCH_INCLUDE_ASSIGNED=true`) |
| `job_profile` | `highlights` | First sentences, ≤ 220 characters. Dropped if it contains the person's or manager's name, or contact details |
| `name`, `email`, `employee_id` | same | Name trimmed to 80 characters; email validated and lowercased; employee ID must look like `TK-1234` / `VE20001` |
| `image` / `images[]` | `photo_url` | Only from `BENCH_PHOTO_ORIGIN`, only `.jpg/.png/.webp` |
| manager, department, videos, hours data | — | Not copied |

**When it runs.**

- `python manage.py sync_bench` (with `check` to only report) runs it now.
- `maybe_refresh()` runs on every `/mcp` request. If the last attempt is older than `BENCH_REFRESH_MINUTES`, a conditional `UPDATE … WHERE last_attempt < cutoff` lets exactly one worker claim the refresh, which runs in a background thread. Other requests keep using the current copy.
- `refresh_bench()` keeps the previous copy if the API fails or would leave nobody shown. Logs carry counts only, e.g. `Bench Pool: 803 records, 246 shown (0 added, 800 updated, 0 removed)`.

### 6.6 Search and ranking (`talent/find.py`, `text.py`, `search.py`)

**Step 1: understand the request.**

- **Role.** `resolve_role()` looks for job titles from the pool that appear in the request (word-normalised by `job_words()`, so "medical biller" ≈ "Medical billing specialist"; "engineer" ≈ "developer"). It adds catalogue roles whose title or aliases match at least as specifically ("SEO expert" → Digital marketing specialist). If nothing matches, it tries longer titles that contain the request's job words (`titles_containing()`).
- **Skills.** `detect_skills()` finds known skills (catalogue plus every skill in the current pool), longest first, and canonicalises them (`canonical_skill`, `same_skill`). One- and two-letter names ("C", "Go") must match their exact case.
- **Seniority.** From words like *junior*, *senior*, *lead*, *5+ years* (`infer.py`).
- **Time zone.** From words like *UK*, *US hours*, *EST*, *Australia* (`detect_timezone`).
- **Industry.** From the pool's industry list (`detect_industry`).

Explicit tool arguments override what was read from the text; `"any"` clears a level or time zone.

**Step 2: role fit for each profile.**

| Situation | Role fit |
|---|---|
| Profile's title or another of its specialisms is the job asked for | 1.0 |
| Same catalogue family (`role_id`) | 0.75 (1.0 when only a catalogue role was named) |
| Nobody holds the title, but the profile has ≥ 60% of the requested skills | 0.7 |
| No job named at all | 1.0, or 0.5 for profiles whose title shares no words with the request |

**Step 3: score out of 100** (`score()`).

| Factor | Points | Rule |
|---|---|---|
| Role | 35 × fit | |
| Skills | 35 × matched / requested | Matches inside longer phrases and titles (`has_skill`) |
| Seniority | 15 | Inside the band: full; more senior: 60%; unknown years: half; below: 0 |
| Time zone | 10 | Overlap listed: full |
| Industry | 5 | |

A factor the buyer didn't mention gives half its points, so scores stay comparable. Scores round halves up. Fit is labelled *strong* (≥ 80), *good* (≥ 60) or *partial*. Each match carries `reasons[]` and `gaps[]` in plain English.

**Step 4: filter, sort, cut.**

- **Qualify.** With a role: fit ≥ 0.7, or ≥ 60% of the skills. Without a role: ≥ 34% of the skills. Requests with no skills and no role need at least 2 words in common.
- If anyone has a requested skill, people with none are dropped, except title holders.
- `available_now` keeps only `immediate` and `part_time`.
- **Sort** by score, then availability, then experience. **Return** `limit` (default 5, max 10). `total_found` gives the full count.
- **No match** returns an honest message and the list of job titles that do exist. The instructions forbid inventing anyone.

### 6.7 Enquiry pipeline (`talent/enquiry.py`, `talent/mailer.py`)

`submit_enquiry()` runs these checks in order. The first failure returns an `error_code`, and nothing is stored or sent.

| # | Check | `error_code` |
|---|---|---|
| 0 | Arguments match the schema (e.g. a valid email) | tool error `-32602` |
| 1 | `consent_to_contact` is true | `consent_required` |
| 2 | Not a disposable email domain | `email_rejected` |
| 3 | Brief ≥ 30 characters | `brief_too_short` |
| 4 | ≤ 3 links in the brief | `looks_like_spam` |
| 5 | No card numbers (Luhn), government IDs, credentials, patient data (`guards.py`) | `sensitive_data` (names the category, never the value) |
| 6 | Every `profile_id` exists and is published | `unknown_profile` |
| 7 | Same email + brief + profiles within 24 h → returns the first reference (looked up in the `Enquiry` table) | (`duplicate: true`) |
| 8 | ≤ `RATE_ENQ_IP_HOUR` per IP, ≤ `RATE_ENQ_EMAIL_DAY` per email | `rate_limited` |

Then:

1. Reference `VE-ENQ-XXXXXXXX` (random).
2. If email is configured, `send_enquiry_mail()` sends to `ENQUIRY_EMAIL_TO` with subject `Hiring enquiry VE-ENQ-…: <brief>`, sender "VE hiring enquiries", the buyer as **Reply-To**, plain text plus HTML-escaped HTML.
3. An `Enquiry` row is saved with `emailed = True | False | None`. `profiles_requested` includes `source_id`, so sales can find the person; it is never sent back to the assistant.
4. The result tells the assistant exactly what happened: *Sent*, *recorded but email failed*, or *TEST MODE*. Personal email domains (gmail etc.) add a warning.

### 6.8 Rate limits and audit

- `RateLimiter` keeps a sliding window of timestamps per key in Django's cache, which is the database table `ve_cache`. All gunicorn workers share it, and it survives restarts. Keys are hashed.
- `AuditEvent` gets one row per tool call: time, tool, source, ok, duration, and for enquiries a hash of the email. It never holds names, emails or brief text. Turn it off with `AUDIT_LOG=false`.
- **Migrations on start.** `config/wsgi.py` calls `talent/startup.py`, which applies pending migrations under a file lock in `DATA_DIR` before the first request, then queues a bench refresh so new fields fill in. A failure is logged and the server still starts. Turn it off with `AUTO_MIGRATE=false`.

### 6.9 Admin (`talent/admin.py`)

Read-only pages for `Enquiry` (search by reference, name, email, company), `Expert`, `AuditEvent` and `SyncState`. Nobody can add or change rows there. Create a sign-in with `python manage.py createsuperuser`. Move or hide it with `ADMIN_URL`.

## 7. The in-chat card

### How a host shows it

1. A tool result's metadata points at `ui://virtual-employee/studio.html`.
2. The host reads that resource (`resources/read`) and renders the HTML in a sandboxed frame.
3. The host passes in the **tool input** and **tool result**. The card renders them.
4. The card can call tools back through the host, post a chat message, update what the model knows, and ask the host to open a link.

The card is one self-contained HTML file (`vite-plugin-singlefile`), because hosts load it as a single resource. Photos are the only outside requests, allowed by the CSP `resourceDomains`. The card doesn't depend on the server's language: it was unchanged by the move from Node to Django.

### The bridge (`ui/src/bridge.ts`)

The same React code runs in two places, behind one interface:

| Method | Inside Claude / ChatGPT (`hostBridge`) | Browser preview (`previewBridge`) |
|---|---|---|
| `callTool` | `app.callServerTool` | `fetch('/mcp?src=preview&key=…')` with JSON-RPC |
| `sendMessage` | `app.sendMessage` (posts as the user) | no-op |
| `updateContext` | `app.updateModelContext` (tells the model, silently) | no-op |
| `openLink` | `app.openLink` (the frame can't open tabs itself) | `window.open` |

`main.tsx` picks `HostRoot` when it is inside a host and `PreviewRoot` when the page is opened directly.

### Views (`ui/src/Studio.tsx`)

| Component | Shows |
|---|---|
| `ExpertsPanel` | Filters; one card per match: `Photo`, name (or headline), employee ID · email (a mailto via `openLink`), `ScoreRing`, reasons and gaps, skills, experience, availability, working hours; **Start a trial** and **Shortlist** |
| `BriefCard` | Brief with each field tagged *provided / inferred / suggested* (`OriginTag`) |
| `EnquiryForm` | Name, work email, company, country, message preview (`enquiryText`), consent checkbox; calls `submit_hiring_enquiry` |
| `EnquirySent` | Reference and next steps, or a *Test mode* notice |

**Start a trial** opens `trial_url` through the host and calls `updateContext`, so the model knows which person the buyer was interested in.

### Building

```bash
cd ui && npm install && npm run build     # tsc --noEmit + vite build → backend/talent/ui/studio.html
```

The server caches the file and re-reads it when it changes, so a rebuild (or `npm run watch`) needs no restart. The built file is committed, so the server runs without Node.js.

## 8. The Claude plugin

`plugin/` packages the connector for Claude's plugin directory:

- `.claude-plugin/plugin.json`: name, description and keywords.
- `.mcp.json`: the production server URL (`https://mcp.virtualemployee.com/mcp?src=claude`, a placeholder until hosting is decided).
- `skills/`:
  - **find-an-expert**: when someone wants to hire or find a person, call `find_experts` straight away and present real results.
  - **scope-a-hire**: turn a vague need into a brief with `build_role_brief`.
  - **interview-kit**: questions, a practical task, a rubric and warning signs for a role.

The plugin is optional for the demo: adding the server as a **custom connector** gives the same tools. The server's own instructions carry the essential rules.

## 9. Configuration and secrets

- **Where settings come from** (first one wins): real environment variables → `Talent-Poc/.env` → `backend/.env`. The reader (`config/envfile.py`) tolerates blank or space-only lines, comments, quotes, `export` and Windows line endings.
- **Full list:** the README's [Configuration](../README.md#configuration) table, and [`deploy/env.example`](../deploy/env.example) with comments.
- **Secrets:** `BP_API_KEY`, `ACCESS_KEY`, `DJANGO_SECRET_KEY` and `SMTP_PASS`. They live only in `.env` (git-ignored) or `DATA_DIR`, and are never logged. The access key also lives in the connector URL, so treat that URL as a secret. Gunicorn and nginx are set to log paths without query strings.
- **Production must-haves:** `ACCESS_KEY`, `ALLOWED_HOSTS`, `TRUST_PROXY=true` (behind nginx), `SERVE_SAMPLES=false`, `DATA_DIR` on persistent disk, `DJANGO_DEBUG` off.

## 10. Tests

`python manage.py test talent` runs 65 tests with no network and no secrets. Most run in a transaction that is rolled back; the startup-migration tests reset the schema themselves.

| File | Covers |
|---|---|
| `test_tools.py` | The six tools and their safety hints; role lists from the catalogue; UI resource served as an MCP App with photo CSP; role search; role details; process never mentions prices; brief origins and limits; `find_experts` ranking on the samples, honesty (no invented matches), filters and argument errors; every enquiry rule, duplicate handling, profile codes and the audit log holding no personal data |
| `test_bench.py` | Shift → region and the IST shift label in fit notes; what is kept and what is dropped (manager); employee ID and photo-origin rules; assigned people hidden unless asked; search by any specialism and by skills inside phrases; bench sync removing leavers without touching CSV rows; paging and key refusal against a local fake API |
| `test_import.py` | CSV parsing (quotes, multi-line cells, Excel semicolons); column mapping; personal columns not stored; contact-detail rows rejected; samples vs live; codes stable across re-imports; the `import_experts` command seen by the running app; `check` changes nothing |
| `test_http.py` | `/health`; a full initialize → initialized → tools/list → tools/call exchange; version negotiation; batches, unknown methods, bad JSON; Accept and protocol-version headers; `/preview`; `GET /mcp` → 405; unknown host → 400; per-IP 429; access key |
| `test_email.py` | Enquiry email through Django's test outbox, with the buyer as Reply-To and escaped HTML; a refused email still saves the enquiry and says so |
| `test_env.py` | `.env` parsing edge cases |
| `test_startup.py` | Migrations applied on start (and a bench refresh queued), nothing done when up to date, `AUTO_MIGRATE=false`, a failure logged without stopping the server |

## 11. Environments

| Environment | How | URL |
|---|---|---|
| **Local dev** | `cd backend && python manage.py runserver 127.0.0.1:3000` | `http://127.0.0.1:3000/mcp`, preview at `/preview`, admin at `/admin/` |
| **Claude Code** | repo `.mcp.json` | local server on port 3000 |
| **Demo in Claude.ai** | `runserver` on port 3100 with `ACCESS_KEY` + `cloudflared` quick tunnel | `https://<random>.trycloudflare.com/mcp?src=claude&key=…` (changes on every restart; dies when the PC sleeps) |
| **Permanent** | gunicorn + systemd + nginx + TLS on a Linux VM ([IT-SETUP](../deploy/IT-SETUP.md)) | `https://<host>/mcp?src=claude&key=…` |

## 12. Security and privacy model

**What a buyer can see (live data):** name, work email, employee ID, photo, specialisms, skills, years of experience, availability, working-hour regions and a short job summary. **This needs legal/HR approval before a public launch.**

**What the server stores** (all in `DATA_DIR/talent.sqlite3`):

| Table | Holds | Personal data |
|---|---|---|
| `Expert` | Bench copy (rebuilt from the API) | Staff name, work email, employee ID, photo URL |
| `Enquiry` | Each enquiry | Buyer name, email, company, country, brief |
| `AuditEvent` | One row per tool call | Hashed buyer email only |

**Threats and mitigations:**

| Threat | Mitigation |
|---|---|
| Anyone finds the URL and scrapes staff data | `ACCESS_KEY` required; 403 otherwise; per-IP rate limit shared by all workers; the key can be changed at any time |
| Key leaks via logs | The app never logs URLs; the gunicorn and nginx formats in IT-SETUP log paths without query strings |
| DNS rebinding from a browser | Django's `ALLOWED_HOSTS` check |
| Model invents people or prices | Instructions forbid it; tools return only stored profiles; "no match" is explicit; a test checks no prices in process text |
| Buyer pastes card numbers, IDs, passwords, patient data | `guards.py` rejects the enquiry, naming only the category |
| Spam or lead flooding | Consent, minimum brief, link limit, disposable-email block, duplicate suppression, per-IP and per-email limits |
| Malicious image URL in API data | Photos only from `BENCH_PHOTO_ORIGIN` with image extensions; CSP allows only that origin |
| Email header or HTML injection | Mail content is HTML-escaped; the buyer goes in Reply-To, never From; Django rejects header newlines |
| API key sent elsewhere | Bench fetch refuses redirects |
| Admin brute force | Admin is read-only; IT-SETUP limits `/admin/` to office IPs; `ADMIN_URL=` turns it off |
| Server compromise blast radius | Runs as an unprivileged user; systemd `ProtectSystem=strict`; writes only to `DATA_DIR`; gunicorn listens on 127.0.0.1 behind nginx |

## 13. Design decisions

| Decision | Why | Trade-off |
|---|---|---|
| **Django** (rewritten from Node.js) | VE's backend team works in Python/Django (TIG); admin pages, migrations and email come built in | The MCP protocol is implemented by hand (`mcp.py`, ~200 lines) instead of using an SDK; the Node SDK's behaviour was copied and checked request by request |
| **Stateless MCP with JSON responses** | Matches the guide's target spec; works under plain WSGI/gunicorn; any worker answers any request | No server-initiated messages (not needed by these tools) |
| **SQLite copy** of the bench instead of calling the API per search | Fast, works if the API is briefly down, lets CSV and bench data live together, one file to back up | Data up to 30 min old; one server (a second server would need Postgres) |
| **Refresh triggered by requests**, claimed with a conditional update | No scheduler or cron to install; exactly one worker refreshes | The first request after a quiet spell starts the refresh (it still answers from the current copy) |
| **Rate limits and duplicates in the database** | Shared by all workers, survive restarts | A few extra small writes per request |
| **Access key in the query string**, not OAuth | Claude.ai (*No sign-in*) and ChatGPT (no authentication) accept a plain URL; quickest safe option for a PoC | URL is the secret; the Gemini app and public listings need OAuth |
| **Guard-rails in the server**, not only in prompts | The model can't skip them, and they work the same in Claude and ChatGPT | More code to maintain |
| **Show names, emails, photos** (guide said phase 2) | The goal is an Upwork-style experience with real people | Needs legal/HR approval; can be turned off in `map_bench()` / `score()` |
| **No prices anywhere** | Platform listing rules and VE policy; trial terms live on the trial site | Buyers must click through for pricing |
| **One HTML file for the card** | MCP Apps loads one resource; no asset hosting needed | ~470 KB file |
| **Tool definitions in `data/tools.json`** | Kept exactly as the original server published them, so hosts see no change | Edit JSON (not Python) to change a tool's description or inputs |

## 14. Known limitations

- **One server.** SQLite suits a single VM with several workers. To run more than one server, switch `DATABASES` to Postgres (the code uses only the Django ORM).
- **No CRM yet.** Enquiries go to email and the `Enquiry` table. `submit_enquiry()` in `enquiry.py` is the place to add a CRM call.
- **Catalogue and process text are drafts** (`data/catalogue.json`, `data/process.json`). Recruiting, sales and legal must approve them.
- **Bench skills are cut at 50 characters by the API.** The mapper trims to whole words, but some skill names stay shortened.
- **English only.** Request parsing assumes English.
- **Protocol version.** The server negotiates up to MCP 2025-11-25. The guide targets 2026-07-28; add it to `SUPPORTED_VERSIONS` in `mcp.py` and re-test both hosts when they support it.
- **ChatGPT public listing** (domain verification, review) isn't built. Workspaces add the server as a custom MCP server instead.
- **Gemini app** isn't supported: Google documents OAuth sign-in for custom apps, and only for US personal accounts. The Gemini CLI works with the key link.

## 15. How to change things

| I want to… | Do this |
|---|---|
| **Add a tool** | Add its definition (name, title, description, `inputSchema`, honest `annotations`, `execution`, and `_meta` if the card should show it) to `data/tools.json`; write a handler in `mcp.py` returning `(_ok(data) or _fail(code, msg), audit_extras)` and add it to `HANDLERS`. Add tests in `test_tools.py`; update `instructions.txt` if the model needs to know when to call it. |
| **Change a tool's description or inputs** | Edit `data/tools.json`. `schema.py` supports `type` (string, integer, number, boolean, array), `minLength`, `maxLength`, `pattern`, `enum`, `minimum`, `maximum`, `maxItems`, `items` and `required`. |
| **Tune ranking** | `WEIGHTS` and the role-fit rules in `find.py`; synonyms in `SAME_WORD` / `FLUFF`; skill aliases in `SKILL_SYNONYMS` in `text.py`. Add a test for the request you're fixing. |
| **Add a role or synonym** | `data/catalogue.json`: `aliases` are other names buyers use ("accountant" ↔ "accounts executive"). |
| **Show or hide a field on cards** | Server: the dict returned by `score()` in `find.py` (and `Expert` + `Profile` + a migration if it's a new column). UI: `ui/src/types.ts`, then `ExpertsPanel` in `Studio.tsx`; rebuild the UI. |
| **Hide staff emails or names** | Return `None` for them in `score()`, or stop copying them in `map_bench()`; update `NOTICE` in `find.py` and `instructions.txt`. |
| **Change who is shown** | `published` logic in `map_bench()`; or `BENCH_INCLUDE_ASSIGNED`. |
| **Add a data source** | Map it to `ImportProfile` and call `import_profiles(items, sync=True, source=…)` with its own `source_id` prefix. Follow `bench.py`. |
| **Connect a CRM** | Call it from `submit_enquiry()` after the email, and keep the outcome on the `Enquiry` row (add a field with a migration). |
| **Change the trial link** | `TRIAL_URL` in `.env`. |
| **Change the card's look** | `ui/src/styles.css`, `Studio.tsx`, then `npm run build` in `ui/`. Test at `/preview`. |
| **Move to Postgres** | Change `DATABASES` in `settings.py`, `pip install psycopg`, `migrate`. Remove the SQLite-only `OPTIONS`. |
| **Release a new version** | Bump `VERSION` in `talent/conf.py`; `python manage.py test talent`; build the package (README → *Deploy*); IT follows *Updating* in IT-SETUP. |

## 16. Troubleshooting

| Symptom | Likely cause | Fix |
|---|---|---|
| Claude says **"needs sign-in"**, **"Couldn't reach"** or **"Server not responding"** | Server or tunnel down; URL changed; key missing from the URL | Check `/health`; remove and re-add the connector with the full `…&key=` URL |
| `400 Bad Request` from `/health` or `/mcp` | `Host` not in `ALLOWED_HOSTS` | Add the hostname to `ALLOWED_HOSTS`, restart |
| `403` with the key | Wrong key | Check `ACCESS_KEY` in `.env` |
| Card shows **SAMPLE DATA** | No `BP_API_KEY`, the sync failed, or an old chat | `python manage.py sync_bench check`; check `/health` → `data_source`; start a new chat |
| `Bench Pool API answered 401` | Wrong or expired `BP_API_KEY` | Update `.env`, restart |
| No photos in Claude | Old connector cached an older UI resource | Remove and re-add the connector; new chat |
| **Start a trial** does nothing | Host link prompt blocked, or a pop-up blocker in preview | Confirm Claude's prompt; allow pop-ups |
| Enquiry says **Test mode** | Email not configured | Fill in SMTP settings; `python manage.py test_email` |
| `test_email` → `5.7.139` | Microsoft 365 SMTP sign-in disabled | Admin enables Authenticated SMTP for the mailbox, or use a relay with `SMTP_AUTH=none` |
| `test_email` → `535` | Wrong user or password | Check `SMTP_USER` / `SMTP_PASS` |
| `database is locked` in logs | A very long write while others wait | Rare with WAL and the 20 s timeout; if it repeats, reduce gunicorn workers or move to Postgres |
| Admin pages have no styling | `collectstatic` not run | `python manage.py collectstatic --noinput`, restart |
| Search returns nobody for a common job | The title isn't in the pool or catalogue | Add an alias in `catalogue.json`; check `sync_bench check` for titles |

## 17. FAQ

**Does the assistant see staff emails or VE record IDs?**
It sees the name, work email and employee ID shown on the card. It never sees `source_id`, manager or department data.

**What happens if the Bench Pool API is down?**
The last good copy keeps being served. The next request after the refresh interval tries again.

**Where do sales read enquiries?**
In their inbox (if email is on) and at `/admin/` → *Enquiries*.

**Can two servers run side by side?**
Not with SQLite. Several workers on one server are fine. For two servers, move to Postgres.

**Why do some people show "part-time"?**
They're on the bench with fewer than 160 bench hours a month.

**How fresh is the data?**
Up to `BENCH_REFRESH_MINUTES` old (default 30). `python manage.py sync_bench` refreshes immediately.

**Does it work in ChatGPT?**
Yes, in a ChatGPT Business, Enterprise or Edu workspace: **Plugins → + → Add custom MCP server**, with the link ending `?src=chatgpt&key=…`. ChatGPT implements the same MCP Apps standard as Claude, so the card appears too. A public listing needs domain verification and review, which isn't done yet. Steps: [`deploy/IT-SETUP.md`](../deploy/IT-SETUP.md), step 10.

**Does it work in Gemini?**
In the Gemini CLI, yes (text results, no card): add the `?src=gemini&key=…` link as `httpUrl` in `~/.gemini/settings.json`. The Gemini app (gemini.google.com) only accepts custom apps from US personal accounts and documents OAuth sign-in, so it needs OAuth added to the server first.

**Do I need Node.js?**
Only to change the card (`ui/`). The server is pure Python.

**Where do I start reading the code?**
`backend/talent/mcp.py` (what the assistant can do), then `find.py` (how people are matched), then `bench.py` (where they come from), then `ui/src/Studio.tsx` (what the buyer sees).
