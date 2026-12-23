import { randomBytes } from "node:crypto";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { config } from "../config.js";
import { SAMPLE_EXPERTS, type Availability, type ExpertProfile } from "../data/experts.js";
import { setPoolVocab } from "../lib/text.js";

/**
 * The profile database (SQLite, built into Node).
 *
 * There are deliberately no columns for names, emails, phone numbers or pay, so
 * the assistant cannot reveal them. Bench Pool profiles also carry the name,
 * work email, employee code and photo, shown on the card as VE asked. source_id links a profile to VE's own
 * records; it is saved with an enquiry for sales and never returned by a tool.
 * Only rows with published = 1 are ever read by the tools.
 */
const SCHEMA = `
CREATE TABLE IF NOT EXISTS experts (
  source_id        TEXT PRIMARY KEY,
  public_id        TEXT NOT NULL UNIQUE,
  role_title       TEXT NOT NULL,
  role_id          TEXT,
  headline         TEXT NOT NULL,
  years_experience REAL,
  skills           TEXT NOT NULL,
  industries       TEXT NOT NULL DEFAULT '[]',
  timezones        TEXT NOT NULL DEFAULT '[]',
  availability     TEXT,
  highlights       TEXT NOT NULL DEFAULT '[]',
  other_titles     TEXT NOT NULL DEFAULT '[]',
  employee_id      TEXT,
  name             TEXT,
  email            TEXT,
  photo_url        TEXT,
  published        INTEGER NOT NULL DEFAULT 0,
  is_sample        INTEGER NOT NULL DEFAULT 0,
  updated_at       TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS experts_served ON experts (published, is_sample);
`;

const UPSERT = `
INSERT INTO experts (source_id, public_id, role_title, role_id, headline, years_experience, skills, industries, timezones, availability, highlights, other_titles, employee_id, photo_url, name, email, published, is_sample, updated_at)
VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
ON CONFLICT (source_id) DO UPDATE SET
  role_title = excluded.role_title, role_id = excluded.role_id, headline = excluded.headline,
  years_experience = excluded.years_experience, skills = excluded.skills, industries = excluded.industries,
  timezones = excluded.timezones, availability = excluded.availability, highlights = excluded.highlights, other_titles = excluded.other_titles, employee_id = excluded.employee_id, photo_url = excluded.photo_url, name = excluded.name, email = excluded.email,
  published = excluded.published, is_sample = excluded.is_sample, updated_at = excluded.updated_at`;

export interface TalentPool {
  /** "sample" until at least one real profile is published. The two are never mixed. */
  source: "sample" | "live";
  profiles: ExpertProfile[];
}

/** `published` left out means: keep it as it is, or hidden for someone new. */
export type ImportProfile = Omit<ExpertProfile, "id"> & { source_id: string; published?: boolean };

/** IDs of profiles read from the VE Bench Pool start with this. */
export const BENCH_PREFIX = "bp:";

let db: DatabaseSync | null = null;
let cache: { version: number; pool: TalentPool } | null = null;

function transaction(d: DatabaseSync, fn: () => void): void {
  d.exec("BEGIN IMMEDIATE");
  try {
    fn();
    d.exec("COMMIT");
  } catch (err) {
    d.exec("ROLLBACK");
    throw err;
  }
}

function write(d: DatabaseSync, p: Omit<ExpertProfile, "id">, sourceId: string, publicId: string, published: boolean, sample: boolean): void {
  d.prepare(UPSERT).run(
    sourceId, publicId, p.role_title, p.role_id, p.headline, p.years_experience,
    JSON.stringify(p.skills), JSON.stringify(p.industries), JSON.stringify(p.timezone_overlap),
    p.availability, JSON.stringify(p.highlights), JSON.stringify(p.other_titles ?? []), p.employee_id ?? null, p.photo_url ?? null, p.name ?? null, p.email ?? null, published ? 1 : 0, sample ? 1 : 0, new Date().toISOString(),
  );
}

function open(): DatabaseSync {
  if (db) return db;
  mkdirSync(dirname(config.talentDb), { recursive: true });
  const d = new DatabaseSync(config.talentDb);
  d.exec("PRAGMA busy_timeout = 5000");
  // Files made before years of experience became optional: rebuild the table, keeping its rows.
  const cols = d.prepare("PRAGMA table_info(experts)").all() as { name: string; notnull: number }[];
  if (cols.some((c) => c.name === "years_experience" && c.notnull)) {
    transaction(d, () => {
      d.exec("DROP INDEX IF EXISTS experts_served; ALTER TABLE experts RENAME TO experts_old;");
      d.exec(SCHEMA);
      const names = cols.map((c) => c.name).join(", ");
      d.exec(`INSERT INTO experts (${names}) SELECT ${names} FROM experts_old; DROP TABLE experts_old;`);
    });
  }
  d.exec(SCHEMA);
  // Columns added after the first version.
  const have = new Set((d.prepare("PRAGMA table_info(experts)").all() as { name: string }[]).map((c) => c.name));
  for (const [name, type] of [["other_titles", "TEXT NOT NULL DEFAULT '[]'"], ["employee_id", "TEXT"], ["photo_url", "TEXT"], ["name", "TEXT"], ["email", "TEXT"]]) {
    if (!have.has(name)) d.exec(`ALTER TABLE experts ADD COLUMN ${name} ${type}`);
  }
  // Keep the sample rows in step with the code.
  transaction(d, () => {
    d.exec("DELETE FROM experts WHERE is_sample = 1");
    for (const p of SAMPLE_EXPERTS) write(d, p, `sample:${p.id}`, p.id, true, true);
  });
  db = d;
  return d;
}

/** Published profiles. Cached, and re-read as soon as another process (the importer) changes the file. */
export function getPool(): TalentPool {
  const d = open();
  const version = Number((d.prepare("PRAGMA data_version").get() as { data_version: number }).data_version);
  if (cache?.version === version) return cache.pool;

  const live = Number((d.prepare("SELECT count(*) AS n FROM experts WHERE published = 1 AND is_sample = 0").get() as { n: number }).n) > 0;
  const rows = d
    .prepare(
      `SELECT public_id, role_title, role_id, headline, years_experience, skills, industries, timezones, availability, highlights, other_titles, employee_id, photo_url, name, email
       FROM experts WHERE published = 1 AND is_sample = ? ORDER BY public_id`,
    )
    .all(live ? 0 : 1) as Record<string, string | number | null>[];
  const profiles = (live || config.serveSamples ? rows : []).map((r): ExpertProfile => ({
    id: String(r.public_id),
    role_title: String(r.role_title),
    role_id: r.role_id === null ? null : String(r.role_id),
    headline: String(r.headline),
    years_experience: r.years_experience === null ? null : Number(r.years_experience),
    skills: JSON.parse(String(r.skills)),
    industries: JSON.parse(String(r.industries)),
    timezone_overlap: JSON.parse(String(r.timezones)),
    availability: r.availability as Availability | null,
    highlights: JSON.parse(String(r.highlights)),
    other_titles: JSON.parse(String(r.other_titles)),
    employee_id: r.employee_id === null ? null : String(r.employee_id),
    photo_url: r.photo_url === null ? null : String(r.photo_url),
    name: r.name === null ? null : String(r.name),
    email: r.email === null ? null : String(r.email),
  }));
  setPoolVocab(profiles.flatMap((p) => p.skills), profiles.flatMap((p) => p.industries));
  cache = { version, pool: { source: live ? "live" : "sample", profiles } };
  return cache.pool;
}

/** Maps the codes a buyer picked to VE's own record IDs. Unknown or unpublished codes are left out. */
export function resolveProfiles(publicIds: string[]): { profile_id: string; source_id: string }[] {
  const served = new Set(getPool().profiles.map((p) => p.id));
  const q = open().prepare("SELECT source_id FROM experts WHERE public_id = ?");
  return Array.from(new Set(publicIds))
    .filter((id) => served.has(id))
    .map((id) => ({ profile_id: id, source_id: String((q.get(id) as { source_id: string }).source_id) }));
}

/**
 * Adds or updates real profiles in one transaction. With sync, real profiles
 * missing from the list are unpublished, so leavers disappear from search.
 * CSV and Bench Pool profiles are separate: syncing one leaves the other
 * alone. People gone from the Bench Pool are deleted here too.
 */
export function importProfiles(list: ImportProfile[], opts: { sync?: boolean; from?: "csv" | "bench" } = {}): { added: number; updated: number; unpublished: number } {
  const d = open();
  const out = { added: 0, updated: 0, unpublished: 0 };
  transaction(d, () => {
    const find = d.prepare("SELECT public_id, published FROM experts WHERE source_id = ?");
    for (const p of list) {
      const existing = find.get(p.source_id) as { public_id: string; published: number } | undefined;
      // A random code, kept across re-imports, so it cannot be traced back to an employee ID.
      write(d, p, p.source_id, existing?.public_id ?? "VE-" + randomBytes(4).toString("hex").toUpperCase(), p.published ?? existing?.published === 1, false);
      if (existing) out.updated++;
      else out.added++;
    }
    if (opts.sync) {
      const keep = new Set(list.map((p) => p.source_id));
      const bench = opts.from === "bench";
      const off = d.prepare(bench ? "DELETE FROM experts WHERE source_id = ?" : "UPDATE experts SET published = 0 WHERE source_id = ?");
      const rows = d.prepare(`SELECT source_id FROM experts WHERE is_sample = 0${bench ? "" : " AND published = 1"}`).all() as { source_id: string }[];
      for (const { source_id } of rows) {
        if (keep.has(source_id) || source_id.startsWith(BENCH_PREFIX) !== bench) continue;
        off.run(source_id);
        out.unpublished++;
      }
    }
  });
  cache = null;
  return out;
}

export function closeTalentDb(): void {
  db?.close();
  db = null;
  cache = null;
}
