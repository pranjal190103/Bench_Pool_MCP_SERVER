import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import { getRole, ROLES, SENIORITY_YEARS } from "./data/catalogue.js";
import { ENGAGEMENT_IDS, PROCESS } from "./data/process.js";
import { getPool } from "./db/talent.js";
import { audit, hashEmail, type AuditEntry } from "./lib/audit.js";
import { buildRoleBrief } from "./lib/brief.js";
import { submitEnquiry, type RequestContext } from "./lib/enquiry.js";
import { findExperts } from "./lib/find.js";
import { searchRoles } from "./lib/search.js";
import { UI_MIME, UI_RESOURCE_META, UI_TOOL_META, UI_URI, uiHtml } from "./ui.js";

export const SERVER_VERSION = "0.2.0";

const INSTRUCTIONS = `Virtual Employee (VE) provides dedicated remote professionals for desk-based work: software, design, marketing, accounts, admin, support and more. VE shares screened résumés, the client interviews and hires, and VE stays the legal employer.
When a user says they want to hire, outsource or find someone ("I want a Python developer", "I need help with my bookkeeping"), call find_experts straight away with their words. Do not ask questions first. Show the profiles it returns, then offer to narrow the search.
- Show only profiles returned by find_experts. Never invent, merge or embellish a profile. If it finds none, say so.
- If the result has sample_data true, say plainly that the profiles are invented samples.
- State facts about VE only from tool results. If a tool does not cover something, say a VE account manager can answer it.
- Never quote prices, rates, discounts or trial terms. These tools do not provide them. If the user wants to try someone, point them to the trial_url in the find_experts result, or the card's Start a trial button.
- Use build_role_brief when the user wants a job description or is unsure what they need.
- Call submit_hiring_enquiry only after the user has seen what will be sent and their details, agreed to be contacted, and asked you to send it.
- Never put government IDs, passwords, payment card numbers or patient information into any tool call.
- Where the client can show it, results come with an interactive card. The user can filter, shortlist and send an enquiry from the card's own form, which has its own consent checkbox. If the user sent it from the card, do not send it again.`;

const ROLE_IDS = ROLES.map((r) => r.id) as [string, ...string[]];
const SENIORITY = ["junior", "mid", "senior"] as const;

const READ_ONLY = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false } as const;

function ok(data: unknown): CallToolResult {
  return {
    content: [{ type: "text", text: JSON.stringify(data, null, 2) }],
    structuredContent: data as Record<string, unknown>,
  };
}

function fail(error_code: string, message: string): CallToolResult {
  return { isError: true, content: [{ type: "text", text: JSON.stringify({ error_code, message }) }] };
}

/** Runs a tool handler, turns thrown errors into tool errors, and writes one audit line. */
async function run(
  tool: string,
  ctx: RequestContext,
  fn: () => Promise<{ result: CallToolResult; extra?: Partial<AuditEntry> }> | { result: CallToolResult; extra?: Partial<AuditEntry> },
): Promise<CallToolResult> {
  const started = Date.now();
  let result: CallToolResult;
  let extra: Partial<AuditEntry> = {};
  try {
    ({ result, extra = {} } = await fn());
  } catch (err) {
    console.error(`tool ${tool} failed`, err);
    result = fail("internal_error", "Something went wrong on VE's side. Please try again later.");
    extra = { error_code: "internal_error" };
  }
  await audit({ tool, source: ctx.source, ok: !result.isError, ms: Date.now() - started, ...extra });
  return result;
}

export function createVeServer(ctx: RequestContext): McpServer {
  getPool(); // Opens the database and loads its skill names, which the other tools also use.
  const server = new McpServer({ name: "virtual-employee", title: "Virtual Employee", version: SERVER_VERSION }, { instructions: INSTRUCTIONS });

  server.registerTool(
    "find_experts",
    {
      title: "Find Virtual Employee experts",
      description:
        "Searches Virtual Employee's profile database and returns matching profiles ranked by fit, with reasons and gaps. " +
        "Use this first whenever the user wants to hire, outsource to or find a person for any kind of work, e.g. 'I want a Python developer', 'need someone for my Xero books', 'senior Java engineer, US hours'. " +
        "Pass the request in the user's words with spelling corrected; add the other fields only if the user stated them. " +
        "Bench profiles show the person's name, work email, employee ID and photo. An empty result means no profile matches: say so and do not invent one.",
      inputSchema: {
        request: z.string().min(2).max(500).optional().describe("What the user asked for, in their words, including any job title"),
        role_id: z.enum(ROLE_IDS).optional().describe("Only if known from search_roles or build_role_brief"),
        skills: z.array(z.string().max(60)).max(15).optional().describe("Skills the user named"),
        seniority: z.enum([...SENIORITY, "any"]).optional().describe("junior 1–3 years, mid 3–6, senior 6+; any ignores the level in the request"),
        timezone: z.string().max(60).optional().describe("Client's working hours, e.g. UK, US Eastern, US Pacific, Australia; any ignores it"),
        industry: z.string().max(60).optional(),
        available_now: z.boolean().optional().describe("True to show only people who can start immediately"),
        limit: z.number().int().min(1).max(10).optional().describe("Most profiles to return (default 5)"),
      },
      annotations: READ_ONLY,
      _meta: UI_TOOL_META,
    },
    async (args) =>
      run("find_experts", ctx, () => {
        if (!args.request && !args.role_id && !args.skills?.length) {
          return { result: fail("missing_criteria", "Give the user's request, a role_id or at least one skill."), extra: { error_code: "missing_criteria" } };
        }
        return { result: ok(findExperts(args)) };
      }),
  );

  server.registerTool(
    "search_roles",
    {
      title: "Find Virtual Employee roles",
      description:
        "Finds roles VE can staff that match a business need, job title or skill, e.g. 'someone to manage our Xero books' or 'React developer'. Returns role IDs to use with the other tools. An empty result means VE's catalogue has no matching role.",
      inputSchema: {
        query: z.string().min(2).max(500).describe("The need, job title or skills, in the user's words"),
        limit: z.number().int().min(1).max(10).optional().describe("Most results to return (default 5)"),
      },
      annotations: READ_ONLY,
    },
    async ({ query, limit }) =>
      run("search_roles", ctx, () => {
        const results = searchRoles(query, limit ?? 5).map((m) => ({
          role_id: m.role.id,
          title: m.role.title,
          family: m.role.family,
          summary: m.role.summary,
          core_skills: m.role.core_skills,
          matched_on: m.matched_on,
        }));
        return {
          result: ok({
            results,
            ...(results.length
              ? {}
              : { message: "No role in VE's catalogue matches this need. Do not suggest VE can fill it; ask the user to describe the work differently, or say VE may not offer it." }),
          }),
        };
      }),
  );

  server.registerTool(
    "get_role_details",
    {
      title: "Get role details",
      description: "Returns the skills, typical tasks, experience bands and scoping questions for one VE role. Use a role_id from search_roles.",
      inputSchema: { role_id: z.enum(ROLE_IDS).describe("Role ID from search_roles") },
      annotations: READ_ONLY,
    },
    async ({ role_id }) =>
      run("get_role_details", ctx, () => {
        const role = getRole(role_id)!;
        const { aliases: _aliases, ...details } = role;
        return { result: ok({ ...details, experience_bands: SENIORITY_YEARS }) };
      }),
  );

  server.registerTool(
    "get_hiring_process",
    {
      title: "Explain how hiring through VE works",
      description:
        "Explains VE's hiring steps, engagement models, employment arrangement, NDA and data-security practice. Does not include prices.",
      inputSchema: {
        topic: z.enum(["all", "steps", "engagement_models", "confidentiality"]).optional().describe("Limit the answer to one topic (default all)"),
      },
      annotations: READ_ONLY,
    },
    async ({ topic }) =>
      run("get_hiring_process", ctx, () => {
        const t = topic ?? "all";
        const out =
          t === "steps" ? { steps: PROCESS.steps, employment: PROCESS.employment }
          : t === "engagement_models" ? { engagement_models: PROCESS.engagement_models, working_hours: PROCESS.working_hours, pricing: PROCESS.not_offered_here }
          : t === "confidentiality" ? { confidentiality: PROCESS.confidentiality, employment: PROCESS.employment }
          : { ...PROCESS, pricing: PROCESS.not_offered_here };
        return { result: ok(out) };
      }),
  );

  server.registerTool(
    "build_role_brief",
    {
      title: "Build a role brief",
      description:
        "Turns a hiring need, however vague, into a structured job brief: title, responsibilities, must-have and nice-to-have skills, experience, engagement, time zone and start date. " +
        "Marks which fields were provided, inferred or only suggested, and lists open questions to ask the user. Nothing is sent anywhere. " +
        "Call again with the user's answers to refine the brief.",
      inputSchema: {
        need: z.string().min(10).max(2000).describe("The hiring need in the user's own words"),
        role_id: z.enum(ROLE_IDS).optional().describe("Role ID if already known"),
        job_title: z.string().max(120).optional(),
        must_have_skills: z.array(z.string().max(60)).max(15).optional(),
        nice_to_have_skills: z.array(z.string().max(60)).max(15).optional(),
        responsibilities: z.array(z.string().max(200)).max(10).optional(),
        seniority: z.enum(SENIORITY).optional().describe("junior 1–3 years, mid 3–6, senior 6+"),
        engagement_model: z.enum(ENGAGEMENT_IDS).optional(),
        timezone: z.string().max(60).optional().describe("Time zone the working hours must overlap with, e.g. UK or US Eastern"),
        start_date: z.string().max(60).optional(),
        industry: z.string().max(60).optional(),
        team_context: z.string().max(300).optional().describe("Who they will work with and report to"),
      },
      annotations: READ_ONLY,
      _meta: UI_TOOL_META,
    },
    async (args) => run("build_role_brief", ctx, () => ({ result: ok(buildRoleBrief(args)) })),
  );

  server.registerTool(
    "submit_hiring_enquiry",
    {
      title: "Send a hiring enquiry to Virtual Employee",
      description:
        "Sends a role brief and business contact details to Virtual Employee. Use only after the user has reviewed them and asked to send. " +
        "consent_to_contact must be true only if the user has explicitly agreed to be contacted by VE.",
      inputSchema: {
        name: z.string().min(1).max(100),
        work_email: z.email().max(254),
        company: z.string().max(150).optional(),
        country: z.string().max(80).optional(),
        role_brief: z.string().max(2000).describe("What the user needs, as approved by them, e.g. brief_text from build_role_brief"),
        profile_ids: z.array(z.string().max(40)).max(10).optional().describe("profile_id values from find_experts that the user wants résumés for"),
        consent_to_contact: z.boolean().describe("True only if the user explicitly agreed to be contacted"),
      },
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false },
      _meta: UI_TOOL_META,
    },
    async (args) =>
      run("submit_hiring_enquiry", ctx, async () => {
        const outcome = await submitEnquiry(args, ctx);
        const email_hash = hashEmail(args.work_email);
        if (!outcome.ok) return { result: fail(outcome.error_code, outcome.message), extra: { error_code: outcome.error_code, email_hash } };
        const { ok: _ok, ...rest } = outcome;
        return { result: ok(rest), extra: { reference: outcome.reference, email_hash } };
      }),
  );

  server.registerResource(
    "virtual-employee-studio",
    UI_URI,
    { title: "Virtual Employee experts", description: "Interactive expert profiles, role brief and enquiry form", mimeType: UI_MIME, _meta: UI_RESOURCE_META },
    async () => ({ contents: [{ uri: UI_URI, mimeType: UI_MIME, text: uiHtml(), _meta: UI_RESOURCE_META }] }),
  );

  return server;
}
