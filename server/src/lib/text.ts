import { ROLES } from "../data/catalogue.js";

/** Lower-case and collapse whitespace. */
export function norm(s: string): string {
  return s.toLowerCase().replace(/\s+/g, " ").trim();
}

function escapeRe(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** True when `phrase` appears in `text` as a whole word or phrase. */
export function containsPhrase(text: string, phrase: string): boolean {
  const re = new RegExp(`(?<![a-z0-9])${escapeRe(norm(phrase))}(?![a-z0-9])`, "i");
  return re.test(norm(text));
}

/** Other spellings buyers use, mapped to the catalogue's skill name. */
const SKILL_SYNONYMS: Record<string, string> = {
  "reactjs": "React", "react.js": "React",
  "node": "Node.js", "nodejs": "Node.js", "node js": "Node.js", "react js": "React", "next js": "Next.js", "vue js": "Vue.js",
  "nextjs": "Next.js", "vue": "Vue.js", "vuejs": "Vue.js",
  "js": "JavaScript", "postgres": "PostgreSQL", "mysql": "MySQL",
  "k8s": "Kubernetes", "github actions": "GitHub Actions",
  "photoshop": "Adobe Photoshop", "illustrator": "Adobe Illustrator", "indesign": "Adobe InDesign",
  "premiere": "Adobe Premiere Pro", "premiere pro": "Adobe Premiere Pro", "after effects": "Adobe After Effects",
  "facebook ads": "Meta Ads", "instagram ads": "Meta Ads", "adwords": "Google Ads", "ga4": "Google Analytics",
  "quickbooks online": "QuickBooks", "qbo": "QuickBooks", "vat": "VAT returns",
  "html": "HTML/CSS", "css": "HTML/CSS", "asp.net": "ASP.NET Core", "ef core": "Entity Framework",
  "icd10": "ICD-10", "icd-10-cm": "ICD-10", "ar follow up": "AR follow-up",
  "gsuite": "Google Workspace", "g suite": "Google Workspace", "office 365": "Microsoft 365",
  "llm": "LLM APIs", "openai api": "LLM APIs", "claude api": "LLM APIs", "scraping": "Web scraping",
};

const CATALOGUE_SKILLS = ROLES.flatMap((r) => [...r.core_skills, ...r.optional_skills]);
const byLength = (a: string, b: string) => b.length - a.length;

/** Every skill and industry name in use. The profile database adds its own through setPoolVocab(). */
let skillVocab: string[] = Array.from(new Set(CATALOGUE_SKILLS)).sort(byLength);
let industryVocab: string[] = [];

/** Industry names too easily confused with the job itself to be read out of free text. */
const INDUSTRY_WORDS_TO_SKIP = new Set(["marketing", "research", "media", "design"]);

export function setPoolVocab(skills: string[], industries: string[]): void {
  const seen = new Map<string, string>();
  for (const s of [...CATALOGUE_SKILLS, ...skills]) if (s.trim() && !seen.has(norm(s))) seen.set(norm(s), s.trim());
  skillVocab = Array.from(seen.values()).sort(byLength);
  industryVocab = Array.from(new Set(industries)).filter((i) => !INDUSTRY_WORDS_TO_SKIP.has(norm(i))).sort(byLength);
}

/** Map a skill the user typed to the catalogue's spelling, if known. */
export function canonicalSkill(raw: string): string {
  const n = norm(raw);
  if (SKILL_SYNONYMS[n]) return SKILL_SYNONYMS[n];
  const hit = skillVocab.find((s) => norm(s) === n);
  return hit ?? raw.trim();
}

/**
 * Skills named in free text, using catalogue spellings. Longer names are read
 * first and then removed, so "React Native" does not also count as "React".
 */
export function detectSkills(text: string): string[] {
  const phrases: [string, string][] = [
    ...skillVocab.map((s): [string, string] => [s, s]),
    ...Object.entries(SKILL_SYNONYMS),
  ].sort((a, b) => b[0].length - a[0].length);
  const found = new Set<string>();
  let rest = text.replace(/\s+/g, " ");
  for (const [phrase, skill] of phrases) {
    // One- and two-letter names ("C", "Go") must match the exact case, or they would hit ordinary words.
    const short = /^[A-Z][a-z]?$/.test(phrase);
    const re = short
      ? new RegExp(`(?<![A-Za-z0-9])${phrase}(?![A-Za-z0-9#+])`, "g")
      : new RegExp(`(?<![a-z0-9])${escapeRe(norm(phrase))}(?![a-z0-9])`, "gi");
    const next = rest.replace(re, " | ");
    if (next === rest) continue;
    found.add(skill);
    rest = next;
  }
  return Array.from(found);
}

export function sameSkill(a: string, b: string): boolean {
  return norm(canonicalSkill(a)) === norm(canonicalSkill(b));
}

const TIMEZONE_PATTERNS: [RegExp, string][] = [
  [/\b(uk|united kingdom|london|gmt|bst|britain|england)\b/i, "UK"],
  [/\b(est|edt|eastern|new york|east coast|boston|toronto)\b/i, "US Eastern"],
  [/\b(pst|pdt|pacific|california|west coast|seattle|san francisco|los angeles)\b/i, "US Pacific"],
  [/\b(australia|sydney|melbourne|aest|brisbane)\b/i, "Australia"],
  [/\b(US|USA|United States)\b/, "US"],
];

export const KNOWN_TIMEZONES = TIMEZONE_PATTERNS.map(([, tz]) => tz);

export function detectTimezone(text: string): string | undefined {
  for (const [re, tz] of TIMEZONE_PATTERNS) if (re.test(text)) return tz;
  return undefined;
}

export function canonicalTimezone(raw: string): string {
  if (/^(us|usa|america|united states)$/i.test(raw.trim())) return "US";
  return detectTimezone(raw) ?? raw.trim();
}

export function detectIndustry(text: string): string | undefined {
  return industryVocab.find((i) => containsPhrase(text, i));
}

const STOPWORDS = new Set(
  "a an and are as at be but by for from has have i in is it me my need of on or our someone that the this to us we who will with want looking help hire person".split(" "),
);

export function tokens(text: string): string[] {
  return norm(text)
    .split(/[^a-z0-9#+.]+/)
    .filter((t) => t.length > 2 && !STOPWORDS.has(t));
}

/** "python developers" becomes "python developers | python developer", so plurals match titles and aliases. */
export function withSingulars(text: string): string {
  return `${text} | ${text.replace(/([a-z]{3,})s\b/gi, (w, stem: string) => (/(ss|us|is)$/i.test(w) ? w : stem))}`;
}
