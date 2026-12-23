import { useApp, useHostStyles } from "@modelcontextprotocol/ext-apps/react";
import { StrictMode, useMemo, useState } from "react";
import { createRoot } from "react-dom/client";
import { hostBridge, parseToolResult, previewBridge } from "./bridge";
import * as I from "./icons";
import { Studio } from "./Studio";
import "./styles.css";

/** Inside Claude or ChatGPT: the host sends the tool's input and result. */
function HostRoot() {
  const [result, setResult] = useState<{ isError: boolean; data: unknown } | null>(null);
  const [args, setArgs] = useState<Record<string, unknown> | undefined>();
  const { app, isConnected, error } = useApp({
    appInfo: { name: "virtual-employee-studio", version: "0.2.0" },
    capabilities: {},
    onAppCreated: (a) => {
      a.addEventListener("toolinput", (p) => setArgs(p.arguments as Record<string, unknown>));
      a.addEventListener("toolresult", (r) => setResult(parseToolResult(r)));
    },
  });
  useHostStyles(app, app?.getHostContext());
  const bridge = useMemo(() => (app ? hostBridge(app) : null), [app]);

  if (error) return <div className="banner banner-danger"><I.Alert /> Could not connect: {error.message}</div>;
  if (!isConnected || !bridge || !result) return <Skeleton />;
  if (result.isError) {
    return <div className="banner banner-danger"><I.Alert /> {(result.data as { message?: string })?.message ?? "The tool returned an error."}</div>;
  }
  return <Studio bridge={bridge} initial={result.data} initialArgs={args} />;
}

const EXAMPLES = ["I want a Python developer", "Someone to manage my Xero books", "Senior Java developer, US hours", "Video editor for YouTube", "AutoCAD technician"];

/** Opened directly in a browser from the local server: a stand-in for the chat that calls /mcp itself. */
function PreviewRoot() {
  const bridge = useMemo(() => previewBridge(), []);
  const [text, setText] = useState(EXAMPLES[0]);
  const [state, setState] = useState<{ id: number; data: unknown; args: Record<string, unknown> } | null>(null);
  const [loading, setLoading] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  async function find(request: string) {
    if (request.trim().length < 2) return;
    setText(request);
    setLoading(true);
    setErr(null);
    const args = { request: request.trim() };
    try {
      const res = await bridge.callTool("find_experts", args);
      if (res.isError) setErr(res.data.message);
      else setState({ id: Date.now(), data: res.data, args });
    } catch (e) {
      setErr(String(e));
    } finally {
      setLoading(false);
    }
  }

  return (
    <div className="preview-shell">
      <div className="preview-bar">
        <strong>Preview</strong> The card below is what Claude and ChatGPT show in the chat. This page calls the local server directly.
      </div>
      <form className="prompt" onSubmit={(e) => { e.preventDefault(); void find(text); }}>
        <input value={text} maxLength={500} onChange={(e) => setText(e.target.value)} aria-label="What are you looking for?" placeholder="I want a…" />
        <button className="btn btn-primary" disabled={loading || text.trim().length < 2}>
          {loading ? <span className="spinner" /> : <I.Search />} Find experts
        </button>
      </form>
      <div className="chips small">
        {EXAMPLES.map((x) => <button key={x} className="chip chip-button" onClick={() => void find(x)}>{x}</button>)}
      </div>
      {err && <div className="banner banner-danger"><I.Alert /> {err}</div>}
      {state ? <Studio key={state.id} bridge={bridge} initial={state.data} initialArgs={state.args} /> : loading && <Skeleton />}
    </div>
  );
}

function Skeleton() {
  return (
    <div className="card skeleton" aria-label="Loading">
      <div className="sk sk-sm" />
      <div className="sk sk-lg" />
      <div className="sk" />
      <div className="sk-grid">{Array.from({ length: 6 }, (_, i) => <div key={i} className="sk sk-box" />)}</div>
    </div>
  );
}

const inHost = window.parent !== window;
if (!inHost) {
  const dark = window.matchMedia?.("(prefers-color-scheme: dark)").matches;
  document.documentElement.setAttribute("data-theme", dark ? "dark" : "light");
  document.documentElement.style.colorScheme = dark ? "dark" : "light";
  // ?auto=find,shortlist,form or ?auto=find,brief clicks through the flow on load (handy for demos and screenshots).
  const steps = (new URLSearchParams(location.search).get("auto") ?? "").split(",").filter(Boolean);
  const selectors: Record<string, string> = {
    find: ".prompt .btn",
    shortlist: ".match .shortlist:not(.is-on)",
    brief: ".to-brief",
    form: ".request",
  };
  steps.reduce((delay, step) => {
    setTimeout(() => document.querySelector<HTMLButtonElement>(selectors[step])?.click(), delay);
    return delay + 700;
  }, 400);
}

createRoot(document.getElementById("root")!).render(<StrictMode>{inHost ? <HostRoot /> : <PreviewRoot />}</StrictMode>);
