/**
 * Walks through the buyer journey against a running server, making the same
 * tool calls Claude or ChatGPT would make. Run the server first (npm run dev),
 * then: npm run demo
 * Try your own request: npm run demo -- "senior java developer, US hours"
 */
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";

const URL_ = process.env.MCP_URL ?? "http://127.0.0.1:3000/mcp?src=claude";
const custom = process.argv.slice(2).join(" ").trim();
const REQUEST = custom || "I want a Python developer";

const client = new Client({ name: "ve-demo", version: "0" });
await client.connect(new StreamableHTTPClientTransport(new URL(URL_)));

async function call(name: string, args: Record<string, unknown>): Promise<any> {
  const res: any = await client.callTool({ name, arguments: args });
  const data = res.structuredContent ?? JSON.parse(res.content[0].text);
  return res.isError ? { error: data } : data;
}
const step = (n: number, title: string) => console.log(`\n━━━ Step ${n}: ${title} ━━━`);

function show(r: any) {
  if (r.sample_data) console.log("   ⚠ Invented sample profiles");
  if (!r.matches.length) console.log(`   ${r.message}`);
  for (const m of r.matches) {
    console.log(`\n   ${m.profile_id} · ${m.fit} fit (${m.fit_score}) · ${m.headline}`);
    console.log(`     ${m.role_title}, ${m.years_experience === null ? "experience not listed" : `${m.years_experience} years`}, ${m.availability.toLowerCase()}`);
    m.reasons.forEach((x: string) => console.log(`     + ${x}`));
    m.gaps.forEach((x: string) => console.log(`     − ${x}`));
  }
}

step(1, "The buyer types one sentence");
console.log(`   "${REQUEST}"`);

step(2, "find_experts searches the profile database");
let found = await call("find_experts", { request: REQUEST, limit: 5 });
show(found);

if (!custom) {
  step(3, 'The buyer adds: "3 to 6 years, UK hours, must know FastAPI"');
  found = await call("find_experts", { request: REQUEST, skills: ["Python", "FastAPI"], seniority: "mid", timezone: "UK", limit: 3 });
  show(found);

  const chosen = found.matches.slice(0, 2);
  const base = {
    name: "Demo Buyer",
    work_email: "demo.buyer@acme-saas.test",
    company: "Acme SaaS",
    role_brief: `Request: ${REQUEST}\nSkills: Python, FastAPI\nExperience: 3–6 years\nWorking hours: UK`,
    profile_ids: chosen.map((m: any) => m.profile_id),
  };
  step(4, "Safety checks before anything is sent");
  const noConsent = await call("submit_hiring_enquiry", { ...base, consent_to_contact: false });
  console.log(`   Without consent  → ${noConsent.error.message}`);
  const card = await call("submit_hiring_enquiry", { ...base, role_brief: base.role_brief + "\nCard 4111 1111 1111 1111", consent_to_contact: true });
  console.log(`   With a card no.  → ${card.error.message}`);

  step(5, `The buyer asks for ${chosen.length} résumés and agrees to be contacted`);
  const sent = await call("submit_hiring_enquiry", { ...base, consent_to_contact: true });
  console.log(`   ${sent.message ?? sent.error.message}`);
  const again = await call("submit_hiring_enquiry", { ...base, consent_to_contact: true });
  console.log(`   Sent again → ${again.message ?? again.error.message}`);

  step(6, "A request VE has nobody for");
  console.log('   "plumber to fix a leaking pipe"');
  show(await call("find_experts", { request: "plumber to fix a leaking pipe" }));
}

await client.close();
