import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

process.env.DATA_DIR = mkdtempSync(join(tmpdir(), "ve-mcp-key-"));
process.env.ACCESS_KEY = "right-key";
const { createApp } = await import("../src/app.js");

test("with ACCESS_KEY set, only the right key gets an answer", async () => {
  const server = createApp().listen(0, "127.0.0.1");
  await new Promise((r) => server.once("listening", r));
  const status = async (query: string) =>
    (await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/mcp${query}`, {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json, text/event-stream" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "ping" }),
    })).status;
  try {
    assert.deepEqual([await status("?src=claude"), await status("?key=wrong"), await status("?key=right-key&key=x"), await status("?src=claude&key=right-key")], [403, 403, 403, 200]);
  } finally {
    server.close();
  }
});
