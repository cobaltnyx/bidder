"use client";

import Link from "next/link";
import { useState } from "react";
import type { AnalyzeResult } from "@/lib/analyze";
import type { HiringContact } from "@/lib/contact";
import type { AlreadyApplied } from "@/lib/jobLog";
import { isLinkedInJob, isRemoteRocketshipJob } from "@/lib/linkedin";
import { greet } from "@/lib/greet";
import { formatPay, formatPayRange } from "@/lib/pay";
import type { SalaryInfo } from "@/lib/salary";

type PreSkip = { title: string; company: string; reasons: string[] };

/** Mirrors isLargeCompany in lib/companySize (server-only file). */
function isLarge(s: { size: string; linkedinMembers: number }) {
  return s.size !== "unknown" ? !["1", "2-10", "11-50"].includes(s.size) : s.linkedinMembers > 50;
}

const MAX_EMAIL_WORDS = 110;

/** Words in the body, not counting the greeting line and the sign-off. */
function bodyWords(text: string): number {
  const lines = text.trim().split(/\r?\n/);
  if (lines[0] && /^(hi|hello|dear)\b/i.test(lines[0].trim())) lines.shift();
  const signOff = lines.findIndex((l) => /^(best|thanks|regards|sincerely)\b/i.test(l.trim()));
  const core = signOff >= 0 ? lines.slice(0, signOff) : lines;
  return core.join(" ").split(/\s+/).filter(Boolean).length;
}

function scoreClass(n: number) {
  if (n >= 85) return "good";
  if (n >= 70) return "ok";
  return "low";
}

function ScoreRing({ value: raw, label }: { value: number | null; label: string }) {
  const r = 34;
  const c = 2 * Math.PI * r;
  const value = raw ?? 0;
  return (
    <div className={`ring ${raw === null ? "" : scoreClass(value)}`}>
      <svg width="84" height="84" viewBox="0 0 84 84" aria-hidden>
        <circle cx="42" cy="42" r={r} className="track" />
        <circle
          cx="42"
          cy="42"
          r={r}
          className="bar"
          strokeDasharray={c}
          strokeDashoffset={c * (1 - value / 100)}
          transform="rotate(-90 42 42)"
        />
      </svg>
      <div className="ring-value">{raw === null ? "–" : `${value}%`}</div>
      <div className="ring-label">{label}</div>
    </div>
  );
}

function CopyButton({ text, label = "Copy" }: { text: string; label?: string }) {
  const [done, setDone] = useState(false);
  return (
    <button
      type="button"
      className="btn small"
      onClick={async () => {
        await navigator.clipboard.writeText(text);
        setDone(true);
        setTimeout(() => setDone(false), 1500);
      }}
    >
      {done ? "Copied" : label}
    </button>
  );
}

const CONFIDENCE_CLASS: Record<string, string> = { confirmed: "good", high: "good", likely: "ok", unverified: "low" };

/** Posted pay (from the job description) or researched market pay, plus what to ask for. */
function SalaryView({ s }: { s: SalaryInfo }) {
  const fmt = (n: number) => formatPay(n, s.period, s.currency);
  const exact = (n: number) => `${s.currency === "USD" ? "$" : s.currency + " "}${n.toLocaleString()}`;
  return (
    <>
      {s.posted ? (
        <>
          <span className="pill good">Posted in JD</span> {formatPayRange(s.posted.min, s.posted.max, s.period, s.currency)}
          {!s.posted.verified && <span className="muted small-text"> (couldn't match the quote in the JD)</span>}
          {s.posted.quote && <div className="muted small-text">"{s.posted.quote}"</div>}
        </>
      ) : (
        <>
          <span className="pill ok">Market research</span>{" "}
          {s.market ? (
            <>
              median {fmt(s.market.median)}
              <span className="muted"> · range {formatPayRange(s.market.low, s.market.high, s.period, s.currency)}</span>
            </>
          ) : (
            <span className="muted">no market range found</span>
          )}
          <span className={`pill ${CONFIDENCE_CLASS[s.confidence] ?? "low"}`} style={{ marginLeft: 6 }}>{s.confidence} confidence</span>
        </>
      )}
      <div>
        Ask for <strong>{fmt(s.ask.target)}</strong> <CopyButton text={exact(s.ask.target)} />
        <span className="muted"> · range {formatPayRange(s.ask.min, s.ask.max, s.period, s.currency)}</span>{" "}
        <CopyButton text={s.ask.min === s.ask.max ? exact(s.ask.min) : `${exact(s.ask.min)} - ${exact(s.ask.max)}`} />
      </div>
      {s.rationale && <div className="muted small-text">{s.rationale}</div>}
      {s.sources.length > 0 && (
        <div className="small-text">
          {s.sources.map((src, i) => (
            <span key={i}>
              {i > 0 && " · "}
              {src.url && src.verified ? (
                <a href={src.url} target="_blank" rel="noreferrer" title={src.figure}>{src.name}</a>
              ) : (
                <span className="muted" title={src.figure}>{src.name} (unverified)</span>
              )}
              {src.figure && <span className="muted"> {src.figure}</span>}
            </span>
          ))}
        </div>
      )}
    </>
  );
}

function ContactCard({
  contact,
  error,
  companyName,
}: {
  contact?: HiringContact;
  error?: string;
  companyName?: string;
}) {
  if (!contact) {
    return (
      <section className="card">
        <h2>Hiring contact</h2>
        <p className="error">{error}</p>
      </section>
    );
  }
  if (!contact.found || !contact.name) {
    return (
      <section className="card">
        <h2>Hiring contact</h2>
        <p className="muted">No verified contact found for {contact.company || contact.companyUrl}.</p>
        {contact.email && <p className="small-text">Company email found: <span className="mono">{contact.email}</span></p>}
        {contact.evidence && <p className="small-text muted">{contact.evidence}</p>}
      </section>
    );
  }
  const profile = contact.linkedinUrl || contact.linkedinSearchUrl;
  return (
    <section className="card">
      <div className="row spread">
        <h2>Hiring contact</h2>
        <span className={`pill ${CONFIDENCE_CLASS[contact.confidence] ?? "low"}`}>{contact.confidence}</span>
      </div>
      <div className="facts">
        <div className="fact"><span className="k">Name</span><span className="v">{contact.name}</span></div>
        <div className="fact"><span className="k">Role</span><span className="v">{contact.role || "-"}</span></div>
        <div className="fact">
          <span className="k">Company</span>
          <span className="v">
            {contact.company || companyName || "-"}
            {contact.companyUrl && (
              <a className="small-text" href={contact.companyUrl} target="_blank" rel="noreferrer"> ({contact.companyUrl.replace(/^https?:\/\/(www\.)?/, "").replace(/\/$/, "")})</a>
            )}
          </span>
        </div>
        <div className="fact">
          <span className="k">Email</span>
          <span className="v">
            {contact.email ? (
              <>
                <span className="mono">{contact.email}</span>
                {contact.emailSource && (
                  <a className="small-text" href={contact.emailSource} target="_blank" rel="noreferrer"> (source)</a>
                )}
              </>
            ) : (
              <span className="muted">No public email found</span>
            )}
          </span>
        </div>
        <div className="fact">
          <span className="k">LinkedIn</span>
          <span className="v">
            <a href={profile} target="_blank" rel="noreferrer">
              {contact.linkedinUrl ? contact.linkedinUrl : "Search LinkedIn"}
            </a>
            {!contact.linkedinUrl && <span className="muted small-text"> (direct profile not verified)</span>}
          </span>
        </div>
      </div>
      <p className="small-text">{contact.evidence}</p>
      {contact.sources.length > 0 && (
        <details>
          <summary className="small-text">Sources ({contact.sources.length})</summary>
          <ul className="small-text">
            {contact.sources.map((s) => (
              <li key={s}><a href={s} target="_blank" rel="noreferrer">{s}</a></li>
            ))}
          </ul>
        </details>
      )}
    </section>
  );
}

const MAX_ANSWER_WORDS = 30;

type QA = { question: string; answer: string };

/** Interview / application-form questions answered as the chosen candidate. */
function InterviewCard({ resumeId, candidate, jobDescription }: { resumeId: string; candidate: string; jobDescription: string }) {
  const [questions, setQuestions] = useState("");
  const [answers, setAnswers] = useState<QA[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");

  async function ask() {
    setLoading(true);
    setError("");
    try {
      const res = await fetch("/api/interview", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ resumeId, jobDescription, questions }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Request failed");
      setAnswers((prev) => [...prev, ...(data.answers as QA[])]);
      setQuestions("");
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setLoading(false);
    }
  }

  const all = answers.map((a) => `Q: ${a.question}\nA: ${a.answer}`).join("\n\n");

  return (
    <section className="card">
      <div className="row spread">
        <h2>Interview questions</h2>
        {answers.length > 0 && (
          <div className="row">
            <CopyButton text={all} label="Copy all" />
            <button type="button" className="btn small" onClick={() => setAnswers([])}>Clear</button>
          </div>
        )}
      </div>
      <p className="muted small-text">
        Answered as {candidate}, from the chosen resume and this job. Under {MAX_ANSWER_WORDS} words each.
      </p>

      {answers.map((a, i) => {
        const n = a.answer.split(/\s+/).filter(Boolean).length;
        return (
          <div key={i} className="qa">
            <div className="qa-q">{a.question}</div>
            <div className="qa-a">{a.answer}</div>
            <div className="row spread">
              <span className={`small-text ${n >= MAX_ANSWER_WORDS ? "error" : "muted"}`}>{n} words</span>
              <CopyButton text={a.answer} />
            </div>
          </div>
        );
      })}

      <label className="field-label" htmlFor="questions">Questions (one per line)</label>
      <textarea
        id="questions"
        value={questions}
        onChange={(e) => setQuestions(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter" && (e.ctrlKey || e.metaKey) && questions.trim() && !loading) ask();
        }}
        placeholder={"Why do you want to work here?\nTell me about a system you scaled.\nAre you authorized to work in the US?"}
        rows={4}
      />
      <div className="row">
        <button className="btn primary" onClick={ask} disabled={loading || !questions.trim()}>
          {loading ? "Answering..." : "Answer"}
        </button>
        <span className="muted small-text">Ctrl+Enter to submit</span>
      </div>
      {error && <p className="error">{error}</p>}
    </section>
  );
}

/** Candidates checked by default under "Choose from". Others start unchecked. */
const DEFAULT_CANDIDATES = ["Michael Ramos", "Namanh Nguyen"];

export default function Matcher({ candidates }: { candidates: string[] }) {
  const [jd, setJd] = useState("");
  const [companyUrl, setCompanyUrl] = useState("");
  // Candidates whose resumes are eligible. DEFAULT_CANDIDATES are checked on page load
  // (all candidates if none of them exist any more).
  const [picked, setPicked] = useState<string[]>(() => {
    const defaults = candidates.filter((c) => DEFAULT_CANDIDATES.includes(c));
    return defaults.length ? defaults : candidates;
  });
  const togglePick = (c: string) =>
    setPicked((p) => (p.includes(c) ? p.filter((x) => x !== c) : candidates.filter((x) => x === c || p.includes(x))));
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [result, setResult] = useState<AnalyzeResult | null>(null);
  const [subject, setSubject] = useState("");
  const [body, setBody] = useState("");
  const [to, setTo] = useState("");
  const [toSource, setToSource] = useState("");
  const [applied, setApplied] = useState<AlreadyApplied | null>(null);
  const [fromLinkedIn, setFromLinkedIn] = useState(false);
  const [preSkip, setPreSkip] = useState<PreSkip | null>(null);
  const linkedinDetected = isLinkedInJob(jd);
  const [fromRocketship, setFromRocketship] = useState(false);
  const rocketshipDetected = isRemoteRocketshipJob(jd) || isRemoteRocketshipJob(companyUrl);

  async function analyze() {
    setLoading(true);
    setError("");
    // Clear the previous run's result right away, so nothing stale shows while this one runs.
    setApplied(null);
    setPreSkip(null);
    setResult(null);
    setSubject("");
    setBody("");
    setTo("");
    setToSource("");
    try {
      const res = await fetch("/api/analyze", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          jobDescription: jd,
          // Empty list = all resumes.
          candidates: picked.length === candidates.length ? [] : picked,
          companyUrl,
          fromLinkedIn: fromLinkedIn || linkedinDetected,
          fromRocketship: fromRocketship || rocketshipDetected,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Request failed");
      if (data.prescreenSkip) {
        // Deal-breaker (not remote / clearance) found before the resumes were scored.
        setPreSkip(data.prescreenSkip as PreSkip);
        return;
      }
      if (!data.analysis) {
        // Matched by website before any analysis ran.
        setResult(null);
        setApplied(data.alreadyApplied as AlreadyApplied);
        return;
      }
      const r = data as AnalyzeResult;
      setApplied(r.alreadyApplied ?? null);
      setResult(r);
      setSubject(r.analysis.email.subject);
      // Greet the hiring contact by first name when one was found ("Hi Sarah," instead of "Hi Acme Team,").
      const contactFirst = r.contact?.found && r.contact.name ? r.contact.name.trim().split(/\s+/)[0] : "";
      setBody(contactFirst && r.analysis.email.body ? greet(r.analysis.email.body, contactFirst) : r.analysis.email.body);
      // The posting's own contact email wins; otherwise use the one the web search found.
      const postingEmail = r.analysis.email.to.trim();
      const foundEmail = r.contact?.email ?? "";
      setTo(postingEmail || foundEmail);
      setToSource(postingEmail ? "From the job posting" : foundEmail ? "Found by web search" : "");
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setLoading(false);
    }
  }

  const best = result?.best;
  const words = bodyWords(body);
  const mailto = `mailto:${encodeURIComponent(to)}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`;
  const gmail = `https://mail.google.com/mail/?view=cm&fs=1&to=${encodeURIComponent(to)}&su=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`;

  return (
    <main className="wrap">
      <header className="top row spread">
        <div>
          <h1>pumbaaX</h1>
          <p className="muted">Paste a job description. Get the best resume, its ATS score, and a ready-to-send email.</p>
        </div>
        <Link className="btn" href="/history">Applied jobs →</Link>
      </header>

      <section className="card">
        <label className="field-label" htmlFor="company-url">Company website (optional, finds the hiring contact)</label>
        <input
          id="company-url"
          value={companyUrl}
          onChange={(e) => setCompanyUrl(e.target.value)}
          placeholder="https://company.com/about"
        />

        <label className="field-label" htmlFor="jd">Job description</label>
        <textarea
          id="jd"
          value={jd}
          onChange={(e) => setJd(e.target.value)}
          placeholder="Paste the full job posting here..."
          rows={12}
        />
        <div className="row">
          <div className="inline cand-picks">
            Choose from
            {candidates.map((c) => (
              <label key={c} className="cand-pick">
                <input type="checkbox" checked={picked.includes(c)} onChange={() => togglePick(c)} />
                {c}
              </label>
            ))}
            <button
              type="button"
              className="link-btn"
              onClick={() => setPicked(picked.length === candidates.length ? [] : candidates)}
            >
              {picked.length === candidates.length ? "None" : "All"}
            </button>
          </div>
          <label className="inline" title="LinkedIn jobs: the hiring manager is researched even when the company has more than 50 employees">
            <input
              type="checkbox"
              checked={fromLinkedIn || linkedinDetected}
              disabled={linkedinDetected}
              onChange={(e) => setFromLinkedIn(e.target.checked)}
            />
            From LinkedIn{linkedinDetected && <span className="muted small-text"> (detected)</span>}
          </label>
          <label className="inline" title="Remote Rocketship jobs: the person responsible for hiring is always researched, whatever the company size">
            <input
              type="checkbox"
              checked={fromRocketship || rocketshipDetected}
              disabled={rocketshipDetected}
              onChange={(e) => setFromRocketship(e.target.checked)}
            />
            From Remote Rocketship{rocketshipDetected && <span className="muted small-text"> (detected)</span>}
          </label>
          {jd && (
            <button className="btn" onClick={() => { setJd(""); setCompanyUrl(""); setFromLinkedIn(false); setFromRocketship(false); setPreSkip(null); setResult(null); setApplied(null); setError(""); }} disabled={loading}>
              Clear
            </button>
          )}
          <button className="btn primary" onClick={analyze} disabled={loading || jd.trim().length < 50 || picked.length === 0}
            title={picked.length === 0 ? "Check at least one candidate" : undefined}>
            {loading ? "Analyzing..." : "Analyze"}
          </button>
        </div>
        {loading && (
          <p className="muted small-text">
            {companyUrl.trim() || fromLinkedIn || linkedinDetected || fromRocketship || rocketshipDetected
              ? "Researching the company's hiring contact too. This can take 1-3 minutes."
              : "This usually takes 20-60 seconds."}
          </p>
        )}
        {error && <p className="error">{error}</p>}
      </section>

      {applied && (
        <section className="card skip">
          <h2>Skip: already applied to {applied.company || "this company"}</h2>
          <p>
            <strong>{applied.jobTitle}</strong> ({applied.candidate}) was saved on {applied.savedAt}, matched by{" "}
            {applied.matchedBy}. This job was not saved, and no hiring contact search was run.
          </p>
        </section>
      )}

      {/* Skipped (deal-breaker found by the pre-check, or low score / deal-breaker after the analysis):
          show only why. No resume card, contact or email. */}
      {(preSkip || (result?.skipRecommended && !applied)) && (
        <section className="card skip">
          <h2>Recommend skipping this job</h2>
          {(preSkip?.title || result?.analysis.job.title) && (
            <p className="muted">
              {preSkip?.title || result?.analysis.job.title}
              {(preSkip?.company || result?.analysis.job.company) && <> · {preSkip?.company || result?.analysis.job.company}</>}
            </p>
          )}
          {(preSkip?.reasons ?? result?.skipReasons ?? [`The best resume scores only ${best?.atsScore}% (below 75%).`]).map((r) => (
            <p key={r}><strong>{r}</strong></p>
          ))}
          <p className="small-text">
            {preSkip ? "Resumes were not scored. " : ""}No email was written, the job was not saved, and no hiring contact search was run.
          </p>
        </section>
      )}

      {result && best && !result.skipRecommended && (
        <>

          <section className="card best">
            <div className="best-head">
              <div className="facts">
                <div className="fact"><span className="k">Candidate</span><span className="v">{best.candidate}</span></div>
                <div className="fact"><span className="k">Resume</span><span className="v"><span className="tag">{best.label}</span></span></div>
                {best.pdf && <div className="fact"><span className="k">File</span><span className="v mono">{best.pdf}</span></div>}
                <div className="fact">
                  <span className="k">Job</span>
                  <span className="v">
                    {result.analysis.job.title}
                    {result.analysis.job.company && <span className="muted"> · {result.analysis.job.company}</span>}
                  </span>
                </div>
                <div className="fact">
                  <span className="k">Stack</span>
                  <span className="v chips">
                    {result.analysis.job.techStack.map((t) => <span key={t} className="tag">{t}</span>)}
                  </span>
                </div>
                {result.analysis.hiringIntent?.primaryDeliverable && (
                  <div className="fact">
                    <span className="k">Task</span>
                    <span className="v">
                      <span className="tag sm">{result.analysis.hiringIntent.primaryAction}</span> {result.analysis.hiringIntent.primaryDeliverable}{" "}
                      <span className={`pill ${result.analysis.taskMatch === "strong" ? "good" : result.analysis.taskMatch === "partial" ? "ok" : "low"}`}>
                        {result.analysis.taskMatch === "strong" ? "✓ has done this" : result.analysis.taskMatch === "partial" ? "similar work" : "hasn't done this"}
                      </span>
                      {result.analysis.taskEvidence && <div className="muted small-text">{result.analysis.taskEvidence}</div>}
                      {result.analysis.hiringIntent.secondaryDeliverables.length > 0 && (
                        <div className="muted small-text">Also: {result.analysis.hiringIntent.secondaryDeliverables.join(" · ")}</div>
                      )}
                    </span>
                  </div>
                )}
                {result.analysis.hiringIntent && (() => {
                  const h = result.analysis.hiringIntent;
                  // "text (explicit)" / "text (inferred)" -> text + a pill.
                  const withBasis = (s: string) => {
                    const m = s.match(/^(.*?)\s*\((explicit|inferred)\)\s*\.?$/i);
                    if (!m) return <>{s}</>;
                    const b = m[2].toLowerCase();
                    return <>{m[1]} <span className={`pill ${b === "explicit" ? "good" : "ok"}`}>{b}</span></>;
                  };
                  const list = (title: string, items: string[]) =>
                    items.length > 0 && (
                      <div className="small-text">
                        <strong>{title}</strong>
                        <ul>{items.map((t) => <li key={t}>{t}</li>)}</ul>
                      </div>
                    );
                  return (
                    <div className="fact">
                      <span className="k">Hiring for</span>
                      <span className="v">
                        {h.coreRequirement}{" "}
                        <span className={`pill ${h.confidence === "high" ? "good" : h.confidence === "medium" ? "ok" : "low"}`}>
                          {h.confidence} confidence
                        </span>
                        <details>
                          <summary className="muted small-text">Hiring manager&apos;s read</summary>
                          <div className="small-text">
                            <strong>Problem to solve</strong>
                            <div>{withBasis(h.problem)}</div>
                          </div>
                          {h.revealingQuotes.length > 0 && (
                            <div className="small-text">
                              <strong>From the JD</strong>
                              {h.revealingQuotes.map((q) => <blockquote key={q} className="muted">“{q}”</blockquote>)}
                            </div>
                          )}
                          {h.differentiators.length > 0 && (
                            <div className="small-text">
                              <strong>Top differentiators</strong>
                              <ol>{h.differentiators.map((d) => <li key={d}>{withBasis(d)}</li>)}</ol>
                            </div>
                          )}
                          {list("Mandatory screening", h.mandatory)}
                          {list("Evidence to get an interview", h.interviewEvidence)}
                          {list("Secondary / optional", h.secondary)}
                        </details>
                      </span>
                    </div>
                  );
                })()}
                {result.analysis.job.industry && (
                  <div className="fact">
                    <span className="k">Industry</span>
                    <span className="v" title={result.analysis.industryNote}>
                      {result.analysis.job.industry}{" "}
                      {result.analysis.job.industryCategory && <span className="tag sm">{result.analysis.job.industryCategory}</span>}{" "}
                      <span className={`pill ${result.analysis.industryMatch === "same" ? "good" : result.analysis.industryMatch === "related" ? "ok" : "low"}`}>
                        {result.analysis.industryMatch === "same" ? "✓ industry match" : result.analysis.industryMatch === "related" ? "related industry" : "different industry"}
                      </span>
                      {result.analysis.industryNote && <div className="muted small-text">{result.analysis.industryNote}</div>}
                    </span>
                  </div>
                )}
                {result.analysis.job.workplace && (
                  <div className="fact">
                    <span className="k">Workplace</span>
                    <span className="v" title={result.analysis.job.workplaceNote}>
                      <span className={`pill ${result.analysis.job.workplace === "remote" ? "good" : result.analysis.job.workplace === "unknown" ? "ok" : "low"}`}>
                        {result.analysis.job.workplace === "remote" ? "Remote" : result.analysis.job.workplace === "hybrid" ? "Hybrid" : result.analysis.job.workplace === "onsite" ? "Onsite" : "Not stated"}
                      </span>
                      {result.analysis.job.location && <span className="muted"> · {result.analysis.job.location}</span>}
                      {result.analysis.job.workplaceNote && <div className="muted small-text">{result.analysis.job.workplaceNote}</div>}
                    </span>
                  </div>
                )}
                {result.analysis.job.clearance && result.analysis.job.clearance !== "none" && (
                  <div className="fact">
                    <span className="k">Clearance</span>
                    <span className="v">
                      <span className={`pill ${result.analysis.job.clearance === "required" ? "low" : "ok"}`}>
                        {result.analysis.job.clearance === "required" ? "Required" : "Preferred (nice to have)"}
                      </span>
                      {result.analysis.job.clearanceNote && <div className="muted small-text">{result.analysis.job.clearanceNote}</div>}
                    </span>
                  </div>
                )}
                {(result.salary || result.salaryError) && (
                  <div className="fact">
                    <span className="k">Salary</span>
                    <span className="v">
                      {result.salary ? <SalaryView s={result.salary} /> : <span className="muted small-text">Salary research failed: {result.salaryError}</span>}
                    </span>
                  </div>
                )}
                {result.companySize && (
                  <div className="fact">
                    <span className="k">Size</span>
                    <span className="v" title={result.companySize.note}>
                      {result.companySize.size === "unknown" ? (
                        <span className="muted">Unknown</span>
                      ) : (
                        <>{result.companySize.size} employees</>
                      )}
                      {result.companySize.linkedinMembers > 0 && (
                        <span className="muted"> · {result.companySize.linkedinMembers.toLocaleString()} on LinkedIn</span>
                      )}
                      {result.companySize.sizeSource === "other" && <span className="muted small-text"> (not from LinkedIn)</span>}
                      {result.companySize.size !== "unknown" && !result.companySize.verified && (
                        <span className="muted small-text"> (unverified)</span>
                      )}
                      {result.companySize.linkedinUrl && (
                        <>
                          {" "}
                          <a className="small-text" href={result.companySize.linkedinUrl} target="_blank" rel="noreferrer">LinkedIn</a>
                        </>
                      )}
                    </span>
                  </div>
                )}
                {result.emailDomain && (
                  <div className="fact">
                    <span className="k">Email domain</span>
                    <span
                      className="v"
                      title={result.emailDomain.checks
                        .map((c) => `${c.domain} (${c.source}): ${c.verified ? `verified · MX ${c.mx.slice(0, 2).join(", ")}` : c.note}`)
                        .join("\n")}
                    >
                      {result.emailDomain.domain ? (
                        <>
                          <span className="mono">@{result.emailDomain.domain}</span>{" "}
                          <span className="pill good">✓ verified</span>
                          {result.emailDomain.provider && <span className="muted small-text"> · {result.emailDomain.provider}</span>}
                          <CopyButton text={result.emailDomain.domain} />
                        </>
                      ) : (
                        <span className="muted">
                          Not verified
                          {result.emailDomain.checks[0] && <span className="small-text"> · {result.emailDomain.checks[0].domain}: {result.emailDomain.checks[0].note}</span>}
                        </span>
                      )}
                    </span>
                  </div>
                )}
                {result.savedTo && <div className="muted small-text">Job saved to {result.savedTo}</div>}
              </div>
              <ScoreRing value={best.atsScore} label="Est. ATS score" />
            </div>
          </section>

          {result.contactSkipped && (
            <section className="card">
              <h2>Hiring contact</h2>
              <p className="muted small-text">
                The job posting lists a contact email ({result.analysis.email.to}), so the web search was skipped.
              </p>
            </section>
          )}

          {result.contactSkippedLargeCompany && result.companySize && (
            <section className="card">
              <h2>Hiring contact</h2>
              <p className="muted small-text">
                {result.companySize.company || "This company"} has{" "}
                {result.companySize.size !== "unknown"
                  ? `${result.companySize.size} employees`
                  : `${result.companySize.linkedinMembers.toLocaleString()} people on LinkedIn`}{" "}
                (over 50), so the contact search was skipped. Apply through the posting. If this job is from LinkedIn,
                tick &quot;From LinkedIn&quot; and analyze again to find the hiring manager.
              </p>
            </section>
          )}

          {(result.fromLinkedIn || result.fromRocketship) && result.contact && result.companySize && isLarge(result.companySize) && (
            <p className="muted small-text">
              {result.fromLinkedIn ? "LinkedIn" : "Remote Rocketship"} job: the hiring manager was researched even though {result.companySize.company || "the company"} has over 50 employees.
            </p>
          )}

          {(result.contact || result.contactError) && (
            <ContactCard
              contact={result.contact}
              error={result.contactError}
              companyName={result.analysis.job.company}
            />
          )}

          {!result.skipRecommended && (
          <section className="card">
            <div className="row spread">
              <h2>Email</h2>
              <div className="row">
                <CopyButton text={`Subject: ${subject}\n\n${body}`} label="Copy all" />
                <a className="btn small" href={gmail} target="_blank" rel="noreferrer">Open in Gmail</a>
                <a className="btn small" href={mailto}>Open in mail app</a>
              </div>
            </div>

            <label className="field-label" htmlFor="to">
              To {toSource && <span className="muted small-text">({toSource})</span>}
            </label>
            <div className="row tight">
              <input
                id="to"
                value={to}
                readOnly
                placeholder={companyUrl.trim() ? "No email in the posting or found online" : "No contact email in the posting"}
              />
              <CopyButton text={to} />
            </div>

            <label className="field-label" htmlFor="subject">Subject</label>
            <div className="row tight">
              <input id="subject" value={subject} readOnly />
              <CopyButton text={subject} />
            </div>

            <label className="field-label" htmlFor="body">Body</label>
            <textarea id="body" value={body} readOnly rows={15} />
            <div className="row spread">
              <span className={`small-text ${words > MAX_EMAIL_WORDS ? "error" : "muted"}`}>
                {words} / {MAX_EMAIL_WORDS} words
              </span>
              <CopyButton text={body} label="Copy body" />
            </div>
          </section>
          )}



          <InterviewCard key={best.id + result.analysis.job.title} resumeId={best.id} candidate={best.candidate} jobDescription={jd} />
        </>
      )}
    </main>
  );
}
