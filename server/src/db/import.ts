import { ROLES } from "../data/catalogue.js";
import type { Availability } from "../data/experts.js";
import { searchRoles } from "../lib/search.js";
import { canonicalTimezone, norm } from "../lib/text.js";
import type { ImportProfile } from "./talent.js";

/** Reads CSV text (comma, semicolon or tab separated, quoted fields allowed), as saved by Excel or a database export. */
export function parseCsv(text: string): Record<string, string>[] {
  const src = text.replace(/^\uFEFF/, "");
  const firstLine = src.slice(0, src.search(/\r?\n|$/));
  const sep = [",", ";", "\t"].sort((a, b) => firstLine.split(b).length - firstLine.split(a).length)[0];
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let quoted = false;
  for (let i = 0; i < src.length; i++) {
    const ch = src[i];
    if (quoted) {
      if (ch !== '"') cell += ch;
      else if (src[i + 1] === '"') { cell += '"'; i++; }
      else quoted = false;
    } else if (ch === '"') quoted = true;
    else if (ch === sep) { row.push(cell); cell = ""; }
    else if (ch === "\n") { row.push(cell.replace(/\r$/, "")); rows.push(row); row = []; cell = ""; }
    else cell += ch;
  }
  if (cell || row.length) { row.push(cell.replace(/\r$/, "")); rows.push(row); }
  if (quoted) throw new Error("The file has an unclosed quote mark.");
  const [head = [], ...body] = rows;
  return body.filter((r) => r.some((c) => c.trim())).map((r) => Object.fromEntries(head.map((h, i) => [h.trim(), (r[i] ?? "").trim()])));
}

/** Our column → names an existing export might use for it. */
const COLUMNS: Record<string, string[]> = {
  source_id: ["source id", "id", "employee id", "emp id", "candidate id", "profile id"],
  role_title: ["role title", "job title", "title", "designation", "role", "position"],
  headline: ["headline", "profile title"],
  years_experience: ["years experience", "experience", "total experience", "years of experience", "exp"],
  skills: ["skills", "skill set", "skillset", "key skills", "technologies"],
  industries: ["industries", "industry", "domains", "domain"],
  timezones: ["timezones", "time zones", "timezone", "shift", "client hours"],
  availability: ["availability", "available", "notice period"],
  highlights: ["highlights", "achievements", "key projects"],
  published: ["published", "publish", "consent", "consented"],
};

const PERSONAL = /\b(name|email|e-mail|phone|mobile|contact|address|dob|birth|salary|ctc|rate|cost|passport|aadhaar|pan|linkedin)\b/i;

export function availabilityOf(raw: string): Availability | null {
  const s = norm(raw);
  if (!s) return null;
  if (/^(yes|y|now|immediate|immediately|available|0)\b/.test(s)) return "immediate";
  const n = Number(s.match(/\d+/)?.[0] ?? NaN);
  if (Number.isNaN(n)) return null;
  const days = /month/.test(s) ? n * 30 : /week/.test(s) ? n * 7 : n;
  return days <= 3 ? "immediate" : days <= 15 ? "2_weeks" : days <= 31 ? "1_month" : null;
}

/** Anything that would let a buyer identify or contact the person directly. */
export function contactDetail(text: string): string | null {
  if (/[\w.+-]+@[\w-]+\.\w+/.test(text)) return "an email address";
  if (/https?:\/\/|www\.|linkedin\.com/i.test(text)) return "a link";
  if (/(?:\+?\d[\s().-]?){9,}/.test(text)) return "a phone number";
  return null;
}

/** The catalogue role a job title belongs to, or null. */
export function roleIdFor(title: string): string | null {
  const exact = ROLES.find((x) => norm(x.title) === norm(title));
  const top = searchRoles(title, 1)[0];
  return exact?.id ?? (top?.named ? top.role.id : null);
}

export interface ReadResult {
  profiles: ImportProfile[];
  rejected: { row: number; reason: string }[];
  /** Columns not used. Personal ones are called out so nobody worries they were stored. */
  ignored: { column: string; personal: boolean }[];
  missingPublished: boolean;
}

export function readProfiles(csv: string): ReadResult {
  const rows = parseCsv(csv);
  const heads = Object.keys(rows[0] ?? {});
  const key = (h: string) => norm(h.replace(/[_-]+/g, " "));
  const used: Record<string, string | undefined> = {};
  for (const [col, names] of Object.entries(COLUMNS)) {
    used[col] = names.map((n) => heads.find((h) => key(h) === n)).find(Boolean);
  }
  const missing = ["source_id", "role_title", "years_experience", "skills"].filter((c) => rows.length && !used[c]);
  if (missing.length) throw new Error(`Missing column${missing.length > 1 ? "s" : ""}: ${missing.join(", ")}. Columns found: ${heads.join(", ")}.`);

  const get = (r: Record<string, string>, c: string) => (used[c] ? r[used[c]!] ?? "" : "");
  const list = (s: string) => Array.from(new Set(s.split(/[;|\n]|,(?!\d)/).map((x) => x.trim()).filter(Boolean)));
  const out: ReadResult = {
    profiles: [],
    rejected: [],
    ignored: heads.filter((h) => h && !Object.values(used).includes(h)).map((column) => ({ column, personal: PERSONAL.test(key(column)) })),
    missingPublished: !used.published,
  };
  const seen = new Set<string>();

  rows.forEach((r, i) => {
    const reject = (reason: string) => out.rejected.push({ row: i + 2, reason });
    const source_id = get(r, "source_id");
    const role_title = get(r, "role_title").replace(/\s+/g, " ");
    const skills = list(get(r, "skills"));
    const years = Number(get(r, "years_experience").match(/\d+(\.\d+)?/)?.[0] ?? NaN);
    if (!source_id) return reject("no ID");
    if (seen.has(source_id)) return reject(`ID ${source_id} appears twice`);
    if (!role_title) return reject("no job title");
    if (!skills.length) return reject("no skills");
    if (Number.isNaN(years) || years > 60) return reject("years of experience is not a number");

    const headline = get(r, "headline") || `${role_title}: ${skills.slice(0, 3).join(", ")}`;
    const highlights = get(r, "highlights").split(/[;|\n]/).map((x) => x.trim()).filter(Boolean);
    const found = contactDetail([role_title, headline, ...skills, ...highlights].join(" \n "));
    if (found) return reject(`the text contains ${found}`);

    seen.add(source_id);
    out.profiles.push({
      source_id,
      role_title,
      role_id: roleIdFor(role_title),
      headline: headline.slice(0, 160),
      years_experience: years,
      skills,
      industries: list(get(r, "industries")),
      timezone_overlap: Array.from(new Set(list(get(r, "timezones")).map(canonicalTimezone))),
      availability: availabilityOf(get(r, "availability")),
      highlights: highlights.map((h) => h.slice(0, 200)),
      published: /^(yes|y|true|1|published)$/i.test(get(r, "published")),
    });
  });
  return out;
}
