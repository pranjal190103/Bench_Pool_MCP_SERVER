import { createHash } from "node:crypto";
import { appendFile, mkdir } from "node:fs/promises";
import { join } from "node:path";
import { config } from "../config.js";

/**
 * Tool-call log. It records what happened, never what was said: no brief
 * text, names or raw email addresses (the guide's rule on logging).
 */
export interface AuditEntry {
  tool: string;
  source: string;
  ok: boolean;
  ms: number;
  error_code?: string;
  reference?: string;
  email_hash?: string;
}

export function hashEmail(email: string): string {
  return createHash("sha256").update(email.trim().toLowerCase()).digest("hex").slice(0, 16);
}

export async function audit(entry: AuditEntry): Promise<void> {
  if (!config.auditLog) return;
  try {
    await mkdir(config.dataDir, { recursive: true });
    await appendFile(join(config.dataDir, "audit.jsonl"), JSON.stringify({ ts: new Date().toISOString(), ...entry }) + "\n");
  } catch (err) {
    console.error("audit log write failed", err);
  }
}
