import { existsSync, readFileSync, statSync } from "node:fs";
import { resolve } from "node:path";
import { config } from "./config.js";

/**
 * The in-chat UI (an MCP App). It is built from ../ui into public/studio.html
 * and served as one self-contained HTML resource. Hosts that support MCP Apps
 * (Claude, ChatGPT) render it in a sandboxed iframe next to the tool result;
 * other clients ignore it and use the tool's text result.
 */
export const UI_URI = "ui://virtual-employee/studio.html";
export const UI_MIME = "text/html;profile=mcp-app";
export const UI_FILE = resolve(process.env.UI_FILE ?? "./public/studio.html");

/** Tool _meta that points a tool at the UI. Sets the current key and the legacy one older hosts read. */
export const UI_TOOL_META = { ui: { resourceUri: UI_URI }, "ui/resourceUri": UI_URI };

/** Resource _meta. The UI loads profile photos from VE's photo store and nothing else from the network. */
export const UI_RESOURCE_META = { ui: { prefersBorder: false, csp: { resourceDomains: [config.bench.photoOrigin] } } };

const FALLBACK = `<!doctype html><meta charset="utf-8"><body style="font-family:system-ui;padding:16px">
The Virtual Employee UI has not been built. Run <code>npm run build</code> in the ui folder.</body>`;

let cache: { mtimeMs: number; html: string } | null = null;

/** Reads the built UI, re-reading when the file changes so `npm run watch` in ui/ is picked up. */
export function uiHtml(): string {
  if (!existsSync(UI_FILE)) return FALLBACK;
  const { mtimeMs } = statSync(UI_FILE);
  if (!cache || cache.mtimeMs !== mtimeMs) cache = { mtimeMs, html: readFileSync(UI_FILE, "utf8") };
  return cache.html;
}
