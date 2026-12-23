import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, test } from "node:test";

process.env.DATA_DIR = mkdtempSync(join(tmpdir(), "ve-bench-test-"));
process.env.BP_API_KEY = "test-key";

const { fetchBench, mapBench, photoOf, shiftRegions } = await import("../src/db/bench.js");
const { closeTalentDb, getPool, importProfiles, resolveProfiles } = await import("../src/db/talent.js");
const { findExperts } = await import("../src/lib/find.js");
after(() => closeTalentDb());

type Rec = Parameters<typeof mapBench>[0][number];
const rec = (id: number, roles: Record<string, string[]>, over: Partial<Rec> = {}): Rec => ({
  profile_id: id,
  name: `Asha Verma${id}`,
  manager_name: "Ravi Kapoor",
  skill_category_name: "Software Engineering",
  job_profile: "Backend developer with strong PHP and Laravel experience. Builds secure APIs. Enjoys clean code.",
  total_experience_years: "6.0",
  shift_from: "12:00:00",
  shift_to: "21:00:00",
  availability_status: "Bench",
  bench_hours: 176,
  skills_json: { "Software Engineering": Object.fromEntries(Object.entries(roles).map(([title, skills]) => [title, { Group: skills }])) },
  ...over,
});

describe("Bench Pool", () => {
  test("turns shift hours in India time into client regions", () => {
    assert.deepEqual(shiftRegions("12:00:00", "21:00:00"), ["UK"]);
    assert.deepEqual(shiftRegions("19:30:00", "04:30:00"), ["US Eastern", "US Pacific"]);
    assert.deepEqual(shiftRegions("07:00:00", "16:00:00"), ["Australia"]);
    assert.deepEqual(shiftRegions("09:00:00", "18:00:00"), []);
    assert.deepEqual(shiftRegions(null, "18:00:00"), []);
  });

  test("keeps the work and who the person is, drops the manager", () => {
    const { profiles, skipped, counts } = mapBench([
      rec(1, { "Common Tools & Digital Platforms": ["Slack", "Zoom", "Jira", "Trello"], "Backend Developer": ["PHP", "Laravel"], "Full Stack Developer": ["React"] }),
      rec(2, { "Backend Developer": ["PHP"] }, { availability_status: "Assigned", bench_hours: 0 }),
      rec(3, { "Backend Developer": ["PHP", "Asha Verma3 personal site"] }, { bench_hours: 88, job_profile: "I am Asha, a PHP developer." }),
      rec(4, {}, { skill_category_name: null }),
      rec(5, { "Backend Developer": ["Experience with Oracle NetSuite or Xero for AP ope"] }, { job_profile: "Reach me at a@b.co" }),
    ]);
    assert.deepEqual(counts, { bench: 4, assigned: 1, other: 0 });
    assert.equal(skipped.get("no specialism or category"), 1);
    const [one, two, three, five] = profiles;
    assert.equal(one.role_title, "Backend Developer", "a real job beats a tools list, even a longer one");
    assert.deepEqual(one.other_titles, ["Full Stack Developer"]);
    assert.deepEqual([one.availability, one.published, one.years_experience, one.timezone_overlap], ["immediate", true, 6, ["UK"]]);
    assert.equal(one.highlights[0], "Backend developer with strong PHP and Laravel experience. Builds secure APIs. Enjoys clean code.");
    assert.deepEqual([two.availability, two.published], [null, false]);
    assert.deepEqual([three.availability, three.skills, three.highlights], ["part_time", ["PHP"], []]);
    assert.deepEqual([five.skills, five.highlights], [["Experience with Oracle NetSuite or Xero for AP"], []]);
    assert.deepEqual([one.name, one.email], ["Asha Verma1", null]);
    assert.doesNotMatch(JSON.stringify(profiles), /ravi|kapoor|a@b\.co/i);
  });

  test("keeps the employee ID and a photo from VE's photo store only", () => {
    const S3 = "https://nmprofiles.s3.amazonaws.com/57/profile-photo/thumbnail/2.jpg";
    const [p] = mapBench([rec(57, { "Mobile App Developer": ["React Native"] }, { employee_id: " tk12323 ", image: S3, email: " Asha@VirtualEmployee.com " })]).profiles;
    assert.deepEqual([p.employee_id, p.photo_url, p.email], ["TK12323", S3, "asha@virtualemployee.com"]);
    assert.equal(mapBench([rec(59, { "Backend Developer": ["PHP"] }, { email: "not an email" })]).profiles[0].email, null);
    assert.equal(photoOf({ profile_id: 1, image: "https://evil.example/x.jpg" }), null);
    assert.equal(photoOf({ profile_id: 1, image: "javascript:alert(1)" }), null);
    assert.equal(photoOf({ profile_id: 1, image: "https://nmprofiles.s3.amazonaws.com/1/x.svg" }), null);
    assert.equal(photoOf({ profile_id: 1, image: "", images: [{ url: "https://nmprofiles.s3.amazonaws.com/1/big.jpg", thumbnail: "https://nmprofiles.s3.amazonaws.com/1/small.jpg", primary: 1 }] }), "https://nmprofiles.s3.amazonaws.com/1/small.jpg");
    assert.equal(mapBench([rec(58, { "Backend Developer": ["PHP"] }, { employee_id: "Asha Verma" })]).profiles[0].employee_id, null);
  });

  test("assigned people are shown only when asked for", () => {
    const { profiles } = mapBench([rec(2, { "Backend Developer": ["PHP"] }, { availability_status: "Assigned" })], { includeAssigned: true });
    assert.deepEqual([profiles[0].published, profiles[0].availability], [true, null]);
  });

  test("search finds people by any specialism, by skills inside longer skill names, and ranks the exact job first", () => {
    const { profiles } = mapBench([
      rec(10, { "Backend Developer": ["PHP", "Laravel"], "AI / ML Developer": ["LLM Fine-tuning"] }),
      rec(11, { "Full Stack Developer": ["Python", "Django", "React"] }),
      rec(12, { "Customer Support & Helpdesk": ["Zendesk", "Live chat"] }, { skill_category_name: "Virtual Assistants" }),
      rec(13, { "Data Entry & Internet Research": ["Excel"] }, { skill_category_name: "Virtual Assistants" }),
      rec(14, { "Bookkeeping & Invoicing Support": ["Xero – cloud-based bookkeeping and reconciliation"] }, { skill_category_name: "Accounts" }),
    ]);
    importProfiles(profiles, { sync: true, from: "bench" });
    assert.equal(getPool().source, "live");
    const top = (q: string) => findExperts({ request: q }).matches.map((m) => `${m.role_title} ${m.fit}`);
    assert.deepEqual(top("AI engineer"), ["AI / ML Developer good"]);
    assert.deepEqual(top("I want a Python developer"), ["Full Stack Developer good"]);
    assert.deepEqual(top("bookkeeper for Xero"), ["Bookkeeping & Invoicing Support strong"]);
    assert.equal(top("customer support executive")[0], "Customer Support & Helpdesk good");
    assert.deepEqual(top("I need a plumber"), []);
    const found = findExperts({ request: "AI engineer" });
    assert.equal(found.trial_url, "https://trials.virtualemployee.com/trial-setup");
    assert.equal(found.matches[0].employee_id, null, "no employee ID in this record");
    const id = findExperts({ request: "AI engineer" }).matches[0].profile_id;
    assert.deepEqual(resolveProfiles([id]), [{ profile_id: id, source_id: "bp:10" }]);
  });

  test("reads every page with the key, and reports refusals", async () => {
    const seen: string[] = [];
    const server = createServer((req, res) => {
      const url = new URL(req.url!, "http://x");
      seen.push(`${req.headers["x-api-key"]} ${url.searchParams.get("offset")}`);
      if (req.headers["x-api-key"] !== "test-key") {
        res.writeHead(401, { "content-type": "application/json" }).end(JSON.stringify({ success: false, error: "Unauthorized: Invalid API Key." }));
        return;
      }
      const offset = Number(url.searchParams.get("offset"));
      const data = Array.from({ length: offset === 0 ? 500 : 3 }, (_, i) => ({ profile_id: offset + i }));
      res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ data }));
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/public-ppc/`;
    try {
      assert.equal((await fetchBench(url, "test-key")).length, 503);
      assert.deepEqual(seen, ["test-key 0", "test-key 500"]);
      await assert.rejects(fetchBench(url, "wrong"), /401: Unauthorized: Invalid API Key/);
    } finally {
      server.close();
    }
  });
});
