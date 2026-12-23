import { createHash } from "node:crypto";
import { getRole, SENIORITY_YEARS, type Role, type Seniority } from "../data/catalogue.js";
import { PROCESS, type EngagementModelId } from "../data/process.js";
import { getPool } from "../db/talent.js";
import { titlesNamedIn } from "./find.js";
import { findSensitive, type SensitiveFinding } from "./guards.js";
import { inferEngagement, inferSeniority } from "./infer.js";
import { searchRoles } from "./search.js";
import { canonicalSkill, canonicalTimezone, detectIndustry, detectSkills, detectTimezone, sameSkill } from "./text.js";

export interface BriefInput {
  need: string;
  role_id?: string;
  job_title?: string;
  must_have_skills?: string[];
  nice_to_have_skills?: string[];
  responsibilities?: string[];
  seniority?: Seniority;
  engagement_model?: EngagementModelId;
  timezone?: string;
  start_date?: string;
  industry?: string;
  team_context?: string;
}

type Origin = "provided" | "inferred" | "suggested";

export interface RoleBrief {
  brief_id: string;
  role_id: string | null;
  role_title: string | null;
  job_title: string;
  need_summary: string;
  responsibilities: string[];
  must_have_skills: string[];
  nice_to_have_skills: string[];
  seniority: { level: Seniority; years: string } | null;
  engagement_model: { id: EngagementModelId; name: string } | null;
  timezone: string | null;
  start_date: string | null;
  industry: string | null;
  team_context: string | null;
  field_origin: Record<string, Origin>;
}

export interface BriefResult {
  brief: RoleBrief;
  brief_text: string;
  open_questions: string[];
  other_possible_roles: { role_id: string; title: string }[];
  warnings: string[];
  sensitive_data: SensitiveFinding[];
  next_steps: string[];
}

function titleFor(role: Role | undefined, seniority: Seniority | undefined): string {
  if (!role) return "Role to be confirmed";
  const prefix = seniority === "senior" ? "Senior" : seniority === "junior" ? "Junior" : "";
  if (!prefix) return role.title;
  // Lower-case the first letter of an ordinary word ("Senior accountant") but not of an acronym ("Senior UI/UX designer").
  const t = /^[A-Z][a-z]/.test(role.title) ? role.title[0].toLowerCase() + role.title.slice(1) : role.title;
  return `${prefix} ${t}`;
}

function dedupeSkills(list: string[]): string[] {
  const out: string[] = [];
  for (const s of list.map(canonicalSkill)) if (!out.some((o) => sameSkill(o, s))) out.push(s);
  return out;
}

function clip(s: string, max: number): string {
  const t = s.replace(/\s+/g, " ").trim();
  return t.length <= max ? t : t.slice(0, max - 1).trimEnd() + "…";
}

function renderText(b: RoleBrief): string {
  const lines = [
    `Role: ${b.job_title}${b.role_title && b.role_title !== b.job_title ? ` (${b.role_title})` : ""}`,
    `Need: ${b.need_summary}`,
  ];
  if (b.responsibilities.length) lines.push(`Responsibilities: ${b.responsibilities.join("; ")}`);
  if (b.must_have_skills.length) lines.push(`Must-have skills: ${b.must_have_skills.join(", ")}`);
  if (b.nice_to_have_skills.length) lines.push(`Nice to have: ${b.nice_to_have_skills.join(", ")}`);
  if (b.seniority) lines.push(`Experience: ${b.seniority.level} (${b.seniority.years})`);
  if (b.engagement_model) lines.push(`Engagement: ${b.engagement_model.name}`);
  if (b.timezone) lines.push(`Working hours overlap: ${b.timezone}`);
  if (b.industry) lines.push(`Industry: ${b.industry}`);
  if (b.start_date) lines.push(`Start: ${b.start_date}`);
  if (b.team_context) lines.push(`Team: ${b.team_context}`);
  return lines.join("\n");
}

/** Builds the brief text and trims the longest parts until it fits the enquiry limit. */
function fitText(b: RoleBrief, max = 2000): string {
  let text = renderText(b);
  const copy = { ...b, responsibilities: [...b.responsibilities] };
  while (text.length > max && copy.responsibilities.length > 2) {
    copy.responsibilities.pop();
    text = renderText(copy);
  }
  if (text.length > max) text = renderText({ ...copy, need_summary: clip(copy.need_summary, 400) });
  return text.length <= max ? text : text.slice(0, max - 1).trimEnd() + "…";
}

export function buildRoleBrief(input: BriefInput): BriefResult {
  const need = input.need.trim();
  const origin: Record<string, Origin> = {};
  const questions: string[] = [];
  const warnings: string[] = [];

  // Role
  let role: Role | undefined;
  const ranked = searchRoles([input.job_title, need].filter(Boolean).join(". "), 4);
  // A job title that is in the profile database but not in the catalogue, e.g. "Java developer".
  const { profiles } = getPool();
  const dbTitle = ranked[0]?.named ? undefined : titlesNamedIn(need, profiles).titles.find((t) => profiles.every((p) => p.role_title !== t || !p.role_id));
  if (input.role_id) {
    role = getRole(input.role_id);
    origin.role = "provided";
  } else if (dbTitle) {
    origin.role = "inferred";
  } else if (ranked[0]) {
    role = ranked[0].role;
    origin.role = "inferred";
    if (ranked[1] && ranked[1].score >= ranked[0].score * 0.8) {
      questions.push(`The need could fit "${ranked[0].role.title}" or "${ranked[1].role.title}". Which is closer?`);
    }
  } else {
    questions.push("Which kind of role is this? No role in the VE catalogue clearly matches the description yet.");
  }
  const others = ranked.filter((r) => r.role.id !== role?.id).slice(0, 3).map((r) => ({ role_id: r.role.id, title: r.role.title }));

  // Skills
  const detected = detectSkills([need, input.job_title ?? ""].join(" "));
  let must: string[];
  if (input.must_have_skills?.length) {
    must = dedupeSkills(input.must_have_skills);
    origin.must_have_skills = "provided";
  } else if (detected.length) {
    must = dedupeSkills(detected);
    origin.must_have_skills = "inferred";
  } else {
    must = role ? role.core_skills.slice(0, 4) : dbTitle ? profiles.find((p) => p.role_title === dbTitle)!.skills.slice(0, 4) : [];
    origin.must_have_skills = "suggested";
    if (role) questions.push(`Which of these does the person need from day one: ${role.core_skills.join(", ")}?`);
  }

  let nice: string[];
  if (input.nice_to_have_skills?.length) {
    nice = dedupeSkills(input.nice_to_have_skills);
    origin.nice_to_have_skills = "provided";
  } else {
    const pool = [...detected, ...(role?.core_skills ?? []), ...(role?.optional_skills ?? [])];
    nice = dedupeSkills(pool).filter((s) => !must.some((m) => sameSkill(m, s))).slice(0, 4);
    origin.nice_to_have_skills = "suggested";
  }

  // Responsibilities
  let responsibilities: string[];
  if (input.responsibilities?.length) {
    responsibilities = input.responsibilities.map((r) => clip(r, 200));
    origin.responsibilities = "provided";
  } else {
    responsibilities = role?.typical_tasks.slice(0, 4) ?? [];
    origin.responsibilities = "suggested";
    if (role) questions.push("Are the suggested responsibilities right? Add or remove any.");
  }

  // Seniority, engagement, time zone, industry
  const seniority = input.seniority ?? inferSeniority(need);
  origin.seniority = input.seniority ? "provided" : seniority ? "inferred" : "suggested";
  if (!seniority) questions.push("How much experience is needed: 1–3, 3–6 or 6+ years?");

  const engagement = input.engagement_model ?? inferEngagement(need);
  origin.engagement_model = input.engagement_model ? "provided" : engagement ? "inferred" : "suggested";
  if (!engagement) questions.push("Full-time, part-time or a defined project?");

  const timezone = input.timezone ? canonicalTimezone(input.timezone) : detectTimezone(need);
  origin.timezone = input.timezone ? "provided" : timezone ? "inferred" : "suggested";
  if (!timezone) questions.push("Which time zone should their working hours overlap with, and by how many hours?");

  const industry = input.industry?.trim() || detectIndustry(need);
  origin.industry = input.industry ? "provided" : industry ? "inferred" : "suggested";

  if (!input.start_date) questions.push("When should the person start?");
  if (role) questions.push(...role.scoping_questions);

  const job_title = input.job_title?.trim() || (!role && dbTitle) || titleFor(role, seniority);

  const brief: RoleBrief = {
    brief_id: "",
    role_id: role?.id ?? null,
    role_title: role?.title ?? null,
    job_title,
    need_summary: clip(need, 600),
    responsibilities,
    must_have_skills: must,
    nice_to_have_skills: nice,
    seniority: seniority ? { level: seniority, years: SENIORITY_YEARS[seniority].label } : null,
    engagement_model: engagement ? { id: engagement, name: PROCESS.engagement_models.find((m) => m.id === engagement)!.name } : null,
    timezone: timezone ?? null,
    start_date: input.start_date?.trim() || null,
    industry: industry ?? null,
    team_context: input.team_context ? clip(input.team_context, 300) : null,
    field_origin: origin,
  };
  const brief_text = fitText(brief);
  brief.brief_id = "brief_" + createHash("sha256").update(brief_text).digest("hex").slice(0, 10);

  const sensitive = findSensitive(need, input.team_context, ...(input.responsibilities ?? []));
  if (sensitive.length) warnings.push("Remove the sensitive details listed in sensitive_data before sharing this brief.");
  if (role?.data_note) warnings.push(role.data_note);

  return {
    brief,
    brief_text,
    open_questions: Array.from(new Set(questions)).slice(0, 8),
    other_possible_roles: others,
    warnings,
    sensitive_data: sensitive,
    next_steps: [
      "Show the brief to the user and fill the open questions they care about, then call build_role_brief again with their answers.",
      "Call find_experts with the brief's role_id and must_have_skills to see who fits.",
      "If the user wants VE to act on it, collect their details and call submit_hiring_enquiry with brief_text as role_brief, only after they approve.",
    ],
  };
}
