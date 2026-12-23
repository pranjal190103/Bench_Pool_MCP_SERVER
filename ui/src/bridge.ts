import type { App } from "@modelcontextprotocol/ext-apps/react";

/**
 * What the UI needs from its surroundings. Inside Claude or ChatGPT this goes
 * through the MCP Apps host. In preview mode (the page opened directly in a
 * browser from the local server) it calls the server's /mcp endpoint itself.
 */
export interface Bridge {
  mode: "host" | "preview";
  callTool(name: string, args: Record<string, unknown>): Promise<{ isError: boolean; data: any }>;
  /** Posts a message into the chat as the user. Returns false when there is no chat. */
  sendMessage(text: string): Promise<boolean>;
  /** Tells the model about something the user did in the UI, without posting a message. */
  updateContext(text: string): Promise<void>;
  /** Opens a web page in a new tab. Inside a chat the host opens it, because the card's frame cannot. */
  openLink(url: string): Promise<boolean>;
}

export function parseToolResult(res: any): { isError: boolean; data: any } {
  let data = res?.structuredContent;
  if (!data) {
    const text = res?.content?.find((c: any) => c.type === "text")?.text;
    try {
      data = text ? JSON.parse(text) : {};
    } catch {
      data = { message: text };
    }
  }
  return { isError: Boolean(res?.isError), data };
}

export function hostBridge(app: App): Bridge {
  return {
    mode: "host",
    async callTool(name, args) {
      return parseToolResult(await app.callServerTool({ name, arguments: args }));
    },
    async sendMessage(text) {
      const r = await app.sendMessage({ role: "user", content: [{ type: "text", text }] });
      return !r?.isError;
    },
    async updateContext(text) {
      await app.updateModelContext({ content: [{ type: "text", text }] });
    },
    async openLink(url) {
      const r = await app.openLink({ url });
      return !r?.isError;
    },
  };
}

let rpcId = 1;
export function previewBridge(endpoint = `/mcp?src=preview&key=${encodeURIComponent(new URLSearchParams(location.search).get("key") ?? "")}`): Bridge {
  return {
    mode: "preview",
    async callTool(name, args) {
      const res = await fetch(endpoint, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          accept: "application/json, text/event-stream",
          "mcp-protocol-version": "2025-11-25",
        },
        body: JSON.stringify({ jsonrpc: "2.0", id: rpcId++, method: "tools/call", params: { name, arguments: args } }),
      });
      const body = await res.json();
      if (body.error) return { isError: true, data: { error_code: "rpc_error", message: body.error.message } };
      return parseToolResult(body.result);
    },
    async sendMessage() {
      return false;
    },
    async updateContext() {},
    async openLink(url) {
      return window.open(url, "_blank", "noopener,noreferrer") !== null;
    },
  };
}
