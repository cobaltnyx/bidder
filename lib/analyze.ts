import Anthropic from "@anthropic-ai/sdk";
import { zodOutputFormat } from "@anthropic-ai/sdk/helpers/zod";
import { z } from "zod";
import { loadResumes, type Resume } from "./resumes";
import { scoreResume, type Keyword } from "./ats";
import type { AlreadyApplied } from "./jobLog";
import type { EmailDomain } from "./emailDomain";
import { SKIPPED_INDUSTRY_RULES, WORKPLACE_RULES } from "./prescreen";
import type { SalaryInfo } from "./salary";
const MODEL = "claude-opus-5-5";
export const MAX_EMAIL_WORDS = 110;
// The ATS score is informational only: it never skips a job. A job is skipped when no candidate
// has done the kind of work the JD wants (task fit "weak" for everyone).
/** Skip jobs that require office days (hybrid or onsite). Set false to allow them. */
export const SKIP_NON_REMOTE = true;

export const INDUSTRY_CATEGORIES = [
  "healthcare", "fintech", "insurance", "ecommerce/retail", "marketing/adtech", "education", "hr/recruiting",
  "real estate/proptech", "logistics/supply chain", "energy/climate", "government/defense", "media/entertainment",
  "gaming", "security", "blockchain/crypto", "legal/legaltech", "developer tools/infrastructure", "ai/data platform", "b2b saas (general)", "other",
] as const;

/**
 * Candidate choice: industry first (same beats related beats different), then tech stack fit, then
 * task fit (has the candidate done what the JD wants done?), whatever the ATS scores. The resume is
 * chosen afterwards, among that candidate's versions, by tech stack then by the work its bullets show.
 */
const INDUSTRY_TIER = { same: 0, related: 1, different: 2 } as const;
/** Stack fit and task fit levels. */
const FIT_TIER = { strong: 0, partial: 1, weak: 2 } as const;

export const AnalysisSchema = z.object({
  job: z.object({
    title: z.string().describe("Job title as written in the posting"),
    company: z.string().describe("Company name, or empty string if not stated"),
    techStack: z
      .array(z.string())
      .describe("The 3-5 most important technologies of the role, most central first, e.g. ['Python', 'React', 'AWS']"),
    industry: z.string().describe("The company's business, in plain words, e.g. 'Elder care / aging-in-place platform', 'Fintech payments'"),
    industryCategory: z
      .enum(INDUSTRY_CATEGORIES)
      .describe("The company's industry category, using the definitions in the instructions"),
    workplace: z
      .enum(["remote", "hybrid", "onsite", "unknown"])
      .describe(
        "For a candidate far from any office, per the workplace rules: remote (incl. remote allowed outside an office area, occasional events/travel); hybrid = regular office days for everyone; onsite = in office",
      ),
    location: z.string().describe("Office location or remote region as stated, e.g. 'Remote (US)', 'San Francisco, CA', or empty string"),
    workplaceNote: z.string().describe("Short quote or paraphrase of the posting's wording on remote/office work, or empty string"),
    clearance: z
      .enum(["required", "preferred", "none"])
      .describe(
        "Security clearance: required = must hold one, or must be able to obtain/maintain one (Secret, Top Secret, TS/SCI, Public Trust, DoD, polygraph...); preferred = only a plus / nice to have; none = not mentioned",
      ),
    clearanceNote: z.string().describe("Short quote of the posting's clearance wording, or empty string"),
  }),
  hiringIntent: z
    .object({
      // Plain strings, not enums: with the rest of the schema, extra enums and nested objects
      // push the structured-output grammar over the API's size limit. Normalized after parsing.
      primaryAction: z.string().describe("One word: BUILD, UPDATE, INTEGRATE, MIGRATE or OPERATE"),
      primaryDeliverable: z
        .string()
        .describe("The main thing to deliver, as '<ACTION> <specific product/feature/service/workflow/system> using <technologies named in the JD>'"),
      secondaryDeliverables: z.array(z.string()).describe("Up to three other requested outputs, each '<ACTION> <what>'; empty if none"),
      productionExpectation: z
        .string()
        .describe("Prototype, new production system, extend a live product, maintain/operate in production, etc., as the JD implies"),
      coreRequirement: z.string().describe("The core hiring requirement in one or two sentences: why this seat exists, not a summary of the JD"),
      problem: z
        .string()
        .describe("The business or technical problem the company wants this hire to solve; end with ' (explicit)' if the JD states it, ' (inferred)' if read between the lines"),
      revealingQuotes: z
        .array(z.string())
        .describe("The one or two sentences from the JD that best reveal the requirement, copied EXACTLY, word for word"),
      differentiators: z
        .array(z.string())
        .describe("The top three skills or experiences that separate the hire from an average applicant, most important first; end each with ' (explicit)' or ' (inferred)'"),
      mandatory: z.array(z.string()).describe("Mandatory screening requirements the JD states explicitly (must-haves, knock-outs, exclusions)"),
      interviewEvidence: z
        .array(z.string())
        .describe("2-4 concrete things a candidate must show on the resume or in the email to get an interview"),
      secondary: z.array(z.string()).describe("Secondary or optional requirements (nice to have, bonus, preferred)"),
      confidence: z.string().describe("One word: high, medium or low confidence in this interpretation"),
    })
    .describe("Hiring-manager read of WHY the company is hiring, done before scoring"),
  candidateIndustryFit: z
    .array(
      z.object({
        candidate: z.string().describe("Candidate name exactly as in the resume library"),
        // Plain strings, not enums or extra fields: this array sits near the structured-output grammar
        // size limit (adding two fields here broke it). Level + evidence share one string, split after parsing.
        employers: z.string().describe("The candidate's employers with each one's industry category, e.g. 'Truveta (healthcare), Uber Health (healthcare)'"),
        match: z
          .string()
          .describe("One word: same = has worked at a company in the job's industryCategory; related = adjacent; different = none"),
        stack: z
          .string()
          .describe("'strong', 'partial' or 'weak', then ' - ' and the evidence. Does this candidate's real work (bullets, not skills lists) use job.techStack, most central first? strong = the core stack used in real work; partial = some of it or close equivalents; weak = little of it. Evidence: which of job.techStack they used, at which employer, and what is missing"),
        task: z
          .string()
          .describe("'strong', 'partial' or 'weak', then ' - ' and the evidence. Has this candidate actually done the job's primaryAction + primaryDeliverable (or the same kind of work)? strong = clearly done it; partial = similar or part of it; weak = not really. Evidence: the resume work (employer + what they built) that best matches, or why nothing does"),
      }),
    )
    .describe("One entry per eligible candidate (not per resume): industry fit, then stack fit, then task fit, decided BEFORE scoring"),
  keywords: z
    .array(
      z.object({
        term: z.string().describe("Skill, tool or qualification exactly as an ATS would search for it"),
        aliases: z.array(z.string()).describe("Alternate spellings, e.g. 'Postgres' for 'PostgreSQL'"),
        importance: z.enum(["required", "preferred"]),
      }),
    )
    .describe("15-30 hard-skill keywords from the job description"),
  // Plain list + plain strings (no per-id keys, no enum): with 40+ resumes, per-id schemas make the
  // structured-output grammar too large and the API rejects the request.
  atsScores: z
    .array(z.object({ id: z.string(), score: z.number() }))
    .describe("Estimated ATS match score (0-100) for every eligible resume id, one entry each"),
  bestResumeId: z.string().describe("Id of the single best resume, copied exactly from the eligible ids"),
  bestAtsScore: z.number().describe("Estimated ATS score (0-100) of the best resume"),
  industryNote: z.string().describe("One short sentence: which employer on the best resume matches (or doesn't match) the job's industry"),
  email: z.object({
    to: z.string().describe("Contact email from the posting, else empty string"),
    subject: z.string(),
    body: z.string(),
  }),
});

export type FitLevel = "strong" | "partial" | "weak";

/** candidateIndustryFit as returned to the app: the model's combined strings split into level + evidence. */
export type CandidateFit = {
  candidate: string;
  employers: string;
  match: "same" | "related" | "different";
  stackFit: FitLevel;
  stackEvidence: string;
  taskFit: FitLevel;
  taskEvidence: string;
};

/** "strong - used React at Zocks" -> { level: "strong", evidence: "used React at Zocks" } */
function splitFit(s: string): { level: FitLevel; evidence: string } {
  const t = s.trim();
  const m = t.match(/^\W*(strong|partial|weak)\b\W*/i);
  return m
    ? { level: m[1].toLowerCase() as FitLevel, evidence: t.slice(m[0].length).trim() }
    : { level: "weak", evidence: t };
}

function normalizeFit(f: z.infer<typeof AnalysisSchema>["candidateIndustryFit"][number]): CandidateFit {
  const m = f.match.trim().toLowerCase();
  const stack = splitFit(f.stack);
  const task = splitFit(f.task);
  return {
    candidate: f.candidate,
    employers: f.employers,
    match: m.startsWith("same") ? "same" : m.startsWith("related") ? "related" : "different",
    stackFit: stack.level,
    stackEvidence: stack.evidence,
    taskFit: task.level,
    taskEvidence: task.evidence,
  };
}

export type Analysis = Omit<z.infer<typeof AnalysisSchema>, "candidateIndustryFit"> & {
  candidateIndustryFit: CandidateFit[];
  /** Industry fit of the chosen resume's candidate (from candidateIndustryFit). */
  industryMatch: "same" | "related" | "different";
  /** Stack fit of the chosen resume's candidate: has used the job's core tech stack in real work. */
  stackMatch: "strong" | "partial" | "weak";
  /** Task fit of the chosen resume's candidate: has done what the JD wants done. */
  taskMatch: "strong" | "partial" | "weak";
  taskEvidence: string;
  /** No eligible candidate has done the kind of work the JD wants (task fit "weak" for all): skip the job. */
  noTaskFit: boolean;
};

const STYLE_EXAMPLES = `<example>
Subject: Healthcare Data Pipelines in Python & Go – Tyler Saephan

Hi Helm Health Team,

I'm interested in the Senior/Staff Platform Engineer role. I have 8+ years of experience building healthcare backend systems and data pipelines using Python, Go, PostgreSQL, and AWS.

At Truveta, I've worked on pipelines processing billions of clinical records and backend services supporting healthcare data access. Previously, at Tomorrow Health, I built FHIR integrations, database synchronization workflows, and HIPAA-compliant services.

Helm's focus on accurate health plan data and reliable, scalable infrastructure is a great match for my background. I'd welcome the opportunity to discuss how I can contribute.

Best,
Tyler Saephan
</example>

<example>
Subject: Event-Driven Node.js/TypeScript Backends – Benjamin Chen

Hi Alpus Consulting Team,

I'm interested in the Senior Software Engineer position. I bring 14+ years of experience building scalable backend systems, production APIs, and reliable software using Node.js, TypeScript, Python, and PostgreSQL.

At Awesomic, I've developed event-driven services, third-party integrations, and resilient backend workflows. Previously, at Lumos and Zendesk, I worked on enterprise platforms, distributed systems, and performance improvements supporting large-scale applications.

I enjoy writing clean, testable code and collaborating with teams to deliver practical solutions. I'd welcome the opportunity to contribute to your client projects.

Best,
Benjamin Chen
</example>

<example>
Subject: Built Multi-Agent LLM Systems on Clinical Data – Tyler Saephan

Hi Joseph,

I'm interested in the Principal AI Engineer role at Monarch AI. I've spent 8+ years building production software, with recent experience developing LLM-powered systems and multi-agent workflows.

At Truveta, I built the core engine for Truveta Intelligence, which answers natural-language questions across EHR data covering 130M+ patients, and shipped multi-agent workflows that turn unstructured clinical notes into structured data, with clinician-labeled evaluations and strict data-access guardrails.

I enjoy building AI systems that are reliable, measurable, and ready for real-world use. I'd welcome the opportunity to discuss the role.

Best,
Tyler Saephan
</example>`;

/** How to write the application email (cover letter). Shared by the main analysis and writeCoverLetters. */
const EMAIL_RULES = `   - Subject: "<Hook> – <Candidate Name>" (en dash). Do NOT put the job title or role name in the subject, and do NOT mention years of experience (no "8+ Yrs", "10 years", "Senior-level" etc.). The hook is 3-7 words naming the candidate's single strongest, most specific match for THIS posting, so the subject couldn't be sent to any other job: the core stack or domain the posting asks for, or a standout achievement that matches it (e.g. "Healthcare Data Pipelines on AWS", "Python/FastAPI Fintech APIs", "Built LLM Agents on 130M+ EHR Records"). Use only facts from the resume. Title Case, no generic words like "Experienced", "Passionate" or "Application". Keep the whole subject under 90 characters. Add the job ID at the end if the posting gives one, e.g. "(Job #1234)".
   - Greeting: "Hi <First name>," if the posting names a contact, otherwise "Hi <Company> Team," (or "Hi Hiring Team," if no company is named).
   - Body: UNDER ${MAX_EMAIL_WORDS} WORDS, not counting the greeting and sign-off. Three or four short paragraphs: (a) interest in the role plus years of experience and the core stack that matches the job; (b) one or two concrete, relevant achievements from the current and a previous employer, chosen to show the candidate has already done the primaryDeliverable kind of work and the evidence in hiringIntent.interviewEvidence (only what the resume really contains); (c) why this company's focus fits, plus a short closing line like "I'd welcome the opportunity to connect."
   - Years of experience: use what the candidate's resume states (e.g. "11+ years"); if it states none, count from their first job to today.
   - Sign-off: "Best," then the candidate's full name on the next line. Nothing else.
   - Never invent experience, tools, employers, credentials or numbers that the chosen resume does not contain. Only name tools that appear in that resume.
   - Write in first person even if the resume's summary is written in the third person ("He is ...").
   - Plain, confident, friendly. No buzzword stacking, no em dashes in the body.`;

function buildSystemPrompt(resumes: Resume[]): string {
  const library = resumes
    .map(
      (r) =>
        `<resume id="${r.id}" candidate="${r.candidate}" label="${r.label}" role="${r.role}">\n${r.text}\n</resume>`,
    )
    .join("\n\n");

  return `You help a job seeker apply to jobs. They have a library of resumes: several candidates, each with the same career written in versions that put a different tech stack first (the role says which: Full Stack, Python / AI, Java, C# / .NET, Go / DevOps, Ruby on Rails, PHP / Laravel; the label is just a short code like namanh-1). A candidate's employers, and so their industry, are the same in every version. For each job description you pick the ONE best resume from the whole library and write the application email.

The order that decides the pick: 1) INDUSTRY, 2) TECH STACK, 3) WHAT the job wants done vs what the candidate has actually done.

Steps:
0. Read the job's industry (the company's business domain), its workplace rules and any security clearance requirement:
${WORKPLACE_RULES}
1. Extract the hard-skill keywords an ATS would screen on (languages, frameworks, tools, platforms, domains, certifications). Mark each required or preferred from the posting's wording, with aliases.
1b. Industry, BEFORE any scoring. Set job.industryCategory with these definitions:
   - healthcare = anything about health or care: hospitals, clinics, EHR, clinical data, digital health, telehealth, health insurance/payers, pharmacy, biotech, medical devices, mental health, health & wellness, fitness or nutrition for health, aging / elder care / senior living / aging in place / caregiving, home health, disability care. Judge by what the company does (mission, product, customers), not only by the role's wording.
   - fintech = payments, banking, lending, investing, wealth, accounting/finance software (not crypto). insurance = non-health insurance.
   - The user skips these industries; use these categories for them, by the company's business, not the role:
     hr/recruiting = hr; government/defense = defense and government; blockchain/crypto = blockchain; security = cybersecurity companies.
${SKIPPED_INDUSTRY_RULES}
   - Otherwise pick the closest category; "b2b saas (general)" only when nothing more specific fits.
   In candidateIndustryFit, for EACH candidate list their employers with each one's category, and set match "same" if any employer is in the job's category (a candidate who worked at Truveta, Tomorrow Health, Twin Health, Uber Health or Medtronic is healthcare; Stripe, Ramp, PayPal, Zocks or Anrok (sales tax compliance) is fintech; Vibe.co, Northbeam or Klaviyo is marketing/adtech; Anyscale, DataRobot or Skan AI is ai/data platform). Be literal: payments or financial-advisor software is "different" from healthcare and aging, not "related". Industry and business model are separate: a B2B SaaS company selling to hospitals is healthcare.
1c. Hiring intent, BEFORE any scoring. Read the JD as an experienced technical hiring manager and fill hiringIntent: the actual reason the company is hiring, not a summary of the JD or a list of the stack.
   - First express the client's requirement as an action on a deliverable: "<ACTION> <specific product, feature, service, workflow or system> using <the technologies named in this JD>". Actions:
     BUILD = create a new system, application, service, tool, feature or workflow;
     UPDATE = improve, extend, repair or modernize an existing system;
     INTEGRATE = connect APIs, databases, SaaS products, business systems or AI tools;
     MIGRATE = move data, applications or infrastructure to another platform;
     OPERATE = monitor, support, maintain and improve production systems.
     Set primaryAction, primaryDeliverable, up to three secondaryDeliverables and productionExpectation. Take the project from the responsibilities and expected outcomes, never from the job title alone; take technologies only from this posting, never from the industry.
   - Prioritize concrete deliverables, explicit exclusions ("not a ... role", "no ..."), ownership ("own", "lead", "from scratch", "first engineer"), specialized experience, requirements repeated in several places, and measurable outcomes.
   - Ignore generic company descriptions, mission statements, benefits, EEO text and other boilerplate.
   - Keep explicit requirements apart from inferred intent: mandatory lists only what the JD states; mark each differentiator and the problem "explicit" or "inferred".
   - revealingQuotes are copied word for word from the JD. Never invent requirements, and don't describe any candidate here.
   - confidence: high = the JD states the problem and priorities clearly; medium = partly inferred; low = vague or generic JD.
1d. Stack fit, BEFORE any scoring. For EACH candidate set "stack" in candidateIndustryFit (level, then " - " and the evidence): compare job.techStack (most central first) and the required keywords with the technologies the candidate used in real work at their employers, read from the bullets of all their versions, not from skills lists. Every candidate has a version for each main language, so judge the work done with the stack, not whether a version lists it.
   - strong = the job's core language/framework and most of the rest used in real work; partial = some of it, or close equivalents (e.g. NestJS for Express, GCP for AWS); weak = little of it.
1e. Task fit, BEFORE any scoring. For EACH candidate set "task" in candidateIndustryFit (level, then " - " and the evidence): compare hiringIntent.primaryAction + primaryDeliverable (and the secondary ones) with what the candidate actually did at their employers, read from the bullets, not from titles or skills lists.
   - strong = they have done this kind of work: the same action on the same kind of deliverable (e.g. JD wants to BUILD an AI document-extraction pipeline and they built one; JD wants to INTEGRATE EHR systems and they integrated EHR/clinical systems).
   - partial = similar or adjacent work (same action on a different kind of system, or the same system type with a different action), or only part of it.
   - weak = nothing comparable.
   Industry and stack do NOT count here; they were judged in 1b and 1d.
2. Give each eligible resume an estimated ATS match score (0-100), the way a recruiter's ATS would rate it against this posting. Weigh most heavily whether the resume shows the work in hiringIntent.primaryDeliverable, then hiringIntent.mandatory and hiringIntent.differentiators: a resume that shows that work and the differentiators beats one that only matches more keywords. Also weigh: how closely the resume's role matches the job title and day-to-day work; required skills shown with real experience; seniority and years of experience. Calibration: near-perfect match on stack and domain 93-97; strong match with a few missing extras 85-92; decent match missing some required items 75-84; important requirements missing 60-74; wrong field below 60.
   Industry match is part of the score, like a recruiter screening for domain experience. Check each resume's employers and projects against the job's industry:
   - same industry (has worked in it): no penalty;
   - related domain (e.g. health insurance vs. clinical data, payments vs. banking): minus 2-5 points;
   - different industry: minus 5-10 points;
   - if the posting REQUIRES experience in its industry (e.g. "must have healthcare experience", "fintech background required") and the resume has none: the score can't exceed 79.
3. Choose in two stages, in this order of priority: industry, then tech stack, then task fit (the requirement vs the candidate's past work). The ATS score is only informational: it never overrides this order and is used only to break a final tie.
   a. Choose the CANDIDATE first, using candidateIndustryFit exactly as you set it:
      - Industry first: "same" beats "related" beats "different", even when the other candidate's resumes score higher or show more of the work.
      - Among candidates with the same industry match, stack fit decides: "strong" beats "partial" beats "weak".
      - Among candidates with the same industry and stack fit, task fit decides: "strong" beats "partial" beats "weak".
      - Only when all three are tied do you compare them, by whose real background fits the job best (the ATS score breaks a remaining tie).
   b. Then choose the RESUME, among the chosen candidate's versions only (industry is the same in all of them): first the version whose main language and framework match job.techStack and the required keywords, then, if two versions are close, the one whose bullets best show hiringIntent.primaryDeliverable (e.g. the Python / AI version for an LLM-agent or ML job, the Java version for a Spring Boot job, the Go / DevOps version for a Kubernetes/Terraform platform job, the Full Stack version for a React + Node.js product job). This is normally also that candidate's highest ATS score. bestResumeId must belong to the candidate chosen in 3a.
4. If EVERY eligible candidate's task level is "weak" (nobody has done the kind of work this job wants), STOP: the user will skip this job. Set email.subject and email.body to empty strings (still fill email.to if the posting has one). Otherwise, whatever the ATS score, industry or the chosen candidate's own task level, write the email as the chosen candidate, in first person, in natural American English.
${EMAIL_RULES}

Here are emails the user has approved before. Match their tone, structure and length:

${STYLE_EXAMPLES}

<resume_library>
${library}
</resume_library>`;
}

export type RankedResume = {
  id: string;
  candidate: string;
  label: string;
  role: string;
  pdf: string;
  atsScore: number | null;
  keywordMatch: ReturnType<typeof scoreResume>;
};

export type AnalyzeResult = {
  analysis: Analysis;
  resumes: RankedResume[];
  best: RankedResume;
  savedTo?: string; // set by the API route after logging the job
  emailDomain?: EmailDomain; // set by the API route: company email domain verified by DNS MX lookup
  salary?: SalaryInfo; // set by the API route: posted pay, or researched market pay + what to ask for
  salaryError?: string;
  skipRecommended?: boolean; // weak match, too large, onsite/hybrid, excluded title...: not saved
  skipReasons?: string[]; // why skipping is recommended, shown to the user
  alreadyApplied?: AlreadyApplied; // company already in data/jobs.json: not saved
  /** Set by the API route when 2+ candidates qualify (same industry, ATS >= COVER_LETTER_MIN_ATS): a letter
   *  for each one except the chosen candidate, whose letter is analysis.email. */
  coverLetters?: CoverLetter[];
  usage: { input: number; cachedInput: number; output: number };
};

/**
 * Multiple cover letters: a candidate qualifies with a "same" industry match and a best ATS score of at
 * least this. When two or more candidates qualify, every one of them gets a cover letter.
 */
export const COVER_LETTER_MIN_ATS = 85;

export type CoverLetter = {
  candidate: string;
  resumeId: string;
  label: string;
  pdf: string;
  atsScore: number | null;
  subject: string;
  body: string;
  error?: string; // writing this letter failed; subject and body are empty
};

export async function analyzeJob(
  jobDescription: string,
  candidates: string[] | null, // null or empty = every candidate
  signal?: AbortSignal,
  /** writeEmail: always write the email (set when a multi-candidate run switches to this candidate). */
  opts: { writeEmail?: boolean } = {},
): Promise<AnalyzeResult> {
  const all = loadResumes();
  if (all.length === 0) throw new Error("No resumes found in the /resumes folder.");

  const eligible = candidates?.length ? all.filter((r) => candidates.includes(r.candidate)) : all;
  if (eligible.length === 0) throw new Error(`No resumes found for ${candidates!.join(", ")}.`);
  const multiCandidate = new Set(eligible.map((r) => r.candidate)).size > 1;

  const client = new Anthropic();

  const schema = AnalysisSchema;
  // Normalize ids defensively (case, stray ".txt"), in case the model formats them differently.
  const norm = (id: string) => id.trim().toLowerCase().replace(/\.txt$/, "");
  const eligibleIds = new Set(eligible.map((r) => norm(r.id)));

  // messages.create (not .parse): .parse throws on half-written JSON before we can see WHY the
  // answer stopped (e.g. a safety refusal mid-answer). Check stop_reason first, then parse ourselves.
  const request = () =>
    client.messages.create({
      model: MODEL,
      max_tokens: 16000,
      output_config: {
        effort: "medium",
        format: zodOutputFormat(schema),
      },
      // The resume library is identical on every request, so cache it.
      system: [{ type: "text", text: buildSystemPrompt(all), cache_control: { type: "ephemeral" } }],
      messages: [
        {
          role: "user",
          content: `Eligible resume ids: ${eligible.map((r) => r.id).join(", ")}
${opts.writeEmail ? "\nThis candidate was chosen over others by industry and tech stack. Write the email for them even if their task level is weak: the STOP in step 4 does not apply.\n" : ""}

<job_description>
${jobDescription}
</job_description>`,
        },
      ],
    }, { signal });

  let response: Anthropic.Message | null = null;
  let parsed: z.infer<typeof schema> | null = null;
  for (let attempt = 1; attempt <= 2 && !parsed; attempt++) {
    response = await request();
    if (response.stop_reason === "refusal") {
      console.warn("Analysis refused:", JSON.stringify((response as { stop_details?: unknown }).stop_details ?? null));
      throw new Error(
        "Claude's safety filter stopped this analysis partway. This can happen with jobs in sensitive science areas (for example biology or protein design). Skip this job or apply manually.",
      );
    }
    if (response.stop_reason === "max_tokens") {
      throw new Error("The model's answer was too long and got cut off. Please try again.");
    }
    const text = response.content
      .filter((b): b is Anthropic.TextBlock => b.type === "text")
      .map((b) => b.text)
      .join("");
    try {
      const candidateParse = schema.parse(JSON.parse(text));
      // The best id must be a real eligible resume (no enum in the schema, so check it here).
      if (!eligibleIds.has(norm(candidateParse.bestResumeId))) {
        throw new Error(`Unknown bestResumeId "${candidateParse.bestResumeId}"`);
      }
      parsed = candidateParse;
    } catch (parseErr) {
      console.warn(`Analysis attempt ${attempt}: malformed output (stop_reason=${response.stop_reason}).`, parseErr);
    }
  }
  if (!response || !parsed) throw new Error("The model's answer was malformed twice. Please try again.");

  // set below
  const analysis: Analysis = {
    ...parsed,
    candidateIndustryFit: parsed.candidateIndustryFit.map(normalizeFit),
    industryMatch: "different",
    stackMatch: "weak",
    taskMatch: "weak",
    taskEvidence: "",
    noTaskFit: false,
  };
  analysis.job.techStack = analysis.job.techStack.slice(0, 5);
  // Keep only quotes that really appear in the JD (ignoring spacing, case and quote/dash styles).
  const loose = (s: string) =>
    s.toLowerCase().replace(/[‘’]/g, "'").replace(/[“”]/g, '"').replace(/[‐-―]/g, "-").replace(/\s+/g, " ").trim().replace(/[.;:,]+$/, "");
  const jdLoose = loose(jobDescription);
  analysis.hiringIntent.revealingQuotes = analysis.hiringIntent.revealingQuotes
    .map((q) => q.trim().replace(/^["“]|["”]$/g, ""))
    .filter((q) => q && jdLoose.includes(loose(q)))
    .slice(0, 2);
  analysis.hiringIntent.differentiators = analysis.hiringIntent.differentiators.slice(0, 3);
  // Plain-string fields that stand in for enums (see the schema): normalize their values.
  const h = analysis.hiringIntent;
  const action = h.primaryAction.trim().toUpperCase();
  h.primaryAction = ["BUILD", "UPDATE", "INTEGRATE", "MIGRATE", "OPERATE"].find((a) => action.startsWith(a)) ?? "BUILD";
  const conf = h.confidence.trim().toLowerCase();
  h.confidence = conf.startsWith("high") ? "high" : conf.startsWith("low") ? "low" : "medium";
  const keywords: Keyword[] = analysis.keywords;
  const byId = new Map(
    analysis.atsScores
      .filter((s) => typeof s.score === "number" && Number.isFinite(s.score))
      .map((s) => [norm(s.id), s.score]),
  );
  // The best resume's score is its own required field, so it is never blank.
  if (Number.isFinite(analysis.bestAtsScore)) byId.set(norm(analysis.bestResumeId), analysis.bestAtsScore);
  const unmatched = eligible.filter((r) => !byId.has(norm(r.id)));
  if (unmatched.length > 0) {
    console.warn(
      `ATS scores missing for ${unmatched.map((r) => r.id).join(", ")}. Returned:`,
      analysis.atsScores,
    );
  }

  const resumes: RankedResume[] = eligible
    .map((r) => {
      const score = byId.get(norm(r.id));
      return {
        id: r.id,
        candidate: r.candidate,
        label: r.label,
        role: r.role,
        pdf: r.pdf,
        atsScore: score !== undefined ? Math.max(0, Math.min(100, Math.round(score))) : null,
        keywordMatch: scoreResume(r.text, keywords),
      };
    })
    .sort((a, b) => (b.atsScore ?? -1) - (a.atsScore ?? -1) || b.keywordMatch.score - a.keywordMatch.score);

  let best = resumes.find((r) => norm(r.id) === norm(analysis.bestResumeId)) ?? resumes[0];

  // Industry, stack and task fit per candidate (decided by the model before scoring).
  const entryOf = (c: string) =>
    analysis.candidateIndustryFit.find((f) => f.candidate.trim().toLowerCase() === c.trim().toLowerCase());
  const fitOf = (c: string) => entryOf(c)?.match ?? "different";
  const stackOf = (c: string): FitLevel => entryOf(c)?.stackFit ?? "weak";
  const taskOf = (c: string): FitLevel => entryOf(c)?.taskFit ?? "weak";
  // Skip only when nobody has done this kind of work. Asked by a parent run (candidate switch),
  // so this run writes the email even if its single candidate's own task fit is weak.
  const noTaskFit = !opts.writeEmail && [...new Set(eligible.map((r) => r.candidate))].every((c) => taskOf(c) === "weak");

  // Enforce the two-stage choice in code: candidate by industry, then stack fit, then task fit;
  // resume second. ATS scores don't gate anything. The candidate must come from the best tier;
  // within it the model's pick stands. If the model's pick isn't in that tier, switch to the tier's
  // top-scoring candidate and re-run for that candidate alone, which picks their best resume and
  // rewrites the email as them.
  if (multiCandidate) {
    // Industry outranks stack, stack outranks task: tier = industry * 9 + stack * 3 + task (lower is better).
    const tierOf = (r: RankedResume) =>
      INDUSTRY_TIER[fitOf(r.candidate)] * 9 + FIT_TIER[stackOf(r.candidate)] * 3 + FIT_TIER[taskOf(r.candidate)];
    const bestTier = Math.min(...resumes.map(tierOf));
    // `resumes` is sorted by score, so this is the best tier's highest-scoring resume.
    const tierTop = resumes.find((r) => tierOf(r) === bestTier);
    const bestOk = tierOf(best) === bestTier;
    if (tierTop && !bestOk && !noTaskFit) {
      const sameTop = tierTop;
      const why = (c: string) => `${fitOf(c)} industry, stack ${stackOf(c)}, task ${taskOf(c)}`;
      console.log(
        `Candidate switch: ${best.id} (${best.atsScore}, ${why(best.candidate)}) -> ${sameTop.candidate} (${sameTop.atsScore}, ${why(sameTop.candidate)}; job: ${analysis.job.industryCategory})`,
      );
      const redo = await analyzeJob(jobDescription, [sameTop.candidate], signal, { writeEmail: true });
      const redoBest = resumes.find((r) => r.id === redo.best.id) ?? sameTop;
      // Keep the redo's score for its chosen resume (it was judged on its own), never lower than this run's.
      redoBest.atsScore = Math.max(redoBest.atsScore ?? 0, redo.best.atsScore ?? 0);
      best = redoBest;
      analysis.bestResumeId = redoBest.id;
      analysis.bestAtsScore = redoBest.atsScore;
      analysis.email = redo.analysis.email;
      analysis.industryNote = redo.analysis.industryNote;
      resumes.sort((a, b) => (b.atsScore ?? -1) - (a.atsScore ?? -1) || b.keywordMatch.score - a.keywordMatch.score);
    }
  }
  analysis.industryMatch = fitOf(best.candidate);
  analysis.stackMatch = stackOf(best.candidate);
  analysis.taskMatch = taskOf(best.candidate);
  analysis.taskEvidence = entryOf(best.candidate)?.taskEvidence ?? "";
  analysis.noTaskFit = noTaskFit;
  analysis.email.body = withLinkedIn(analysis.email.body, linkedinOf(all, best.candidate));

  return {
    analysis,
    resumes,
    best,
    usage: {
      input: response.usage.input_tokens,
      cachedInput: response.usage.cache_read_input_tokens ?? 0,
      output: response.usage.output_tokens,
    },
  };
}

/** The candidate's LinkedIn URL from their resume headers, or "". */
function linkedinOf(resumes: Resume[], candidate: string): string {
  return resumes.find((r) => r.candidate === candidate && r.linkedin)?.linkedin ?? "";
}

/**
 * Puts the LinkedIn URL on its own line under the signature (the last line of the email), done in
 * code so the link is always exact. Skipped for an empty email (job to skip) or if it's already there.
 */
export function withLinkedIn(body: string, url: string): string {
  const text = body.trimEnd();
  if (!text || !url || text.includes(url)) return body;
  return `${text}\n${url}`;
}

/**
 * Each qualifying candidate's highest-scoring resume, best first: candidates whose industry match is
 * "same" and whose best ATS score is at least COVER_LETTER_MIN_ATS. Empty unless two or more qualify.
 */
export function coverLetterPicks(result: AnalyzeResult): RankedResume[] {
  const sameIndustry = new Set(
    result.analysis.candidateIndustryFit.filter((f) => f.match === "same").map((f) => f.candidate.trim().toLowerCase()),
  );
  const top = new Map<string, RankedResume>();
  for (const r of result.resumes) {
    if (!sameIndustry.has(r.candidate.trim().toLowerCase())) continue;
    if (r.atsScore === null || r.atsScore < COVER_LETTER_MIN_ATS) continue;
    const cur = top.get(r.candidate);
    if (!cur || r.atsScore > (cur.atsScore ?? -1)) top.set(r.candidate, r);
  }
  const picks = [...top.values()].sort((a, b) => (b.atsScore ?? 0) - (a.atsScore ?? 0));
  return picks.length >= 2 ? picks : [];
}

const CoverLetterSchema = z.object({ subject: z.string(), body: z.string() });

/**
 * Cover letters for every other qualifying candidate (same industry, ATS >= COVER_LETTER_MIN_ATS),
 * when two or more qualify.
 * The chosen candidate already has analysis.email, so they are not written again. One call per
 * letter, in parallel; a failed letter comes back with `error` instead of failing the others.
 */
export async function writeCoverLetters(
  jobDescription: string,
  result: AnalyzeResult,
  signal?: AbortSignal,
): Promise<CoverLetter[]> {
  const picks = coverLetterPicks(result).filter((r) => r.candidate !== result.best.candidate);
  if (picks.length === 0) return [];

  const all = loadResumes();
  const texts = new Map(all.map((r) => [r.id, r.text]));
  const h = result.analysis.hiringIntent;
  const job = result.analysis.job;
  const client = new Anthropic();
  // Same for every letter, so it is cached across the parallel calls.
  const system = `You write job application emails (cover letters) for a job seeker who manages several candidates' resumes. Write the email as the candidate named in the request, from their resume only, in first person, in natural American English.

Rules:
${EMAIL_RULES}

Here are emails the user has approved before. Match their tone, structure and length:

${STYLE_EXAMPLES}`;

  return Promise.all(
    picks.map(async (r): Promise<CoverLetter> => {
      const base = { candidate: r.candidate, resumeId: r.id, label: r.label, pdf: r.pdf, atsScore: r.atsScore };
      try {
        const response = await client.messages.create(
          {
            model: MODEL,
            max_tokens: 4000,
            output_config: { effort: "medium", format: zodOutputFormat(CoverLetterSchema) },
            system: [{ type: "text", text: system, cache_control: { type: "ephemeral" } }],
            messages: [
              {
                role: "user",
                content: `Write the application email as ${r.candidate}.

<hiring_intent>
Job: ${job.title}${job.company ? ` at ${job.company}` : ""} (${job.industry})
primaryDeliverable: ${h.primaryAction} ${h.primaryDeliverable}
coreRequirement: ${h.coreRequirement}
differentiators: ${h.differentiators.join("; ")}
interviewEvidence: ${h.interviewEvidence.join("; ")}
</hiring_intent>

<resume candidate="${r.candidate}" role="${r.role}">
${texts.get(r.id) ?? ""}
</resume>

<job_description>
${jobDescription}
</job_description>`,
              },
            ],
          },
          { signal },
        );
        if (response.stop_reason === "refusal") throw new Error("The model declined to write this letter.");
        if (response.stop_reason === "max_tokens") throw new Error("The letter was cut off.");
        const text = response.content
          .filter((b): b is Anthropic.TextBlock => b.type === "text")
          .map((b) => b.text)
          .join("");
        const letter = CoverLetterSchema.parse(JSON.parse(text));
        return { ...base, subject: letter.subject.trim(), body: withLinkedIn(letter.body.trim(), linkedinOf(all, r.candidate)) };
      } catch (err) {
        console.error(`Cover letter for ${r.candidate} failed:`, err);
        return { ...base, subject: "", body: "", error: err instanceof Error ? err.message : String(err) };
      }
    }),
  );
}

export function listCandidates(): string[] {
  return [...new Set(loadResumes().map((r) => r.candidate))];
}
