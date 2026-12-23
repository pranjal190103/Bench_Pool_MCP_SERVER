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
| Do leads reach sales? | Yes. Each enquiry is emailed to the sales inbox and saved |
| Is it safe enough to demo? | Access key, consent, sensitive-data blocking, rate limits and an audit log |

**Where it came from.** VE's AI Plugin and MCP Server implementation guide (16 Dec 2026) defines six "version 1" tools (roles, process, brief, enquiry). This project builds those, then adds the profile search the guide had left for a later phase (see [Design decisions](#13-design-decisions)).

## 2. Glossary

| Term | Meaning |
|---|---|
| **MCP** | Model Context Protocol, an open standard for AI assistants to call outside tools. This project is an MCP **server**; Claude and ChatGPT are MCP **clients** (hosts). |
| **Tool** | A function the assistant may call, with a name, description, input schema and safety hints. E.g. `find_experts`. |
| **Streamable HTTP** | The MCP transport used here: each call is an HTTP `POST /mcp` with a JSON-RPC body. |
| **Stateless** | The server keeps no session between calls. Each request gets a fresh MCP server object. |
| **Connector** | Claude.ai's name for a remote MCP server added by URL. |
| **Plugin** | A Claude package (manifest + skills + server reference) that bundles this connector with instructions. |
| **Skill** | A Markdown file in the plugin that teaches Claude *when* and *how* to use the tools. |
| **MCP App** | An HTML page that a tool result can show as an interactive card inside the chat. Ours is `ui://virtual-employee/studio.html`. |
| **Bench / Bench Pool** | VE staff free for new work. The Bench Pool API lists every employee with skills, shift and status (*Bench* or *Assigned*). |
| **Profile** | One person as stored in `talent.db` and shown on a card. |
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

    subgraph VE Talent Connector ["VE Talent Connector (Node.js)"]
        APP["HTTP layer<br/>app.ts<br/>/mcp · /health · /preview"]
        MCP["MCP server<br/>server.ts<br/>6 tools + UI resource"]
        LIB["Logic<br/>find · brief · enquiry<br/>guards · rate limits · audit"]
        DB[("talent.db<br/>SQLite")]
        SYNC["Bench sync<br/>db/bench.ts"]
        MAIL["Mailer<br/>lib/mailer.ts"]
        FILES[("enquiries.jsonl<br/>audit.jsonl")]
    end

    H -- "POST /mcp?src=claude&key=…" --> APP
    C -- "tool calls via host" --> H
    APP --> MCP --> LIB
    LIB --> DB
    SYNC -- "every 30 min" --> BP[(VE Bench Pool API)]
    SYNC --> DB
    LIB --> MAIL -- SMTP --> INBOX[VE sales inbox]
    LIB --> FILES
    C -. "Start a trial (openLink)" .-> TRIAL[trials.virtualemployee.com]
```

There are four deliverables:

| Part | Folder | What it is |
|---|---|---|
| **MCP server** | `server/` | The brain: tools, search, data, enquiries. Everything else depends on it. |
| **In-chat card** | `ui/` | React app built into one HTML file (`server/public/studio.html`), which the server hands to the host. |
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
    participant D as talent.db
    participant UI as Card (MCP App)
    participant M as Sales inbox

    B->>H: "I need a PHP Laravel developer for UK hours"
    Note over H: Server instructions say:<br/>call find_experts straight away
    H->>S: tools/call find_experts {request}
    S->>S: check rate limit, access key, Host header
    S->>D: getPool() (cached until the file changes)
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
    S->>S: append enquiries.jsonl, audit.jsonl
    S-->>UI: {reference: VE-ENQ-…}
```

Every tool call is a separate stateless HTTP request. The card never talks to the server directly inside a chat; it asks the host to call the tool for it.

## 5. Repository map

```
Talent-Poc/
├── README.md                    overview, quick start, configuration
├── .gitignore                   keeps .env, data/, tools/, builds out of git
├── .mcp.json                    registers the local server for Claude Code
├── server/
│   ├── package.json             scripts: dev, start, build, test, sync-bench, test-email, import, demo
│   ├── src/
│   │   ├── index.ts             entry point: start HTTP server, log config, start bench refresh
│   │   ├── app.ts               Express app: /health, /preview, POST /mcp, access key, rate limit
│   │   ├── server.ts            MCP server: instructions, 6 tools, UI resource, audit wrapper
│   │   ├── config.ts            reads .env files and environment into one `config` object
│   │   ├── ui.ts                UI resource URI, MIME type, CSP, loads public/studio.html
│   │   ├── data/
│   │   │   ├── catalogue.ts     15 VE roles: titles, aliases, skills, tasks, bands, questions
│   │   │   ├── process.ts       hiring steps, engagement models, NDA/security (no prices)
│   │   │   └── experts.ts       ExpertProfile type + 40 sample profiles
│   │   ├── db/
│   │   │   ├── talent.ts        SQLite schema, migrations, getPool(), importProfiles()
│   │   │   ├── bench.ts         Bench Pool fetch, mapping, scheduled refresh
│   │   │   └── import.ts        CSV parser, column mapping, contact-detail checks
│   │   └── lib/
│   │       ├── find.ts          find_experts: role resolution, scoring, ranking
│   │       ├── search.ts        search_roles: catalogue matching
│   │       ├── text.ts          normalising, skill/time-zone/industry detection
│   │       ├── infer.ts         seniority and engagement model from free text
│   │       ├── brief.ts         build_role_brief
│   │       ├── enquiry.ts       submit_hiring_enquiry pipeline
│   │       ├── mailer.ts        enquiry email (Nodemailer)
│   │       ├── guards.ts        sensitive-data detection
│   │       ├── ratelimit.ts     in-memory sliding-window limiter
│   │       └── audit.ts         audit.jsonl writer, email hashing
│   ├── public/studio.html       built card (from ui/), served as the MCP App
│   ├── scripts/                 sync-bench, test-email, import-experts, demo, args helper
│   ├── templates/               experts-template.csv
│   └── test/                    node:test suites (50 tests)
├── ui/
│   ├── src/main.tsx             entry: HostRoot (inside chat) or PreviewRoot (browser)
│   ├── src/Studio.tsx           the card: profiles, brief, enquiry form, sent view
│   ├── src/bridge.ts            host bridge (MCP Apps SDK) and preview bridge (fetch /mcp)
│   ├── src/types.ts             result types shared with the server's output
│   ├── src/icons.tsx, styles.css
│   └── vite.config.ts           single-file build into ../server/public
├── plugin/
│   ├── .claude-plugin/plugin.json
│   ├── .mcp.json                production connector URL
│   └── skills/                  find-an-expert, scope-a-hire, interview-kit
├── deploy/
│   ├── IT-SETUP.md              permanent install runbook (systemd + nginx + TLS)
│   └── env.example              commented settings template
└── docs/
    ├── PROJECT-GUIDE.md         this file
    └── VE-AI-Plugin-PoC.pdf     PoC report for managers
```

## 6. Server internals

### 6.1 Start-up (`index.ts`)

1. `config.ts` runs first. It reads `Talent-Poc/.env`, then `server/.env`, and fills in only variables that aren't already set in the environment.
2. `createApp()` builds the Express app; it listens on `HOST:PORT` (default `127.0.0.1:3000`).
3. It logs one line: address, enquiry mode, whether email is on, and the data folder.
4. If `BP_API_KEY` is set, `startBenchRefresh()` loads the bench immediately and then every `BENCH_REFRESH_MINUTES`.

### 6.2 HTTP layer (`app.ts`)

| Route | Purpose |
|---|---|
| `GET /health` | `{status, version, enquiry_sink, email}`. Used by monitoring and deploy checks. Needs no key. |
| `GET /preview` | Serves the card as a normal web page, for testing without Claude. |
| `POST /mcp` | The MCP endpoint. |
| `GET /mcp`, `DELETE /mcp` | 405: there are no streams or sessions in stateless mode. |

For each `POST /mcp`, in this order:

1. **Host check.** The MCP SDK's `createMcpExpressApp` rejects unexpected `Host` headers (DNS-rebinding protection): only localhost, or `ALLOWED_HOSTS`.
2. **Rate limit.** `RATE_RPM` requests a minute per IP, otherwise 429. Behind a proxy, `TRUST_PROXY=true` makes the IP the real client's.
3. **Access key.** If `ACCESS_KEY` is set, `?key=` must match, otherwise 403. Both sides are SHA-256 hashed and compared with `timingSafeEqual`.
4. **Source.** `?src=claude|chatgpt|preview` is recorded on enquiries and audit lines.
5. A **new** `McpServer` and `StreamableHTTPServerTransport` (`sessionIdGenerator: undefined`, JSON responses) handle the request, then both are closed.

### 6.3 MCP server (`server.ts`)

**Instructions.** Sent to the host when it connects. They tell the model to call `find_experts` straight away, to show only returned profiles and never invent any, to say when data is sample data, never to quote prices or trial terms (point to `trial_url` instead), to send an enquiry only after the buyer has seen it and agreed, and not to resend an enquiry the card already sent.

**Tools.**

| Tool | Input (main fields) | Output | Hints | Card |
|---|---|---|---|---|
| `find_experts` | `request`, `role_id?`, `skills?`, `seniority?`, `timezone?`, `industry?`, `available_now?`, `limit?` (1–10, default 5) | `matches[]`, `criteria`, `trial_url`, `data_source`, `notice` | read-only | ✅ |
| `search_roles` | `query` | catalogue roles with match reasons | read-only | |
| `get_role_details` | `role_id` | skills, tasks, bands, scoping questions | read-only | |
| `get_hiring_process` | `topic?`: `all` / `steps` / `engagement_models` / `confidentiality` | steps, engagement models, NDA/security | read-only | |
| `build_role_brief` | free text + optional fields | brief with each field marked *provided* / *inferred* / *suggested*, open questions | read-only | ✅ |
| `submit_hiring_enquiry` | `name`, `work_email`, `company?`, `country?`, `role_brief`, `consent_to_contact`, `profile_ids?` | `reference`, `test_mode`, `warnings` | **destructive**, not idempotent | ✅ |

Every handler runs inside `run()`, which turns exceptions into a tool error (`isError: true`, no stack trace) and writes one audit line.

**UI resource.** `ui://virtual-employee/studio.html`, MIME `text/html;profile=mcp-app`. Its metadata allows images only from `BENCH_PHOTO_ORIGIN` (CSP `resourceDomains`). Tools that show the card carry `_meta.ui.resourceUri`.

### 6.4 Data layer (`db/talent.ts`)

One SQLite file (`DATA_DIR/talent.db`), opened with Node's built-in `node:sqlite`. It holds one table, `experts`:

| Column | Type | Notes |
|---|---|---|
| `source_id` | TEXT, unique | `bp:<profile_id>` (bench), your ID (CSV), `sample:<id>` (samples) |
| `public_id` | TEXT, unique | What buyers see; kept across refreshes |
| `role_title`, `role_id` | TEXT | Main specialism; `role_id` links to the catalogue if it maps |
| `other_titles` | JSON array | Other specialisms; matched as if they were the title |
| `headline` | TEXT | One line under the name |
| `years_experience` | REAL, nullable | `null` = not listed |
| `skills`, `industries`, `timezones`, `highlights` | JSON arrays | |
| `availability` | TEXT, nullable | `immediate`, `part_time`, `2_weeks`, `1_month` |
| `employee_id`, `name`, `email`, `photo_url` | TEXT, nullable | Bench Pool only |
| `published`, `is_sample` | INTEGER | |
| `updated_at` | TEXT | |

Key behaviours:

- **Samples vs live.** If at least one real profile is published, only real ones are served. Otherwise samples are served, unless `SERVE_SAMPLES=false`.
- **Cache.** `getPool()` caches the profile list and reloads it when SQLite's `data_version` changes. A separate import process is picked up without a restart.
- **Migrations.** On open, older files are upgraded: the table is rebuilt if `years_experience` was `NOT NULL`, and newer columns are added with `ALTER TABLE`.
- **Sources don't collide.** `importProfiles(list, {from, sync})`: a bench sync deletes bench rows that disappeared; a CSV `sync` unpublishes CSV rows that disappeared. Neither touches the other's rows.

### 6.5 Bench Pool sync (`db/bench.ts`)

`fetchBench()` pages through `GET {BENCH_POOL_API_URL}?limit=500&offset=n` with header `x-api-key`. A refused key or bad response throws a clear error ("Bench Pool API answered 401: …").

`mapBench()` turns each record into a profile:

| Bench Pool field | Becomes | Rule |
|---|---|---|
| `profile_id` | `source_id = bp:<id>` | |
| `skills_json` {category → specialism → group → skills} | `role_title`, `other_titles`, `skills` | The specialism with the most skills is the title, ignoring generic tool lists (*tools / platforms / software / proficiency*). Falls back to `skill_category_name`. Skills are tidied (the API cuts them at 50 characters, so they're trimmed to the last whole word) and capped at 40. |
| `total_experience_years` | `years_experience` | `null` if missing |
| `shift_from` / `shift_to` (IST) | `timezones` | ≥ 4 hours overlap with 9:00–17:00 local: UK, US Eastern, US Pacific, Australia |
| `availability_status` + `bench_hours` | `availability`, `published` | Bench + ≥160 h → `immediate`; Bench + fewer hours → `part_time`; Assigned → hidden (or shown as "on request" with `BENCH_INCLUDE_ASSIGNED=true`) |
| `job_profile` | `highlights` | First sentences, ≤ 220 characters. Dropped if it contains the person's or manager's name, or contact details |
| `name`, `email`, `employee_id` | same | Name trimmed to 80 characters; email validated and lowercased; employee ID must look like `TK-1234` / `VE20001` |
| `image` / `images[]` | `photo_url` | Only from `BENCH_PHOTO_ORIGIN`, only `.jpg/.png/.webp` |
| manager, department, videos, hours data | — | Not copied |

`refreshBench()` keeps the previous copy if the API fails or would leave nobody shown. Logs carry counts only, e.g. `Bench Pool: 806 records, 248 shown (0 added, 803 updated, 0 removed)`.

### 6.6 Search and ranking (`lib/find.ts`, `lib/text.ts`, `lib/search.ts`)

**Step 1: understand the request.**

- **Role.** `resolveRole()` looks for job titles from the profile pool that appear in the request (word-normalised, so "medical biller" ≈ "Medical billing specialist"; "engineer" ≈ "developer"). It adds catalogue roles whose title or aliases match at least as specifically ("SEO expert" → Digital marketing specialist). If nothing matches, it tries longer titles that contain the request's job words.
- **Skills.** `detectSkills()` finds known skills (catalogue plus every skill in the current pool) and canonicalises them (`canonicalSkill`, `sameSkill`).
- **Seniority.** From words like *junior*, *senior*, *lead*, *5+ years* (`infer.ts`).
- **Time zone.** From words like *UK*, *US hours*, *EST*, *Australia* (`detectTimezone`).
- **Industry.** From the known industry list (`detectIndustry`).

Explicit tool arguments override what was read from the text; `"any"` clears a level or time zone.

**Step 2: role fit for each profile.**

| Situation | Role fit |
|---|---|
| Profile's title or another of its specialisms is the job asked for | 1.0 |
| Same catalogue family (`role_id`) | 0.75 (1.0 when only a catalogue role was named) |
| Nobody holds the title, but the profile has ≥ 60% of the requested skills | 0.7 |
| No job named at all | 1.0, or 0.5 for profiles whose title shares no words with the request |

**Step 3: score out of 100.**

| Factor | Points | Rule |
|---|---|---|
| Role | 35 × fit | |
| Skills | 35 × matched / requested | Matches inside longer phrases and titles (`hasSkill`) |
| Seniority | 15 | Inside the band: full; more senior: 60%; unknown years: half; below: 0 |
| Time zone | 10 | Overlap listed: full |
| Industry | 5 | |

A factor the buyer didn't mention gives half its points, so scores stay comparable. Fit is labelled *strong* (≥ 80), *good* (≥ 60) or *partial*. Each match carries `reasons[]` and `gaps[]` in plain English.

**Step 4: filter, sort, cut.**

- **Qualify.** With a role: fit ≥ 0.7, or ≥ 60% of the skills. Without a role: ≥ 34% of the skills. Requests with no skills and no role need at least 2 words in common.
- If anyone has a requested skill, people with none are dropped, except title holders.
- `available_now` keeps only `immediate` and `part_time`.
- **Sort** by score, then availability, then experience. **Return** `limit` (default 5, max 10). `total_found` gives the full count.
- **No match** returns an honest message and the list of job titles that do exist. The instructions forbid inventing anyone.

### 6.7 Enquiry pipeline (`lib/enquiry.ts`, `lib/mailer.ts`)

`submitEnquiry()` runs these checks in order. The first failure returns an `error_code`, and nothing is sent.

| # | Check | `error_code` |
|---|---|---|
| 1 | `consent_to_contact === true` | `consent_required` |
| 2 | Not a disposable email domain | `email_rejected` |
| 3 | Brief ≥ 30 characters | `brief_too_short` |
| 4 | ≤ 3 links in the brief | `looks_like_spam` |
| 5 | No card numbers (Luhn), government IDs, credentials, patient data (`guards.ts`) | `sensitive_data` (names the category, never the value) |
| 6 | Every `profile_id` exists and is published | `unknown_profile` |
| 7 | Same email + brief + profiles within 24 h → returns the first reference | (`duplicate: true`) |
| 8 | ≤ `RATE_ENQ_IP_HOUR` per IP, ≤ `RATE_ENQ_EMAIL_DAY` per email | `rate_limited` |

Then:

1. Reference `VE-ENQ-XXXXXXXX` (random).
2. The record holds the buyer's details, the brief, the source platform, and `profiles_requested` (`profile_id`, `source_id`, `role_title`). `source_id` lets sales find the person; it is never sent back to the assistant.
3. If email is configured, `sendEnquiryMail()` sends to `ENQUIRY_EMAIL_TO` with subject `Hiring enquiry VE-ENQ-…: <brief>`, the buyer as **Reply-To**, and HTML-escaped content.
4. The record is appended to `enquiries.jsonl` with `emailed: true | false | null` (`null` = email not configured).
5. The result tells the assistant exactly what happened: *Sent*, *recorded but email failed*, or *TEST MODE*. Personal email domains (gmail etc.) add a warning.

### 6.8 Rate limits and audit

- `RateLimiter` is an in-memory sliding window, per process. It resets on restart (see [limitations](#14-known-limitations)).
- `audit.jsonl` gets one line per tool call: time, tool, source, ok, duration, and for enquiries a **SHA-256 hash** of the email. It never holds names, emails or brief text. Turn it off with `AUDIT_LOG=false`.

## 7. The in-chat card

### How a host shows it

1. A tool result's metadata points at `ui://virtual-employee/studio.html`.
2. The host reads that resource (`resources/read`) and renders the HTML in a sandboxed frame.
3. The host passes in the **tool input** and **tool result**. The card renders them.
4. The card can call tools back through the host, post a chat message, update what the model knows, and ask the host to open a link.

The card is one self-contained HTML file (`vite-plugin-singlefile`), because hosts load it as a single resource. Photos are the only outside requests, allowed by the CSP `resourceDomains`.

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
cd ui && npm install && npm run build     # tsc --noEmit + vite build → server/public/studio.html
```

The server caches the file and re-reads it when it changes, so a rebuild (or `npm run watch`) needs no restart. The built file is committed, so the server runs without building the UI.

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

- **Where settings come from** (first one wins): real environment variables → `Talent-Poc/.env` → `server/.env`. The parser (`readEnvFile`) tolerates blank or space-only lines, comments, quotes, `export` and Windows line endings.
- **Full list:** the README's [Configuration](../README.md#configuration) table, and [`deploy/env.example`](../deploy/env.example) with comments.
- **Secrets:** `BP_API_KEY`, `ACCESS_KEY` and `SMTP_PASS`. They live only in `.env` (git-ignored) and are never logged. The access key also lives in the connector URL, so treat that URL as a secret.
- **Production must-haves:** `ACCESS_KEY`, `ALLOWED_HOSTS`, `TRUST_PROXY=true` (behind nginx), `SERVE_SAMPLES=false`, `DATA_DIR` on persistent disk.

## 10. Tests

`npm test` runs Node's built-in test runner over `server/test/*.test.ts`: 50 tests, with no network and no secrets.

| File | Covers |
|---|---|
| `tools.test.ts` | The six tools and their safety hints; UI resource served as an MCP App with photo CSP; role search; role details; process never mentions prices; brief origins; every enquiry rule; `find_experts` ranking and honesty (no invented matches) |
| `bench.test.ts` | Shift → region; what is kept and what is dropped (manager); employee ID and photo-origin rules; assigned people hidden unless asked; search by any specialism and by skills inside phrases; paging and key refusal |
| `import.test.ts` | CSV parsing (quotes, multi-line cells, Excel semicolons); column mapping; personal columns not stored; contact-detail rows rejected; samples vs live; codes stable across re-imports; cross-process cache refresh |
| `http.test.ts` | `/health`; a real MCP client over Streamable HTTP; `/preview`; `GET /mcp` → 405; per-IP 429 |
| `key.test.ts` | With `ACCESS_KEY`, only the right key gets through |
| `email.test.ts` | Enquiry email through an in-process SMTP server, with the buyer as Reply-To; a failed email still saves the enquiry and says so |
| `env.test.ts` | `.env` parsing edge cases |

Tests use temporary `data-*` folders (git-ignored). One full run in six once had a single failure that couldn't be reproduced; if you see a failure, re-run the suite and report it if it repeats.

## 11. Environments

| Environment | How | URL |
|---|---|---|
| **Local dev** | `cd server && npm run dev` | `http://127.0.0.1:3000/mcp`, preview at `/preview` |
| **Claude Code** | repo `.mcp.json` | local server |
| **Demo in Claude.ai** | dev server on port 3100 with `ACCESS_KEY` + `cloudflared` quick tunnel | `https://<random>.trycloudflare.com/mcp?src=claude&key=…` (changes on every restart; dies when the PC sleeps) |
| **Permanent** | systemd + nginx + TLS on a Linux VM ([IT-SETUP](../deploy/IT-SETUP.md)) | `https://<host>/mcp?src=claude&key=…` |

## 12. Security and privacy model

**What a buyer can see (live data):** name, work email, employee ID, photo, specialisms, skills, years of experience, availability, working-hour regions and a short job summary. **This needs legal/HR approval before a public launch.**

**What the server stores:**

| File | Holds | Personal data |
|---|---|---|
| `talent.db` | Bench copy (rebuilt from the API) | Staff name, work email, employee ID, photo URL |
| `enquiries.jsonl` | Each enquiry | Buyer name, email, company, country, brief |
| `audit.jsonl` | One line per tool call | Hashed buyer email only |

**Threats and mitigations:**

| Threat | Mitigation |
|---|---|
| Anyone finds the URL and scrapes staff data | `ACCESS_KEY` required; 403 otherwise; per-IP rate limit; the key can be changed at any time |
| Key leaks via logs | The server never logs URLs; the nginx config in IT-SETUP logs paths without query strings |
| DNS rebinding from a browser | Host header must be localhost or `ALLOWED_HOSTS` |
| Model invents people or prices | Instructions forbid it; tools return only stored profiles; "no match" is explicit; test checks no prices in process text |
| Buyer pastes card numbers, IDs, passwords, patient data | `guards.ts` rejects the enquiry, naming only the category |
| Spam or lead flooding | Consent, minimum brief, link limit, disposable-email block, duplicate suppression, per-IP and per-email limits |
| Malicious image URL in API data | Photos only from `BENCH_PHOTO_ORIGIN` with image extensions; CSP allows only that origin |
| Email header or HTML injection | Mail content is HTML-escaped; the buyer goes in Reply-To, never From |
| Server compromise blast radius | Runs as an unprivileged user; systemd `ProtectSystem=strict`; writes only to `DATA_DIR`; listens on 127.0.0.1 behind nginx |

## 13. Design decisions

| Decision | Why | Trade-off |
|---|---|---|
| **Stateless** MCP (new server per request) | Matches the guide's target spec; scales horizontally; nothing to lose on restart | Rate-limit and duplicate state are per process |
| **SQLite copy** of the bench instead of calling the API per search | Fast (ms), works if the API is briefly down, lets CSV and bench data live together | Data up to 30 min old |
| **Access key in the query string**, not OAuth | Claude.ai custom connectors accept a plain URL with *No sign-in*; quickest safe option for a PoC | URL is the secret; move to OAuth for a public listing |
| **Guard-rails in the server**, not only in prompts | The model can't skip them, and they work the same in Claude and ChatGPT | More code to maintain |
| **Show names, emails, photos** (guide said phase 2) | The goal is an Upwork-style experience with real people | Needs legal/HR approval; can be turned off in `mapBench` / the card |
| **No prices anywhere** | Platform listing rules and VE policy; trial terms live on the trial site | Buyers must click through for pricing |
| **One HTML file for the card** | MCP Apps loads one resource; no asset hosting needed | ~470 KB file |
| **Plain-word script options** (`check`, `sync`) | PowerShell drops `--` options through `npm run` | Slightly unusual CLI |

## 14. Known limitations

- **In-memory state.** Rate limits and duplicate detection reset on restart and aren't shared between instances. Use Redis or similar before running more than one instance.
- **No CRM yet.** Enquiries go to email plus `enquiries.jsonl`. `deliver()` in `lib/enquiry.ts` is the place to add a CRM.
- **Catalogue and process text are drafts** (`data/catalogue.ts`, `data/process.ts`). Recruiting, sales and legal must approve them.
- **Bench skills are cut at 50 characters by the API.** The mapper trims to whole words, but some skill names stay shortened.
- **English only.** Request parsing assumes English.
- **Protocol version.** SDK 1.32.3 negotiates up to MCP 2025-11-25. The guide targets 2026-07-28; upgrade the SDK when it's released and re-test both hosts.
- **ChatGPT packaging** (app ZIP, domain verification) isn't built.
- **One flaky test run** was seen once and couldn't be reproduced.

## 15. How to change things

| I want to… | Do this |
|---|---|
| **Add a tool** | `server.registerTool` in `server.ts` with a Zod `inputSchema`, honest `annotations`, and the handler wrapped in `run()`. Add `_meta: UI_TOOL_META` if the card should show it. Add a test in `tools.test.ts`; update the instructions if the model needs to know when to call it. |
| **Tune ranking** | `WEIGHTS` and the role-fit rules in `lib/find.ts`; synonyms in `SAME_WORD` / `FLUFF`; skill aliases in `lib/text.ts`. Add a case to `bench.test.ts` or `tools.test.ts` for the request you're fixing. |
| **Add a role or synonym** | `data/catalogue.ts`: `aliases` are other names buyers use ("accountant" ↔ "accounts executive"). |
| **Show or hide a field on cards** | Server: add it to `ExpertMatch` and `score()` in `find.ts` (and `getPool()` if it's a new column). UI: `ui/src/types.ts`, then `ExpertsPanel` in `Studio.tsx`; rebuild the UI. |
| **Hide staff emails or names** | Return `null` for them in `score()` (`find.ts`), or stop copying them in `mapBench()`; update the `NOTICE` text and instructions. |
| **Change who is shown** | `published` logic in `mapBench()`; or `BENCH_INCLUDE_ASSIGNED`. |
| **Add a data source** | Map it to `ImportProfile` and call `importProfiles(list, {from, sync})` with its own `source_id` prefix. Follow the pattern in `db/bench.ts`. |
| **Connect a CRM** | Replace or extend `deliver()` in `lib/enquiry.ts`; keep the `emailed`/delivery outcome in the record and the tool's message. |
| **Change the trial link** | `TRIAL_URL` in `.env`. |
| **Change the card's look** | `ui/src/styles.css`, `Studio.tsx`, then `npm run build` in `ui/`. Test at `/preview`. |
| **Release a new version** | Bump `SERVER_VERSION` in `server.ts` and `package.json`; `npm test`; build the package (README → *Deploy*); IT follows *Updating* in IT-SETUP. |

## 16. Troubleshooting

| Symptom | Likely cause | Fix |
|---|---|---|
| Claude says **"needs sign-in"**, **"Couldn't reach"** or **"Server not responding"** | Server or tunnel down; URL changed; key missing from the URL | Check `/health`; remove and re-add the connector with the full `…&key=` URL |
| `403` with the key | `ALLOWED_HOSTS` doesn't match the hostname, or wrong key | Fix `.env`, restart |
| Card shows **SAMPLE DATA** | No `BP_API_KEY`, the sync failed, or an old chat | Check logs for `Bench Pool: …`; start a new chat |
| `Bench Pool API answered 401` | Wrong or expired `BP_API_KEY` | Update `.env`, restart |
| No photos in Claude | Old connector cached the old UI resource (without CSP) | Remove and re-add the connector; new chat |
| **Start a trial** does nothing | Host link prompt blocked, or a pop-up blocker in preview | Confirm Claude's prompt; allow pop-ups |
| Enquiry says **Test mode** | Email not configured | Fill in SMTP settings; `npm run test-email` |
| `test-email` → `5.7.139` | Microsoft 365 SMTP sign-in disabled | Admin enables Authenticated SMTP for the mailbox, or use a relay with `SMTP_AUTH=none` |
| `test-email` → `535` | Wrong user or password | Check `SMTP_USER` / `SMTP_PASS` |
| Search returns nobody for a common job | The title isn't in the pool or catalogue | Add an alias in `catalogue.ts`; check `npm run sync-bench check` for titles |
| `npm run x --check` changes data in PowerShell | PowerShell dropped `--check` | Use plain words: `npm run sync-bench check` |
| `Error loading … node:sqlite` | Node older than 22.13 | Upgrade Node |

## 17. FAQ

**Does the assistant see staff emails or VE record IDs?**
It sees the name, work email and employee ID shown on the card. It never sees `source_id`, manager or department data.

**What happens if the Bench Pool API is down?**
The last good copy keeps being served. The refresh tries again on the next interval.

**Can two servers run side by side?**
Yes, but each has its own rate limits and duplicate memory, and its own SQLite copy. Fine for a PoC; use a shared store before scaling.

**Why do some people show "part-time"?**
They're on the bench with fewer than 160 bench hours a month.

**How fresh is the data?**
Up to `BENCH_REFRESH_MINUTES` old (default 30). `npm run sync-bench` refreshes immediately.

**Does it work in ChatGPT?**
The server does: use `?src=chatgpt` in a ChatGPT developer-mode connector. Publishing a ChatGPT app needs the packaging and domain verification that isn't built yet.

**Where do I start reading the code?**
`server/src/server.ts` (what the assistant can do), then `lib/find.ts` (how people are matched), then `db/bench.ts` (where they come from), then `ui/src/Studio.tsx` (what the buyer sees).
