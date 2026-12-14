import fs from "node:fs/promises";
import path from "node:path";
import crypto from "node:crypto";
import type { SalaryInfo } from "./salary";

export type JobLogEntry = {
  id: string;
  savedAt: string; // local time, "YYYY-MM-DD HH:mm:ss"
  timezone: string;
  company: string;
  jobTitle: string;
  techStack: string[]; // 3-5 main technologies
  candidate: string; // who the chosen resume belongs to
  resumeLabel: string; // ai, backend, data, devops, full stack, ml
  resumeFile: string; // PDF to attach
  atsScore: number | null; // estimated ATS score of the chosen resume
  emailTo: string; // contact email from the posting, else one found by the web search
  emailToSource?: string; // "job posting" | "web search" | ""
  emailSubject: string;
  emailBody?: string; // the cover letter email as generated (greeting set to the contact's first name if found)
  companyUrl?: string;
  companySize?: {
    size: string; // LinkedIn range, e.g. "51-200", or "unknown"
    linkedinMembers: number; // employees on LinkedIn, 0 if not stated
    linkedinUrl: string;
    source: string; // "linkedin" | "other" | "none"
    verified: boolean;
  } | null;
  industry?: string; // company's business domain
  industryCategory?: string; // one of INDUSTRY_CATEGORIES (lib/analyze.ts), e.g. "healthcare", "fintech"
  industryMatch?: string; // "same" | "related" | "different" for the chosen resume
  workplace?: string; // "remote" | "hybrid" | "onsite" | "unknown"
  location?: string;
  emailDomain?: string; // company email domain verified by DNS MX lookup, "" if none
  salary?: SalaryInfo; // posted pay, or researched market pay, plus the recommended ask
  hiringContact?: {
    name: string;
    role: string;
    email: string; // publicly listed email found by the search, if any
    linkedin: string; // direct profile if verified, else a LinkedIn search URL
    linkedinVerified: boolean;
    confidence: string;
    evidence: string;
  } | null;
  jobDescription: string;
  /** Extra cover letters, one per other candidate, when 2+ candidates scored above the ATS bar (lib/analyze.ts). */
  coverLetters?: {
    candidate: string;
    resumeLabel: string;
    resumeFile: string;
    atsScore: number | null;
    emailSubject: string;
    emailBody: string;
  }[];
  /** Bonus questions the company asked after the application, with the answers given. */
  followUps?: FollowUp[];
};

/** kind "reply": `question` is a summary of the client's message and `answer` is the reply email. */
export type FollowUp = { askedAt: string; question: string; answer: string; kind?: "answer" | "reply" };

const DATA_DIR = path.join(process.cwd(), "data");
export const JOB_LOG_FILE = path.join(DATA_DIR, "jobs.json");

function localTimestamp(d = new Date()): string {
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}

async function readLog(): Promise<JobLogEntry[]> {
  try {
    const parsed = JSON.parse(await fs.readFile(JOB_LOG_FILE, "utf8"));
    return Array.isArray(parsed) ? parsed : [];
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return [];
    // Don't silently overwrite a file we can't parse; keep a copy first.
    await fs.copyFile(JOB_LOG_FILE, `${JOB_LOG_FILE}.corrupt-${Date.now()}`).catch(() => {});
    return [];
  }
}

/** All saved jobs, newest first. */
export async function listJobs(): Promise<JobLogEntry[]> {
  return (await readLog()).reverse();
}

export type AlreadyApplied = {
  company: string;
  jobTitle: string;
  candidate: string;
  savedAt: string;
  matchedBy: "website" | "company name";
};

/** "https://www.ascertain.com/company" -> "ascertain.com" */
export function companyDomain(url: string): string {
  try {
    return new URL(url).hostname.toLowerCase().replace(/^www\./, "");
  } catch {
    return "";
  }
}

/** "Ascertain, Inc." -> "ascertain". Drops case, punctuation and legal suffixes. */
function normalizeCompanyName(name: string): string {
  return name
    .toLowerCase()
    .replace(/&/g, " and ")
    .replace(/[^a-z0-9 ]+/g, " ")
    .replace(/\b(inc|llc|ltd|limited|corp|corporation|company|co|gmbh|plc|pbc)\b/g, " ")
    .replace(/\s+/g, "");
}

/** The most recent saved job at the same company (same website domain, or same company name), if any. */
export async function findAppliedCompany(by: { url?: string; name?: string }): Promise<AlreadyApplied | null> {
  const domain = by.url ? companyDomain(by.url) : "";
  const name = by.name ? normalizeCompanyName(by.name) : "";
  if (!domain && !name) return null;

  const log = await readLog();
  for (let i = log.length - 1; i >= 0; i--) {
    const e = log[i];
    const matchedBy =
      domain && e.companyUrl && companyDomain(e.companyUrl) === domain
        ? "website"
        : name && e.company && normalizeCompanyName(e.company) === name
          ? "company name"
          : null;
    if (matchedBy) {
      return { company: e.company, jobTitle: e.jobTitle, candidate: e.candidate, savedAt: e.savedAt, matchedBy };
    }
  }
  return null;
}

export async function getJob(id: string): Promise<JobLogEntry | null> {
  return (await readLog()).find((e) => e.id === id) ?? null;
}

/** Delete a saved job (and its follow-ups). Returns the removed entry. */
export function removeJob(id: string): Promise<JobLogEntry> {
  return updateLog((log) => {
    const i = log.findIndex((e) => e.id === id);
    if (i < 0) throw new Error("That job is no longer in data/jobs.json.");
    return log.splice(i, 1)[0];
  });
}

// Serialize writes so two quick submissions can't clobber each other.
let queue: Promise<unknown> = Promise.resolve();

/** Read-modify-write the whole log, one change at a time, with an atomic file replace. */
function updateLog<T>(change: (log: JobLogEntry[]) => T): Promise<T> {
  const run = queue.then(async () => {
    await fs.mkdir(DATA_DIR, { recursive: true });
    const log = await readLog();
    const result = change(log);
    const tmp = `${JOB_LOG_FILE}.tmp`;
    await fs.writeFile(tmp, JSON.stringify(log, null, 2), "utf8");
    await fs.rename(tmp, JOB_LOG_FILE);
    return result;
  });
  queue = run.catch(() => {});
  return run;
}

export function saveJob(input: Omit<JobLogEntry, "id" | "savedAt" | "timezone">): Promise<JobLogEntry> {
  const entry: JobLogEntry = {
    id: crypto.randomUUID(),
    savedAt: localTimestamp(),
    timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    ...input,
  };
  return updateLog((log) => {
    log.push(entry);
    return entry;
  });
}

/** Append answered bonus questions to a saved job. Returns the job's full follow-up list. */
export function addFollowUps(jobId: string, qa: Omit<FollowUp, "askedAt">[]): Promise<FollowUp[]> {
  const askedAt = localTimestamp();
  return updateLog((log) => {
    const job = log.find((e) => e.id === jobId);
    if (!job) throw new Error("That job is no longer in data/jobs.json.");
    job.followUps = [...(job.followUps ?? []), ...qa.map((q) => ({ askedAt, ...q }))];
    return job.followUps;
  });
}
