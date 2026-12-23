import assert from "node:assert/strict";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, test } from "node:test";

// Config is read at import time, so point it at a temp folder first.
const dataDir = mkdtempSync(join(tmpdir(), "ve-mcp-test-"));
process.env.DATA_DIR = dataDir;
process.env.ENQUIRY_SINK = "test";

const { Client } = await import("@modelcontextprotocol/sdk/client/index.js");
const { InMemoryTransport } = await import("@modelcontextprotocol/sdk/inMemory.js");
const { createVeServer } = await import("../src/server.js");

type Json = Record<string, any>;
let client: InstanceType<typeof Client>;

async function call(name: string, args: Json): Promise<{ isError: boolean; data: Json }> {
  const res = (await client.callTool({ name, arguments: args })) as Json;
  const text = res.content?.[0]?.text ?? "{}";
  return { isError: Boolean(res.isError), data: res.structuredContent ?? JSON.parse(text) };
}

before(async () => {
  const [clientT, serverT] = InMemoryTransport.createLinkedPair();
  await createVeServer({ ip: "203.0.113.7", source: "claude" }).connect(serverT);
  client = new Client({ name: "test", version: "0" });
  await client.connect(clientT);
});

after(async () => {
  await client.close();
});

describe("tool list", () => {
  test("exposes the six PoC tools with the guide's annotations", async () => {
    const { tools } = await client.listTools();
    assert.deepEqual(tools.map((t) => t.name).sort(), [
      "build_role_brief", "find_experts", "get_hiring_process", "get_role_details", "search_roles", "submit_hiring_enquiry",
    ]);
    for (const t of tools) {
      assert.ok(t.title, `${t.name} has a title`);
      assert.equal(t.annotations?.openWorldHint, false);
      const write = t.name === "submit_hiring_enquiry";
      assert.equal(t.annotations?.readOnlyHint, !write, `${t.name} readOnlyHint`);
      assert.equal(t.annotations?.destructiveHint, write, `${t.name} destructiveHint`);
    }
    const submit = tools.find((t) => t.name === "submit_hiring_enquiry")!;
    assert.deepEqual([...(submit.inputSchema.required ?? [])].sort(), ["consent_to_contact", "name", "role_brief", "work_email"]);
  });
});

describe("in-chat UI (MCP App)", () => {
  test("brief, match and enquiry tools point at the UI resource", async () => {
    const { tools } = await client.listTools();
    const withUi = tools.filter((t) => (t._meta as Json)?.ui?.resourceUri === "ui://virtual-employee/studio.html").map((t) => t.name).sort();
    assert.deepEqual(withUi, ["build_role_brief", "find_experts", "submit_hiring_enquiry"]);
    for (const t of tools.filter((x) => withUi.includes(x.name))) assert.equal((t._meta as Json)["ui/resourceUri"], "ui://virtual-employee/studio.html");
  });

  test("the UI resource is served as an MCP App", async () => {
    const { resources } = await client.listResources();
    assert.equal(resources[0]?.uri, "ui://virtual-employee/studio.html");
    const { contents } = await client.readResource({ uri: "ui://virtual-employee/studio.html" });
    const c = contents[0] as Json;
    assert.equal(c.mimeType, "text/html;profile=mcp-app");
    assert.match(c.text, /<html|<!doctype/i);
    assert.deepEqual((c._meta as Json)?.ui?.csp?.resourceDomains, ["https://nmprofiles.s3.amazonaws.com"], "the card may load profile photos");
  });
});

describe("search_roles", () => {
  test("maps plain-English needs to the right role", async () => {
    const cases: [string, string][] = [
      ["someone to look after our Xero books and do bank recs", "accountant"],
      ["React and Node developer for our SaaS", "full-stack-web-developer"],
      ["help with claims denials for our clinic", "medical-billing-specialist"],
      ["an assistant to manage my inbox and calendar", "virtual-assistant"],
      ["we need Google Ads and SEO help", "digital-marketing-specialist"],
      ["Flutter app for iOS and Android", "mobile-app-developer"],
    ];
    for (const [query, expected] of cases) {
      const { data } = await call("search_roles", { query });
      assert.equal(data.results[0]?.role_id, expected, `"${query}" → ${data.results[0]?.role_id}`);
    }
  });

  test("says so when VE has no matching role", async () => {
    const { data } = await call("search_roles", { query: "plumber to fix a leaking pipe" });
    assert.equal(data.results.length, 0);
    assert.match(data.message, /No role/);
  });
});

describe("get_role_details and get_hiring_process", () => {
  test("returns role details without internal aliases", async () => {
    const { data } = await call("get_role_details", { role_id: "qa-engineer" });
    assert.equal(data.title, "QA and test engineer");
    assert.ok(data.typical_tasks.length > 0);
    assert.equal(data.aliases, undefined);
  });

  test("rejects an unknown role id", async () => {
    const res = (await client.callTool({ name: "get_role_details", arguments: { role_id: "astronaut" } })) as Json;
    assert.equal(res.isError, true);
  });

  test("hiring process never mentions prices", async () => {
    const { data } = await call("get_hiring_process", {});
    const text = JSON.stringify(data).toLowerCase();
    assert.ok(data.steps.length >= 4);
    assert.doesNotMatch(text, /\$|£|€|per hour|free trial|discount/);
  });
});

describe("build_role_brief", () => {
  test("structures a vague need and asks about the gaps", async () => {
    const { data } = await call("build_role_brief", { need: "I need someone to help with our books, we use Xero and are a UK retailer" });
    assert.equal(data.brief.role_id, "accountant");
    assert.ok(data.brief.must_have_skills.includes("Xero"));
    assert.equal(data.brief.timezone, "UK");
    assert.equal(data.brief.field_origin.must_have_skills, "inferred");
    assert.ok(data.open_questions.some((q: string) => /experience/i.test(q)));
    assert.ok(data.open_questions.some((q: string) => /full-time/i.test(q)));
    assert.ok(data.brief_text.length <= 2000);
    assert.match(data.brief_text, /^Role: .+\nNeed: /, "one field per line");
  });

  test("respects what the user provided", async () => {
    const { data } = await call("build_role_brief", {
      need: "Senior React developer for 8 years, full-time, US Eastern hours",
      must_have_skills: ["reactjs", "TypeScript", "GraphQL"],
      start_date: "February 2027",
    });
    assert.deepEqual(data.brief.must_have_skills, ["React", "TypeScript", "GraphQL"]);
    assert.equal(data.brief.seniority.level, "senior");
    assert.equal(data.brief.engagement_model.id, "full_time");
    assert.equal(data.brief.timezone, "US Eastern");
    assert.equal(data.brief.job_title, "Senior full-stack web developer");
    assert.ok(!data.open_questions.some((q: string) => /start/i.test(q)));
  });

  test("warns about patient data in a medical billing need", async () => {
    const { data } = await call("build_role_brief", { need: "Medical billing help. Example claim: patient name: Jane Roe, DOB 01/02/1980" });
    assert.equal(data.sensitive_data[0]?.category, "patient_information");
    assert.ok(data.warnings.length >= 1);
  });

  test("keeps the brief text under the enquiry limit for a very long need", async () => {
    const { data } = await call("build_role_brief", { need: "Python automation work. ".repeat(80), responsibilities: Array(10).fill("x".repeat(190)) });
    assert.ok(data.brief_text.length <= 2000, `length ${data.brief_text.length}`);
  });
});

describe("find_experts", () => {
  const titles = (d: Json) => d.matches.map((m: Json) => m.role_title);

  test("one plain sentence returns the right people first", async () => {
    const cases: [string, string][] = [
      ["i want python developer", "Python developer"],
      ["Looking for Python developers", "Python developer"],
      ["java programmer", "Java developer"],
      ["wordpress", "WordPress developer"],
      ["someone to manage my Xero books", "Accountant and bookkeeper"],
      ["I need an accountant", "Accountant and bookkeeper"],
      ["medical biller for my clinic", "Medical billing specialist"],
      ["AI engineer", "Machine learning engineer"],
      ["amazon store manager", "E-commerce manager"],
      ["AutoCAD draftsman", "CAD technician"],
      ["data entry", "Data entry operator"],
      ["React Native developer", "Mobile app developer"],
      ["paralegal for conveyancing", "Paralegal"],
      ["lead generation person", "Lead generation specialist"],
    ];
    for (const [request, want] of cases) {
      const { data } = await call("find_experts", { request });
      assert.equal(titles(data)[0], want, request);
    }
  });

  test("returns nobody for work with no profiles, or a vague request", async () => {
    for (const request of ["plumber to fix a leaking pipe", "office cleaner in London", "I need someone to help me", "golang developer"]) {
      const { data } = await call("find_experts", { request });
      assert.deepEqual(data.matches, [], request);
      assert.match(data.message, /Never invent/);
    }
  });

  test("reads seniority and US hours from the sentence and ranks on them", async () => {
    const { data } = await call("find_experts", { request: "need a senior python engineer in US hours" });
    assert.equal(data.criteria.seniority, "senior");
    assert.equal(data.criteria.timezone, "US");
    assert.ok(data.matches[0].years_experience >= 6);
    assert.ok(data.matches[0].reasons.some((r: string) => /overlap with US/.test(r)));
    const junior = data.matches.find((m: Json) => m.years_experience < 3);
    assert.ok(junior.gaps.some((g: string) => /below/.test(g)));
  });

  test("any clears a level or time zone read from the sentence", async () => {
    const { data } = await call("find_experts", { request: "senior python developer in the UK", seniority: "any", timezone: "any" });
    assert.equal(data.criteria.seniority, null);
    assert.equal(data.criteria.timezone, null);
  });

  test("available_now and limit narrow the list", async () => {
    const { data } = await call("find_experts", { request: "python developer", available_now: true, limit: 2 });
    assert.ok(data.matches.length <= 2);
    for (const m of data.matches) assert.equal(m.availability, "Available now");
  });

  test("lists missing skills as gaps", async () => {
    const { data } = await call("find_experts", { role_id: "accountant", skills: ["Xero", "VAT returns", "NetSuite"], timezone: "UK" });
    assert.equal(data.matches[0].profile_id, "SAMPLE-901");
    assert.deepEqual(data.matches[0].skills_missing, ["NetSuite"]);
  });

  test("samples are labelled as invented", async () => {
    const { data } = await call("find_experts", { request: "python developer" });
    assert.equal(data.sample_data, true);
    assert.match(data.notice, /invented sample/);
  });

  test("needs a request, a role or skills", async () => {
    const res = await call("find_experts", { timezone: "UK" });
    assert.equal(res.data.error_code, "missing_criteria");
  });

  test("a brief works for a job outside the catalogue", async () => {
    const { data } = await call("build_role_brief", { need: "We need a Java developer for our insurance product" });
    assert.equal(data.brief.job_title, "Java developer");
    assert.deepEqual(data.brief.must_have_skills, ["Java"]);
  });
});

describe("submit_hiring_enquiry", () => {
  const brief = "Role: Accountant and bookkeeper\nNeed: Monthly bookkeeping in Xero for a UK retailer, about 300 transactions.";

  test("refuses when consent is false", async () => {
    const res = await call("submit_hiring_enquiry", { name: "A Buyer", work_email: "buyer@example.co.uk", role_brief: brief, consent_to_contact: false });
    assert.equal(res.isError, true);
    assert.equal(res.data.error_code, "consent_required");
  });

  test("rejects a malformed email at the schema", async () => {
    const res = (await client.callTool({
      name: "submit_hiring_enquiry",
      arguments: { name: "A Buyer", work_email: "not-an-email", role_brief: brief, consent_to_contact: true },
    })) as Json;
    assert.equal(res.isError, true);
  });

  test("rejects disposable addresses and sensitive data", async () => {
    const disposable = await call("submit_hiring_enquiry", { name: "A", work_email: "x@mailinator.com", role_brief: brief, consent_to_contact: true });
    assert.equal(disposable.data.error_code, "email_rejected");

    const card = await call("submit_hiring_enquiry", { name: "A", work_email: "a@acme.test", role_brief: brief + " Card 4111 1111 1111 1111", consent_to_contact: true });
    assert.equal(card.data.error_code, "sensitive_data");
    assert.doesNotMatch(card.data.message, /4111/, "never echoes the value");
    assert.doesNotMatch(card.data.message, /government ID/, "a card number is not also flagged as an ID");

    const aadhaar = await call("submit_hiring_enquiry", { name: "A", work_email: "a@acme.test", role_brief: brief + " My Aadhaar is 2345 6789 0123", consent_to_contact: true });
    assert.equal(aadhaar.data.error_code, "sensitive_data");
    assert.match(aadhaar.data.message, /government ID/);

    const pwd = await call("submit_hiring_enquiry", { name: "A", work_email: "a@acme.test", role_brief: brief + " Xero password: hunter22", consent_to_contact: true });
    assert.equal(pwd.data.error_code, "sensitive_data");
  });

  test("records a valid enquiry once and dedupes a repeat send", async () => {
    const args = { name: "Sam Buyer", work_email: "Sam@Acme.test", company: "Acme Retail", country: "UK", role_brief: brief, consent_to_contact: true };
    const first = await call("submit_hiring_enquiry", args);
    assert.equal(first.isError, false);
    assert.match(first.data.reference, /^VE-ENQ-[0-9A-F]{8}$/);
    assert.equal(first.data.test_mode, true);
    assert.equal(first.data.duplicate, false);

    const again = await call("submit_hiring_enquiry", args);
    assert.equal(again.data.duplicate, true);
    assert.equal(again.data.reference, first.data.reference);

    const lines = readFileSync(join(dataDir, "enquiries.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l));
    const mine = lines.filter((l) => l.reference === first.data.reference);
    assert.equal(mine.length, 1);
    assert.equal(mine[0].source, "claude");
    assert.equal(mine[0].work_email, "sam@acme.test");

    const auditLog = readFileSync(join(dataDir, "audit.jsonl"), "utf8");
    assert.doesNotMatch(auditLog, /sam@acme|Sam Buyer|bookkeeping/i, "audit log holds no personal data or brief text");
  });

  test("records the chosen profiles and refuses unknown codes", async () => {
    const args = { name: "Pat", work_email: "pat@acme.test", role_brief: "Python developer for a reporting API, full-time.", consent_to_contact: true };
    const bad = await call("submit_hiring_enquiry", { ...args, profile_ids: ["SAMPLE-301", "VE-NOPE"] });
    assert.equal(bad.data.error_code, "unknown_profile");
    const good = await call("submit_hiring_enquiry", { ...args, profile_ids: ["SAMPLE-301"] });
    assert.equal(good.isError, false);
    assert.doesNotMatch(JSON.stringify(good.data), /source_id|sample:/, "VE's record ID stays on the server");
    const last = JSON.parse(readFileSync(join(dataDir, "enquiries.jsonl"), "utf8").trim().split("\n").at(-1)!);
    assert.deepEqual(last.profiles_requested, [{ profile_id: "SAMPLE-301", source_id: "sample:SAMPLE-301", role_title: "Python developer" }]);
  });

  test("warns on a personal email but still accepts it", async () => {
    const res = await call("submit_hiring_enquiry", { name: "B", work_email: "b.buyer@gmail.com", role_brief: brief + " Second entity too.", consent_to_contact: true });
    assert.equal(res.isError, false);
    assert.match(res.data.warnings[0], /personal email/);
  });
});
