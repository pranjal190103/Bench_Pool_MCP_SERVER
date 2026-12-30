// Shapes of the server's tool results (see server/src/lib/*.ts).

export type Origin = "provided" | "inferred" | "suggested";

export interface RoleBrief {
  brief_id: string;
  role_id: string | null;
  role_title: string | null;
  job_title: string;
  need_summary: string;
  responsibilities: string[];
  must_have_skills: string[];
  nice_to_have_skills: string[];
  seniority: { level: "junior" | "mid" | "senior"; years: string } | null;
  engagement_model: { id: string; name: string } | null;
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
  sensitive_data: { category: string; message: string }[];
}

export interface ExpertMatch {
  profile_id: string;
  headline: string;
  role_title: string;
  years_experience: number | null;
  availability: string;
  timezones: string[];
  /** Bench shift in India time, e.g. "12:00–21:00 IST". Shown instead of the regions when present. */
  shift?: string | null;
  industries: string[];
  skills: string[];
  fit_score: number;
  fit: "strong" | "good" | "partial";
  reasons: string[];
  gaps: string[];
  skills_matched: string[];
  skills_missing: string[];
  highlights: string[];
  name: string | null;
  email: string | null;
  employee_id: string | null;
  photo_url: string | null;
}

export interface MatchResult {
  request: string | null;
  data_source: "sample" | "live";
  sample_data: boolean;
  notice: string;
  trial_url?: string;
  criteria: {
    role: string | null;
    role_id: string | null;
    skills: string[];
    seniority: "junior" | "mid" | "senior" | null;
    timezone: string | null;
    industry: string | null;
    available_now: boolean;
  };
  matches: ExpertMatch[];
  total_found: number;
}

export interface EnquiryResult {
  reference: string;
  duplicate: boolean;
  test_mode: boolean;
  warnings: string[];
  message: string;
}

export interface ToolError {
  error_code: string;
  message: string;
}

export function isBrief(d: unknown): d is BriefResult {
  return !!d && typeof d === "object" && "brief" in d && "brief_text" in d;
}
export function isMatches(d: unknown): d is MatchResult {
  return !!d && typeof d === "object" && "matches" in d && "sample_data" in d;
}
export function isEnquiry(d: unknown): d is EnquiryResult {
  return !!d && typeof d === "object" && "reference" in d;
}
