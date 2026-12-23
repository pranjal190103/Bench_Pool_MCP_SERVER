import { getRole, SENIORITY_YEARS, type Seniority } from "../data/catalogue.js";
import type { ExpertProfile } from "../data/experts.js";
import { config } from "../config.js";
import { getPool } from "../db/talent.js";
import { inferSeniority } from "./infer.js";
import { searchRoles } from "./search.js";
import { canonicalSkill, canonicalTimezone, containsPhrase, detectIndustry, detectSkills, detectTimezone, norm, sameSkill } from "./text.js";

export interface FindInput {
  /** What the user typed, e.g. "I want a Python developer". */
  request?: string;
  role_id?: string;
  skills?: string[];
  /** "any" ignores a level or time zone mentioned in the request. */
  seniority?: Seniority | "any";
  timezone?: string;
  industry?: string;
  available_now?: boolean;
  limit?: number;
}

export interface ExpertMatch {
  profile_id: string;
  headline: string;
  role_title: string;
  /** null: not listed. */
  years_experience: number | null;
  availability: string;
  timezones: string[];
  industries: string[];
  skills: string[];
  fit_score: number;
  fit: "strong" | "good" | "partial";
  reasons: string[];
  gaps: string[];
  skills_matched: string[];
  skills_missing: string[];
  highlights: string[];
  /** Bench Pool only; null for samples. */
  name: string | null;
  email: string | null;
  employee_id: string | null;
  photo_url: string | null;
}

export interface FindCriteria {
  role: string | null;
  role_id: string | null;
  skills: string[];
  seniority: Seniority | null;
  timezone: string | null;
  industry: string | null;
  available_now: boolean;
}

export interface FindResult {
  request: string | null;
  data_source: "sample" | "live";
  sample_data: boolean;
  notice: string;
  /** Where a buyer can start a free trial. */
  trial_url: string;
  criteria: FindCriteria;
  matches: ExpertMatch[];
  total_found: number;
  message?: string;
  next_steps: string[];
}

const NOTICE = {
  sample:
    "These are invented sample profiles for a demonstration, not real VE professionals. Say so when you show them. " +
    "Real résumés are shared by a VE account manager after an enquiry.",
  live: "These are real profiles from Virtual Employee's bench, with name, work email and employee ID. Full résumés are shared by a VE account manager after an enquiry. The buyer can start a trial from the card.",
};

const AVAILABILITY_LABEL = { immediate: "Available now", part_time: "Available now, part-time", "2_weeks": "Available in about 2 weeks", "1_month": "Available in about a month" } as const;
const AVAILABILITY_ORDER = { immediate: 0, part_time: 1, "2_weeks": 2, "1_month": 3 } as const;

const WEIGHTS = { role: 35, skills: 35, seniority: 15, timezone: 10, industry: 5 };

/* Which job did they ask for? */

/** Words that say nothing about which job is wanted. */
const FLUFF = new Set(
  ("an and or of the for in with to on at my our your we us me it is are be as am from by this that " +
    "want need looking look hire hiring find get help someone somebody person people candidate one some any can who will work job role " +
    "senior junior lead mid level operator specialist executive expert professional remote virtual experienced full part time").split(" "),
);
const SAME_WORD: Record<string, string> = {
  engineer: "developer", programmer: "developer", coder: "developer", dev: "developer",
  drafter: "technician", draftsman: "technician", draughtsman: "technician",
  accounting: "accountant", ml: "ai", ecommerce: "commerce",
};

/** Reduces a title or request to comparable words: "Medical billing specialist" and "medical biller" both give {medical, bill}. */
function jobWords(text: string): Set<string> {
  return new Set(
    norm(text)
      .replace(/machine learning|artificial intelligence/g, "ai")
      .replace(/virtual assistant/g, "va")
      .split(/[^a-z0-9+#]+/)
      .filter((w) => w.length > 1)
      .map((w) => (w.length > 3 && /[^su]s$/.test(w) ? w.slice(0, -1) : w))
      .filter((w) => !FLUFF.has(w))
      .map((w) => SAME_WORD[w] ?? w)
      .map((w) => w.replace(/^(.{3,}?)(?:ing|er|or|ement|ment)$/, "$1")),
  );
}

/** "Accountant and bookkeeper" can be asked for by either name. Text in brackets is ignored. */
function titleOptions(title: string): Set<string>[] {
  const parts = title.replace(/\(.*?\)/g, " ").split(/\s+(?:and|or)\s+|[/,&|]/i);
  return [title.replace(/\(.*?\)/g, " "), ...parts].map(jobWords).filter((w) => w.size > 0);
}

/** Every job title a profile can be found by. */
const titlesOf = (p: ExpertProfile) => [p.role_title, ...(p.other_titles ?? [])];

/** Whether the person has a skill: listed under that name, inside a longer skill ("Xero – cloud bookkeeping"), or in a job title ("SEO"). */
function hasSkill(p: ExpertProfile, wanted: string): boolean {
  return p.skills.some((s) => sameSkill(s, wanted) || containsPhrase(s, wanted)) || titlesOf(p).some((t) => containsPhrase(t, wanted));
}

/** Job titles in the database that the text names, and how many words they matched on. The most specific titles win. */
export function titlesNamedIn(text: string, profiles: ExpertProfile[]): { titles: string[]; words: number } {
  const asked = jobWords(text);
  let words = 0;
  let titles: string[] = [];
  for (const title of new Set(profiles.flatMap(titlesOf))) {
    const n = Math.max(0, ...titleOptions(title).filter((o) => [...o].every((w) => asked.has(w))).map((o) => o.size));
    if (!n) continue;
    if (n > words) [words, titles] = [n, [title]];
    else if (n === words) titles.push(title);
  }
  return { titles, words };
}

/**
 * For when no title is named in full: titles that contain every job word asked for, so "mechanical engineer" finds a
 * "Mechanical design engineer". Skills in the request are not job words. One shared word such as "developer" is not enough.
 */
function titlesContaining(text: string, profiles: ExpertProfile[]): string[] {
  const all = [...new Set(profiles.flatMap(titlesOf))].map((title) => ({ title, words: jobWords(title) }));
  const known = new Set(all.flatMap((t) => [...t.words]));
  const asked = [...jobWords(text)].filter((w) => known.has(w));
  return asked.length < 2 ? [] : all.filter((t) => asked.every((w) => t.words.has(w))).map((t) => t.title);
}

interface RoleTarget {
  label: string;
  role_id: string | null;
  titles: Set<string>;
  roleIds: Set<string>;
}

function resolveRole(role_id: string | undefined, request: string | undefined, profiles: ExpertProfile[]): RoleTarget | null {
  const given = role_id ? getRole(role_id) : undefined;
  if (given) return { label: given.title, role_id: given.id, titles: new Set(), roleIds: new Set([given.id]) };
  if (!request) return null;

  const { titles, words } = titlesNamedIn(request, profiles);
  // Catalogue roles add other names for the same job ("SEO expert", "iPhone app"), if at least as specific.
  const named = searchRoles(request, 3)
    .map((m) => ({ role: m.role, words: Math.max(0, ...[m.role.title, ...m.role.aliases].filter((a) => m.matched_on.includes(a)).map((a) => jobWords(a).size)) }))
    .filter((r) => r.words > 0 && r.words >= words)
    .sort((a, b) => b.words - a.words);
  const roles = named.filter((r) => r.words === named[0].words).map((r) => r.role);
  if (!titles.length && !roles.length) titles.push(...titlesContaining(request, profiles));
  if (!titles.length && !roles.length) return null;

  const roleIds = new Set(profiles.filter((p) => titles.includes(p.role_title) && p.role_id).map((p) => p.role_id!));
  for (const r of roles) roleIds.add(r.id);
  return {
    label: titles[0] ?? roles[0].title,
    role_id: roles[0]?.id ?? (roleIds.size === 1 ? [...roleIds][0] : null),
    titles: new Set(titles),
    roleIds,
  };
}

/* Scoring */

/**
 * `role` is how well the job fits: 1 the job title asked for, 0.75 the same family of job, 0.7 the skills for a job
 * nobody holds by that title, 0.5 plausible, 0 a different job.
 */
function score(p: ExpertProfile, c: FindCriteria, target: RoleTarget | null, role: number): ExpertMatch {
  const reasons: string[] = [];
  const gaps: string[] = [];
  let points = 0;

  // Someone with several specialisms is shown as the one asked for.
  const title = (target && titlesOf(p).find((t) => target.titles.has(t))) || p.role_title;
  points += WEIGHTS.role * role;
  if (role >= 0.7) reasons.push(`Works as: ${title}`);
  else if (target) gaps.push(`Different role (${title}); listed because the skills overlap`);

  const matched = c.skills.filter((w) => hasSkill(p, w));
  const missing = c.skills.filter((w) => !matched.includes(w));
  if (c.skills.length) {
    points += WEIGHTS.skills * (matched.length / c.skills.length);
    if (matched.length) reasons.push(`Has ${matched.length} of ${c.skills.length} requested skills: ${matched.join(", ")}`);
    if (missing.length) gaps.push(`No listed experience with ${missing.join(", ")}`);
  } else points += WEIGHTS.skills / 2;

  if (c.seniority) {
    const band = SENIORITY_YEARS[c.seniority];
    const y = p.years_experience;
    if (y === null) {
      points += WEIGHTS.seniority / 2;
      gaps.push("Years of experience not listed; confirm with VE");
    } else if (y >= band.min && (band.max === null || y <= band.max)) {
      points += WEIGHTS.seniority;
      reasons.push(`${y} years' experience fits the ${c.seniority} band (${band.label})`);
    } else if (y > (band.max ?? Infinity)) {
      points += WEIGHTS.seniority * 0.6;
      gaps.push(`${y} years' experience, more senior than the ${band.label} asked for`);
    } else gaps.push(`${y} years' experience, below the ${band.label} asked for`);
  } else points += WEIGHTS.seniority / 2;

  if (c.timezone) {
    // "US" on its own accepts any US zone.
    if (p.timezone_overlap.some((t) => t === c.timezone || t.startsWith(c.timezone + " "))) {
      points += WEIGHTS.timezone;
      reasons.push(`Already works hours that overlap with ${c.timezone}`);
    } else if (p.timezone_overlap.length) gaps.push(`Has not yet worked ${c.timezone} hours (currently ${p.timezone_overlap.join(", ")})`);
    else gaps.push(`Working hours not listed; check the ${c.timezone} overlap`);
  } else points += WEIGHTS.timezone / 2;

  if (c.industry) {
    if (p.industries.some((i) => containsPhrase(i, c.industry!) || containsPhrase(c.industry!, i))) {
      points += WEIGHTS.industry;
      reasons.push(`Has worked in ${c.industry}`);
    }
  } else points += WEIGHTS.industry / 2;

  const fit_score = Math.round(points);
  return {
    profile_id: p.id,
    headline: p.headline,
    role_title: title,
    years_experience: p.years_experience,
    availability: p.availability ? AVAILABILITY_LABEL[p.availability] : "Availability on request",
    timezones: p.timezone_overlap,
    industries: p.industries,
    skills: p.skills.slice(0, 12),
    fit_score,
    fit: fit_score >= 80 ? "strong" : fit_score >= 60 ? "good" : "partial",
    reasons,
    gaps,
    skills_matched: matched,
    skills_missing: missing,
    highlights: p.highlights.slice(0, 2),
    name: p.name ?? null,
    email: p.email ?? null,
    employee_id: p.employee_id ?? null,
    photo_url: p.photo_url ?? null,
  };
}

/** Finds profiles for a plain-English request, with optional structured filters. */
export function findExperts(input: FindInput): FindResult {
  const { source, profiles } = getPool();
  const request = input.request?.trim() || undefined;
  const target = resolveRole(input.role_id, request, profiles);
  const wanted = input.skills?.length ? input.skills : request ? detectSkills(request) : [];
  const skills: string[] = [];
  for (const s of wanted.map(canonicalSkill)) if (s && !skills.some((o) => sameSkill(o, s))) skills.push(s);

  const criteria: FindCriteria = {
    role: target?.label ?? null,
    role_id: target?.role_id ?? null,
    skills,
    seniority: input.seniority === "any" ? null : input.seniority ?? (request ? inferSeniority(request) : undefined) ?? null,
    timezone: input.timezone?.toLowerCase() === "any" ? null : (input.timezone ? canonicalTimezone(input.timezone) : request && detectTimezone(request)) || null,
    industry: input.industry?.trim() || (request && detectIndustry(request)) || null,
    available_now: input.available_now ?? false,
  };

  // With no job named, words shared with the title ("developer" in "WordPress developer") still put the right job first.
  const asked = request ? jobWords(request) : new Set<string>();
  const shares = (p: ExpertProfile) => [...jobWords(titlesOf(p).join(" "))].some((w) => asked.has(w));
  const anyShares = !target && profiles.some(shares);
  // Last resort for wording that is in nobody's title or skill list: at least two words in common with the profile.
  const loose = !target && !skills.length;
  const overlap = (p: ExpertProfile) => [...jobWords([...titlesOf(p), p.headline, ...p.skills].join(" "))].filter((w) => asked.has(w)).length;

  // The job title asked for ranks above other jobs of the same kind: "customer support" before every assistant.
  const familyFit = target?.titles.size ? 0.75 : 1;
  const scored = profiles.map((p) => ({
    p,
    role: target
      ? titlesOf(p).some((t) => target.titles.has(t)) ? 1 : p.role_id !== null && target.roleIds.has(p.role_id) ? familyFit : 0
      : loose ? 0.5 : anyShares && !shares(p) ? 0.5 : 1,
    hits: skills.filter((w) => hasSkill(p, w)).length,
  }));
  // Nobody works under the job asked for ("Python developer" when people are listed as backend developers):
  // people with the skills for it are the right people, not second best.
  if (target && skills.length && !scored.some((x) => x.role >= 0.75)) {
    for (const x of scored) if (x.hits / skills.length >= 0.6) x.role = 0.7;
  }
  let pool = scored
    // The right job qualifies. Others qualify only on strong skill overlap. A vague request matches nobody.
    .filter(({ p, role, hits }) =>
      target ? role >= 0.7 || (skills.length > 0 && hits / skills.length >= 0.6)
      : loose ? overlap(p) >= 2
      : hits / skills.length >= 0.34)
    .filter(({ p }) => !criteria.available_now || p.availability === "immediate" || p.availability === "part_time");
  // If anyone has the skills asked for, leave out people who have none of them.
  if (pool.some((x) => x.hits > 0)) pool = pool.filter((x) => x.hits > 0 || x.role >= 0.75);

  const matches = pool
    .map(({ p, role }) => ({ m: score(p, criteria, target, role), order: p.availability ? AVAILABILITY_ORDER[p.availability] : 3 }))
    .sort((a, b) => b.m.fit_score - a.m.fit_score || a.order - b.order || (b.m.years_experience ?? 0) - (a.m.years_experience ?? 0))
    .slice(0, Math.min(Math.max(input.limit ?? 5, 1), 10))
    .map((x) => x.m);

  const base = { request: request ?? null, data_source: source, sample_data: source === "sample", notice: NOTICE[source], trial_url: config.trialUrl, criteria };
  if (matches.length) {
    return {
      ...base,
      matches,
      total_found: pool.length,
      next_steps: [
        "Present these profiles with their main reasons and gaps. Do not add details that are not in this result.",
        "Offer to narrow by experience, working hours or skills, then call find_experts again.",
        "If the user wants résumés or an interview, collect their details and consent, then call submit_hiring_enquiry with the chosen profile_ids.",
      ],
    };
  }
  return {
    ...base,
    matches: [],
    total_found: 0,
    message: target
      ? `No published ${target.label} profile meets these filters right now. VE may still be able to help: loosen the filters, or offer to send VE an enquiry.`
      : "No profile matches this request. If it was vague, ask what kind of work the person will do and search again. Otherwise say VE has no matching profile. Never invent one.",
    next_steps: [`Job titles with profiles: ${Array.from(new Set(profiles.map((p) => p.role_title))).slice(0, 40).join(", ")}.`],
  };
}
