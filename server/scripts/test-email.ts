/** Sends one sample enquiry email with the settings in .env:  npm run test-email */
import { config } from "../src/config.js";
import { _resetMailer, sendEnquiryMail } from "../src/lib/mailer.js";

const e = config.email;
if (!e.enabled) {
  const missing = [!e.to.length && "ENQUIRY_EMAIL_TO", !e.host && "SMTP_HOST", !e.user && "SMTP_USER", !e.pass && "SMTP_PASS"].filter(Boolean);
  console.error(`Email is off. Fill in ${missing.join(", ")} in C:\\VE\\Talent-Poc\\.env and save it.`);
  process.exit(1);
}
try {
  await sendEnquiryMail({
    reference: "VE-ENQ-TEST0000",
    received_at: new Date().toISOString(),
    source: "preview",
    name: "Test Buyer",
    work_email: e.from!,
    company: "Test only",
    country: null,
    role_brief: "This is a test email from the VE connector. No buyer sent it.",
    profiles_requested: [],
  });
  console.log(`Sent a test email from ${e.from} to ${e.to.join(", ")} through ${e.host}:${e.port}. Check the inbox and the junk folder.`);
} catch (err) {
  const msg = err instanceof Error ? err.message : String(err);
  console.error(`The mail server refused it: ${msg}`);
  if (/5\.7\.139|SmtpClientAuthentication is disabled/i.test(msg)) console.error("Microsoft 365 has SMTP sign-in turned off for this mailbox. IT can turn on 'Authenticated SMTP' for it in the Microsoft 365 admin centre.");
  else if (/535|5\.7\.3|Authentication unsuccessful/i.test(msg)) console.error("Wrong email or password. If the account uses multi-factor sign-in, an app password may be needed.");
  process.exitCode = 1;
} finally {
  _resetMailer();
}
