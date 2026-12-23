import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, test } from "node:test";

const dataDir = mkdtempSync(join(tmpdir(), "ve-import-test-"));
process.env.DATA_DIR = dataDir;

const { parseCsv, readProfiles } = await import("../src/db/import.js");
const { closeTalentDb, getPool, importProfiles } = await import("../src/db/talent.js");
const { findExperts } = await import("../src/lib/find.js");
after(() => closeTalentDb());

const HEAD = "Emp ID,Name,Email,Designation,Experience,Skill Set,Notice Period,Shift,Consent";
const CSV = [
  HEAD,
  'E-1,Real Name,real@corp.test,Senior Python Developer,8 years,"Python, Django, AWS",15 days,UK,yes',
  "E-2,Other Name,other@corp.test,Tally Accountant,4,Tally; GST returns,immediate,,Yes",
  "E-3,Third Name,third@corp.test,Python Developer,3,Python,2 months,UK,no",
].join("\r\n");

describe("CSV reading", () => {
  test("handles quotes, line breaks in cells and Excel's semicolon files", () => {
    assert.deepEqual(parseCsv('\uFEFFa;b\r\n"x ""y"";z";"line\nbreak"\r\n'), [{ a: 'x "y";z', b: "line\nbreak" }]);
  });

  test("maps familiar column names and reports personal columns as not stored", () => {
    const r = readProfiles(CSV);
    assert.equal(r.profiles.length, 3);
    assert.equal(r.profiles[0].role_id, "python-developer");
    assert.equal(r.profiles[0].availability, "2_weeks");
    assert.deepEqual(r.profiles[0].skills, ["Python", "Django", "AWS"]);
    assert.deepEqual(r.ignored, [{ column: "Name", personal: true }, { column: "Email", personal: true }]);
  });

  test("rejects rows with contact details, no skills or a repeated ID", () => {
    const r = readProfiles(["id,title,experience,skills,headline,published", "1,Dev,3,Python,Call me on +91 98765 43210,yes", "2,Dev,3,,x,yes", "3,Dev,3,Go,ok,yes", "3,Dev,3,Go,ok,yes"].join("\n"));
    assert.deepEqual(r.rejected.map((x) => x.reason), ["the text contains a phone number", "no skills", "ID 3 appears twice"]);
    assert.equal(r.profiles.length, 1);
  });

  test("names the columns that are missing", () => {
    assert.throws(() => readProfiles("id,title\n1,Dev"), /years_experience, skills/);
  });
});

describe("profile database", () => {
  test("starts with samples, then serves only published real profiles", () => {
    assert.equal(getPool().source, "sample");
    importProfiles(readProfiles(CSV).profiles);
    const pool = getPool();
    assert.equal(pool.source, "live");
    assert.equal(pool.profiles.length, 2, "the person without consent is not served");

    const r = findExperts({ request: "I want a Python developer" });
    assert.equal(r.sample_data, false);
    assert.equal(r.matches.length, 1);
    assert.match(r.matches[0].profile_id, /^VE-[0-9A-F]{8}$/);
    assert.equal(findExperts({ request: "tally accountant" }).matches[0].role_title, "Tally Accountant");
  });

  test("no name, email or employee ID reaches the results or the database", () => {
    const out = JSON.stringify(findExperts({ request: "python developer" }));
    assert.doesNotMatch(out, /Real Name|corp\.test|E-1/);
    assert.equal(readFileSync(join(dataDir, "talent.db")).includes("Real Name"), false);
  });

  test("codes survive a re-import, and sync hides people who left the file", () => {
    const code = findExperts({ request: "python developer" }).matches[0].profile_id;
    const again = importProfiles(readProfiles(CSV.replace(/\r\nE-2.*/, "")).profiles, { sync: true });
    assert.equal(again.unpublished, 1);
    assert.equal(findExperts({ request: "python developer" }).matches[0].profile_id, code);
    assert.equal(findExperts({ request: "tally accountant" }).matches.length, 0);
  });

  test("a running server sees an import made by another process", () => {
    const before = getPool().profiles.length;
    const file = join(dataDir, "more.csv");
    writeFileSync(file, "id,title,experience,skills,published\nE-9,Golang Developer,5,Go; Kubernetes,yes\n");
    const log = execFileSync(process.execPath, ["--import", "tsx", "scripts/import-experts.ts", file], { env: { ...process.env, DATA_DIR: dataDir }, encoding: "utf8" });
    assert.match(log, /1 added/);
    assert.equal(getPool().profiles.length, before + 1);
    assert.equal(findExperts({ request: "Go developer" }).matches[0].role_title, "Golang Developer");
  });
});
