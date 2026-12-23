import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";

process.env.DATA_DIR = mkdtempSync(join(tmpdir(), "ve-mcp-http-"));
process.env.RATE_RPM = "5";

const { createApp } = await import("../src/app.js");
const { Client } = await import("@modelcontextprotocol/sdk/client/index.js");
const { StreamableHTTPClientTransport } = await import("@modelcontextprotocol/sdk/client/streamableHttp.js");

let base: string;
let close: () => void;

before(async () => {
  const server = createApp().listen(0, "127.0.0.1");
  await new Promise((r) => server.once("listening", r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  close = () => server.close();
});

after(() => close());

test("health check answers", async () => {
  const res = await fetch(`${base}/health`);
  assert.equal(res.status, 200);
  assert.equal((await res.json()).status, "ok");
});

test("an MCP client connects over Streamable HTTP and calls a tool", async () => {
  const client = new Client({ name: "http-test", version: "0" });
  await client.connect(new StreamableHTTPClientTransport(new URL(`${base}/mcp?src=chatgpt`)));
  const { tools } = await client.listTools();
  assert.equal(tools.length, 6);
  const res = (await client.callTool({ name: "search_roles", arguments: { query: "video editor for YouTube" } })) as any;
  assert.equal(res.structuredContent.results[0].role_id, "video-editor");
  await client.close();
});

test("preview page serves the UI", async () => {
  const res = await fetch(`${base}/preview`);
  assert.equal(res.status, 200);
  assert.match(res.headers.get("content-type") ?? "", /text\/html/);
});

test("GET /mcp is refused in stateless mode", async () => {
  const res = await fetch(`${base}/mcp`);
  assert.equal(res.status, 405);
});

test("per-IP rate limit returns 429", async () => {
  let last = 0;
  for (let i = 0; i < 8; i++) {
    const res = await fetch(`${base}/mcp`, {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json, text/event-stream" },
      body: JSON.stringify({ jsonrpc: "2.0", id: i, method: "ping" }),
    });
    last = res.status;
  }
  assert.equal(last, 429);
});
