import { useEffect, useRef, useState } from "react";
import type { Bridge } from "./bridge";
import * as I from "./icons";
import {
  isBrief,
  isEnquiry,
  isMatches,
  type BriefResult,
  type EnquiryResult,
  type MatchResult,
  type Origin,
  type ToolError,
  ExpertMatch,
} from "./types";

interface StudioProps {
  bridge: Bridge;
  /** structuredContent of the tool result the host showed this view for. */
  initial: unknown;
  /** Arguments of that tool call, so the brief can be rebuilt with a different role. */
  initialArgs?: Record<string, unknown>;
}

export function Studio({ bridge, initial, initialArgs }: StudioProps) {
  const [brief, setBrief] = useState<BriefResult | null>(isBrief(initial) ? initial : null);
  const [briefArgs, setBriefArgs] = useState<Record<string, unknown> | undefined>(initialArgs);
  const [matches, setMatches] = useState<MatchResult | null>(isMatches(initial) ? initial : null);
  const [enquiry, setEnquiry] = useState<EnquiryResult | null>(isEnquiry(initial) ? initial : null);
  const [showForm, setShowForm] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  /** Profile codes the user shortlisted. */
  const [picked, setPicked] = useState<string[]>([]);
  /** Whichever the assistant opened first stays on top. */
  const expertsFirst = isMatches(initial);
  const matchesRef = useRef<HTMLDivElement>(null);
  const briefRef = useRef<HTMLDivElement>(null);
  const formRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (isBrief(initial)) setBrief(initial);
    if (isMatches(initial)) setMatches(initial);
    if (isEnquiry(initial)) setEnquiry(initial);
    setBriefArgs(initialArgs);
  }, [initial, initialArgs]);

  async function run<T>(label: string, fn: () => Promise<T>): Promise<T | undefined> {
    setBusy(label);
    setError(null);
    try {
      return await fn();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(null);
    }
  }

  async function findExperts(args: Record<string, unknown>, scroll = false) {
    const res = await run("matches", () => bridge.callTool("find_experts", args));
    if (!res) return;
    if (res.isError) return setError((res.data as ToolError).message);
    const d = res.data as MatchResult;
    setMatches(d);
    setPicked((p) => p.filter((id) => d.matches.some((m) => m.profile_id === id)));
    await bridge.updateContext(
      `The user searched in the card. Now showing ${d.matches.length} of ${d.total_found}: ${d.matches.map((m) => `${m.profile_id}${m.employee_id ? `/${m.employee_id}` : ""} (${m.role_title}, ${m.fit}, ${m.fit_score})`).join(", ") || "none"}.` +
        (d.sample_data ? " These are invented sample profiles." : ""),
    );
    if (scroll) requestAnimationFrame(() => matchesRef.current?.scrollIntoView({ behavior: "smooth", block: "start" }));
  }

  /** Opens VE's trial setup page, and tells the assistant which profile the buyer wants to try. */
  async function startTrial(m: ExpertMatch) {
    const url = matches?.trial_url;
    if (!url) return;
    const opened = await bridge.openLink(url).catch(() => false);
    if (!opened) return setError(`Couldn't open the trial page. Open ${url} in your browser.`);
    await bridge.updateContext(`The user opened the trial setup page for ${m.profile_id}${m.employee_id ? ` (employee ID ${m.employee_id})` : ""}, ${m.role_title}.`).catch(() => {});
  }

  /** From the brief: use the catalogue role if there is one, otherwise the buyer's own words. */
  function findForBrief() {
    if (!brief) return;
    const b = brief.brief;
    void findExperts(
      {
        ...(b.role_id ? { role_id: b.role_id } : { request: `${b.job_title}. ${b.need_summary}`.slice(0, 500) }),
        ...(b.must_have_skills.length ? { skills: b.must_have_skills } : {}),
        ...(b.seniority ? { seniority: b.seniority.level } : {}),
        ...(b.timezone ? { timezone: b.timezone } : {}),
        ...(b.industry ? { industry: b.industry } : {}),
        limit: 5,
      },
      true,
    );
  }

  /** From the profiles: turn the request into a full brief. */
  async function writeBrief() {
    if (!matches) return;
    const c = matches.criteria;
    const args = {
      need: matches.request && matches.request.length >= 10 ? matches.request : `Looking for: ${matches.request ?? c.role ?? c.skills.join(", ")}`,
      ...(c.role_id ? { role_id: c.role_id } : {}),
      ...(c.skills.length ? { must_have_skills: c.skills } : {}),
      ...(c.seniority ? { seniority: c.seniority } : {}),
      ...(c.timezone ? { timezone: c.timezone } : {}),
      ...(c.industry ? { industry: c.industry } : {}),
    };
    const res = await run("brief", () => bridge.callTool("build_role_brief", args));
    if (!res) return;
    if (res.isError) return setError((res.data as ToolError).message);
    setBrief(res.data);
    setBriefArgs(args);
    requestAnimationFrame(() => briefRef.current?.scrollIntoView({ behavior: "smooth", block: "start" }));
  }

  async function switchRole(role_id: string) {
    if (!brief) return;
    const need = (briefArgs?.need as string) ?? brief.brief.need_summary;
    const args = { ...(briefArgs ?? {}), need, role_id };
    delete (args as Record<string, unknown>).job_title;
    const res = await run("brief", () => bridge.callTool("build_role_brief", args));
    if (!res) return;
    if (res.isError) return setError((res.data as ToolError).message);
    setBrief(res.data);
    setBriefArgs(args);
    setMatches(null);
  }

  function openForm() {
    setShowForm(true);
    requestAnimationFrame(() => formRef.current?.scrollIntoView({ behavior: "smooth", block: "start" }));
  }

  const briefCard = brief && (
    <div ref={briefRef}>
      <BriefCard
        data={brief}
        bridge={bridge}
        busy={busy}
        onFindMatches={findForBrief}
        onSwitchRole={switchRole}
        onSend={openForm}
        sent={!!enquiry}
      />
    </div>
  );
  const experts = matches && (
    <div ref={matchesRef}>
      <ExpertsPanel
        data={matches}
        busy={busy}
        picked={picked}
        onPick={(id) => setPicked((p) => (p.includes(id) ? p.filter((x) => x !== id) : [...p, id]))}
        onSearch={findExperts}
        onRequest={enquiry ? undefined : openForm}
        onBrief={brief ? undefined : writeBrief}
        onTrial={startTrial}
        onOpenLink={(url) => void bridge.openLink(url).catch(() => false)}
      />
    </div>
  );

  return (
    <div className="studio" aria-busy={busy !== null}>
      {error && (
        <div className="banner banner-danger" role="alert">
          <I.Alert /> <span>{error}</span>
          <button className="link" onClick={() => setError(null)}>Dismiss</button>
        </div>
      )}

      {expertsFirst ? <>{experts}{briefCard}</> : <>{briefCard}{experts}</>}

      {showForm && !enquiry && (brief || matches) && (
        <div ref={formRef}>
          <EnquiryForm
            briefText={enquiryText(brief, matches, picked)}
            profileIds={picked}
            bridge={bridge}
            onCancel={() => setShowForm(false)}
            onSent={(r) => {
              setEnquiry(r);
              setShowForm(false);
            }}
          />
        </div>
      )}

      {enquiry && <EnquirySent data={enquiry} />}

      {!brief && !matches && !enquiry && <div className="empty">Nothing to show yet.</div>}
    </div>
  );
}

/* ───────────────────────── Brief ───────────────────────── */

const SENIORITY_LABEL = { junior: "Junior", mid: "Mid-level", senior: "Senior" } as const;

function OriginTag({ origin }: { origin?: Origin }) {
  if (!origin || origin === "provided") return null;
  return <span className={`origin origin-${origin}`} title={origin === "inferred" ? "Read from your description" : "Suggested, please confirm"}>{origin}</span>;
}

function Meta({ icon, label, value, origin }: { icon: React.ReactNode; label: string; value: string | null; origin?: Origin }) {
  return (
    <div className={`meta ${value ? "" : "meta-empty"}`}>
      <div className="meta-label">{icon}{label}</div>
      <div className="meta-value">
        {value ?? "Not set"} {value && <OriginTag origin={origin} />}
      </div>
    </div>
  );
}

function BriefCard({
  data,
  bridge,
  busy,
  onFindMatches,
  onSwitchRole,
  onSend,
  sent,
}: {
  data: BriefResult;
  bridge: Bridge;
  busy: string | null;
  onFindMatches: () => void;
  onSwitchRole: (id: string) => void;
  onSend: () => void;
  sent: boolean;
}) {
  const b = data.brief;
  const o = b.field_origin;
  const [answers, setAnswers] = useState<Record<number, string>>({});
  const [answersSent, setAnswersSent] = useState(false);
  const [copied, setCopied] = useState(false);
  const answered = Object.entries(answers).filter(([, v]) => v.trim());

  async function copy() {
    try {
      await navigator.clipboard.writeText(data.brief_text);
    } catch {
      const ta = document.createElement("textarea");
      ta.value = data.brief_text;
      document.body.appendChild(ta);
      ta.select();
      document.execCommand("copy");
      ta.remove();
    }
    setCopied(true);
    setTimeout(() => setCopied(false), 1800);
  }

  async function sendAnswers() {
    const lines = answered.map(([i, v]) => `- ${data.open_questions[Number(i)]} ${v.trim()}`);
    const ok = await bridge.sendMessage(`Here are my answers for the role brief. Please update it:\n${lines.join("\n")}`);
    if (ok) setAnswersSent(true);
  }

  return (
    <section className="card brief">
      <header className="brief-head">
        <div className="eyebrow">
          <I.Sparkle /> Role brief {b.role_title && b.role_title !== b.job_title && <span className="dot-sep">{b.role_title}</span>}
        </div>
        <h1>{b.job_title}</h1>
        <p className="need">{b.need_summary}</p>
        {data.other_possible_roles.length > 0 && (
          <div className="alt-roles">
            <span>Not quite right? Try</span>
            {data.other_possible_roles.map((r) => (
              <button key={r.role_id} className="chip chip-button" disabled={busy !== null} onClick={() => onSwitchRole(r.role_id)}>
                {r.title}
              </button>
            ))}
          </div>
        )}
      </header>

      <div className="meta-grid">
        <Meta icon={<I.Briefcase />} label="Experience" value={b.seniority ? `${SENIORITY_LABEL[b.seniority.level]} · ${b.seniority.years}` : null} origin={o.seniority} />
        <Meta icon={<I.Clock />} label="Engagement" value={b.engagement_model?.name ?? null} origin={o.engagement_model} />
        <Meta icon={<I.Globe />} label="Hours overlap" value={b.timezone} origin={o.timezone} />
        <Meta icon={<I.Calendar />} label="Start" value={b.start_date} origin={b.start_date ? "provided" : undefined} />
        <Meta icon={<I.Building />} label="Industry" value={b.industry} origin={o.industry} />
        <Meta icon={<I.Users />} label="Team" value={b.team_context} />
      </div>

      <div className="section">
        <h2>Skills <OriginTag origin={o.must_have_skills} /></h2>
        <div className="chips">
          {b.must_have_skills.map((s) => (
            <span key={s} className="chip chip-solid">{s}</span>
          ))}
          {b.nice_to_have_skills.map((s) => (
            <span key={s} className="chip chip-outline" title="Nice to have">{s}</span>
          ))}
        </div>
        <div className="legend">
          <span><i className="sw sw-solid" /> Must-have</span>
          <span><i className="sw sw-outline" /> Nice to have</span>
        </div>
      </div>

      {b.responsibilities.length > 0 && (
        <div className="section">
          <h2>Responsibilities <OriginTag origin={o.responsibilities} /></h2>
          <ul className="ticks">
            {b.responsibilities.map((r) => (
              <li key={r}><I.Check className="tick" />{r}</li>
            ))}
          </ul>
        </div>
      )}

      {(data.warnings.length > 0 || data.sensitive_data.length > 0) && (
        <div className="banner banner-warning">
          <I.Alert />
          <div>
            {data.sensitive_data.map((s) => <p key={s.category}>{s.message} Please remove it.</p>)}
            {data.warnings.map((w) => <p key={w}>{w}</p>)}
          </div>
        </div>
      )}

      {data.open_questions.length > 0 && (
        <div className="section questions">
          <h2>To sharpen this brief</h2>
          <ol>
            {data.open_questions.slice(0, 5).map((q, i) => (
              <li key={q}>
                <label htmlFor={`q${i}`}>{q}</label>
                {bridge.mode === "host" && (
                  <input
                    id={`q${i}`}
                    placeholder="Your answer (optional)"
                    value={answers[i] ?? ""}
                    disabled={answersSent}
                    onChange={(e) => setAnswers({ ...answers, [i]: e.target.value })}
                  />
                )}
              </li>
            ))}
          </ol>
          {bridge.mode === "host" && (
            <button className="btn btn-ghost" disabled={!answered.length || answersSent} onClick={sendAnswers}>
              <I.Message /> {answersSent ? "Answers sent to chat" : `Send ${answered.length || ""} answer${answered.length === 1 ? "" : "s"} to chat`}
            </button>
          )}
        </div>
      )}

      <footer className="actions">
        <button className="btn btn-primary" onClick={onFindMatches} disabled={busy !== null}>
          {busy === "matches" ? <span className="spinner" /> : <I.Search />} Find matching experts
        </button>
        <button className="btn btn-secondary" onClick={copy}>
          {copied ? <I.Check /> : <I.Copy />} {copied ? "Copied" : "Copy brief"}
        </button>
        <button className="btn btn-secondary" onClick={onSend} disabled={sent}>
          <I.Send /> {sent ? "Sent" : "Send to Virtual Employee"}
        </button>
      </footer>
    </section>
  );
}

/* ───────────────────────── Matches ───────────────────────── */

function ScoreRing({ score, fit }: { score: number; fit: string }) {
  const r = 22;
  const c = 2 * Math.PI * r;
  return (
    <div className={`ring ring-${fit}`} aria-label={`Fit score ${score} out of 100`}>
      <svg width="56" height="56" viewBox="0 0 56 56">
        <circle cx="28" cy="28" r={r} className="ring-track" />
        <circle cx="28" cy="28" r={r} className="ring-fill" strokeDasharray={`${(score / 100) * c} ${c}`} transform="rotate(-90 28 28)" />
      </svg>
      <span>{score}</span>
    </div>
  );
}

const LEVELS = [["any", "Any experience"], ["junior", "1–3 years"], ["mid", "3–6 years"], ["senior", "6+ years"]] as const;
const ZONES = ["UK", "US Eastern", "US Pacific", "Australia"];

/** A profile photo. Hidden if it fails to load, so a broken image never shows. */
function Photo({ src }: { src: string }) {
  const [ok, setOk] = useState(true);
  if (!ok) return null;
  return <img className="avatar" src={src} alt="" width={44} height={44} loading="lazy" referrerPolicy="no-referrer" onError={() => setOk(false)} />;
}

function ExpertsPanel({
  data,
  busy,
  picked,
  onPick,
  onSearch,
  onRequest,
  onBrief,
  onTrial,
  onOpenLink,
}: {
  data: MatchResult;
  busy: string | null;
  picked: string[];
  onPick: (id: string) => void;
  onSearch: (args: Record<string, unknown>) => void;
  onRequest?: () => void;
  onBrief?: () => void;
  onTrial?: (m: ExpertMatch) => void;
  onOpenLink?: (url: string) => void;
}) {
  const c = data.criteria;
  const loading = busy === "matches";
  const what = c.role ?? (c.skills.length ? c.skills.join(", ") : data.request ?? "your request");

  /** Repeats the search with one filter changed. */
  function search(change: { seniority?: string; timezone?: string; available_now?: boolean; limit?: number }) {
    onSearch({
      ...(data.request ? { request: data.request } : {}),
      ...(!data.request && c.role_id ? { role_id: c.role_id } : {}),
      ...(c.skills.length ? { skills: c.skills } : {}),
      ...(c.industry ? { industry: c.industry } : {}),
      seniority: c.seniority ?? "any",
      timezone: c.timezone ?? "any",
      available_now: c.available_now,
      limit: 5,
      ...change,
    });
  }

  const zones = c.timezone && !ZONES.includes(c.timezone) ? [c.timezone, ...ZONES] : ZONES;
  return (
    <section className="card matches">
      <header className="matches-head">
        <div>
          <div className="eyebrow"><I.Users /> Virtual Employee experts</div>
          <h2 className="h-lg">{data.total_found ? `${data.total_found} ${data.total_found === 1 ? "match" : "matches"} for ${what}` : `No match for ${what}`}</h2>
        </div>
        {data.sample_data && <span className="badge badge-sample">Sample data</span>}
      </header>
      <p className="muted small">
        {data.sample_data
          ? "These profiles are invented for this demo. A VE account manager shares real, screened résumés after an enquiry."
          : "Live profiles from Virtual Employee's bench. Start a trial, or shortlist people and request their full résumés."}
      </p>

      <div className="filters">
        <select aria-label="Experience" value={c.seniority ?? "any"} disabled={loading} onChange={(e) => search({ seniority: e.target.value })}>
          {LEVELS.map(([v, label]) => <option key={v} value={v}>{label}</option>)}
        </select>
        <select aria-label="Working hours" value={c.timezone ?? "any"} disabled={loading} onChange={(e) => search({ timezone: e.target.value })}>
          <option value="any">Any working hours</option>
          {zones.map((z) => <option key={z} value={z}>{z} hours</option>)}
        </select>
        <label className="check">
          <input type="checkbox" checked={c.available_now} disabled={loading} onChange={(e) => search({ available_now: e.target.checked })} />
          Available now
        </label>
        {loading && <span className="spinner" />}
      </div>

      {data.matches.length === 0 && <p className="empty">Nobody listed fits right now. Loosen the filters, or tell Virtual Employee what you need and an account manager will look further.</p>}

      <div className={`match-list ${loading ? "is-loading" : ""}`}>
        {data.matches.map((m, i) => {
          const on = picked.includes(m.profile_id);
          const others = m.skills.filter((s) => !m.skills_matched.includes(s)).slice(0, 5);
          return (
            <article key={m.profile_id} className={`match ${on ? "match-on" : ""}`} style={{ animationDelay: `${i * 60}ms` }}>
              <ScoreRing score={m.fit_score} fit={m.fit} />
              <div className="match-body">
                <div className="match-title">
                  <div className="who">
                    {m.photo_url && <Photo src={m.photo_url} />}
                    <div className="who-text">
                      <h3>{m.name ?? m.headline}</h3>
                      {(m.employee_id || m.email) && (
                        <span className="emp">
                          {m.employee_id && <>Employee ID <b>{m.employee_id}</b></>}
                          {m.employee_id && m.email && " · "}
                          {m.email && <button type="button" className="email-link" title={`Email ${m.email}`} onClick={() => onOpenLink?.(`mailto:${m.email}`)}>{m.email}</button>}
                        </span>
                      )}
                    </div>
                  </div>
                  <span className={`fit fit-${m.fit}`}>{m.fit} fit</span>
                </div>
                <div className="match-meta">
                  <span>{m.role_title}</span>
                  {m.years_experience !== null && <span>{m.years_experience} yrs</span>}
                  <span className={m.availability.startsWith("Available now") ? "ok" : ""}>{m.availability}</span>
                  {m.shift ? <span>Shift {m.shift}</span> : m.timezones.length > 0 && <span>{m.timezones.join(", ")} hours</span>}
                </div>
                <div className="chips small">
                  {m.skills_matched.map((s) => <span key={s} className="chip chip-ok"><I.Check />{s}</span>)}
                  {others.map((s) => <span key={s} className="chip">{s}</span>)}
                  {m.skills_missing.map((s) => <span key={s} className="chip chip-miss">{s}</span>)}
                </div>
                {(m.reasons.length > 1 || m.gaps.length > 0) && (
                  <ul className="reasons">
                    {/* The job title and skills are already visible above. */}
                    {m.reasons.filter((r) => !/^(Works as:|Has \d+ of)/.test(r)).map((r) => <li key={r} className="pro"><I.Check />{r}</li>)}
                    {m.gaps.map((g) => <li key={g} className="con"><I.Alert />{g}</li>)}
                  </ul>
                )}
                {m.highlights.length > 0 && <p className="highlight">{m.highlights[0]}</p>}
                <div className="match-foot">
                  <span className="muted small">{m.profile_id}</span>
                  <div className="foot-actions">
                  {onTrial && data.trial_url && (
                    <button className="btn btn-sm trial" onClick={() => onTrial(m)}>
                      <I.External /> Start a trial
                    </button>
                  )}
                  {onRequest && (
                    <button className={`btn btn-sm shortlist ${on ? "is-on" : ""}`} aria-pressed={on} onClick={() => onPick(m.profile_id)}>
                      {on ? <I.Check /> : <I.Plus />} {on ? "Shortlisted" : "Shortlist"}
                    </button>
                  )}
                  </div>
                </div>
              </div>
            </article>
          );
        })}
      </div>

      <footer className="actions">
        {onRequest && (
          <button className="btn btn-primary request" onClick={onRequest}>
            <I.Send /> {data.matches.length === 0 ? "Tell VE what you need" : picked.length ? `Request ${picked.length} résumé${picked.length === 1 ? "" : "s"}` : "Request résumés"}
          </button>
        )}
        {data.total_found > data.matches.length && data.matches.length < 10 && (
          <button className="btn btn-secondary" disabled={loading} onClick={() => search({ limit: 10 })}>Show more</button>
        )}
        {onBrief && <button className="btn btn-secondary to-brief" disabled={busy !== null} onClick={onBrief}><I.Sparkle /> Write a job brief</button>}
      </footer>
    </section>
  );
}

/** What gets sent: the brief if there is one, otherwise the search itself, plus the shortlist. */
function enquiryText(brief: BriefResult | null, matches: MatchResult | null, picked: string[]): string {
  const lines: string[] = [];
  if (brief) lines.push(brief.brief_text);
  else if (matches) {
    const c = matches.criteria;
    if (matches.request) lines.push(`Request: ${matches.request}`);
    if (c.role) lines.push(`Role: ${c.role}`);
    if (c.skills.length) lines.push(`Skills: ${c.skills.join(", ")}`);
    if (c.seniority) lines.push(`Experience: ${c.seniority} (${LEVELS.find(([v]) => v === c.seniority)![1]})`);
    if (c.timezone) lines.push(`Working hours: ${c.timezone}`);
    if (c.available_now) lines.push("Start: as soon as possible");
  }
  const chosen = matches?.matches.filter((m) => picked.includes(m.profile_id)) ?? [];
  lines.push(chosen.length ? `Please share résumés for:\n${chosen.map((m) => `- ${m.profile_id}: ${m.headline}`).join("\n")}` : "Please share résumés that fit.");
  const tail = `\n${lines.pop()}`;
  return lines.join("\n").slice(0, 2000 - tail.length) + tail;
}

/* ───────────────────────── Enquiry ───────────────────────── */

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

function EnquiryForm({ briefText, profileIds, bridge, onCancel, onSent }: { briefText: string; profileIds: string[]; bridge: Bridge; onCancel: () => void; onSent: (r: EnquiryResult) => void }) {
  const [f, setF] = useState({ name: "", work_email: "", company: "", country: "" });
  const [consent, setConsent] = useState(false);
  const [touched, setTouched] = useState(false);
  const [sending, setSending] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  const emailOk = EMAIL_RE.test(f.work_email.trim());
  const valid = f.name.trim().length > 0 && emailOk && consent;

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setTouched(true);
    if (!valid) return;
    setSending(true);
    setErr(null);
    try {
      const res = await bridge.callTool("submit_hiring_enquiry", {
        name: f.name.trim(),
        work_email: f.work_email.trim(),
        ...(f.company.trim() ? { company: f.company.trim() } : {}),
        ...(f.country.trim() ? { country: f.country.trim() } : {}),
        role_brief: briefText,
        ...(profileIds.length ? { profile_ids: profileIds } : {}),
        consent_to_contact: true,
      });
      if (res.isError) {
        setErr((res.data as ToolError).message ?? "The enquiry could not be sent.");
        return;
      }
      onSent(res.data);
      await bridge.updateContext(
        `The user sent the request to Virtual Employee using the form. Reference ${res.data.reference}${res.data.test_mode ? " (test mode: not delivered to sales)" : ""}. Do not send it again.`,
      );
    } catch (e2) {
      setErr(e2 instanceof Error ? e2.message : String(e2));
    } finally {
      setSending(false);
    }
  }

  const field = (key: keyof typeof f, label: string, opts: { type?: string; required?: boolean; placeholder?: string; autoComplete?: string } = {}) => {
    const invalid = touched && ((opts.required && !f[key].trim()) || (key === "work_email" && !emailOk));
    return (
      <label className={`field ${invalid ? "field-invalid" : ""}`}>
        <span>{label}{opts.required ? "" : <em> optional</em>}</span>
        <input
          type={opts.type ?? "text"}
          value={f[key]}
          placeholder={opts.placeholder}
          autoComplete={opts.autoComplete}
          maxLength={key === "work_email" ? 254 : 150}
          onChange={(e) => setF({ ...f, [key]: e.target.value })}
        />
        {invalid && <small>{key === "work_email" ? "Enter a valid work email" : "Required"}</small>}
      </label>
    );
  };

  return (
    <section className="card enquiry">
      <header>
        <div className="eyebrow"><I.Send /> Send to Virtual Employee</div>
        <h2 className="h-lg">{profileIds.length ? `Get ${profileIds.length} résumé${profileIds.length === 1 ? "" : "s"}` : "Get screened résumés"}</h2>
        <p className="muted small">An account manager will reply by email. Only the details below and your request are sent, never this chat.</p>
      </header>

      <form onSubmit={submit} noValidate>
        <div className="form-grid">
          {field("name", "Your name", { required: true, autoComplete: "name" })}
          {field("work_email", "Work email", { type: "email", required: true, placeholder: "you@company.com", autoComplete: "email" })}
          {field("company", "Company", { autoComplete: "organization" })}
          {field("country", "Country", { autoComplete: "country-name" })}
        </div>

        <details className="preview">
          <summary>Request that will be sent</summary>
          <pre>{briefText}</pre>
        </details>

        <label className={`consent ${touched && !consent ? "field-invalid" : ""}`}>
          <input type="checkbox" checked={consent} onChange={(e) => setConsent(e.target.checked)} />
          <span>I agree to Virtual Employee contacting me about this enquiry.</span>
        </label>

        <p className="muted small privacy"><I.Shield /> Do not include ID numbers, passwords, card numbers or patient details.</p>

        {err && <div className="banner banner-danger" role="alert"><I.Alert /><span>{err}</span></div>}

        <footer className="actions">
          <button type="submit" className="btn btn-primary" disabled={sending || (touched && !valid)}>
            {sending ? <span className="spinner" /> : <I.Send />} Send enquiry
          </button>
          <button type="button" className="btn btn-ghost" onClick={onCancel}>Cancel</button>
        </footer>
      </form>
    </section>
  );
}

function EnquirySent({ data }: { data: EnquiryResult }) {
  return (
    <section className="card sent">
      <div className="sent-icon"><I.Check width={22} height={22} /></div>
      <div>
        <h2 className="h-lg">{data.duplicate ? "Already sent" : "Enquiry sent"}</h2>
        <p>
          Reference <code>{data.reference}</code>
        </p>
        <p className="muted small">
          {data.test_mode
            ? "Test mode: recorded on the demo server only. It has not reached VE's sales team."
            : "A VE account manager will reply by email to confirm the details and share screened résumés."}
        </p>
        {data.warnings.map((w) => <p key={w} className="muted small">{w}</p>)}
      </div>
    </section>
  );
}
