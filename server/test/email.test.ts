import assert from "node:assert/strict";
import { mkdtempSync, readFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, test } from "node:test";
import { SMTPServer } from "smtp-server";

// A local mail server that records what it receives. It refuses the password while `refuse` is set.
const received: { from: string; to: string[]; user: string; raw: string }[] = [];
let refuse = false;
const smtp = new SMTPServer({
  disabledCommands: ["STARTTLS"],
  allowInsecureAuth: true,
  onAuth(auth, _session, cb) {
    if (refuse || auth.username !== "bot@ve.test" || auth.password !== "secret") return cb(new Error("Invalid login"));
    cb(null, { user: auth.username });
  },
  onData(stream, session, cb) {
    let raw = "";
    stream.on("data", (c: Buffer) => (raw += c.toString()));
    stream.on("end", () => {
      received.push({ from: session.envelope.mailFrom ? session.envelope.mailFrom.address : "", to: session.envelope.rcptTo.map((r) => r.address), user: String(session.user), raw });
      cb();
    });
  },
});
await new Promise<void>((r) => smtp.listen(0, "127.0.0.1", r));

const dataDir = mkdtempSync(join(tmpdir(), "ve-email-test-"));
Object.assign(process.env, {
  DATA_DIR: dataDir,
  ENQUIRY_SINK: "test",
  ENQUIRY_EMAIL_TO: "sales@ve.test",
  SMTP_HOST: "127.0.0.1",
  SMTP_PORT: String((smtp.server.address() as AddressInfo).port),
  SMTP_USER: "bot@ve.test",
  SMTP_PASS: "secret",
  SMTP_ALLOW_PLAIN: "true",
  RATE_ENQ_IP_HOUR: "50",
});

const { submitEnquiry } = await import("../src/lib/enquiry.js");
const { _resetMailer } = await import("../src/lib/mailer.js");
const { findExperts } = await import("../src/lib/find.js");
const { closeTalentDb } = await import("../src/db/talent.js");
after(() => {
  _resetMailer();
  closeTalentDb();
  smtp.close();
});

const ctx = { ip: "203.0.113.9", source: "claude" };
const brief = "Python developer for a FastAPI backend, <b>UK hours</b>, full time from next month.";
const saved = () => readFileSync(join(dataDir, "enquiries.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l));

describe("enquiry email", () => {
  test("sends each enquiry to VE's team, with the buyer as Reply-To", async () => {
    const picked = findExperts({ request: "python developer" }).matches.slice(0, 2).map((m) => m.profile_id);
    const r = await submitEnquiry({ name: "Dana Buyer", work_email: "dana@acme.test", company: "Acme", country: "UK", role_brief: brief, profile_ids: picked, consent_to_contact: true }, ctx);
    assert.ok(r.ok && !r.test_mode, JSON.stringify(r));
    assert.match(r.message, /^Sent to Virtual Employee/);
    assert.equal(received.length, 1);
    const mail = received[0];
    assert.deepEqual([mail.from, mail.to, mail.user], ["bot@ve.test", ["sales@ve.test"], "bot@ve.test"]);
    assert.match(mail.raw, new RegExp(`Subject: Hiring enquiry ${r.reference}`));
    assert.match(mail.raw, /Reply-To: Dana Buyer <dana@acme\.test>/);
    assert.match(mail.raw, new RegExp(picked[0]));
    assert.match(mail.raw, /&lt;b&gt;UK hours&lt;\/b&gt;/, "the buyer's text is escaped in the HTML part");
    assert.equal(saved().at(-1).emailed, true);
  });

  test("a refused email still saves the enquiry and says so", async () => {
    refuse = true;
    _resetMailer();
    const r = await submitEnquiry({ name: "Sam Buyer", work_email: "sam@acme.test", role_brief: "Bookkeeper who knows Xero, part time, about 20 hours a week.", consent_to_contact: true }, ctx);
    refuse = false;
    assert.ok(r.ok && r.test_mode, JSON.stringify(r));
    assert.match(r.message, /did not go through/);
    assert.equal(received.length, 1);
    assert.equal(saved().at(-1).emailed, false);
  });
});
