import Anthropic from "@anthropic-ai/sdk";
import { zodOutputFormat } from "@anthropic-ai/sdk/helpers/zod";
import { z } from "zod";
import { loadResumes, type Resume } from "./resumes";
import { scoreResume, type Keyword } from "./ats";
import type { HiringContact } from "./contact";
import type { AlreadyApplied } from "./jobLog";
import type { CompanySize } from "./companySize";
import type { EmailDomain } from "./emailDomain";
import { WORKPLACE_RULES } from "./prescreen";
import type { SalaryInfo } from "./salary";
const MODEL = "claude-opus-5-5";
export const MAX_EMAIL_WORDS = 110;
/** Below this estimated ATS score the app recommends skipping the job and doesn't save it. */
export const MIN_ATS_SCORE = 75;
/**
 * No suitable candidate (nobody with a same or related industry): fall back to the top ATS score,
 * and skip the job unless it is at least this high.
 */
export const MIN_ATS_SCORE_NO_INDUSTRY_FIT = 85;
/** Skip jobs that require office days (hybrid or onsite). Set false to allow them. */
export const SKIP_NON_REMOTE = true;

export const INDUSTRY_CATEGORIES = [
  "healthcare", "fintech", "insurance", "ecommerce/retail", "marketing/adtech", "education", "hr/recruiting",
  "real estate/proptech", "logistics/supply chain", "energy/climate", "government/defense", "media/entertainment",
  "gaming", "security", "developer tools/infrastructure", "ai/data platform", "b2b saas (general)", "other",
] as const;

/**
 * Industry match is the top priority when choosing the candidate: same beats related beats different,
 * whatever the ATS scores. The resume is chosen afterwards, among that candidate's versions.
 */
const INDUSTRY_TIER = { same: 0, related: 1, different: 2 } as const;

const AnalysisSchema = z.object({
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
      coreRequirement: z.string().describe("The core hiring requirement in one or two sentences: why this seat exists, not a summary of the JD"),
      problem: z.string().describe("The business or technical problem the company wants this hire to solve"),
      problemBasis: z.enum(["explicit", "inferred"]).describe("explicit = the JD states the problem; inferred = read between the lines"),
      revealingQuotes: z
        .array(z.string())
        .describe("The one or two sentences from the JD that best reveal the requirement, copied EXACTLY, word for word"),
      differentiators: z
        .array(
          z.object({
            item: z.string().describe("A skill or experience that separates the hire from an average applicant"),
            basis: z.enum(["explicit", "inferred"]),
          }),
        )
        .describe("The top three differentiating skills or experiences, most important first"),
      mandatory: z.array(z.string()).describe("Mandatory screening requirements the JD states explicitly (must-haves, knock-outs, exclusions)"),
      interviewEvidence: z
        .array(z.string())
        .describe("2-4 concrete things a candidate must show on the resume or in the email to get an interview"),
      secondary: z.array(z.string()).describe("Secondary or optional requirements (nice to have, bonus, preferred)"),
      confidence: z.enum(["high", "medium", "low"]).describe("Confidence in this interpretation of the hiring intent"),
    })
    .describe("Hiring-manager read of WHY the company is hiring, done before scoring"),
  candidateIndustryFit: z
    .array(
      z.object({
        candidate: z.string().describe("Candidate name exactly as in the resume library"),
        employers: z.string().describe("The candidate's employers with each one's industry category, e.g. 'Truveta (healthcare), Uber Health (healthcare)'"),
        match: z
          .enum(["same", "related", "different"])
          .describe("same = has worked at a company in the job's industryCategory; related = adjacent; different = none"),
      }),
    )
    .describe("One entry per eligible candidate (not per resume), decided BEFORE scoring"),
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

export type Analysis = z.infer<typeof AnalysisSchema> & {
  /** Industry fit of the chosen resume's candidate (from candidateIndustryFit). */
  industryMatch: "same" | "related" | "different";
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

function buildSystemPrompt(resumes: Resume[]): string {
  const library = resumes
    .map(
      (r) =>
        `<resume id="${r.id}" candidate="${r.candidate}" label="${r.label}" role="${r.role}">\n${r.text}\n</resume>`,
    )
    .join("\n\n");

  return `You help a job seeker apply to jobs. They have a library of resumes: several candidates, each with versions aimed at different roles (labels: ai, backend, data, devops, full stack, ml). For each job description you pick the ONE best resume from the whole library and write the application email.

Steps:
0. Read the job's industry (the company's business domain), its workplace rules and any security clearance requirement:
${WORKPLACE_RULES}
1. Extract the hard-skill keywords an ATS would screen on (languages, frameworks, tools, platforms, domains, certifications). Mark each required or preferred from the posting's wording, with aliases.
1b. Industry, BEFORE any scoring. Set job.industryCategory with these definitions:
   - healthcare = anything about health or care: hospitals, clinics, EHR, clinical data, digital health, telehealth, health insurance/payers, pharmacy, biotech, medical devices, mental health, health & wellness, fitness or nutrition for health, aging / elder care / senior living / aging in place / caregiving, home health, disability care. Judge by what the company does (mission, product, customers), not only by the role's wording.
   - fintech = payments, banking, lending, investing, wealth, accounting/finance software, crypto. insurance = non-health insurance.
   - Otherwise pick the closest category; "b2b saas (general)" only when nothing more specific fits.
   Then fill candidateIndustryFit for EACH candidate: list their employers with each one's category, and mark "same" if any employer is in the job's category (a candidate who worked at Truveta, Tomorrow Health, Twin Health or Uber Health is healthcare). Be literal: payments or financial-advisor software is "different" from healthcare and aging, not "related".
1c. Hiring intent, BEFORE any scoring. Read the JD as an experienced technical hiring manager and fill hiringIntent: the actual reason the company is hiring, not a summary of the JD or a list of the stack.
   - Prioritize concrete deliverables, explicit exclusions ("not a ... role", "no ..."), ownership ("own", "lead", "from scratch", "first engineer"), specialized experience, requirements repeated in several places, and measurable outcomes.
   - Ignore generic company descriptions, mission statements, benefits, EEO text and other boilerplate.
   - Keep explicit requirements apart from inferred intent: mandatory lists only what the JD states; mark each differentiator and the problem "explicit" or "inferred".
   - revealingQuotes are copied word for word from the JD. Never invent requirements, and don't describe any candidate here.
   - confidence: high = the JD states the problem and priorities clearly; medium = partly inferred; low = vague or generic JD.
2. Give each eligible resume an estimated ATS match score (0-100), the way a recruiter's ATS would rate it against this posting. Weigh most heavily hiringIntent.mandatory and hiringIntent.differentiators: a resume that shows the differentiators beats one that only matches more keywords. Also weigh: how closely the resume's role matches the job title and day-to-day work; required skills shown with real experience; seniority and years of experience. Calibration: near-perfect match on stack and domain 93-97; strong match with a few missing extras 85-92; decent match missing some required items 75-84; important requirements missing 60-74; wrong field below 60.
   Industry match is part of the score, like a recruiter screening for domain experience. Check each resume's employers and projects against the job's industry:
   - same industry (has worked in it): no penalty;
   - related domain (e.g. health insurance vs. clinical data, payments vs. banking): minus 2-5 points;
   - different industry: minus 5-10 points;
   - if the posting REQUIRES experience in its industry (e.g. "must have healthcare experience", "fintech background required") and the resume has none: the score can't exceed 79.
3. Choose in two stages. Industry match is the TOP priority and comes before tech stack, title and ATS score.
   a. Choose the CANDIDATE first, by candidateIndustryFit exactly as you set it: a "same" candidate beats every "related" or "different" candidate, and a "related" candidate beats every "different" one, even when the other candidate's resumes score much higher. Only when several candidates share the best industry fit do you compare them, by whose real background fits the job best. One exception: a candidate with no resume scoring ${MIN_ATS_SCORE} or more is not usable; pass over them for the next candidate in industry order (if nobody reaches ${MIN_ATS_SCORE}, ignore this exception).
      If NO usable candidate is "same" or "related" (no suitable candidate), choose the candidate who has the single highest-scoring resume.
   b. Then choose the RESUME, among the chosen candidate's versions only, by TECH STACK: the version whose languages, frameworks and tools best match job.techStack and the required keywords (e.g. the Python version for a Python/FastAPI role, the JavaScript or full stack version for a Node/React role). This is normally also that candidate's highest ATS score; if two versions are close, the closer tech-stack match wins. bestResumeId must belong to the candidate chosen in 3a.
4. If the best resume's ATS score is below ${MIN_ATS_SCORE}, STOP: the user will skip this job. Set email.subject and email.body to empty strings (still fill email.to if the posting has one). Otherwise, write the email as the chosen candidate, in first person, in natural American English.
   - Subject: "<Hook> – <Candidate Name>" (en dash). Do NOT put the job title or role name in the subject, and do NOT mention years of experience (no "8+ Yrs", "10 years", "Senior-level" etc.). The hook is 3-7 words naming the candidate's single strongest, most specific match for THIS posting, so the subject couldn't be sent to any other job: the core stack or domain the posting asks for, or a standout achievement that matches it (e.g. "Healthcare Data Pipelines on AWS", "Python/FastAPI Fintech APIs", "Built LLM Agents on 130M+ EHR Records"). Use only facts from the resume. Title Case, no generic words like "Experienced", "Passionate" or "Application". Keep the whole subject under 90 characters. Add the job ID at the end if the posting gives one, e.g. "(Job #1234)".
   - Greeting: "Hi <First name>," if the posting names a contact, otherwise "Hi <Company> Team," (or "Hi Hiring Team," if no company is named).
   - Body: UNDER ${MAX_EMAIL_WORDS} WORDS, not counting the greeting and sign-off. Three or four short paragraphs: (a) interest in the role plus years of experience and the core stack that matches the job; (b) one or two concrete, relevant achievements from the current and a previous employer, chosen to show the evidence in hiringIntent.interviewEvidence and the problem the company wants solved (only what the resume really contains); (c) why this company's focus fits, plus a short closing line like "I'd welcome the opportunity to connect."
   - Years of experience: Tyler Saephan says "8+ years"; Benjamin Chen says "14+ years". For any other candidate, use what their resume states or the time since their first job.
   - Sign-off: "Best," then the candidate's full name on the next line. Nothing else.
   - Never invent experience, tools, employers, credentials or numbers that the chosen resume does not contain. Only name tools that appear in that resume.
   - Plain, confident, friendly. No buzzword stacking, no em dashes in the body.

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
  contact?: HiringContact; // set by the API route when a company website was given
  contactError?: string;
  companySize?: CompanySize; // set by the API route: LinkedIn company size
  emailDomain?: EmailDomain; // set by the API route: company email domain verified by DNS MX lookup
  salary?: SalaryInfo; // set by the API route: posted pay, or researched market pay + what to ask for
  salaryError?: string;
  fromLinkedIn?: boolean; // JD came from LinkedIn: hiring manager researched regardless of company size
  fromRocketship?: boolean; // JD came from Remote Rocketship: same rule as LinkedIn
  contactSkippedLargeCompany?: boolean; // more than SMALL_COMPANY_MAX employees, so no contact search
  contactSkipped?: boolean; // the job posting already had a contact email, so no search ran
  skipRecommended?: boolean; // best ATS score below MIN_ATS_SCORE, or onsite/hybrid: not saved, no contact search
  skipReasons?: string[]; // why skipping is recommended, shown to the user
  alreadyApplied?: AlreadyApplied; // company already in data/jobs.json: not saved, no contact search
  usage: { input: number; cachedInput: number; output: number };
};

export async function analyzeJob(
  jobDescription: string,
  candidates: string[] | null, // null or empty = every candidate
  signal?: AbortSignal,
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

  const analysis: Analysis = { ...parsed, industryMatch: "different" }; // industryMatch set below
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

  // Industry fit per candidate (decided by the model before scoring).
  const fitOf = (c: string) =>
    analysis.candidateIndustryFit.find((f) => f.candidate.trim().toLowerCase() === c.trim().toLowerCase())?.match ?? "different";

  // Enforce the two-stage choice in code: candidate by industry fit first, resume second.
  // Usable resumes are those scoring MIN_ATS_SCORE or more (if none do, every scored resume counts,
  // and the job gets skipped anyway). The candidate must come from the best industry tier present
  // among them. If the model's pick doesn't, switch to that tier's top candidate and re-run for
  // that candidate alone, which picks their best resume and rewrites the email as them.
  if (multiCandidate) {
    const tierOf = (r: RankedResume) => INDUSTRY_TIER[fitOf(r.candidate)];
    const scored = resumes.filter((r) => r.atsScore !== null);
    const usable = scored.filter((r) => r.atsScore! >= MIN_ATS_SCORE);
    const pool = usable.length > 0 ? usable : scored;
    const bestTier = Math.min(...pool.map(tierOf));
    // `resumes` is sorted by score, so this is the best tier's highest-scoring resume.
    const tierTop = pool.find((r) => tierOf(r) === bestTier);
    // The model's candidate stands if they are in the best tier and have a resume in the pool.
    // No suitable candidate (best tier is "different"): the candidate with the top ATS score must be used.
    const bestOk =
      tierOf(best) === bestTier &&
      pool.some((r) => r.candidate === best.candidate) &&
      (bestTier !== INDUSTRY_TIER.different || best.candidate === tierTop?.candidate);
    if (tierTop && !bestOk) {
      const sameTop = tierTop;
      console.log(
        `Industry switch: ${best.id} (${best.atsScore}, ${fitOf(best.candidate)}) -> ${sameTop.candidate} (${sameTop.atsScore}, ${fitOf(sameTop.candidate)} industry: ${analysis.job.industryCategory})`,
      );
      const redo = await analyzeJob(jobDescription, [sameTop.candidate], signal);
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

export function listCandidates(): string[] {
  return [...new Set(loadResumes().map((r) => r.candidate))];
}
