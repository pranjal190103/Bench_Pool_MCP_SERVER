# VE Talent Dashboard: build spec

**For:** the frontend developer building the dashboard
**Goal:** an internal web dashboard where VE sales and management can see what the AI connector is doing: who is asking for whom, what buyers search for, which enquiries came in, and whether the system is healthy.

Read the [project guide](PROJECT-GUIDE.md) first (sections 1 to 4) to understand the connector. You don't need to know MCP to build this.

---

## 1. What you're building

A React single-page app with **six pages**:

| # | Page | Question it answers | Phase |
|---|---|---|---|
| 1 | **Overview** | How is the connector doing this week? | 1 |
| 2 | **Timeline** | What happened, in order? | 1 |
| 3 | **Enquiries** | Which buyers asked for people, and what happened next? | 1 (list), 2 (pipeline) |
| 4 | **Demand** | What roles and skills do buyers search for? What can't we supply? | 2 |
| 5 | **Bench** | Who is on the bench, and how often are they shown or requested? | 1 (list), 2 (counts) |
| 6 | **System** | Is the data fresh? Are tools failing or slow? | 1 |

**Phase 1** uses data the server already stores. **Phase 2** needs small backend additions (listed in section 9).

**You build against mock data first.** The API endpoints in section 6 don't exist yet. Put the mock JSON from section 7 in `src/mocks/` and switch to the real API later by changing one setting.

---

## 2. Tech stack

Match the existing card in `ui/` where it makes sense.

| Need | Use |
|---|---|
| Build | Vite + React 19 + TypeScript (strict) |
| Routing | React Router |
| Data fetching and caching | TanStack Query |
| Tables (sort, filter, paginate) | TanStack Table |
| Charts | Recharts |
| Styling | Tailwind CSS (or CSS modules; just be consistent) |
| Dates | date-fns (show times in the viewer's local time) |
| Icons | lucide-react |

**Folder:** create `dashboard/` at the repo root, next to `ui/`. Do not put it inside `ui/`: that folder builds the single-file in-chat card and has different rules.

```
dashboard/
├── src/
│   ├── api/            client.ts (fetch wrapper), hooks per endpoint (useSummary, useTimeline, ...)
│   ├── mocks/          *.json from section 7, and mockClient.ts that serves them
│   ├── types/          api.ts: the types from section 5, copied exactly
│   ├── components/     KpiCard, Chart wrappers, DataTable, StatusBadge, PlatformBadge, DateRangePicker, EmptyState, ErrorState, Drawer
│   ├── pages/          Overview, Timeline, Enquiries, EnquiryDetail, Demand, Bench, ProfileDetail, System
│   ├── layout/         AppShell (sidebar + top bar)
│   └── main.tsx
├── .env.example        VITE_API_BASE=/api/dashboard   VITE_USE_MOCKS=true
└── package.json
```

---

## 3. Layout and shared UI

```
┌────────────┬──────────────────────────────────────────────────────────────┐
│ VE Talent  │  Overview                    [Last 7 days ▾]  [All platforms ▾]│
│            ├──────────────────────────────────────────────────────────────┤
│ ▸ Overview │  ┌────────┐ ┌────────┐ ┌────────┐ ┌────────┐ ┌────────┐       │
│   Timeline │  │ Bench  │ │Searches│ │Enquir- │ │No-match│ │ Email  │       │
│   Enquiries│  │  246   │ │  1,204 │ │ ies 18 │ │  6.2%  │ │ fails 0│       │
│   Demand   │  │ ▲ 4    │ │ ▲ 12%  │ │ ▼ 2    │ │        │ │        │       │
│   Bench    │  └────────┘ └────────┘ └────────┘ └────────┘ └────────┘       │
│   System   │  ┌───────────────────────────────┐ ┌────────────────────────┐ │
│            │  │ Searches & enquiries per day  │ │ By platform            │ │
│            │  │ (line chart, 2 series)        │ │ (bar: Claude/ChatGPT/  │ │
│            │  │                               │ │  Gemini/Other)         │ │
│            │  └───────────────────────────────┘ └────────────────────────┘ │
│            │  ┌───────────────────────────────┐ ┌────────────────────────┐ │
│ Data: live │  │ Latest enquiries (5)          │ │ Recent activity (10)   │ │
│ Synced 12m │  │ → link to Enquiries           │ │ → link to Timeline     │ │
└────────────┴──────────────────────────────────────────────────────────────┘
```

**Global controls** in the top bar, kept in the URL query string so links can be shared:
- **Date range:** Today, Last 7 days (default), Last 30 days, Custom. Sent to the API as `from` and `to` (ISO dates).
- **Platform:** All, Claude, ChatGPT, Gemini, Other. Sent as `source`.

**Sidebar footer:** data source (`live` / `samples`) and "Synced 12 min ago" from `/summary`. Turn it amber after 60 minutes and red after 3 hours.

**Shared components** (build these first, use them everywhere):

| Component | Notes |
|---|---|
| `KpiCard` | Label, value, change vs previous period (▲ green / ▼ red, or neutral grey when "down" isn't bad), optional tooltip explaining the number |
| `PlatformBadge` | Claude, ChatGPT, Gemini, Preview, Other. Same colour for a platform on every page and chart |
| `StatusBadge` | Enquiry status (section 5) and email status (`sent`, `failed`, `not configured`) |
| `DataTable` | Wraps TanStack Table: sorting, column filters, server-side pagination, row click |
| `Drawer` | Right-side panel for details without leaving the list |
| `EmptyState`, `ErrorState`, `Skeleton` | Every widget needs all three: loading, empty, error. Never show a blank box |
| `RelativeTime` | "12 min ago", with the full date and time on hover |

---

## 4. Pages

### 4.1 Overview

**KPI row** (from `GET /summary`):
1. **Bench profiles:** published profiles now; change vs start of range.
2. **Searches:** `find_experts` calls in range; change vs previous range of the same length.
3. **Enquiries:** enquiries received in range.
4. **No-match rate** *(phase 2)*: searches that returned zero people ÷ all searches. Until phase 2, hide this card.
5. **Email failures:** enquiries where `emailed === false`. Red when above 0, with a link to the filtered Enquiries list.

**Charts:**
- *Activity per day:* line chart, two series: searches and enquiries. One point per day in range.
- *By platform:* horizontal bar of tool calls per platform.
- *Top roles requested* *(phase 2)*: top 5 roles searched, bars.

**Lists:** latest 5 enquiries (reference, buyer company, platform, relative time) and latest 10 timeline events. Each has a "View all" link.

### 4.2 Timeline

One chronological feed of everything that happened, newest first, **grouped by day** ("Today", "Yesterday", "Mon 28 Dec").

```
Today
 ● 14:32  📩 Enquiry VE-ENQ-7F3A2C from Acme Ltd (UK) · 2 profiles · ChatGPT      [Open]
 ● 14:30  🔎 Search: PHP Laravel developer, UK hours → 8 matches · Claude
 ● 14:05  🔄 Bench sync: 246 shown, 3 skipped
 ● 13:58  ⚠️ Email failed for VE-ENQ-1B9D44                                       [Open]
Yesterday
 ● 18:11  🔎 Search: plumber → no match · Claude
```

**Event types** (`TimelineEvent.type`, section 5):

| Type | Icon | Text | Phase |
|---|---|---|---|
| `enquiry_received` | 📩 | reference, company, country, profile count, platform | 1 |
| `email_failed` | ⚠️ | reference | 1 |
| `bench_sync` | 🔄 | shown / skipped counts, or the error | 1 |
| `tool_error` | ❌ | tool name and error code | 1 |
| `search` | 🔎 | role and skills searched, match count | 2 |
| `enquiry_status_changed` | ➡️ | reference, old → new status, by whom | 2 |

**Behaviour:**
- Filter chips for event type, plus the global date and platform filters.
- **Infinite scroll** with cursor pagination (`nextCursor`); 50 events per page.
- **Auto-refresh** every 60 seconds while the tab is visible (TanStack Query `refetchInterval`). New events slide in at the top with a "3 new events" pill if the user has scrolled down.
- Clicking an enquiry event opens the enquiry drawer (4.3). Clicking a profile ID opens the profile drawer (4.5).

### 4.3 Enquiries

**List** (`GET /enquiries`), a `DataTable` with columns:

| Reference | Received | Buyer | Company | Country | Platform | Profiles | Email | Status *(phase 2)* | Owner *(phase 2)* |
|---|---|---|---|---|---|---|---|---|---|

- Search box (reference, buyer name, company). Filters: platform, email status, status *(phase 2)*.
- Default sort: newest first. 25 rows per page.
- Row click opens the **detail drawer**; the URL becomes `/enquiries/VE-ENQ-7F3A2C` so it can be shared.
- "Export CSV" button for the current filter (phase 2; the API returns `text/csv` with `?format=csv`).

**Detail drawer** (`GET /enquiries/{reference}`):
- Header: reference, status badge, platform badge, received time.
- Buyer: name, work email (`mailto:` link), company, country.
- **Role brief:** the full text, preserving line breaks.
- **Requested profiles:** one mini-card each (photo, name, role title, employee ID, public ID). Clicking opens the profile drawer.
- Email status: sent / failed / not configured.
- **Enquiry timeline** *(phase 2)*: a vertical stepper of the enquiry's own history:

```
 ● Received            28 Dec 14:32   via ChatGPT
 ● Emailed to sales    28 Dec 14:32
 ● Contacted           28 Dec 16:05   by Priya
 ○ Trial started
 ○ Won / Lost
```

- **Pipeline controls** *(phase 2)*: status dropdown, owner dropdown, "Add note" box. Saving calls `PATCH /enquiries/{reference}` and appends to the enquiry timeline.

**Pipeline statuses** *(phase 2)*: `new` → `contacted` → `trial_started` → `won`, or `lost` / `spam` from any status. Show a small funnel chart at the top of the page: count per status in range.

### 4.4 Demand *(phase 2)*

What buyers want, from search events.

- **Top roles searched:** bar chart, top 10, each bar split by platform.
- **Top skills searched:** bar chart, top 15.
- **Supply vs demand:** table per role: searches in range, bench profiles with that role, ratio. Highlight rows where demand is high and supply is low (e.g. more than 10 searches per available profile). This is the most useful table for recruiting.
- **No-match searches:** table of what was searched (role and skills, never the buyer's free text) and how often. These are the gaps: roles VE could add to the bench.
- **Working hours requested:** donut of UK / US / Australia / other overlap requested.
- **Searches by hour of day:** column chart, 24 bars, in the viewer's time zone.

### 4.5 Bench

**List** (`GET /bench`): photo, name, employee ID, role title, years, top 5 skills as chips, availability badge (`Immediate`, `Part-time`, `On request`), times shown *(phase 2)*, times requested *(phase 2)*.

- Filters: role, availability, skill (type-ahead), minimum years.
- Search: name, employee ID, skill.
- Card grid / table toggle.
- **Role distribution** chart above the list: profiles per role (horizontal bar).

**Profile drawer** (`GET /bench/{publicId}`): photo, name, email, employee ID, role, other titles, headline, years, all skills, industries, time zones, highlights, last updated. *(Phase 2:)* "Shown in N searches, requested in M enquiries" plus a mini timeline of the enquiries that requested this person, each linking to the enquiry.

### 4.6 System

- **Bench sync:** last attempt, last success, result text, and a warning banner if the last success is older than 3 hours.
- **Tool calls:** table per tool: calls, error rate, median and 95th-percentile time in ms. Highlight error rate above 5% and p95 above 2,000 ms.
- **Calls per day** stacked by tool (area chart).
- **Errors by code:** bar chart (`rate_limited`, `sensitive_data`, `consent_required`, `internal_error`, ...), with a short plain-English label for each (table in section 8).

---

## 5. TypeScript types

Copy these into `src/types/api.ts` exactly. The backend will return these shapes. All dates are ISO 8601 strings in UTC; convert for display only.

```ts
export type Platform = "claude" | "chatgpt" | "gemini" | "preview" | "other";
export type Availability = "immediate" | "part_time" | null;
export type EmailStatus = "sent" | "failed" | "not_configured";
export type EnquiryStatus = "new" | "contacted" | "trial_started" | "won" | "lost" | "spam"; // phase 2

export interface Paged<T> {
  items: T[];
  total: number;
  page: number;
  pageSize: number;
}

export interface Cursor<T> {
  items: T[];
  nextCursor: string | null; // null = no more
}

// GET /summary?from&to&source
export interface Summary {
  dataSource: "live" | "samples";
  lastSyncAt: string | null;
  benchProfiles: { now: number; change: number };
  searches: { count: number; changePct: number | null };      // null when the previous period had 0
  enquiries: { count: number; changePct: number | null };
  noMatchRate: number | null;                                 // 0..1; null until phase 2
  emailFailures: number;
  perDay: { date: string; searches: number; enquiries: number }[];   // date = YYYY-MM-DD
  byPlatform: { source: Platform; calls: number }[];
}

// GET /timeline?from&to&source&types=enquiry_received,bench_sync&cursor
export type TimelineEventType =
  | "enquiry_received" | "email_failed" | "bench_sync" | "tool_error"
  | "search" | "enquiry_status_changed";

export interface TimelineEvent {
  id: string;
  type: TimelineEventType;
  at: string;
  source: Platform | null;            // null for system events such as bench_sync
  title: string;                      // ready-to-show summary, e.g. "Enquiry VE-ENQ-7F3A2C from Acme Ltd"
  reference?: string;                 // enquiry events
  ok?: boolean;                       // bench_sync, tool_error
  detail?: Record<string, string | number | boolean | null>;   // extra facts, shown as key/value rows
}

// GET /enquiries?from&to&source&email=failed&status&q&page&pageSize&sort=-receivedAt
export interface EnquiryRow {
  reference: string;
  receivedAt: string;
  source: Platform;
  name: string;
  workEmail: string;
  company: string | null;
  country: string | null;
  profileCount: number;
  email: EmailStatus;
  status?: EnquiryStatus;             // phase 2
  owner?: string | null;              // phase 2
}

// GET /enquiries/{reference}
export interface EnquiryDetail extends EnquiryRow {
  roleBrief: string;
  consentToContact: boolean;
  profiles: ProfileSummary[];
  history?: EnquiryHistoryItem[];     // phase 2
}

export interface EnquiryHistoryItem {
  at: string;
  kind: "received" | "emailed" | "email_failed" | "status" | "note" | "owner";
  by: string | null;                  // staff name; null for the system
  from?: EnquiryStatus;
  to?: EnquiryStatus;
  text?: string;
}

// PATCH /enquiries/{reference}   body: any subset of
export interface EnquiryUpdate {
  status?: EnquiryStatus;
  owner?: string | null;
  note?: string;
}

// GET /bench?role&availability&skill&minYears&q&page&pageSize
export interface ProfileSummary {
  publicId: string;
  employeeId: string | null;
  name: string | null;
  photoUrl: string | null;
  roleTitle: string;
  roleId: string | null;
  yearsExperience: number | null;
  skills: string[];
  availability: Availability;
  timesShown?: number;                // phase 2
  timesRequested?: number;            // phase 2
}

// GET /bench/{publicId}
export interface ProfileDetail extends ProfileSummary {
  email: string | null;
  otherTitles: string[];
  headline: string;
  industries: string[];
  timezones: string[];
  highlights: string[];
  updatedAt: string;
  requestedIn?: { reference: string; receivedAt: string; company: string | null }[];   // phase 2
}

// GET /bench/roles   (for the role filter and the distribution chart)
export interface RoleCount { roleId: string | null; roleTitle: string; profiles: number }

// GET /demand?from&to&source   (phase 2)
export interface Demand {
  topRoles: { roleId: string; roleTitle: string; searches: number; bySource: Partial<Record<Platform, number>> }[];
  topSkills: { skill: string; searches: number }[];
  supplyVsDemand: { roleId: string; roleTitle: string; searches: number; benchProfiles: number }[];
  noMatch: { role: string | null; skills: string[]; searches: number; lastAt: string }[];
  hoursRequested: { region: "uk" | "us" | "australia" | "other" | "any"; searches: number }[];
  byHour: { hour: number; searches: number }[];      // 0..23, UTC; convert for display
}

// GET /system?from&to
export interface SystemHealth {
  sync: { lastAttempt: string | null; lastSuccess: string | null; lastResult: string };
  tools: { tool: string; calls: number; errorRate: number; p50Ms: number; p95Ms: number }[];
  perDay: { date: string; byTool: Record<string, number> }[];
  errors: { code: string; count: number }[];
}

// Every error response
export interface ApiError { error: string; message: string }
```

---

## 6. API endpoints

Base path: `/api/dashboard` (set by `VITE_API_BASE`). These will be added to the Django backend.

| Method | Path | Returns | Phase |
|---|---|---|---|
| GET | `/me` | `{ name: string; isStaff: boolean }` | 1 |
| GET | `/summary` | `Summary` | 1 |
| GET | `/timeline` | `Cursor<TimelineEvent>` | 1 |
| GET | `/enquiries` | `Paged<EnquiryRow>` | 1 |
| GET | `/enquiries/{reference}` | `EnquiryDetail` | 1 |
| PATCH | `/enquiries/{reference}` | `EnquiryDetail` | 2 |
| GET | `/bench` | `Paged<ProfileSummary>` | 1 |
| GET | `/bench/roles` | `RoleCount[]` | 1 |
| GET | `/bench/{publicId}` | `ProfileDetail` | 1 |
| GET | `/demand` | `Demand` | 2 |
| GET | `/system` | `SystemHealth` | 1 |

**Sign-in:** the dashboard uses the Django staff login (the same accounts as `/admin/`), with session cookies. Not the connector's access key.
- Call `/me` on start. On `401`, redirect the browser to `/admin/login/?next=/dashboard/`.
- On `403` (signed in but not staff), show "You don't have access. Ask IT to give your account staff access."
- `PATCH` requests must send the `X-CSRFToken` header, read from the `csrftoken` cookie. Use `credentials: "same-origin"` on every fetch.

**Errors:** any non-2xx returns `ApiError`. Show `message` in the widget's `ErrorState` with a Retry button. Don't crash the page.

---

## 7. Mock data

Create one JSON file per endpoint in `src/mocks/`, e.g. `summary.json`, `timeline.json`, `enquiries.json`, `enquiry-VE-ENQ-7F3A2C.json`, `bench.json`, `bench-roles.json`, `system.json`, `demand.json`.

`mockClient.ts` serves them with a 300 ms delay so loading states show. Use **made-up people only** (e.g. "Test Buyer", "Acme Ltd", employee IDs like `VE-T001`). Never copy real bench staff or real enquiries into mocks or screenshots: this repo is on GitHub.

Example `summary.json`:

```json
{
  "dataSource": "live",
  "lastSyncAt": "2026-12-30T09:12:00Z",
  "benchProfiles": { "now": 246, "change": 4 },
  "searches": { "count": 1204, "changePct": 12.5 },
  "enquiries": { "count": 18, "changePct": -10 },
  "noMatchRate": null,
  "emailFailures": 0,
  "perDay": [
    { "date": "2026-12-24", "searches": 140, "enquiries": 2 },
    { "date": "2026-12-25", "searches": 61, "enquiries": 0 },
    { "date": "2026-12-26", "searches": 98, "enquiries": 1 },
    { "date": "2026-12-27", "searches": 132, "enquiries": 3 },
    { "date": "2026-12-28", "searches": 260, "enquiries": 5 },
    { "date": "2026-12-29", "searches": 301, "enquiries": 4 },
    { "date": "2026-12-30", "searches": 212, "enquiries": 3 }
  ],
  "byPlatform": [
    { "source": "claude", "calls": 802 },
    { "source": "chatgpt", "calls": 351 },
    { "source": "gemini", "calls": 40 },
    { "source": "other", "calls": 11 }
  ]
}
```

Example `timeline.json`:

```json
{
  "items": [
    {
      "id": "enq-VE-ENQ-7F3A2C",
      "type": "enquiry_received",
      "at": "2026-12-30T09:02:00Z",
      "source": "chatgpt",
      "title": "Enquiry VE-ENQ-7F3A2C from Acme Ltd",
      "reference": "VE-ENQ-7F3A2C",
      "detail": { "country": "United Kingdom", "profiles": 2 }
    },
    {
      "id": "sync-2026-12-30T08:45",
      "type": "bench_sync",
      "at": "2026-12-30T08:45:00Z",
      "source": null,
      "title": "Bench sync: 246 shown, 3 skipped",
      "ok": true,
      "detail": { "records": 803, "shown": 246, "skipped": 3 }
    },
    {
      "id": "err-88412",
      "type": "tool_error",
      "at": "2026-12-30T08:30:00Z",
      "source": "claude",
      "title": "submit_hiring_enquiry failed: rate_limited",
      "ok": false,
      "detail": { "tool": "submit_hiring_enquiry", "code": "rate_limited" }
    }
  ],
  "nextCursor": "2026-12-30T08:30:00Z|88412"
}
```

Write the other mocks yourself from the types in section 5. Include at least: 30 enquiries (mix of platforms and email statuses), 40 bench profiles (mix of roles and availability, some with `photoUrl: null`), and 120 timeline events across 10 days.

---

## 8. Labels and formatting

| Value | Show as |
|---|---|
| `claude` / `chatgpt` / `gemini` / `preview` / `other` | Claude / ChatGPT / Gemini / Preview page / Other |
| `immediate` / `part_time` / `null` | Immediate / Part-time / On request |
| `sent` / `failed` / `not_configured` | Sent / Failed / Not configured |
| `new` / `contacted` / `trial_started` / `won` / `lost` / `spam` | New / Contacted / Trial started / Won / Lost / Spam |
| `rate_limited` | Too many requests |
| `sensitive_data` | Blocked: sensitive data in message |
| `consent_required` | Buyer didn't give consent |
| `email_rejected` | Email address not accepted |
| `brief_too_short` | Brief too short |
| `looks_like_spam` | Looked like spam |
| `unknown_profile` | Profile no longer available |
| `missing_criteria` | Search had no role or skills |
| `internal_error` | Server error |

- Numbers: thousands separators (`1,204`). Percentages: one decimal (`6.2%`).
- Times: relative under 24 hours ("12 min ago"), otherwise `30 Dec, 14:32`. Full date and time in a tooltip.
- Missing values: an en dash (`–`), never `null` or `undefined`.
- Photos: show initials in a circle when `photoUrl` is null or the image fails to load.

---

## 9. Backend additions (not your job; for reference)

The backend developer adds these. Phase 1 pages work without them.

| Feature | Backend change |
|---|---|
| Dashboard API | Django views under `/api/dashboard/`, staff-only, JSON, as in section 6 |
| Serve the dashboard | Built files served by Django at `/dashboard/` (same origin, so cookies and CSRF just work) |
| Searches, demand, no-match rate | New `SearchEvent` model written by `find_experts`: time, platform, role ID, skills, hours region, match count, top score. **No buyer free text.** |
| Times shown / requested | New `ProfileExposure` model (profile, search event, rank) and counts from `Enquiry.profiles_requested` |
| Pipeline | New fields on `Enquiry`: `status`, `owner`; new `EnquiryNote` model for history |
| Timeline | Built by merging enquiries, failed emails, bench sync results, tool errors and (phase 2) search events and status changes |

---

## 10. Rules

1. **This dashboard shows personal data** (buyer names and emails, staff names and photos). It is staff-only, behind the Django login, and must never be linked from the connector, the card or any public page.
2. **Never log personal data** to the browser console, and don't send it to any analytics or error-tracking service.
3. **No real data in the repo.** Mocks and screenshots use made-up people only.
4. **Accessibility:** every chart has a text alternative (a small table or `aria-label` with the key numbers); colour is never the only signal (use ▲/▼ and labels too); everything works with the keyboard.
5. **Responsive:** usable on a laptop (1280 px) and a tablet (768 px). Sidebar collapses to icons below 1024 px. Phones don't need to be perfect.

---

## 11. Milestones and acceptance

| # | Deliverable | Done when |
|---|---|---|
| M1 | Project setup, `AppShell`, routing, shared components, mock client | All six routes load; date and platform filters update the URL |
| M2 | Overview + System on mocks | KPIs, charts and lists render; loading, empty and error states shown |
| M3 | Timeline on mocks | Day grouping, type filters, infinite scroll, 60 s auto-refresh, "N new events" pill |
| M4 | Enquiries + Bench on mocks | Tables sort, filter and paginate; drawers open from rows and from the timeline; URLs are shareable |
| M5 | Switch to the real API (phase 1) | `VITE_USE_MOCKS=false` works against the Django server; sign-in redirect and 403 handled |
| M6 | Phase 2 pages | Demand page, pipeline controls, enquiry timeline, exposure counts |

**For every milestone:** `npm run build` passes with no TypeScript errors, no console errors in the browser, and a short screen recording or screenshots (mock data only) in the pull request.

**Questions:** ask the project owner. For how the connector itself works, see [PROJECT-GUIDE.md](PROJECT-GUIDE.md).
