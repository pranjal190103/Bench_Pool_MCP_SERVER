import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

/** KEY=value lines. Blank lines, lines of spaces and # comments are skipped; quotes around a value are removed. */
export function readEnvFile(text: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const line of text.replace(/^\uFEFF/, "").split(/\r?\n/)) {
    const m = line.match(/^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/);
    if (!m) continue;
    const q = m[2].match(/^(["'])(.*)\1$/);
    out[m[1]] = q ? q[2] : m[2].replace(/\s+#.*$/, "");
  }
  return out;
}

// Settings from C:\VE\Talent-Poc\.env (two folders above this file, in src or dist), then server/.env.
// A variable already set in the environment wins.
for (const file of [fileURLToPath(new URL("../../.env", import.meta.url)), fileURLToPath(new URL("../.env", import.meta.url))]) {
  if (!existsSync(file)) continue;
  for (const [k, v] of Object.entries(readEnvFile(readFileSync(file, "utf8")))) if (process.env[k] === undefined) process.env[k] = v;
}

const env = process.env;

export const config = {
  port: Number(env.PORT ?? 3000),
  /** 127.0.0.1 for local work. Use 0.0.0.0 with ALLOWED_HOSTS behind a proxy. */
  host: env.HOST ?? "127.0.0.1",
  allowedHosts: env.ALLOWED_HOSTS ? env.ALLOWED_HOSTS.split(",").map((h) => h.trim()) : undefined,
  /** Set when running behind a load balancer so req.ip is the client's address. */
  trustProxy: env.TRUST_PROXY === "true",
  /** When set, /mcp answers only requests whose address ends with ?key=<this>. Use it on any public link that serves real profiles. */
  accessKey: env.ACCESS_KEY || null,
  dataDir: resolve(env.DATA_DIR ?? "./data"),
  /** SQLite file holding the expert profiles. */
  talentDb: resolve(env.TALENT_DB ?? join(env.DATA_DIR ?? "./data", "talent.db")),
  /** VE Bench Pool API. With a key, the server loads bench profiles itself and refreshes them. */
  bench: {
    url: env.BENCH_POOL_API_URL || "https://d4u8k6edt3njs.cloudfront.net/api/public-ppc/",
    key: env.BP_API_KEY || null,
    refreshMinutes: Number(env.BENCH_REFRESH_MINUTES ?? 30),
    includeAssigned: env.BENCH_INCLUDE_ASSIGNED === "true",
    /** Photos are shown only from this address, which the card is allowed to load images from. */
    photoOrigin: env.BENCH_PHOTO_ORIGIN || "https://nmprofiles.s3.amazonaws.com",
  },
  /** Invented samples are served until a real profile is published. Set SERVE_SAMPLES=false in production so they never are. */
  serveSamples: env.SERVE_SAMPLES !== "false",
  /**
   * Emails each enquiry. On when ENQUIRY_EMAIL_TO and SMTP_HOST are set, with SMTP_USER and SMTP_PASS
   * (or SMTP_AUTH=none for a relay that needs no sign-in).
   */
  email: (() => {
    const to = (env.ENQUIRY_EMAIL_TO ?? "").split(",").map((a) => a.trim()).filter(Boolean);
    const host = env.SMTP_HOST || null;
    const user = env.SMTP_USER || null;
    const pass = env.SMTP_PASS || null;
    const noAuth = env.SMTP_AUTH === "none";
    return {
      enabled: to.length > 0 && !!host && (noAuth || (!!user && !!pass)),
      to,
      host,
      port: Number(env.SMTP_PORT || 587),
      user: noAuth ? null : user,
      pass: noAuth ? null : pass,
      from: env.SMTP_FROM || user || to[0] || null,
      /** Only for a local test mail server: allows sending without TLS. */
      allowPlain: env.SMTP_ALLOW_PLAIN === "true",
    };
  })(),
  /** Where the card's Start a trial button goes. */
  trialUrl: env.TRIAL_URL || "https://trials.virtualemployee.com/trial-setup",
  /** "test" writes enquiries to a local file and never reaches sales. "crm" is not built yet. */
  enquirySink: (env.ENQUIRY_SINK ?? "test") as "test" | "crm",
  auditLog: env.AUDIT_LOG !== "false",
  limits: {
    requestsPerMinutePerIp: Number(env.RATE_RPM ?? 120),
    enquiriesPerHourPerIp: Number(env.RATE_ENQ_IP_HOUR ?? 5),
    enquiriesPerDayPerEmail: Number(env.RATE_ENQ_EMAIL_DAY ?? 3),
  },
};
