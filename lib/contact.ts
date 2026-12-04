import Anthropic from "@anthropic-ai/sdk";
import { zodOutputFormat } from "@anthropic-ai/sdk/helpers/zod";
import { z } from "zod";
export { isLinkedInJob, isRemoteRocketshipJob } from "./linkedin";

const MODEL = "claude-opus-5-5";
const MAX_CONTINUATIONS = 5;

const ContactSchema = z.object({
  found: z.boolean().describe("False if no current person could be identified with reasonable evidence"),
  company: z.string().describe("Company name"),
  name: z.string().describe("Full name of the contact, or empty string"),
  role: z.string().describe("Current title at the company, or empty string"),
  linkedinUrl: z
    .string()
    .describe("Direct LinkedIn profile URL (linkedin.com/in/...) ONLY if it appeared in the research. Otherwise empty string."),
  email: z
    .string()
    .describe(
      "Best email to send the application to, ONLY if it appeared in the research: the person's publicly listed email, else the company's careers/jobs/hiring email. Otherwise empty string.",
    ),
  emailSource: z.string().describe("URL where that email was found, or empty string"),
  confidence: z
    .enum(["confirmed", "high", "likely", "unverified"])
    .describe(
      "confirmed = active on this role or recently posted/shared engineering openings; high = clear past hiring activity or runs recruiting there; likely = no hiring activity seen, chosen by title or company size; unverified = weak evidence",
    ),
  evidence: z.string().describe("One or two sentences: why this person, citing the concrete evidence found"),
  sources: z.array(z.string()).describe("URLs that support the choice"),
});

type ContactFields = z.infer<typeof ContactSchema>;

export type HiringContact = ContactFields & {
  companyUrl: string;
  /** True only when linkedinUrl was seen in the search/fetch results, not just written by the model. */
  linkedinVerified: boolean;
  linkedinSearchUrl: string;
};

const RESEARCH_PROMPT = `You find the single best person to contact about a software engineering job at a company.

Research the company's own website first (about, team, leadership, careers pages), then its blog, job postings and LinkedIn, using web search and web fetch.

Choose ONE person: whoever is most ACTIVE in the company's hiring process, right now or, failing that, historically. Judge by what they actually do, not by their title. A technical manager who has never been seen hiring is NOT a good pick just because of their title.
Look for hiring activity, strongest first:
1. Active on THIS role: named as the hiring contact or job poster on the posting ("Meet the hiring team", "questions? email ..."), or personally posted / shared this opening.
2. Actively hiring now: recently posted "we're hiring" / "my team is hiring" / "DM me" posts or shared the company's current engineering openings on LinkedIn, X or the blog; the recruiter or talent acquisition person running the company's current openings; listed as the contact on other current job posts.
3. Hiring history: has repeatedly posted or shared the company's openings in the past, ran past hiring rounds, is the company's recruiter / talent / people lead, or has written about interviewing or building the team.
4. Only if nobody shows any hiring activity: whoever this role would report to (engineering manager / head of engineering), and at very small companies the founder or CEO.
Search for the activity itself, e.g. site:linkedin.com "<company>" hiring engineer, "<company>" "we're hiring", recruiter or talent acquisition at <company>, and who posted the company's recent openings. When two people qualify, pick the one with more recent and more frequent hiring activity. State that activity, with dates if you find them, in the evidence.

Rules:
- The person must CURRENTLY work at this company. Do not choose former employees.
- Confirm the identity match: same company, not just a person with the same name.
- Never invent a LinkedIn URL. Only report a linkedin.com/in/... profile URL you actually saw in search results or fetched pages, and only if it clearly belongs to this person.
- If nobody can be identified, say so plainly.

Also find the best email address to send the application to:
- The chosen person's email, only if it is publicly listed (team page, blog, GitHub, talk, press release).
- Otherwise the company's careers / jobs / recruiting / hiring email from its website or job posts.
- Otherwise a general contact email on the company website (e.g. hello@, info@, contact@), if there is one.
- Never guess an address from a naming pattern (like first.last@company.com). Only report an address you actually saw, and note the URL where you saw it.

Finish with a short summary: company name, the person's name, current title, their LinkedIn profile URL (if found), the email address and where it was found (if found), how confident you are, the evidence, and the source URLs.`;

const EMAIL_RE = /^[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}$/i;

/** True if the text contains anything that looks like an email address. */
export function containsEmail(text: string): boolean {
  return /[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}/i.test(text);
}

export function linkedinSearchUrl(name: string, company: string): string {
  return `https://www.linkedin.com/search/results/people/?keywords=${encodeURIComponent(`${name} ${company}`.trim())}`;
}

/** Returns the profile slug of a linkedin.com/in/... URL, or null if it isn't one. */
function linkedinSlug(url: string): string | null {
  const m = url.trim().match(/^https?:\/\/(?:[a-z]{2,3}\.|www\.)?linkedin\.com\/in\/([^/?#\s]+)/i);
  if (!m) return null;
  try {
    return decodeURIComponent(m[1]).toLowerCase();
  } catch {
    return m[1].toLowerCase();
  }
}

export function normalizeCompanyUrl(input: string): string | null {
  const raw = input.trim();
  if (!raw) return null;
  try {
    const url = new URL(/^https?:\/\//i.test(raw) ? raw : `https://${raw}`);
    if (!url.hostname.includes(".")) return null;
    return url.toString();
  } catch {
    return null;
  }
}

const LINKEDIN_FOCUS = `This job was posted on LinkedIn. Focus on the hiring manager for THIS specific role, even at a large company:
- If the posting text includes "Meet the hiring team" or a job poster, that person is the top candidate: confirm they work there and find their profile.
- Otherwise search LinkedIn (site:linkedin.com/in, and LinkedIn posts saying "we're hiring" for this role or this team) for whoever is actively hiring for it: the recruiter or person who posted or shared it, or a manager on this team posting about hiring. Only fall back to the team's manager by title if nobody shows hiring activity.
- At a large company, do NOT pick the CEO, CTO or a company-wide VP unless they are the ones posting about this role or the posting says it reports to them.
`;

export async function findHiringContact(
  companyUrl: string,
  jobDescription: string,
  signal?: AbortSignal,
  opts: { linkedin?: boolean; companyName?: string } = {},
): Promise<HiringContact> {
  const client = new Anthropic();

  // Without a website (common for LinkedIn jobs), research by company name.
  const companyLine = companyUrl ? `Company website: ${companyUrl}` : `Company: ${opts.companyName ?? "(see the job description)"}`;
  const messages: Anthropic.MessageParam[] = [
    {
      role: "user",
      content: `${companyLine}
${opts.linkedin ? `\n${LINKEDIN_FOCUS}` : ""}
<job_description>
${jobDescription}
</job_description>`,
    },
  ];

  // Step 1: research with web search + web fetch. Server tools run on Anthropic's side;
  // a long turn can pause, so resend it to let the server continue.
  let research: Anthropic.Message | null = null;
  const toolResults: unknown[] = [];
  for (let i = 0; i <= MAX_CONTINUATIONS; i++) {
    research = await client.messages.create({
      model: MODEL,
      max_tokens: 16000,
      output_config: { effort: "medium" },
      system: RESEARCH_PROMPT,
      tools: [
        { type: "web_search_20260209", name: "web_search", max_uses: 8 },
        { type: "web_fetch_20260209", name: "web_fetch", max_uses: 8 },
      ],
      messages,
    }, { signal });
    for (const block of research.content) {
      if (block.type === "web_search_tool_result" || block.type === "web_fetch_tool_result") toolResults.push(block);
    }
    if (research.stop_reason !== "pause_turn") break;
    messages.push({ role: "assistant", content: research.content });
  }

  if (!research) throw new Error("Contact research did not run.");
  if (research.stop_reason === "refusal") throw new Error("The model declined the contact research for this company.");
  if (research.stop_reason === "pause_turn") throw new Error("Contact research took too long. Try again.");

  const summary = research.content
    .filter((b): b is Anthropic.TextBlock => b.type === "text")
    .map((b) => b.text)
    .join("\n")
    .trim();
  if (!summary) throw new Error("Contact research returned no findings.");

  // Step 2: turn the research summary into structured data. A separate call, because
  // structured outputs can't be combined with the citations that web results produce.
  const extracted = await client.messages.parse({
    model: MODEL,
    max_tokens: 4000,
    output_config: { effort: "low", format: zodOutputFormat(ContactSchema) },
    messages: [
      {
        role: "user",
        content: `Extract the chosen hiring contact from this research summary. Copy facts exactly; do not add anything that is not in it.

${companyLine}

<research>
${summary}
</research>`,
      },
    ],
  }, { signal });

  if (extracted.stop_reason === "refusal" || !extracted.parsed_output) {
    throw new Error("Could not read the contact research result. Try again.");
  }
  const c = extracted.parsed_output;

  // Only trust a direct profile URL that actually appeared in the web results.
  const seen = JSON.stringify(toolResults).toLowerCase();
  const slug = linkedinSlug(c.linkedinUrl);
  const linkedinVerified = !!slug && (seen.includes(`/in/${slug}`) || seen.includes(`/in/${encodeURIComponent(slug)}`));

  // Same rule for the email: keep it only if it appeared in the web results (never a guessed pattern).
  const email = c.email.trim().toLowerCase();
  const emailVerified = EMAIL_RE.test(email) && seen.includes(email);

  return {
    ...c,
    email: emailVerified ? email : "",
    emailSource: emailVerified ? c.emailSource : "",
    linkedinUrl: linkedinVerified ? c.linkedinUrl.trim() : "",
    companyUrl,
    linkedinVerified,
    linkedinSearchUrl: c.found && c.name ? linkedinSearchUrl(c.name, c.company) : "",
  };
}
