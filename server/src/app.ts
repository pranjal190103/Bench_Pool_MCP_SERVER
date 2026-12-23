import { createMcpExpressApp } from "@modelcontextprotocol/sdk/server/express.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import type { Request, Response } from "express";
import { createHash, timingSafeEqual } from "node:crypto";
import { config } from "./config.js";
import { RateLimiter } from "./lib/ratelimit.js";
import { createVeServer, SERVER_VERSION } from "./server.js";
import { uiHtml } from "./ui.js";

const KNOWN_SOURCES = new Set(["claude", "chatgpt"]);

/** Platform tag for the CRM. Each listing points at /mcp?src=claude or /mcp?src=chatgpt. */
function sourceOf(req: Request): string {
  const src = String(req.query.src ?? "").toLowerCase();
  return KNOWN_SOURCES.has(src) ? src : "other";
}

/** Compares digests, so the time taken says nothing about how much of the key was right. */
function hasKey(req: Request): boolean {
  if (!config.accessKey) return true;
  const digest = (s: string) => createHash("sha256").update(s).digest();
  return typeof req.query.key === "string" && timingSafeEqual(digest(req.query.key), digest(config.accessKey));
}

export function createApp() {
  const app = createMcpExpressApp({ host: config.host, allowedHosts: config.allowedHosts });
  if (config.trustProxy) app.set("trust proxy", true);

  const limiter = new RateLimiter(config.limits.requestsPerMinutePerIp, 60_000);

  app.get("/health", (_req, res) => {
    res.json({ status: "ok", version: SERVER_VERSION, enquiry_sink: config.enquirySink, email: config.email.enabled });
  });

  // The in-chat UI opened as a normal page, for trying it without Claude. It calls /mcp on the same origin.
  app.get("/preview", (_req, res) => {
    res.type("html").send(uiHtml());
  });

  // Stateless Streamable HTTP: a fresh server and transport per request, no sessions to store.
  app.post("/mcp", async (req: Request, res: Response) => {
    const ip = req.ip ?? "unknown";
    if (!limiter.hit(ip)) {
      res.status(429).json({ jsonrpc: "2.0", error: { code: -32000, message: "Too many requests. Try again in a minute." }, id: null });
      return;
    }
    if (!hasKey(req)) {
      res.status(403).json({ jsonrpc: "2.0", error: { code: -32000, message: "This connector address is missing its access key." }, id: null });
      return;
    }
    const server = createVeServer({ ip, source: sourceOf(req) });
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
    res.on("close", () => {
      void transport.close();
      void server.close();
    });
    try {
      await server.connect(transport);
      await transport.handleRequest(req, res, req.body);
    } catch (err) {
      console.error("MCP request failed", err);
      if (!res.headersSent) res.status(500).json({ jsonrpc: "2.0", error: { code: -32603, message: "Internal server error" }, id: null });
    }
  });

  // Stateless mode has no server-initiated stream and no sessions to delete.
  const notAllowed = (_req: Request, res: Response) => {
    res.status(405).set("Allow", "POST").json({ jsonrpc: "2.0", error: { code: -32000, message: "Method not allowed." }, id: null });
  };
  app.get("/mcp", notAllowed);
  app.delete("/mcp", notAllowed);

  return app;
}
