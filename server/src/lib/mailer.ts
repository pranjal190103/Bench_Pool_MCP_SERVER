import nodemailer, { type Transporter } from "nodemailer";
import { config } from "../config.js";

/**
 * Emails each accepted enquiry to VE's team over SMTP (Microsoft 365: smtp.office365.com, port 587).
 * The buyer's address is the Reply-To, so answering the email answers the buyer.
 */

export interface EnquiryMail {
  reference: string;
  received_at: string;
  source: string;
  name: string;
  work_email: string;
  company: string | null;
  country: string | null;
  role_brief: string;
  profiles_requested: { profile_id: string; source_id: string; role_title?: string }[];
}

export const emailEnabled = () => config.email.enabled;

let transport: Transporter | null = null;

function transporter(): Transporter {
  const e = config.email;
  transport ??= nodemailer.createTransport({
    host: e.host!,
    port: e.port,
    secure: e.port === 465,
    requireTLS: e.port !== 465 && !e.allowPlain,
    auth: e.user ? { user: e.user, pass: e.pass! } : undefined,
    connectionTimeout: 15_000,
    greetingTimeout: 15_000,
    socketTimeout: 30_000,
    disableFileAccess: true,
    disableUrlAccess: true,
  });
  return transport;
}

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
const oneLine = (s: string, max: number) => s.replace(/\s+/g, " ").trim().slice(0, max);
const PLATFORM: Record<string, string> = { claude: "Claude", chatgpt: "ChatGPT", preview: "Preview page" };

export function composeEnquiryMail(m: EnquiryMail) {
  const rows: [string, string][] = [
    ["Reference", m.reference],
    ["Name", m.name],
    ["Email", m.work_email],
    ["Company", m.company ?? "Not given"],
    ["Country", m.country ?? "Not given"],
    ["Came from", PLATFORM[m.source] ?? m.source],
    ["Received", new Date(m.received_at).toUTCString()],
  ];
  const people = m.profiles_requested.map((p) => `${p.profile_id}${p.role_title ? `, ${p.role_title}` : ""} (record ${p.source_id})`);
  const text = [
    `New hiring enquiry from ${m.name}. Reply to this email to answer them.`,
    "",
    ...rows.map(([k, v]) => `${k}: ${v}`),
    "",
    "What they need:",
    m.role_brief,
    "",
    people.length ? `Profiles they asked about:\n${people.map((p) => `- ${p}`).join("\n")}` : "No profiles were shortlisted.",
    "",
    "The buyer agreed to be contacted by Virtual Employee.",
  ].join("\n");
  const html = `<div style="font-family:Segoe UI,Arial,sans-serif;font-size:14px;color:#1f2328;max-width:640px">
<p>New hiring enquiry from <b>${esc(m.name)}</b>. Reply to this email to answer them.</p>
<table cellpadding="6" style="border-collapse:collapse">${rows.map(([k, v]) => `<tr><td style="color:#59636e">${esc(k)}</td><td>${esc(v)}</td></tr>`).join("")}</table>
<h3 style="font-size:15px;margin:18px 0 6px">What they need</h3>
<p style="white-space:pre-wrap;margin:0">${esc(m.role_brief)}</p>
<h3 style="font-size:15px;margin:18px 0 6px">Profiles they asked about</h3>
${people.length ? `<ul style="margin:0">${people.map((p) => `<li>${esc(p)}</li>`).join("")}</ul>` : "<p style=\"margin:0\">None shortlisted.</p>"}
<p style="color:#59636e;margin-top:18px">The buyer agreed to be contacted by Virtual Employee.</p></div>`;
  return {
    subject: oneLine(`Hiring enquiry ${m.reference}: ${m.role_brief}`, 120),
    text,
    html,
  };
}

/** Sends the enquiry. Throws with a short reason if the mail server refuses it. */
export async function sendEnquiryMail(m: EnquiryMail): Promise<void> {
  const e = config.email;
  const { subject, text, html } = composeEnquiryMail(m);
  await transporter().sendMail({
    from: { name: "VE hiring enquiries", address: e.from! },
    to: e.to,
    replyTo: { name: oneLine(m.name, 100), address: m.work_email },
    subject,
    text,
    html,
  });
}

/** For tests only. */
export function _resetMailer() {
  transport?.close();
  transport = null;
}
