import { createHash, randomBytes } from "node:crypto";
import { appendFile, mkdir } from "node:fs/promises";
import { join } from "node:path";
import { config } from "../config.js";
import { getPool, resolveProfiles } from "../db/talent.js";
import { findSensitive } from "./guards.js";
import { emailEnabled, sendEnquiryMail } from "./mailer.js";
import { RateLimiter } from "./ratelimit.js";

export interface EnquiryInput {
  name: string;
  work_email: string;
  company?: string;
  country?: string;
  role_brief: string;
  /** Codes of the profiles the user is interested in, from find_experts. */
  profile_ids?: string[];
  consent_to_contact: boolean;
}

export interface RequestContext {
  ip: string;
  /** Which platform the call came through: claude, chatgpt or other. */
  source: string;
}

export type EnquiryOutcome =
  | { ok: true; reference: string; duplicate: boolean; test_mode: boolean; warnings: string[]; message: string; next_steps: string[] }
  | { ok: false; error_code: string; message: string };

const DISPOSABLE = new Set(["mailinator.com", "guerrillamail.com", "10minutemail.com", "tempmail.com", "temp-mail.org", "yopmail.com", "trashmail.com", "sharklasers.com", "getnada.com", "dispostable.com"]);
const PERSONAL = new Set(["gmail.com", "googlemail.com", "yahoo.com", "hotmail.com", "outlook.com", "live.com", "icloud.com", "aol.com", "proton.me", "protonmail.com", "gmx.com", "rediffmail.com"]);

const ipLimiter = new RateLimiter(config.limits.enquiriesPerHourPerIp, 60 * 60 * 1000);
const emailLimiter = new RateLimiter(config.limits.enquiriesPerDayPerEmail, 24 * 60 * 60 * 1000);
/** Fingerprint of (email, brief) → reference, for 24 hours. */
const recent = new Map<string, { reference: string; at: number }>();
const DUPLICATE_WINDOW_MS = 24 * 60 * 60 * 1000;

function fingerprint(email: string, brief: string): string {
  const normBrief = brief.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
  return createHash("sha256").update(email.trim().toLowerCase() + "\n" + normBrief).digest("hex");
}

/** Where accepted enquiries go. Only the test sink exists in the PoC. */
async function deliver(record: Record<string, unknown>): Promise<void> {
  if (config.enquirySink !== "test") {
    throw new Error("CRM sink is not configured. Set ENQUIRY_SINK=test or implement the CRM adapter.");
  }
  await mkdir(config.dataDir, { recursive: true });
  await appendFile(join(config.dataDir, "enquiries.jsonl"), JSON.stringify(record) + "\n");
}

export async function submitEnquiry(input: EnquiryInput, ctx: RequestContext): Promise<EnquiryOutcome> {
  if (input.consent_to_contact !== true) {
    return { ok: false, error_code: "consent_required", message: "Not sent. The user must agree to be contacted by Virtual Employee before the enquiry can be sent." };
  }

  const email = input.work_email.trim().toLowerCase();
  const domain = email.split("@")[1] ?? "";
  if (DISPOSABLE.has(domain)) {
    return { ok: false, error_code: "email_rejected", message: "Not sent. Disposable email addresses are not accepted. Ask the user for their work email." };
  }

  const brief = input.role_brief.trim();
  if (brief.length < 30) {
    return { ok: false, error_code: "brief_too_short", message: "Not sent. The role brief is too short for VE to act on. Include the role, the skills and what the person will do." };
  }
  if ((brief.match(/https?:\/\//gi) ?? []).length > 3) {
    return { ok: false, error_code: "looks_like_spam", message: "Not sent. The brief contains too many links. Keep it to a description of the role." };
  }

  const sensitive = findSensitive(input.name, input.company, brief);
  if (sensitive.length) {
    return {
      ok: false,
      error_code: "sensitive_data",
      message: `Not sent. Remove this from the enquiry and try again: ${sensitive.map((s) => s.message).join(" ")}`,
    };
  }

  const asked = Array.from(new Set(input.profile_ids ?? [])).sort();
  const profiles = asked.length ? resolveProfiles(asked) : [];
  if (profiles.length !== asked.length) {
    const unknown = asked.filter((id) => !profiles.some((p) => p.profile_id === id));
    return { ok: false, error_code: "unknown_profile", message: `Not sent. These profile codes are not available: ${unknown.join(", ")}. Use profile_id values from find_experts.` };
  }

  // A repeat send of the same brief returns the first reference instead of creating a second lead.
  const fp = fingerprint(email, `${brief} ${asked.join(" ")}`);
  const prior = recent.get(fp);
  if (prior && Date.now() - prior.at < DUPLICATE_WINDOW_MS) {
    return {
      ok: true,
      reference: prior.reference,
      duplicate: true,
      test_mode: !emailEnabled(),
      warnings: [],
      message: `This enquiry was already sent (reference ${prior.reference}). It was not sent again.`,
      next_steps: ["Tell the user their earlier enquiry is already with VE."],
    };
  }

  if (!ipLimiter.hit(ctx.ip) || !emailLimiter.hit(email)) {
    return { ok: false, error_code: "rate_limited", message: "Not sent. Too many enquiries from this user recently. Ask them to try again later or contact VE directly." };
  }

  const reference = "VE-ENQ-" + randomBytes(4).toString("hex").toUpperCase();
  const titles = new Map(getPool().profiles.map((p) => [p.id, p.role_title]));
  const record = {
    reference,
    received_at: new Date().toISOString(),
    source: ctx.source,
    test: config.enquirySink === "test",
    name: input.name.trim(),
    work_email: email,
    company: input.company?.trim() || null,
    country: input.country?.trim() || null,
    role_brief: brief,
    // source_id is VE's own record ID, so sales can find the person. It is never returned to the assistant.
    profiles_requested: profiles.map((p) => ({ ...p, role_title: titles.get(p.profile_id) })),
    consent_to_contact: true,
  };
  // Emailed first, then saved with the outcome, so the file also shows any email that did not go.
  let emailed: boolean | null = null;
  if (emailEnabled()) {
    try {
      await sendEnquiryMail(record);
      emailed = true;
    } catch (err) {
      emailed = false;
      console.error(`Enquiry ${reference} was saved but the email failed: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
  await deliver({ ...record, emailed });
  recent.set(fp, { reference, at: Date.now() });

  const warnings: string[] = [];
  if (PERSONAL.has(domain)) warnings.push("This is a personal email address. VE's team may ask for a work email.");

  const test_mode = emailed !== true;
  return {
    ok: true,
    reference,
    duplicate: false,
    test_mode,
    warnings,
    message: emailed
      ? `Sent to Virtual Employee with reference ${reference}.`
      : emailed === false
        ? `Recorded with reference ${reference}, but the email to VE's team did not go through. VE has the record and will follow up; the user can also quote the reference when contacting VE.`
        : `TEST MODE: the enquiry was recorded with reference ${reference} but has not been sent to VE's sales team.`,
    next_steps: [
      "Give the user the reference.",
      "Explain that a VE account manager will reply by email to confirm the brief and share screened résumés.",
    ],
  };
}

/** For tests only. */
export function _resetEnquiryState() {
  recent.clear();
}
