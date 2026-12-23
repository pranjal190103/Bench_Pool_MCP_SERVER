# VE Talent PoC: find Virtual Employee experts inside Claude and ChatGPT

A user types "I want a Python developer" in Claude or ChatGPT. The assistant searches Virtual Employee's (VE) profile database and shows matching people in the chat. The user can filter, shortlist and request résumés without leaving the conversation.

One remote MCP server serves both assistants. It covers the version 1 tools from the implementation guide (Sandip, 16 Dec 2026) and adds the profile search.

```
server/   MCP server (TypeScript, official MCP SDK, Streamable HTTP), profile database, tests
ui/       React in-chat card (MCP App), built into server/public/studio.html
plugin/   Claude plugin: manifest, server reference, three skills
docs/     PoC report (PDF)
```

## Profiles from the VE Bench Pool

The server reads VE's Bench Pool API directly. Put the key in `C:\VE\Talent-Poc\.env`:

```
BP_API_KEY=your-key
```

- The server loads everyone when it starts and again every 30 minutes. It logs only counts.
- **Shown:** people whose status is *Bench*. Full bench hours show as "Available now", fewer as "Available now, part-time". People assigned to clients are hidden.
- **Copied:** specialisms (from the skills list), skills, years of experience, shift hours (turned into UK, US or Australia overlap) and the written job profile, when it does not name the person or hold contact details.
- **Also shown, as VE asked:** name, work email, employee ID and photo (only from VE's photo store). Each card has a **Start a trial** button that opens the trial setup page (`TRIAL_URL`).
- **Not copied:** videos, manager, department and hours data. The bench profile ID is saved with an enquiry so sales can find the person.
- If the API fails or returns nobody, the last good copy is kept.
- `npm run sync-bench check` prints a report and changes nothing. `npm run sync-bench` refreshes at once.

| Setting | Default | |
|---|---|---|
| `BP_API_KEY` | none | Turns the Bench Pool on |
| `BENCH_POOL_API_URL` | VE's address | |
| `BENCH_REFRESH_MINUTES` | `30` | `0` loads once at start only |
| `BENCH_INCLUDE_ASSIGNED` | `false` | `true` also shows people assigned to clients, as "Availability on request" |

## Load profiles from a CSV file

The profiles live in a small database file, `server/data/talent.db`. It starts with 40 invented samples. The samples switch off as soon as one real profile is published.

1. Export the people from your system to CSV. Start from `server/templates/experts-template.csv`, or keep your own headings: names such as *Designation*, *Experience*, *Skill Set* and *Notice Period* are recognised.
2. Check the file without changing anything:
   ```powershell
   cd C:\VE\Talent-Poc\server
   npm run import "C:\path\experts.csv" check
   ```
3. Load it by running the same command without `check`. A running server shows the new profiles on the next search.
4. To refresh later, export again and add `sync`. People no longer in the file are hidden.

| Column | Needed | Notes |
|---|---|---|
| `source_id` | Yes | Your own record ID. Saved with an enquiry for sales, never shown to buyers. Buyers see a random code such as `VE-3F9A12C4`. |
| `role_title` | Yes | Any job title. It does not have to be in the role catalogue. |
| `years_experience` | Yes | A number |
| `skills` | Yes | Separated by `;` or `,` |
| `published` | Yes, to be shown | `yes` only for people who agreed to be listed. Anyone else stays hidden. |
| `headline`, `industries`, `timezones`, `availability`, `highlights` | No | Better data gives better ranking |

**Privacy.** The database has no columns for names, emails, phone numbers or pay. If your export contains them, the importer leaves them out and says so. It skips any row whose text contains an email address, phone number or link. It cannot spot a person's name typed into a headline or highlight, so check those two columns.

**Live connection.** The CSV import is a copy. To read your main database directly, replace `getPool()` in `server/src/db/talent.ts` with a query that returns the same fields. That needs the database type and a read-only login.

## Tools

| Tool | Source | Writes data | Notes |
|---|---|---|---|
| `find_experts` | Added for the PoC | No | Takes the request in plain words and ranks database profiles, with reasons and gaps. Returns nobody if nobody fits. |
| `search_roles` | Guide v1 | No | Maps plain-English needs to catalogue roles. Returns nothing for work VE does not do. |
| `get_role_details` | Guide v1 | No | Skills, tasks, experience bands, scoping questions |
| `get_hiring_process` | Guide v1 | No | Steps, engagement models, NDA and security. No prices. |
| `build_role_brief` | Guide v1 | No | Structures a vague need, marks each field as provided, inferred or suggested, and lists open questions |
| `submit_hiring_enquiry` | Guide v1 | Yes | The guide's schema and annotations, plus optional `profile_ids` for the shortlist. In test mode it writes to a local file only. |

The enquiry tool enforces the guide's rules on the server, so the AI cannot skip them:
- It refuses the enquiry unless `consent_to_contact` is true.
- It rejects payment card numbers, government IDs (SSN, NI, Aadhaar, PAN), passwords and keys, and patient details. The error names the category but never repeats the value.
- It rejects disposable email addresses and flags personal ones.
- It rejects briefs too short to act on, and link-stuffed briefs.
- A repeat send within 24 hours returns the first reference instead of creating a second lead.
- It limits enquiries per IP address and per email, and limits all requests per IP address.
- It tags each enquiry with its source platform (`?src=claude` or `?src=chatgpt` in the server URL).
- The audit log records the tool, source, outcome and a hashed email. It never stores names, email addresses or brief text.

### How a request is matched

1. The words are compared with every job title in the database, then with the role catalogue's other names for the same job. "Medical biller" finds "Medical billing specialist".
2. Skills, experience level, time zone and industry are read from the sentence.
3. Each profile is scored out of 100: role 35, skills 35, experience 15, working hours 10, industry 5. Anything the user did not mention counts half.
4. Right-role profiles come first. People in other roles appear only if they have most of the requested skills, and the card says so.

## In-chat card

`find_experts`, `build_role_brief` and `submit_hiring_enquiry` show an interactive card in hosts that support MCP Apps. Other clients get the same content as text. The card has:

- **Profiles:** fit score, skills, availability, working hours and gaps, with filters and a **Shortlist** button
- **Request résumés:** a form with a preview of exactly what is sent, a required consent checkbox and a reference number
- **Write a job brief:** turns the request into a full brief, with guessed fields marked *inferred* or *suggested*

**Preview without Claude:** open `http://127.0.0.1:3000/preview`. Add `?auto=find,shortlist,form` or `?auto=find,brief` to click through automatically.

**Change the card:** edit `ui/src`, then run `npm run build` in `ui`. The server picks up the new file without a restart.

## Run it

Requires Node 22.13 or later.

```bash
cd server
npm install
npm test          # 40 tests: search, import, every tool, the card, the HTTP transport, rate limits
npm run dev       # http://127.0.0.1:3000/mcp  ·  preview: http://127.0.0.1:3000/preview
npm run demo      # scripted buyer journey against the running server
npm run demo -- "senior java developer, US hours"   # try your own request
```

To rebuild the UI: run `npm install`, then `npm run build`, in `ui`.

**MCP Inspector:** run `npm run inspect`, choose Streamable HTTP and enter `http://127.0.0.1:3000/mcp`.

**Claude Code (VS Code):** the project's `.mcp.json` already registers `http://127.0.0.1:3000/mcp?src=claude`. Start a new session and allow the server.

### Demo in Claude.ai through a tunnel

Claude.ai connects from the internet, so the local server needs a public HTTPS address. A Cloudflare quick tunnel gives you one without an account.

1. Download `cloudflared-windows-amd64.exe` from Cloudflare's GitHub releases page and save it as `tools\cloudflared.exe`. The `tools` folder is git-ignored.
2. Start a demo server. It trusts the tunnel's forwarded IP header, so each visitor gets their own rate limit:
   ```powershell
   cd C:\VE\Talent-Poc\server
   $env:PORT="3100"; $env:TRUST_PROXY="true"; npx tsx src/index.ts
   ```
3. Start the tunnel in a second terminal:
   ```powershell
   C:\VE\Talent-Poc\tools\cloudflared.exe tunnel --url http://127.0.0.1:3100 --http-host-header localhost
   ```
   `--http-host-header localhost` lets the server's DNS-rebinding protection accept tunnelled requests. The tunnel prints an address like `https://<random-words>.trycloudflare.com`.
4. In Claude.ai, go to **Settings → Connectors → Add custom connector**. Name it `Virtual Employee` and set the URL to `https://<random-words>.trycloudflare.com/mcp?src=claude`. Leave the authentication settings empty.
5. In a new chat, enable the connector from the tools menu, then type "I want a Python developer". The profiles appear in the chat.

The quick-tunnel address changes every time `cloudflared` restarts. When it does, update the connector URL. Stop both terminals when the demo is over: while they run, anyone with the address can reach the server.

ChatGPT works the same way, with `?src=chatgpt` added to the URL in a ChatGPT custom connector (developer mode).

### Configuration

| Variable | Default | Purpose |
|---|---|---|
| `PORT` / `HOST` | `3000` / `127.0.0.1` | Listen address |
| `ALLOWED_HOSTS` | none | Comma-separated Host headers to accept when binding to `0.0.0.0` |
| `TRUST_PROXY` | `false` | Set to `true` behind a load balancer so rate limits see the real client IP |
| `DATA_DIR` | `./data` | Where `talent.db`, `enquiries.jsonl` and `audit.jsonl` are kept |
| `ACCESS_KEY` | none | When set, `/mcp` answers only addresses ending in `&key=<this>`. Set it on any public link that serves real profiles |
| `TALENT_DB` | `DATA_DIR/talent.db` | Profile database file |
| `SERVE_SAMPLES` | `true` | Set to `false` in production, so invented samples are never shown |
| `ENQUIRY_EMAIL_TO` | none | Where each enquiry is emailed. Several addresses: separate with commas |
| `SMTP_HOST`, `SMTP_PORT` | none, `587` | Mail server. Microsoft 365: `smtp.office365.com` and `587` |
| `SMTP_USER`, `SMTP_PASS` | none | The mailbox that sends. Emails start when these and the two above are set |
| `SMTP_FROM` | `SMTP_USER` | Sender address, if the mailbox may send as another one |
| `ENQUIRY_SINK` | `test` | `test` writes to a file. `crm` is not built yet. |
| `RATE_RPM`, `RATE_ENQ_IP_HOUR`, `RATE_ENQ_EMAIL_DAY` | 120, 5, 3 | Rate limits |

## What is placeholder

| Item | Status | Owner per guide |
|---|---|---|
| Role catalogue in `server/src/data/catalogue.ts` | Draft. 15 roles written from general knowledge. | Recruiting must approve or replace it (build step 1). |
| Process, engagement models and NDA wording in `server/src/data/process.ts` | Draft | Sales and legal |
| Expert profiles | 40 invented samples, labelled in every response | Recruiting: export real profiles, with consent, and import them |
| CRM delivery | Not built. Enquiries go to `data/enquiries.jsonl`. | Backend, once the CRM is chosen |
| Duplicate and rate-limit state | In memory. Resets on restart and is per instance. | Use a shared store (for example Redis) before going live |
| Privacy policy and support links in the plugin README | TODO | Legal and marketing |
| ChatGPT ZIP package and domain-verification token | Not built | Developer, using OpenAI's conversion guide |

## Differences from the guide

- **Profile search comes first.** The guide defers real profiles to Phase 2, behind sign-in and candidate consent. This PoC shows bench profiles with name, work email, employee ID and photo, behind a private access key, because the goal is an Upwork-style search. Legal and HR should confirm that showing staff names, emails and photos to buyers is acceptable before launch, and sales should agree to buyers contacting staff directly.
- **Protocol version.** The guide targets the 2026-07-28 stateless specification. The latest MCP TypeScript SDK on npm (1.32.3) negotiates protocol versions up to 2025-11-25. The server already runs stateless (a new server per request, with no sessions), so moving to the newer version should only need an SDK upgrade. Confirm that both platforms connect before you submit.
- **ChatGPT listing.** The ChatGPT listing text must not mention pricing, discounts or free trials. Leave VE's free-trial offer out. No tool output mentions them either, and a test checks this.

## Suggested next steps

1. Import a small batch of real, consented profiles and check the results.
2. Demo in Claude and ChatGPT through a tunnel: request → profiles → shortlist → test enquiry.
3. Choose the CRM, then replace `deliver()` in `server/src/lib/enquiry.ts` with a CRM adapter.
4. Decide between a scheduled CSV import and a direct database connection.
5. Deploy to `mcp.virtualemployee.com` with a shared rate-limit store and `SERVE_SAMPLES=false`, then prepare both platform submissions.
