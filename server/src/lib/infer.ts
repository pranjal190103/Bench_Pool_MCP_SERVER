import type { Seniority } from "../data/catalogue.js";
import type { EngagementModelId } from "../data/process.js";

export function inferSeniority(text: string): Seniority | undefined {
  const years = text.match(/(\d{1,2})\s*\+?\s*(?:years?|yrs?)/i);
  if (years) {
    const n = Number(years[1]);
    return n >= 6 ? "senior" : n >= 3 ? "mid" : "junior";
  }
  if (/\b(senior|lead(?!s?[- ]gen)|principal)\b/i.test(text)) return "senior";
  if (/\b(junior|entry[- ]level|graduate|trainee)\b/i.test(text)) return "junior";
  if (/\b(mid[- ]level|intermediate)\b/i.test(text)) return "mid";
  return undefined;
}

export function inferEngagement(text: string): EngagementModelId | undefined {
  if (/\b(part[- ]time|half[- ]day|20 ?(?:hours|hrs))\b/i.test(text)) return "part_time";
  if (/\b(full[- ]time|dedicated|40 ?(?:hours|hrs)|9 ?to ?5)\b/i.test(text)) return "full_time";
  if (/\b(one[- ]off|project basis|fixed scope|short project)\b/i.test(text)) return "project";
  return undefined;
}
