import type { Availability } from "../data/experts.js";
import { config } from "../config.js";
import { contactDetail, roleIdFor } from "./import.js";
import { BENCH_PREFIX, getPool, importProfiles, type ImportProfile } from "./talent.js";

/**
 * Reads VE's Bench Pool API and keeps the profile database in step with it.
 *
 * Name, work email, employee code and photo are kept and shown on the card, as
 * VE asked. Managers, departments and hours data are never saved.
 */

export interface BenchRecord {
  profile_id: number;
  name?: string | null;
  email?: string | null;
  employee_id?: string | null;
  image?: string | null;
  images?: { url?: string; thumbnail?: string; primary?: boolean | number }[] | null;
  manager_name?: string | null;
  skill_category_name?: string | null;
  job_profile?: string | null;
  total_experience_years?: string | number | null;
  shift_from?: string | null;
  shift_to?: string | null;
  availability_status?: string | null;
  bench_hours?: number | null;
  skills_json?: Record<string, Record<string, Record<string, string[]> | null> | null> | null;
}

const PAGE = 500;
const MAX_PAGES = 40;

/** Every record, page by page. Throws if the API refuses or answers in a shape it does not know. */
export async function fetchBench(url = config.bench.url, key = config.bench.key): Promise<BenchRecord[]> {
  if (!key) throw new Error("BP_API_KEY is not set.");
  const out: BenchRecord[] = [];
  for (let page = 0; page < MAX_PAGES; page++) {
    const address = new URL(url);
    address.searchParams.set("limit", String(PAGE));
    address.searchParams.set("offset", String(page * PAGE));
    let res: Response;
    try {
      res = await fetch(address, { headers: { "x-api-key": key, accept: "application/json" }, redirect: "error", signal: AbortSignal.timeout(60_000) });
    } catch {
      throw new Error(`Can't reach the Bench Pool API at ${address.host}.`);
    }
    const body = (await res.json().catch(() => null)) as { data?: unknown; error?: string } | null;
    if (!res.ok) throw new Error(`Bench Pool API answered ${res.status}${body?.error ? `: ${body.error}` : ""}.`);
    if (!Array.isArray(body?.data)) throw new Error("The Bench Pool API did not return a data list. Its format may have changed.");
    out.push(...(body.data as BenchRecord[]));
    if (body.data.length < PAGE) return out;
  }
  throw new Error(`The Bench Pool API returned more than ${PAGE * MAX_PAGES} records.`);
}

const words = (s: string | null | undefined) => (s ?? "").toLowerCase().match(/\p{L}{3,}/gu) ?? [];
const GENERIC = /\b(tools?|platforms?|proficiency|software)\b/i;

/**
 * Overlap of a shift in India time with 9:00 to 17:00 in each client region, in winter time.
 * Four hours in common counts as working that region's hours.
 */
const REGIONS: [string, number][] = [["UK", 14.5], ["US Eastern", 19.5], ["US Pacific", 22.5], ["Australia", 3.5]];
export function shiftRegions(from?: string | null, to?: string | null): string[] {
  const hours = (t?: string | null) => {
    const m = t?.match(/^(\d{1,2}):(\d{2})/);
    return m ? Number(m[1]) + Number(m[2]) / 60 : NaN;
  };
  const start = hours(from);
  let end = hours(to);
  if (Number.isNaN(start) || Number.isNaN(end)) return [];
  if (end <= start) end += 24;
  return REGIONS.filter(([, s]) =>
    [-24, 0, 24].some((shift) => Math.min(end, s + shift + 8) - Math.max(start, s + shift) >= 4),
  ).map(([name]) => name);
}

/** The start of the written profile, as long as it does not name the person or hold contact details. */
function highlightOf(r: BenchRecord, person: Set<string>): string[] {
  const text = (r.job_profile ?? "").replace(/\s+/g, " ").trim();
  if (!text || contactDetail(text) || words(text).some((w) => person.has(w))) return [];
  let out = "";
  for (const sentence of text.split(/(?<=[.!?])\s+/)) {
    if ((out + " " + sentence).trim().length > 220) break;
    out = (out + " " + sentence).trim();
  }
  return [out || text.slice(0, 217).replace(/\s+\S*$/, "") + "…"];
}

/** A photo from VE's photo store, preferring the small version. Anything else is dropped. */
export function photoOf(r: BenchRecord, origin = config.bench.photoOrigin): string | null {
  const primary = r.images?.find((i) => i?.primary) ?? r.images?.[0];
  for (const candidate of [r.image, primary?.thumbnail, primary?.url]) {
    try {
      const u = new URL(String(candidate ?? ""));
      if (u.origin === origin && /\.(jpe?g|png|webp)$/i.test(u.pathname)) return u.href;
    } catch {
      // not a URL
    }
  }
  return null;
}

export interface BenchMapped {
  profiles: ImportProfile[];
  skipped: Map<string, number>;
  counts: { bench: number; assigned: number; other: number };
}

export function mapBench(records: BenchRecord[], opts: { includeAssigned?: boolean } = {}): BenchMapped {
  const out: BenchMapped = { profiles: [], skipped: new Map(), counts: { bench: 0, assigned: 0, other: 0 } };
  const skip = (reason: string) => void out.skipped.set(reason, (out.skipped.get(reason) ?? 0) + 1);
  const seen = new Set<number>();
  for (const r of records) {
    const status = (r.availability_status ?? "").trim().toLowerCase();
    const onBench = status === "bench";
    out.counts[onBench ? "bench" : status === "assigned" ? "assigned" : "other"]++;
    if (typeof r.profile_id !== "number" || seen.has(r.profile_id)) { skip("missing or repeated profile ID"); continue; }
    seen.add(r.profile_id);

    const person = new Set([...words(r.name), ...words(r.manager_name)]);
    const clean = (s: string) => s.trim() && s.length <= 80 && !contactDetail(s) && !words(s).some((w) => person.has(w));
    // skills_json: { category: { specialism: { group: [skills] } } }
    const roles = Object.values(r.skills_json ?? {}).flatMap((byRole) =>
      Object.entries(byRole ?? {}).map(([title, groups]) => ({ title: title.trim(), skills: Object.values(groups ?? {}).flat().filter((s): s is string => typeof s === "string") })),
    ).filter((x) => clean(x.title));
    // The API cuts skills at 50 characters, often mid-word: end them at the last whole word.
    const tidy = (s: string) => (s.trim().length >= 50 ? s.trim().replace(/\s+\S*$/, "").replace(/[\s(,–-]+$/, "") : s.trim());
    const skills = Array.from(new Set(roles.flatMap((x) => x.skills).map(tidy).filter(clean))).slice(0, 40);
    const jobs = roles.filter((x) => !GENERIC.test(x.title));
    const ranked = (jobs.length ? jobs : roles).slice().sort((a, b) => b.skills.length - a.skills.length);
    const role_title = ranked[0]?.title || (r.skill_category_name ?? "").trim();
    if (!role_title) { skip("no specialism or category"); continue; }
    if (!skills.length) { skip("no skills"); continue; }

    const years = Number(r.total_experience_years);
    const hours = Number(r.bench_hours ?? 0);
    const availability: Availability | null = onBench ? (hours > 0 && hours < 160 ? "part_time" : "immediate") : null;
    out.profiles.push({
      source_id: BENCH_PREFIX + r.profile_id,
      role_title,
      role_id: roleIdFor(role_title) ?? (r.skill_category_name ? roleIdFor(r.skill_category_name) : null),
      other_titles: ranked.slice(1).map((x) => x.title),
      headline: `${role_title}: ${skills.slice(0, 3).join(", ")}`.slice(0, 160),
      years_experience: years > 0 && years <= 60 ? years : null,
      skills,
      industries: [],
      timezone_overlap: shiftRegions(r.shift_from, r.shift_to),
      availability,
      highlights: highlightOf(r, person),
      name: r.name?.replace(/\s+/g, " ").trim().slice(0, 80) || null,
      email: /^[\w.+-]+@[\w-]+(?:\.[\w-]+)+$/.test(r.email?.trim() ?? "") ? r.email!.trim().toLowerCase() : null,
      employee_id: /^[A-Z]{1,5}-?\d{2,8}$/i.test(r.employee_id?.trim() ?? "") ? r.employee_id!.trim().toUpperCase() : null,
      photo_url: photoOf(r),
      published: onBench || (opts.includeAssigned === true && status === "assigned"),
    });
  }
  return out;
}

/** Loads the Bench Pool into the profile database. Keeps the last good copy if the API returns nobody to show. */
export async function refreshBench(opts: { save?: boolean } = {}) {
  const records = await fetchBench();
  getPool(); // Loads skill names used to link job titles to catalogue roles.
  const mapped = mapBench(records, { includeAssigned: config.bench.includeAssigned });
  const shown = mapped.profiles.filter((p) => p.published).length;
  if (opts.save !== false && !shown) throw new Error(`the API returned ${records.length} records but nobody to show, so the last copy was kept`);
  const saved = opts.save === false ? null : importProfiles(mapped.profiles, { sync: true, from: "bench" });
  return { records: records.length, shown, mapped, saved };
}

let running = false;

/** Loads now, then on the configured interval. Failures are logged and the previous copy stays in use. */
export function startBenchRefresh(): void {
  const once = async () => {
    if (running) return;
    running = true;
    try {
      const r = await refreshBench();
      console.log(`Bench Pool: ${r.records} records, ${r.shown} shown (${r.saved!.added} added, ${r.saved!.updated} updated, ${r.saved!.unpublished} removed).`);
    } catch (err) {
      console.error(`Bench Pool refresh failed, keeping the last copy: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      running = false;
    }
  };
  void once();
  if (config.bench.refreshMinutes > 0) setInterval(once, config.bench.refreshMinutes * 60_000).unref();
}
