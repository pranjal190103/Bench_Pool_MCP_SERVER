import { ROLES, type Role } from "../data/catalogue.js";
import { containsPhrase, detectSkills, tokens, withSingulars } from "./text.js";

export interface RoleMatch {
  role: Role;
  score: number;
  matched_on: string[];
  /** True when the title or an alias was named, not just a skill. */
  named: boolean;
}

/**
 * Rank catalogue roles against a free-text need.
 * Phrase hits on title, aliases and skills count most; loose word overlap
 * with the summary and tasks breaks ties.
 */
export function searchRoles(query: string, limit = 5): RoleMatch[] {
  const q = withSingulars(query);
  const qTokens = new Set(tokens(q));
  const qSkills = new Set(detectSkills(query));
  const results: RoleMatch[] = [];

  for (const role of ROLES) {
    let score = 0;
    const matched = new Set<string>();
    const hit = (phrase: string, weight: number) => {
      if (containsPhrase(q, phrase)) {
        score += weight;
        matched.add(phrase);
      }
    };
    hit(role.title, 6);
    role.aliases.forEach((a) => hit(a, 4));
    const hitSkill = (skill: string, weight: number) => {
      if (!qSkills.has(skill)) return;
      score += weight;
      matched.add(skill);
    };
    role.core_skills.forEach((s) => hitSkill(s, 3));
    role.optional_skills.forEach((s) => hitSkill(s, 2));
    hit(role.family, 1);

    const bodyTokens = new Set(tokens([role.summary, ...role.typical_tasks].join(" ")));
    for (const t of qTokens) if (bodyTokens.has(t)) score += 0.5;

    if (score >= 1) results.push({ role, score, matched_on: Array.from(matched), named: [role.title, ...role.aliases].some((a) => matched.has(a)) });
  }

  return results.sort((a, b) => b.score - a.score).slice(0, limit);
}
