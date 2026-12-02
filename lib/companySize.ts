import Anthropic from "@anthropic-ai/sdk";
import { zodOutputFormat } from "@anthropic-ai/sdk/helpers/zod";
import { z } from "zod";

const MODEL = "claude-opus-5-5";
const MAX_CONTINUATIONS = 3;

/** LinkedIn's own "Company size" buckets. */
const BUCKETS = [
  "1",
  "2-10",
  "11-50",
  "51-200",
  "201-500",
  "501-1,000",
  "1,001-5,000",
  "5,001-10,000",
  "10,001+",
  "unknown",
] as const;

const SizeSchema = z.object({
  company: z.string().describe("Company name"),
  size: z.enum(BUCKETS).describe("The 'Company size' range shown on the LinkedIn company page, or 'unknown'"),
  linkedinMembers: z
    .number()
    .describe("Number of 'associated members' / employees on LinkedIn, if stated; else 0"),
  linkedinUrl: z.string().describe("LinkedIn company page URL (linkedin.com/company/...) if seen; else empty string"),
  website: z
    .string()
    .describe("The company's own official website homepage (e.g. https://acme.com) if seen; not LinkedIn, a job board or a news site. Else empty string"),
  sizeSource: z.enum(["linkedin", "other", "none"]).describe("linkedin = the range came from LinkedIn"),
  note: z.string().describe("One short sentence: where the number came from, or other sources' estimate if LinkedIn had none"),
});

export type CompanySize = z.infer<typeof SizeSchema> & {
  /** True when the size range itself appeared in the web results (not just stated by the model). */
  verified: boolean;
};

const PROMPT = `Find the company's size as shown on its LinkedIn company page (linkedin.com/company/...).

Search the web for the company's LinkedIn page. LinkedIn shows "Company size" as one of these ranges: 1, 2-10, 11-50, 51-200, 201-500, 501-1,000, 1,001-5,000, 5,001-10,000, 10,001+ employees, and often "N associated members" or "N employees". Search result snippets usually include it; fetch the page only if needed.

Make sure it is the right company (same website / name), not a similarly named one.
If LinkedIn doesn't show it, give the best estimate from another source (Crunchbase, the company site, news) and say so.
Also note the company's own official website (the "Website" field on the LinkedIn page, or its homepage).
Never make up a number or a URL. Finish with a short summary: company name, official website, LinkedIn company URL, size range, member count, and the source.`;

/** The hiring contact search only runs for companies up to this many employees. */
export const SMALL_COMPANY_MAX = 50;

/**
 * True if the company is known to have more than SMALL_COMPANY_MAX employees.
 * Uses LinkedIn's size range; falls back to the LinkedIn member count. Unknown size is NOT large.
 */
export function isLargeCompany(s: CompanySize): boolean {
  if (s.size !== "unknown") return !["1", "2-10", "11-50"].includes(s.size);
  return s.linkedinMembers > SMALL_COMPANY_MAX;
}

/** Only companies with fewer than this many people on LinkedIn are applied to; this many or more is skipped. */
export const MAX_COMPANY_MEMBERS = 100;

/**
 * True if the company is known to have MAX_COMPANY_MEMBERS people or more. Uses the LinkedIn member count when
 * there is one; otherwise LinkedIn's size range, but only when the whole range is above the limit
 * (201-500 and up). "51-200" with no member count, or an unknown size, is NOT too large.
 */
export function isTooLargeToApply(s: CompanySize): boolean {
  if (s.linkedinMembers > 0) return s.linkedinMembers >= MAX_COMPANY_MEMBERS;
  return !["unknown", "1", "2-10", "11-50", "51-200"].includes(s.size);
}

/** Remove spaces, commas and dash variants so "1,001–5,000" matches "1001-5000". */
function squash(s: string): string {
  return s.toLowerCase().replace(/[\s,]/g, "").replace(/[‐-―]/g, "-");
}

export async function findCompanySize(
  target: { url?: string | null; name?: string },
  signal?: AbortSignal,
): Promise<CompanySize> {
  const client = new Anthropic();
  const who = [target.name && `Company: ${target.name}`, target.url && `Website: ${target.url}`].filter(Boolean).join("\n");
  if (!who) throw new Error("No company name or website to look up.");

  const messages: Anthropic.MessageParam[] = [{ role: "user", content: who }];
  let research: Anthropic.Message | null = null;
  const toolResults: unknown[] = [];
  for (let i = 0; i <= MAX_CONTINUATIONS; i++) {
    research = await client.messages.create(
      {
        model: MODEL,
        max_tokens: 8000,
        output_config: { effort: "low" },
        system: PROMPT,
        tools: [
          { type: "web_search_20260209", name: "web_search", max_uses: 4 },
          { type: "web_fetch_20260209", name: "web_fetch", max_uses: 2 },
        ],
        messages,
      },
      { signal },
    );
    for (const block of research.content) {
      if (block.type === "web_search_tool_result" || block.type === "web_fetch_tool_result") toolResults.push(block);
    }
    if (research.stop_reason !== "pause_turn") break;
    messages.push({ role: "assistant", content: research.content });
  }
  if (!research || research.stop_reason === "pause_turn") throw new Error("Company size lookup took too long.");

  const summary = research.content
    .filter((b): b is Anthropic.TextBlock => b.type === "text")
    .map((b) => b.text)
    .join("\n")
    .trim();
  if (!summary) throw new Error("Company size lookup returned no findings.");

  const extracted = await client.messages.parse(
    {
      model: MODEL,
      max_tokens: 1000,
      output_config: { effort: "low", format: zodOutputFormat(SizeSchema) },
      messages: [
        {
          role: "user",
          content: `Extract the company size from this research summary. Copy facts exactly; add nothing.\n\n${who}\n\n<research>\n${summary}\n</research>`,
        },
      ],
    },
    { signal },
  );
  if (!extracted.parsed_output) throw new Error("Could not read the company size result.");
  const s = extracted.parsed_output;

  const seen = squash(JSON.stringify(toolResults));
  const verified = s.size !== "unknown" && seen.includes(squash(s.size.replace("+", "")));
  const urlSeen = !!s.linkedinUrl && seen.includes(squash(s.linkedinUrl.replace(/^https?:\/\/(www\.)?/i, "")));

  // Website: keep it only if its domain appeared in the web results, and it isn't a job board / LinkedIn.
  const site = normalizeSite(s.website);
  const siteSeen = !!site && seen.includes(squash(new URL(site).hostname.replace(/^www\./, "")));

  return { ...s, linkedinUrl: urlSeen ? s.linkedinUrl.trim() : "", website: siteSeen ? site : "", verified };
}

const NOT_COMPANY_SITES = /(^|\.)(linkedin\.com|indeed\.com|glassdoor\.com|crunchbase\.com|greenhouse\.io|lever\.co|ashbyhq\.com|workable\.com|myworkdayjobs\.com|wellfound\.com|remoterocketship\.com|ycombinator\.com|bloomberg\.com|zoominfo\.com)$/i;

/** "acme.com/about" -> "https://acme.com"; "" for anything that isn't a plausible company homepage. */
function normalizeSite(raw: string): string {
  const t = raw.trim();
  if (!t) return "";
  try {
    const u = new URL(/^https?:\/\//i.test(t) ? t : `https://${t}`);
    if (!u.hostname.includes(".") || NOT_COMPANY_SITES.test(u.hostname)) return "";
    return `https://${u.hostname.toLowerCase()}`;
  } catch {
    return "";
  }
}
