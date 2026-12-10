"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useMemo, useState } from "react";
import { formatPay, formatPayRange } from "@/lib/pay";
import type { SalaryInfo } from "@/lib/salary";

export type HistoryRow = {
  id: string;
  savedAt: string;
  company: string;
  companyUrl: string;
  jobTitle: string;
  techStack: string[];
  candidate: string;
  resumeLabel: string;
  resumeFile: string;
  atsScore: number | null;
  size: string; // LinkedIn range, or "unknown"
  linkedinMembers: number;
  linkedinUrl: string;
  emailTo: string;
  contactName: string;
  followUps: FollowUp[];
  jobDescription: string;
  emailSubject: string;
  emailBody: string;
  salary: SalaryInfo | null;
  industry: string; // the company's business in plain words; "" on older jobs
  industryCategory: string; // e.g. "healthcare", "fintech"; "" when not recorded
  industryMatch: string; // chosen candidate vs the job's industry: "same" | "related" | "different" | ""
};

/** "$150k–$180k (quote)" from the posting itself, or why there is none. */
function postedSalaryText(s: SalaryInfo | null): string {
  if (!s) return "";
  if (s.posted) {
    const range = formatPayRange(s.posted.min, s.posted.max, s.period, s.currency);
    return s.posted.quote ? `${range} · "${s.posted.quote}"` : range;
  }
  const m = s.market;
  return m
    ? `Not stated in the posting · market ${formatPayRange(m.low, m.high, s.period, s.currency)}, median ${formatPay(m.median, s.period, s.currency)}`
    : "Not stated in the posting";
}

/** Full numbers for pasting: "$135,000 - $155,000", or "$145,000" when both ends match. */
function exactRange(min: number, max: number, currency: string): string {
  const f = (n: number) => `${currency === "USD" ? "$" : currency + " "}${n.toLocaleString()}`;
  return min === max ? f(min) : `${f(min)} - ${f(max)}`;
}

/** The ask used for this application: "$135k–$155k · target $145k". */
function askSalaryText(s: SalaryInfo | null): string {
  if (!s) return "";
  return `${formatPayRange(s.ask.min, s.ask.max, s.period, s.currency)} · target ${formatPay(s.ask.target, s.period, s.currency)}`;
}

/** Sections on the history page that can be hidden. */
const SHOW_RESUME_USAGE = false; // hidden
const SHOW_TECH_STACK = false; // hidden

type FollowUp = { askedAt: string; question: string; answer: string; kind?: "answer" | "reply" };

function CopyButton({ text, label = "Copy" }: { text: string; label?: string }) {
  const [done, setDone] = useState(false);
  return (
    <button
      type="button"
      className="btn small"
      onClick={async () => {
        try {
          await navigator.clipboard.writeText(text);
          setDone(true);
          setTimeout(() => setDone(false), 1500);
        } catch {}
      }}
    >
      {done ? "Copied" : label}
    </button>
  );
}

/** Answer the bonus questions a company sends back after an application. */
function FollowUpPanel({ rows }: { rows: HistoryRow[] }) {
  const [jobId, setJobId] = useState(rows[0]?.id ?? "");
  const [reply, setReply] = useState("");
  const [draft, setDraft] = useState(""); // optional: the user's own answer, which the response is built on
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [saved, setSaved] = useState<Record<string, FollowUp[]>>(() =>
    Object.fromEntries(rows.map((r) => [r.id, r.followUps])),
  );
  const [latest, setLatest] = useState(0); // how many answers came from the last run (shown first)
  const [kind, setKind] = useState(""); // "questions" | "announcement" | "mixed" for the last run
  const [removing, setRemoving] = useState(false);
  const router = useRouter();

  const [search, setSearch] = useState("");
  const q = search.trim().toLowerCase();
  const matches = q
    ? rows.filter((r) => [r.company, r.jobTitle, r.contactName].some((s) => s.toLowerCase().includes(q)))
    : rows;

  function onSearch(value: string) {
    setSearch(value);
    const v = value.trim().toLowerCase();
    const next = v ? rows.filter((r) => [r.company, r.jobTitle, r.contactName].some((s) => s.toLowerCase().includes(v))) : rows;
    // Keep the picked job if it still matches; otherwise jump to the first match.
    if (next.length && !next.some((r) => r.id === jobId)) {
      setJobId(next[0].id);
      setLatest(0);
      setError("");
    }
  }

  const job = matches.find((r) => r.id === jobId);
  const list = job ? saved[jobId] ?? [] : [];
  const newest = list.slice(list.length - latest);
  const older = list.slice(0, list.length - latest);

  async function answer() {
    setLoading(true);
    setError("");
    try {
      const res = await fetch("/api/followup", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ jobId, reply, draft }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Request failed");
      const items = data.items as Omit<FollowUp, "askedAt">[];
      const now = new Date().toISOString().slice(0, 19).replace("T", " ");
      setSaved((s) => ({ ...s, [jobId]: data.followUps ?? [...(s[jobId] ?? []), ...items.map((a) => ({ askedAt: now, ...a }))] }));
      setLatest(items.length);
      setKind(data.kind ?? "");
      setReply("");
      setDraft("");
      if (!data.followUps) setError("Answered, but could not save to data/jobs.json.");
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setLoading(false);
    }
  }

  /** Delete the picked job from data/jobs.json (after a confirm), then reload the page data. */
  async function removeSelected() {
    if (!job) return;
    const label = `${job.company || "Unknown company"} · ${job.jobTitle} (${job.savedAt.slice(0, 10)})`;
    if (!window.confirm(`Remove this job from your applied history?\n\n${label}\n\nIts saved follow-up answers are removed too. This can't be undone.`)) return;
    setRemoving(true);
    setError("");
    try {
      const res = await fetch("/api/jobs", {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ jobId: job.id }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Could not remove the job.");
      // Pick the next job in the list, then refresh the server data (counts, chart, filters).
      const i = matches.findIndex((r) => r.id === job.id);
      const next = matches[i + 1] ?? matches[i - 1];
      setJobId(next?.id ?? "");
      setLatest(0);
      setKind("");
      router.refresh();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setRemoving(false);
    }
  }

  const qaBlock = (items: FollowUp[]) =>
    items.map((a, i) => {
      const n = a.answer.split(/\s+/).filter(Boolean).length;
      return (
        <div key={`${a.askedAt}-${i}`} className={`qa ${a.kind === "reply" ? "reply" : ""}`}>
          <div className="qa-q">
            {a.kind === "reply" && <span className="tag sm">Reply email</span>} {a.question}
          </div>
          <div className="qa-a" style={a.kind === "reply" ? { whiteSpace: "pre-wrap" } : undefined}>{a.answer}</div>
          <div className="row spread">
            <span className="muted small-text">{n} words · {a.askedAt.slice(0, 16)}</span>
            <CopyButton text={a.answer} />
          </div>
        </div>
      );
    });

  if (rows.length === 0) return null;

  return (
    <section className="card">
      <h2>Client follow-ups</h2>
      <p className="muted small-text">
        A company wrote back? Pick the job and paste their whole email. Questions get short answers, and every message (questions,
        screening invites, updates) gets a ready-to-send reply email, written as the candidate you applied with. Saved with the job.
      </p>

      <label className="field-label" htmlFor="followup-search">Applied job</label>
      <input
        id="followup-search"
        value={search}
        onChange={(e) => onSearch(e.target.value)}
        placeholder="Search by company name, job title or contact name"
      />
      <p className="small-text muted search-count">
        {q ? (matches.length ? `${matches.length} of ${rows.length} jobs match` : `No jobs match "${search.trim()}"`) : `${rows.length} jobs`}
      </p>
      <select
        id="followup-job"
        className="full"
        value={job ? jobId : ""}
        disabled={matches.length === 0}
        onChange={(e) => { setJobId(e.target.value); setLatest(0); setError(""); }}
      >
        {matches.length === 0 && <option value="">No matching jobs</option>}
        {matches.map((r) => (
          <option key={r.id} value={r.id}>
            {r.company || "Unknown company"} · {r.jobTitle} ({r.savedAt.slice(0, 10)}){saved[r.id]?.length ? ` · ${saved[r.id].length} answered` : ""}
          </option>
        ))}
      </select>
      {job && (
        <div className="row spread">
        <p className="small-text muted">
          Answering as <strong>{job.candidate}</strong> <span className="tag sm">{job.resumeLabel}</span>
          {job.contactName && <> · reply from {job.contactName}?</>}
        </p>
          <button type="button" className="btn small danger" onClick={removeSelected} disabled={removing || loading}>
            {removing ? "Removing..." : "Remove job"}
          </button>
        </div>
      )}
      {job && (
        <div className="jd-line">
          <span className="k">Company website</span>
          {job.companyUrl ? (
            <>
              <a className="jd-text" href={job.companyUrl} target="_blank" rel="noreferrer" title={job.companyUrl}>
                {job.companyUrl.replace(/^https?:\/\/(www\.)?/, "").replace(/\/$/, "")}
              </a>
              <CopyButton text={job.companyUrl} />
            </>
          ) : (
            <span className="jd-text muted">Not saved for this job</span>
          )}
        </div>
      )}
      {job?.jobDescription && (
        <div className="jd-line">
          <span className="k">Job description</span>
          <span className="jd-text" title={job.jobDescription.slice(0, 1500)}>
            {job.jobDescription.replace(/\s+/g, " ").trim()}
          </span>
          <CopyButton text={job.jobDescription} />
        </div>
      )}
      {job && (
        <div className="jd-line">
          <span className="k">Cover letter</span>
          {job.emailBody ? (
            <>
              <span className="jd-text" title={`${job.emailSubject}\n\n${job.emailBody}`}>
                {job.emailBody.replace(/\s+/g, " ").trim()}
              </span>
              <CopyButton text={job.emailBody} />
            </>
          ) : (
            <span className="jd-text muted">Not saved (this job was analyzed before cover letters were saved)</span>
          )}
        </div>
      )}
      {job && (
        <div className="jd-line">
          <span className="k">Posted salary</span>
          {job.salary ? (
            <>
              <span className={`jd-text${job.salary.posted ? "" : " muted"}`} title={postedSalaryText(job.salary)}>
                {postedSalaryText(job.salary)}
              </span>
              {job.salary.posted && <CopyButton text={formatPayRange(job.salary.posted.min, job.salary.posted.max, job.salary.period, job.salary.currency)} />}
            </>
          ) : (
            <span className="jd-text muted">Not saved (this job was analyzed before salaries were saved)</span>
          )}
        </div>
      )}
      {job?.salary && (
        <div className="jd-line">
          <span className="k">Salary ask</span>
          <span className="jd-text" title={job.salary.rationale}>
            {askSalaryText(job.salary)}
          </span>
          <CopyButton text={exactRange(job.salary.ask.min, job.salary.ask.max, job.salary.currency)} label="Copy range" />
          <CopyButton text={exactRange(job.salary.ask.target, job.salary.ask.target, job.salary.currency)} label="Copy target" />
        </div>
      )}

      <label className="field-label" htmlFor="followup-reply">Client&apos;s reply or questions</label>
      <textarea
        id="followup-reply"
        value={reply}
        onChange={(e) => setReply(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter" && (e.ctrlKey || e.metaKey) && reply.trim() && !loading) answer();
        }}
        rows={6}
        placeholder={"Hi Michael, thanks for applying! Before we schedule a call, could you answer a few questions:\n1. What's your experience with Kubernetes in production?\n2. What are your salary expectations?"}
      />
      <label className="field-label" htmlFor="followup-draft">Your draft answer (optional)</label>
      <textarea
        id="followup-draft"
        value={draft}
        onChange={(e) => setDraft(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter" && (e.ctrlKey || e.metaKey) && reply.trim() && !loading) answer();
        }}
        rows={4}
        placeholder={"Rough notes are fine. The answers and reply will follow your draft, e.g.:\n1. 3 years running EKS in production, Helm + ArgoCD\n2. around $130k"}
      />
      <div className="row">
        <button className="btn primary" onClick={answer} disabled={loading || !reply.trim() || !job}>
          {loading ? "Writing..." : "Answer / reply"}
        </button>
        <span className="muted small-text">Ctrl+Enter to submit</span>
      </div>
      {error && <p className="error">{error}</p>}

      {newest.length > 0 && (
        <>
          <div className="row spread qa-head">
            <h3>
              {kind === "announcement" ? "Reply" : "New answers"}
              {kind && <span className="muted small-text"> · {kind === "announcement" ? "announcement, no questions" : kind === "mixed" ? "questions + announcement" : "questions"}</span>}
            </h3>
            <CopyButton text={newest.map((a) => `${a.question}\n${a.answer}`).join("\n\n")} label="Copy all" />
          </div>
          {qaBlock(newest)}
        </>
      )}
      {older.length > 0 && (
        <details className="qa-history" open={newest.length === 0}>
          <summary className="small-text">Earlier answers for this job ({older.length})</summary>
          {qaBlock(older)}
        </details>
      )}
    </section>
  );
}

export type ResumeInfo = { candidate: string; label: string; pdf: string };

type Usage = ResumeInfo & { count: number; avgAts: number | null; lastUsed: string };

/** How often each resume was chosen in the given jobs. Includes never-used resumes (count 0). */
function resumeUsage(rows: HistoryRow[], resumes: ResumeInfo[]): Usage[] {
  const key = (candidate: string, label: string) => `${candidate}|${label}`.toLowerCase();
  const map = new Map<string, Usage & { scores: number[] }>();
  for (const r of resumes) map.set(key(r.candidate, r.label), { ...r, count: 0, avgAts: null, lastUsed: "", scores: [] });
  for (const j of rows) {
    const k = key(j.candidate, j.resumeLabel);
    let u = map.get(k);
    if (!u) {
      // A resume that was used but has since been removed or renamed.
      u = { candidate: j.candidate, label: j.resumeLabel, pdf: j.resumeFile, count: 0, avgAts: null, lastUsed: "", scores: [] };
      map.set(k, u);
    }
    u.count++;
    if (j.atsScore !== null) u.scores.push(j.atsScore);
    if (j.savedAt > u.lastUsed) u.lastUsed = j.savedAt;
  }
  return [...map.values()]
    .map(({ scores, ...u }) => ({
      ...u,
      avgAts: scores.length ? Math.round(scores.reduce((a, b) => a + b, 0) / scores.length) : null,
    }))
    .sort((a, b) => b.count - a.count || a.candidate.localeCompare(b.candidate) || a.label.localeCompare(b.label));
}

function ResumeUsage({ usage, total }: { usage: Usage[]; total: number }) {
  const used = usage.filter((u) => u.count > 0);
  const most = used[0];
  const least = used.length > 1 ? used[used.length - 1] : undefined;
  const unused = usage.filter((u) => u.count === 0);

  return (
    <section className="card">
      <h2>Resume usage</h2>
      <p className="muted small-text">How often each resume was picked as the best match, for the jobs matching the filters.</p>

      <div className="usage-summary">
        <div className="usage-stat">
          <span className="k">Most used</span>
          {most ? <span className="v">{most.candidate} <span className="tag sm">{most.label}</span> · {most.count}</span> : <span className="v muted">-</span>}
        </div>
        <div className="usage-stat">
          <span className="k">Least used</span>
          {least ? <span className="v">{least.candidate} <span className="tag sm">{least.label}</span> · {least.count}</span> : <span className="v muted">-</span>}
        </div>
        <div className="usage-stat">
          <span className="k">Never used</span>
          <span className="v">{unused.length} of {usage.length}</span>
        </div>
      </div>

      <UsageChart usage={usage} total={total} />
    </section>
  );
}

/** Donut chart: one slice per used resume, with a legend. Hover a slice or legend row to focus it. */
function UsageChart({ usage, total }: { usage: Usage[]; total: number }) {
  const [focus, setFocus] = useState<number | null>(null);
  const used = usage.filter((u) => u.count > 0);
  const unused = usage.filter((u) => u.count === 0);

  if (used.length === 0) return <p className="muted">No resumes used for these jobs.</p>;

  const size = 220;
  const stroke = 34;
  const r = (size - stroke) / 2 - 6;
  const c = 2 * Math.PI * r;
  const gap = used.length > 1 ? 2 : 0; // small gap between slices
  const sum = used.reduce((s, u) => s + u.count, 0);
  const color = (i: number) => `var(--pie-${(i % 10) + 1})`;

  let offset = 0;
  const slices = used.map((u, i) => {
    const len = (u.count / sum) * c;
    const slice = { u, i, len: Math.max(len - gap, 0.5), offset };
    offset += len;
    return slice;
  });

  const f = focus !== null ? used[focus] : null;
  const pct = (n: number) => (total ? Math.round((n / total) * 100) : 0);

  return (
    <div className="donut-wrap">
      <div className="donut">
        <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`} role="img" aria-label="Resume usage donut chart">
          <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke="var(--border)" strokeWidth={stroke} />
          {slices.map((s) => (
            <circle
              key={`${s.u.candidate}|${s.u.label}`}
              cx={size / 2}
              cy={size / 2}
              r={r}
              fill="none"
              stroke={color(s.i)}
              strokeWidth={focus === s.i ? stroke + 8 : stroke}
              strokeDasharray={`${s.len} ${c - s.len}`}
              strokeDashoffset={-s.offset}
              transform={`rotate(-90 ${size / 2} ${size / 2})`}
              className={`slice ${focus !== null && focus !== s.i ? "dim" : ""}`}
              onMouseEnter={() => setFocus(s.i)}
              onMouseLeave={() => setFocus(null)}
            >
              <title>{`${s.u.candidate} · ${s.u.label}: ${s.u.count} jobs (${pct(s.u.count)}%)`}</title>
            </circle>
          ))}
        </svg>
        <div className="donut-center">
          {f ? (
            <>
              <div className="big">{f.count}</div>
              <div className="small-text">{f.candidate.split(/\s+/)[0]} · {f.label}</div>
              <div className="small-text muted">{pct(f.count)}% of jobs</div>
            </>
          ) : (
            <>
              <div className="big">{total}</div>
              <div className="small-text muted">jobs</div>
            </>
          )}
        </div>
      </div>

      <div className="donut-legend">
        {used.map((u, i) => (
          <div
            key={`${u.candidate}|${u.label}`}
            className={`legend-row ${focus === i ? "on" : ""}`}
            onMouseEnter={() => setFocus(i)}
            onMouseLeave={() => setFocus(null)}
            title={`${u.pdf}\nLast used: ${u.lastUsed.slice(0, 10)}`}
          >
            <span className="swatch" style={{ background: color(i) }} />
            <span className="legend-name">
              <strong>{u.candidate.split(/\s+/)[0]}</strong> <span className="tag sm">{u.label}</span>
            </span>
            <span className="legend-num">{u.count}</span>
            <span className="legend-pct muted">{pct(u.count)}%</span>
            <span className="legend-ats">
              {u.avgAts === null ? <span className="muted">-</span> : <span className={`pill ${scoreClass(u.avgAts)}`}>{u.avgAts}</span>}
            </span>
          </div>
        ))}
        <div className="legend-foot small-text muted">
          <span>Count · share · avg ATS</span>
        </div>
        {unused.length > 0 && (
          <p className="small-text muted">
            Never used: {unused.map((u) => `${u.candidate.split(/\s+/)[0]} ${u.label}`).join(", ")}
          </p>
        )}
      </div>
    </div>
  );
}

/* ---------- Applications over time ---------- */

type Period = "day" | "week" | "month";

const pad2 = (n: number) => String(n).padStart(2, "0");
const ymd = (d: Date) => `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
const parseDay = (s: string) => {
  const [y, m, d] = s.slice(0, 10).split("-").map(Number);
  return new Date(y, m - 1, d);
};
/** Monday of the week that contains d. */
const weekStart = (d: Date) => {
  const x = new Date(d.getFullYear(), d.getMonth(), d.getDate());
  x.setDate(x.getDate() - ((x.getDay() + 6) % 7));
  return x;
};
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

type Bucket = {
  key: string;
  label: string;
  title: string;
  total: number;
  contacts: number; // jobs where a hiring contact (person) was found
  byCandidate: Record<string, number>;
  avgAts: number | null;
};

/** Group jobs into consecutive day / week / month buckets ending today (empty buckets included). */
function buildBuckets(rows: HistoryRow[], period: Period, today: Date): Bucket[] {
  const keyOf = (d: Date) =>
    period === "day" ? ymd(d) : period === "week" ? ymd(weekStart(d)) : `${d.getFullYear()}-${pad2(d.getMonth() + 1)}`;

  // Range: day = last 30 days, week = last 12 weeks, month = last 12 months, never before the first job.
  const first = rows.reduce<Date | null>((m, r) => {
    const d = parseDay(r.savedAt);
    return !m || d < m ? d : m;
  }, null);
  const start = new Date(today);
  if (period === "day") start.setDate(start.getDate() - 29);
  if (period === "week") start.setTime(weekStart(today).getTime() - 11 * 7 * 86400000);
  if (period === "month") start.setMonth(start.getMonth() - 11, 1);
  let cur = first && first > start ? first : start;
  cur = period === "week" ? weekStart(cur) : period === "month" ? new Date(cur.getFullYear(), cur.getMonth(), 1) : new Date(cur);

  const buckets: Bucket[] = [];
  const index = new Map<string, Bucket>();
  while (cur <= today) {
    const key = keyOf(cur);
    const end = new Date(cur);
    if (period === "week") end.setDate(end.getDate() + 6);
    const b: Bucket = {
      key,
      label:
        period === "day" ? `${cur.getMonth() + 1}/${cur.getDate()}`
        : period === "week" ? `${cur.getMonth() + 1}/${cur.getDate()}`
        : MONTHS[cur.getMonth()],
      title:
        period === "day" ? `${MONTHS[cur.getMonth()]} ${cur.getDate()}, ${cur.getFullYear()}`
        : period === "week" ? `Week of ${MONTHS[cur.getMonth()]} ${cur.getDate()} – ${MONTHS[end.getMonth()]} ${end.getDate()}`
        : `${MONTHS[cur.getMonth()]} ${cur.getFullYear()}`,
      total: 0,
      contacts: 0,
      byCandidate: {},
      avgAts: null,
    };
    buckets.push(b);
    index.set(key, b);
    if (period === "day") cur = new Date(cur.getFullYear(), cur.getMonth(), cur.getDate() + 1);
    else if (period === "week") cur = new Date(cur.getFullYear(), cur.getMonth(), cur.getDate() + 7);
    else cur = new Date(cur.getFullYear(), cur.getMonth() + 1, 1);
  }

  const scores = new Map<string, number[]>();
  for (const r of rows) {
    const b = index.get(keyOf(parseDay(r.savedAt)));
    if (!b) continue; // older than the shown range
    b.total++;
    if (r.contactName.trim()) b.contacts++;
    b.byCandidate[r.candidate] = (b.byCandidate[r.candidate] ?? 0) + 1;
    if (r.atsScore !== null) scores.set(b.key, [...(scores.get(b.key) ?? []), r.atsScore]);
  }
  for (const b of buckets) {
    const s = scores.get(b.key);
    b.avgAts = s?.length ? Math.round(s.reduce((a, x) => a + x, 0) / s.length) : null;
  }
  return buckets;
}

function Timeline({ rows }: { rows: HistoryRow[] }) {
  const [period, setPeriod] = useState<Period>("day");
  const today = new Date();
  today.setHours(0, 0, 0, 0);

  const buckets = buildBuckets(rows, period, today);
  const max = Math.max(1, ...buckets.map((b) => b.total));
  const candidates = [...new Set(rows.map((r) => r.candidate))].sort();
  const color = (c: string) => `var(--series-${(candidates.indexOf(c) % 4) + 1})`;

  // Summary numbers (always by day, independent of the chart's period).
  const todayKey = ymd(today);
  const wk = weekStart(today);
  const last30 = new Date(today);
  last30.setDate(last30.getDate() - 29);
  const perDay = new Map<string, number>();
  for (const r of rows) perDay.set(r.savedAt.slice(0, 10), (perDay.get(r.savedAt.slice(0, 10)) ?? 0) + 1);
  const countSince = (d: Date) => rows.filter((r) => parseDay(r.savedAt) >= d).length;
  const contactsSince = (d: Date) => rows.filter((r) => parseDay(r.savedAt) >= d && r.contactName.trim()).length;
  const contactLine = (n: number) => <span className="muted small-text"> · 👤 {n} contact{n === 1 ? "" : "s"}</span>;
  const busiest = [...perDay.entries()].sort((a, b) => b[1] - a[1] || b[0].localeCompare(a[0]))[0];
  const activeDays30 = [...perDay.keys()].filter((k) => parseDay(k) >= last30).length;
  const n30 = countSince(last30);

  // Thin out x labels when there are many columns.
  const every = buckets.length > 20 ? 3 : buckets.length > 12 ? 2 : 1;

  return (
    <section className="card">
      <div className="row spread">
        <h2>Applications over time</h2>
        <div className="seg" role="tablist" aria-label="Group by">
          {(["day", "week", "month"] as const).map((p) => (
            <button key={p} type="button" role="tab" aria-selected={period === p} className={period === p ? "on" : ""} onClick={() => setPeriod(p)}>
              {p === "day" ? "Day" : p === "week" ? "Week" : "Month"}
            </button>
          ))}
        </div>
      </div>

      <div className="usage-summary">
        <div className="usage-stat"><span className="k">Today</span><span className="v">{perDay.get(todayKey) ?? 0}{contactLine(contactsSince(today))}</span></div>
        <div className="usage-stat"><span className="k">This week</span><span className="v">{countSince(wk)}{contactLine(contactsSince(wk))}</span></div>
        <div className="usage-stat">
          <span className="k">Last 30 days</span>
          <span className="v">{n30} <span className="muted small-text">· {activeDays30 ? (n30 / activeDays30).toFixed(1) : 0}/active day</span></span>
        </div>
        <div className="usage-stat">
          <span className="k">Busiest day</span>
          <span className="v">{busiest ? <>{busiest[1]} <span className="muted small-text">· {busiest[0]}</span></> : "-"}</span>
        </div>
      </div>

      {rows.length === 0 ? (
        <p className="muted">No jobs to chart.</p>
      ) : (
        <>
          {candidates.length > 1 && (
            <div className="legend">
              {candidates.map((c) => (
                <span key={c} className="legend-item"><span className="swatch" style={{ background: color(c) }} /> {c}</span>
              ))}
            </div>
          )}
          <div className="cols-scroll">
            <div className="cols" style={{ minWidth: `${buckets.length * 22}px` }}>
              {buckets.map((b, i) => (
                <div
                  key={b.key}
                  className={`col ${b.key === (period === "day" ? todayKey : period === "week" ? ymd(wk) : todayKey.slice(0, 7)) ? "now" : ""}`}
                  title={`${b.title}\n${b.total} job${b.total === 1 ? "" : "s"}\nContact found: ${b.contacts}${Object.entries(b.byCandidate).map(([c, n]) => `\n${c}: ${n}`).join("")}${b.avgAts !== null ? `\nAvg ATS: ${b.avgAts}` : ""}`}
                >
                  <div className="col-val">{b.total || ""}</div>
                  <div className="col-sub" title="Hiring contact found">{b.total ? `👤 ${b.contacts}` : ""}</div>
                  <div className="col-track">
                    <div className="col-stack" style={{ height: `${(b.total / max) * 100}%` }}>
                      {candidates.filter((c) => b.byCandidate[c]).map((c) => (
                        <div key={c} style={{ flexGrow: b.byCandidate[c], background: color(c) }} />
                      ))}
                    </div>
                  </div>
                  <div className="col-label">{i % every === 0 || i === buckets.length - 1 ? b.label : ""}</div>
                </div>
              ))}
            </div>
          </div>
          <p className="muted small-text">
            {period === "day" ? "Last 30 days" : period === "week" ? "Last 12 weeks (weeks start Monday)" : "Last 12 months"}. Hover a column for details.
          </p>
        </>
      )}
    </section>
  );
}

/* ---------- Applications by industry ---------- */

const NOT_RECORDED = "not recorded";

type IndustryStat = {
  key: string; // industryCategory, or NOT_RECORDED
  count: number;
  byCandidate: Record<string, number>;
  sameMatch: number; // jobs where the chosen candidate had worked in this industry
  matchKnown: number; // jobs with an industry match recorded
  avgAts: number | null;
  examples: string[]; // a few of the companies' plain-words industries
};

function industryStats(rows: HistoryRow[]): IndustryStat[] {
  const map = new Map<string, IndustryStat & { scores: number[] }>();
  for (const r of rows) {
    const key = r.industryCategory || NOT_RECORDED;
    let s = map.get(key);
    if (!s) {
      s = { key, count: 0, byCandidate: {}, sameMatch: 0, matchKnown: 0, avgAts: null, examples: [], scores: [] };
      map.set(key, s);
    }
    s.count++;
    s.byCandidate[r.candidate] = (s.byCandidate[r.candidate] ?? 0) + 1;
    if (r.industryMatch) {
      s.matchKnown++;
      if (r.industryMatch === "same") s.sameMatch++;
    }
    if (r.atsScore !== null) s.scores.push(r.atsScore);
    if (r.industry && s.examples.length < 5) s.examples.push(`${r.company}: ${r.industry}`);
  }
  return [...map.values()]
    .map(({ scores, ...s }) => ({ ...s, avgAts: scores.length ? Math.round(scores.reduce((a, x) => a + x, 0) / scores.length) : null }))
    .sort((a, b) => (a.key === NOT_RECORDED ? 1 : b.key === NOT_RECORDED ? -1 : b.count - a.count));
}

function IndustryBreakdown({
  rows,
  picked,
  onPick,
}: {
  rows: HistoryRow[];
  picked: string;
  onPick: (key: string) => void;
}) {
  const stats = industryStats(rows);
  const max = Math.max(1, ...stats.map((s) => s.count));
  // Same candidate colors as "Applications over time".
  const candidates = [...new Set(rows.map((r) => r.candidate))].sort();
  const color = (c: string) => `var(--series-${(candidates.indexOf(c) % 4) + 1})`;
  const total = rows.length;

  return (
    <section className="card">
      <div className="row spread">
        <h2>Applications by industry</h2>
        <span className="muted small-text">
          {stats.filter((s) => s.key !== NOT_RECORDED).length} industries across {total} jobs
          {picked && (
            <>
              {" · "}
              <button type="button" className="link-btn" onClick={() => onPick("")}>Show all industries</button>
            </>
          )}
        </span>
      </div>
      <p className="muted small-text">
        Which industries you applied to, split by candidate. &quot;Same-industry pick&quot; = how often the chosen candidate had
        worked in that industry. Click a row to narrow the page to that industry.
      </p>
      {stats.length === 0 ? (
        <p className="muted">No jobs to analyze.</p>
      ) : (
        <>
          {candidates.length > 1 && (
            <div className="legend">
              {candidates.map((c) => (
                <span key={c} className="legend-item"><span className="swatch" style={{ background: color(c) }} /> {c}</span>
              ))}
            </div>
          )}
          <div className="table-wrap">
            <table className="history usage">
              <thead>
                <tr>
                  <th>#</th>
                  <th>Industry</th>
                  <th>Jobs</th>
                  <th className="bar-col"></th>
                  <th>Same-industry pick</th>
                  <th>Avg ATS</th>
                </tr>
              </thead>
              <tbody>
                {stats.map((s, i) => (
                  <tr
                    key={s.key}
                    className={`clickable ${picked === s.key ? "on" : ""}`}
                    onClick={() => onPick(picked === s.key ? "" : s.key)}
                    title={[
                      ...Object.entries(s.byCandidate).sort((a, b) => b[1] - a[1]).map(([c, n]) => `${c}: ${n}`),
                      ...(s.examples.length ? ["", ...s.examples] : []),
                    ].join("\n")}
                  >
                    <td className="muted small-text">{i + 1}</td>
                    <td>
                      {s.key === NOT_RECORDED ? <span className="muted">Not recorded</span> : <span className="tag sm">{s.key}</span>}
                    </td>
                    <td className="num">
                      {s.count}
                      <span className="muted small-text"> ({total ? Math.round((s.count / total) * 100) : 0}%)</span>
                    </td>
                    <td className="bar-col">
                      <div className="bar-track" style={{ display: "flex", width: `${(s.count / max) * 100}%` }}>
                        {candidates.filter((c) => s.byCandidate[c]).map((c) => (
                          <div key={c} style={{ flexGrow: s.byCandidate[c], background: color(c) }} />
                        ))}
                      </div>
                    </td>
                    <td>
                      {s.matchKnown === 0 ? (
                        <span className="muted">-</span>
                      ) : (
                        <span className={`pill ${s.sameMatch / s.matchKnown >= 0.6 ? "good" : s.sameMatch / s.matchKnown >= 0.3 ? "ok" : "low"}`}>
                          {Math.round((s.sameMatch / s.matchKnown) * 100)}%
                        </span>
                      )}
                    </td>
                    <td>{s.avgAts === null ? <span className="muted">-</span> : <span className={`pill ${scoreClass(s.avgAts)}`}>{s.avgAts}</span>}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
    </section>
  );
}

/** Merge common spellings of the same technology. */
const TECH_ALIASES: Record<string, string> = {
  postgres: "postgresql",
  "postgre sql": "postgresql",
  js: "javascript",
  ts: "typescript",
  node: "node.js",
  nodejs: "node.js",
  "react.js": "react",
  reactjs: "react",
  "next.js": "next.js",
  nextjs: "next.js",
  golang: "go",
  k8s: "kubernetes",
  "amazon web services": "aws",
  gcp: "google cloud",
  "google cloud platform": "google cloud",
  "c sharp": "c#",
  ".net core": ".net",
  "asp.net": ".net",
  "asp.net core": ".net",
  llms: "llm",
  "large language models": "llm",
};

function techKey(t: string): string {
  const k = t.trim().toLowerCase().replace(/\s+/g, " ");
  return TECH_ALIASES[k] ?? k;
}

type TechStat = { key: string; name: string; count: number; primary: number; avgAts: number | null; topResume: string };

function techStats(rows: HistoryRow[]): TechStat[] {
  const map = new Map<string, { names: Map<string, number>; count: number; primary: number; scores: number[]; resumes: Map<string, number> }>();
  for (const j of rows) {
    const seen = new Set<string>();
    j.techStack.forEach((t, i) => {
      const k = techKey(t);
      if (!k || seen.has(k)) return;
      seen.add(k);
      let s = map.get(k);
      if (!s) map.set(k, (s = { names: new Map(), count: 0, primary: 0, scores: [], resumes: new Map() }));
      s.names.set(t.trim(), (s.names.get(t.trim()) ?? 0) + 1);
      s.count++;
      if (i === 0) s.primary++;
      if (j.atsScore !== null) s.scores.push(j.atsScore);
      const r = `${j.candidate} · ${j.resumeLabel}`;
      s.resumes.set(r, (s.resumes.get(r) ?? 0) + 1);
    });
  }
  const top = (m: Map<string, number>) => [...m.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? "";
  return [...map.entries()]
    .map(([key, s]) => ({
      key,
      name: top(s.names), // most common spelling
      count: s.count,
      primary: s.primary,
      avgAts: s.scores.length ? Math.round(s.scores.reduce((a, b) => a + b, 0) / s.scores.length) : null,
      topResume: top(s.resumes),
    }))
    .sort((a, b) => b.count - a.count || b.primary - a.primary || a.name.localeCompare(b.name));
}

function TechStack({ stats, total, onPick }: { stats: TechStat[]; total: number; onPick: (name: string) => void }) {
  const [showAll, setShowAll] = useState(false);
  const max = Math.max(1, ...stats.map((s) => s.count));
  const list = showAll ? stats : stats.slice(0, 10);

  return (
    <section className="card">
      <div className="row spread">
        <h2>Tech stack</h2>
        <span className="muted small-text">{stats.length} technologies across {total} jobs</span>
      </div>
      <p className="muted small-text">
        How often each technology is a main requirement in the jobs shown. &quot;As #1&quot; = listed as the job&apos;s core tech. Click a row to narrow the stats to jobs that use it.
      </p>
      {stats.length === 0 ? (
        <p className="muted">No jobs to analyze.</p>
      ) : (
        <>
          <div className="table-wrap">
            <table className="history usage">
              <thead>
                <tr>
                  <th>#</th>
                  <th>Tech</th>
                  <th>Jobs</th>
                  <th className="bar-col"></th>
                  <th>As #1</th>
                  <th>Avg ATS</th>
                  <th>Most used resume</th>
                </tr>
              </thead>
              <tbody>
                {list.map((s, i) => (
                  <tr key={s.key} className="clickable" onClick={() => onPick(s.name)} title={`Show jobs with ${s.name}`}>
                    <td className="muted small-text">{i + 1}</td>
                    <td><span className="tag sm">{s.name}</span></td>
                    <td className="num">
                      {s.count}
                      <span className="muted small-text"> ({total ? Math.round((s.count / total) * 100) : 0}%)</span>
                    </td>
                    <td className="bar-col">
                      <div className="bar-track"><div className="bar-fill" style={{ width: `${(s.count / max) * 100}%` }} /></div>
                    </td>
                    <td className="num">{s.primary || <span className="muted">-</span>}</td>
                    <td>{s.avgAts === null ? <span className="muted">-</span> : <span className={`pill ${scoreClass(s.avgAts)}`}>{s.avgAts}</span>}</td>
                    <td className="small-text">{s.topResume}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {stats.length > 10 && (
            <div className="row">
              <button type="button" className="btn small" onClick={() => setShowAll((v) => !v)}>
                {showAll ? "Show top 10" : `Show all ${stats.length}`}
              </button>
            </div>
          )}
        </>
      )}
    </section>
  );
}

/** Filter groups built from LinkedIn's size ranges. */
const SIZE_GROUPS = [
  { key: "1-10", label: "1-10", ranges: ["1", "2-10"] },
  { key: "11-50", label: "11-50", ranges: ["11-50"] },
  { key: "51-200", label: "51-200", ranges: ["51-200"] },
  { key: "201-500", label: "201-500", ranges: ["201-500"] },
  { key: "501-1,000", label: "501-1,000", ranges: ["501-1,000"] },
  { key: "1,001+", label: "1,001+", ranges: ["1,001-5,000", "5,001-10,000", "10,001+"] },
  { key: "unknown", label: "Unknown", ranges: ["unknown"] },
] as const;

function sizeGroup(size: string): string {
  return SIZE_GROUPS.find((g) => (g.ranges as readonly string[]).includes(size))?.key ?? "unknown";
}

function scoreClass(n: number) {
  if (n >= 85) return "good";
  if (n >= 70) return "ok";
  return "low";
}

export default function History({ rows, resumes }: { rows: HistoryRow[]; resumes: ResumeInfo[] }) {
  const [sizes, setSizes] = useState<string[]>([]); // empty = all sizes
  const [candidate, setCandidate] = useState("");
  const [query, setQuery] = useState("");
  const [industry, setIndustry] = useState(""); // an industryCategory, NOT_RECORDED, or "" for all

  const counts = useMemo(() => {
    const c: Record<string, number> = {};
    for (const r of rows) c[sizeGroup(r.size)] = (c[sizeGroup(r.size)] ?? 0) + 1;
    return c;
  }, [rows]);
  const candidates = useMemo(() => [...new Set(rows.map((r) => r.candidate))].sort(), [rows]);

  const shown = rows.filter((r) => {
    if (sizes.length && !sizes.includes(sizeGroup(r.size))) return false;
    if (candidate && r.candidate !== candidate) return false;
    if (industry && (r.industryCategory || NOT_RECORDED) !== industry) return false;
    const q = query.trim().toLowerCase();
    if (
      q &&
      ![r.company, r.jobTitle, ...r.techStack].some((s) => s.toLowerCase().includes(q)) &&
      !r.techStack.some((t) => techKey(t) === techKey(q))
    ) {
      return false;
    }
    return true;
  });

  const scored = shown.filter((r) => r.atsScore !== null);
  const avgAts = scored.length ? Math.round(scored.reduce((s, r) => s + (r.atsScore ?? 0), 0) / scored.length) : null;
  const withContact = shown.filter((r) => r.contactName.trim()).length;

  // With a candidate picked, only that candidate's resumes are listed.
  const usage = resumeUsage(shown, candidate ? resumes.filter((r) => r.candidate === candidate) : resumes);

  const toggle = (key: string) => setSizes((s) => (s.includes(key) ? s.filter((k) => k !== key) : [...s, key]));

  return (
    <main className="wrap wide">
      <header className="top row spread">
        <div>
          <h1>Applied jobs</h1>
          <p className="muted">
            {shown.length} of {rows.length} jobs
            {avgAts !== null && <> · avg ATS {avgAts}%</>}
            {" · "}
            <span title="Jobs where a hiring contact (person) was found">
              {withContact} with a hiring contact found
            </span>
          </p>
        </div>
        <Link className="btn" href="/">← Analyze a job</Link>
      </header>

      <FollowUpPanel rows={rows} />

      <section className="card">
        <div className="filter-row">
          <span className="filter-label">Company size</span>
          <div className="chips">
            <button type="button" className={`chip filter ${sizes.length === 0 ? "on" : ""}`} onClick={() => setSizes([])}>
              All <span className="count">{rows.length}</span>
            </button>
            {SIZE_GROUPS.map((g) => (
              <button
                key={g.key}
                type="button"
                className={`chip filter ${sizes.includes(g.key) ? "on" : ""}`}
                onClick={() => toggle(g.key)}
                disabled={!counts[g.key]}
              >
                {g.label} <span className="count">{counts[g.key] ?? 0}</span>
              </button>
            ))}
          </div>
        </div>
        <div className="row">
          <input
            id="history-search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search company, job title or stack"
          />
          <label className="inline">
            Candidate
            <select value={candidate} onChange={(e) => setCandidate(e.target.value)}>
              <option value="">All</option>
              {candidates.map((c) => <option key={c} value={c}>{c}</option>)}
            </select>
          </label>
        </div>
      </section>

      <Timeline rows={shown} />

      <IndustryBreakdown rows={shown} picked={industry} onPick={setIndustry} />

      {SHOW_RESUME_USAGE && <ResumeUsage usage={usage} total={shown.length} />}

      {SHOW_TECH_STACK && (
        <>
          <TechStack
            stats={techStats(shown)}
            total={shown.length}
            onPick={(name) => {
              setQuery(name);
              document.getElementById("history-search")?.scrollIntoView({ behavior: "smooth", block: "center" });
            }}
          />
        </>
      )}

    </main>
  );
}
