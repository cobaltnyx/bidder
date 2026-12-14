import Anthropic from "@anthropic-ai/sdk";
import { zodOutputFormat } from "@anthropic-ai/sdk/helpers/zod";
import { z } from "zod";
import { PostedPayFields } from "./salary";

const MODEL = "claude-opus-5-5";

/** Shared wording, also used by the main analysis prompt, so both judge jobs the same way. */
export const WORKPLACE_RULES = `Workplace: remote, hybrid or onsite, judged for a candidate who lives far from any office.
- remote = the candidate can work fully remote day to day. A country, state or time-zone limit is still remote.
- If the posting offers remote work to people outside some area and only requires office days from people who live near an office (e.g. "Bay Area employees: 3 days a week in office; remote employees: occasional travel"), that is REMOTE.
- Occasional in-person get-togethers do NOT make a job hybrid or onsite: company offsites, retreats, team dinners, hikes, game days, an annual or quarterly meetup, occasional travel to headquarters, optional office or coworking access.
- hybrid = regular required office days for everyone in the role (e.g. "2 days a week in office", "in-office Tuesdays", "must live within commuting distance").
- onsite = everyone works from the office.
- unknown = the posting doesn't say.
Read the whole posting; office requirements are often near the bottom, and a header like "Location Type: Hybrid" can be qualified by later text.

Security clearance: required = must hold one, or must be able to obtain/maintain one (Secret, Top Secret, TS/SCI, Public Trust, DoD/DHS clearance, polygraph); preferred = only a plus; none = not mentioned.`;

/**
 * Industries the user never applies to. Judged by what the HIRING COMPANY does (its product, mission and
 * customers), never by the role: a security engineer at a payments company or a JD that mentions HR is not skipped.
 */
export const SKIPPED_INDUSTRY_RULES = `Skipped industries (by the hiring company's business, not the role's duties):
- hr = HR software, recruiting / staffing / talent platforms, payroll and benefits administration, workforce management.
- defense = defense, military, weapons, national security and defense contractors.
- government = government agencies and companies whose product or customers are mainly government (govtech, public sector contractors).
- blockchain = blockchain, crypto, web3, DeFi, NFTs, crypto exchanges and wallets.
- security = cybersecurity companies: security products, identity / access management, threat detection, security consulting.
A company that only sells to some customers in these areas, or a role that touches them (an HR integration, a security feature), is not skipped.`;

/** Main-analysis industryCategory values (lib/analyze.ts) that mean a skipped industry. */
export const SKIPPED_INDUSTRY_CATEGORIES = ["hr/recruiting", "government/defense", "blockchain/crypto", "security"];

const PrescreenSchema = z.object({
  title: z.string().describe("Job title as written"),
  company: z.string().describe("Company name, or empty string"),
  workplace: z.enum(["remote", "hybrid", "onsite", "unknown"]),
  location: z.string().describe("Office location or remote region as stated, or empty string"),
  workplaceNote: z.string().describe("Short quote or paraphrase of the posting's remote/office wording, or empty string"),
  clearance: z.enum(["required", "preferred", "none"]),
  clearanceNote: z.string().describe("Short quote of the clearance wording, or empty string"),
  skippedIndustry: z
    .enum(["hr", "defense", "government", "blockchain", "security", "none"])
    .describe("The hiring company's industry if it is one the user skips, per the industry rules; otherwise none"),
  industryNote: z.string().describe("A few words on what the company does, e.g. 'HR software for SMBs', or empty string"),
  // Pay stated in the posting (if any), so the salary card can show it without a web search.
  ...PostedPayFields,
});

export type Prescreen = z.infer<typeof PrescreenSchema>;

/**
 * Fast deal-breaker check (workplace + security clearance) on the job description alone,
 * without the resume library, so it can finish before the full analysis and cancel it.
 */
export async function prescreenJob(jobDescription: string, signal?: AbortSignal): Promise<Prescreen> {
  const client = new Anthropic();
  const response = await client.messages.parse(
    {
      model: MODEL,
      max_tokens: 2000,
      output_config: { effort: "low", format: zodOutputFormat(PrescreenSchema) },
      system: `You screen job postings for deal-breakers before a fully remote candidate with no security clearance applies. Also read the pay the posting states, if any.\n\n${WORKPLACE_RULES}\n\n${SKIPPED_INDUSTRY_RULES}`,
      messages: [{ role: "user", content: `<job_description>\n${jobDescription}\n</job_description>` }],
    },
    { signal },
  );
  if (!response.parsed_output) throw new Error(`Prescreen failed (stop_reason=${response.stop_reason}).`);
  return response.parsed_output;
}

/** Reasons to skip, empty if none. */
/**
 * Job titles that are skipped outright (the job title only, never the duties): Data Engineer and
 * DevOps Engineer, with any seniority ("Senior Data Engineer", "Staff DevOps Engineer"...).
 * Other titles stay in scope even if their duties include data pipelines or CI/CD.
 */
const EXCLUDED_TITLE = /\b(data|dev\s*-?\s*ops)\s+engineer/i;

export function dealBreakers(
  p: {
    title?: string;
    workplace: string;
    location: string;
    workplaceNote: string;
    clearance: string;
    clearanceNote: string;
    skippedIndustry?: string; // from the prescreen
    industryNote?: string;
    industryCategory?: string; // from the main analysis
    industry?: string;
  },
  skipNonRemote: boolean,
): string[] {
  const reasons: string[] = [];
  const skipped =
    p.skippedIndustry && p.skippedIndustry !== "none"
      ? p.skippedIndustry
      : p.industryCategory && SKIPPED_INDUSTRY_CATEGORIES.includes(p.industryCategory)
        ? p.industryCategory
        : "";
  if (skipped) {
    const what = p.industryNote || p.industry;
    reasons.push(`The company is in a skipped industry: ${skipped}${what ? ` (${what})` : ""}.`);
  }
  if (p.title && EXCLUDED_TITLE.test(p.title)) {
    reasons.push(`"${p.title}" is a Data Engineer / DevOps Engineer title, which is out of scope.`);
  }
  if (skipNonRemote && (p.workplace === "hybrid" || p.workplace === "onsite")) {
    reasons.push(
      `This job is ${p.workplace}${p.location ? ` (${p.location})` : ""}, not fully remote.${p.workplaceNote ? ` Posting: "${p.workplaceNote}"` : ""}`,
    );
  }
  if (p.clearance === "required") {
   reasons.push(`This job requires a security clearance.${p.clearanceNote ? ` Posting: "${p.clearanceNote}"` : ""}`);
  }
  return reasons;
}
