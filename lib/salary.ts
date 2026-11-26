import Anthropic from "@anthropic-ai/sdk";
import { zodOutputFormat } from "@anthropic-ai/sdk/helpers/zod";
import { z } from "zod";

const MODEL = "claude-opus-5-5";
const MAX_CONTINUATIONS = 3;

import type { PayPeriod } from "./pay";
export type { PayPeriod };

/** Pay stated in the job posting itself (read by the prescreen). */
export type PostedPay = {
  payStated: boolean;
  payMin: number;
  payMax: number;
  payCurrency: string;
  payPeriod: PayPeriod;
  payQuote: string;
};

/** Fields the prescreen adds to its schema to read the posted pay. */
export const PostedPayFields = {
  payStated: z.boolean().describe("True only if the posting states a pay range or amount for THIS role (base salary or hourly rate)"),
  payMin: z.number().describe("Lowest stated base pay, as a plain number (e.g. 140000 or 65); 0 if not stated"),
  payMax: z.number().describe("Highest stated base pay; same as payMin for a single amount; 0 if not stated"),
  payCurrency: z.string().describe("ISO currency code, e.g. USD; USD if not stated"),
  payPeriod: z.enum(["year", "hour", "month"]).describe("Pay period of the stated amounts; year if not stated"),
  payQuote: z
    .string()
    .describe(
      "Exact quote of the pay wording from the posting, or empty string. If there are several ranges (by location zone or level), use the range for remote / this level for min and max, and quote all of them.",
    ),
};

export type SalarySource = { name: string; url: string; figure: string; verified: boolean };

export type SalaryInfo = {
  /** posting = the JD states pay; market = researched on the web. */
  source: "posting" | "market";
  currency: string;
  period: PayPeriod;
  posted?: { min: number; max: number; quote: string; verified: boolean };
  market?: { low: number; median: number; high: number };
  /** What to ask for: a range plus one target number. */
  ask: { min: number; max: number; target: number };
  rationale: string;
  confidence: "high" | "medium" | "low";
  sources: SalarySource[];
};

/** Remove spaces, commas and dash variants so quotes can be matched loosely. */
function squash(s: string): string {
  return s.toLowerCase().replace(/[\s,]/g, "").replace(/[‐-―]/g, "-");
}

const roundPay = (n: number, period: PayPeriod) =>
  period === "year" ? Math.round(n / 1000) * 1000 : period === "month" ? Math.round(n / 100) * 100 : Math.round(n);

/** Salary from the posting's own range: ask in the upper half of the employer's band. */
export function salaryFromPosting(p: PostedPay, jobDescription: string): SalaryInfo | null {
  if (!p.payStated || !(p.payMin > 0 || p.payMax > 0)) return null;
  const lo = Math.min(p.payMin || p.payMax, p.payMax || p.payMin);
  const hi = Math.max(p.payMin, p.payMax);
  const period = p.payPeriod;
  const single = lo === hi;
  const quoteSeen = !!p.payQuote && squash(jobDescription).includes(squash(p.payQuote));
  // Fall back to checking that the numbers themselves appear (quotes are sometimes trimmed).
  const digits = squash(jobDescription).replace(/[^0-9k]/g, " ");
  const numSeen = [lo, hi].every((n) => digits.includes(String(n)) || digits.includes(`${Math.round(n / 1000)}k`));
  return {
    source: "posting",
    currency: p.payCurrency || "USD",
    period,
    posted: { min: lo, max: hi, quote: p.payQuote.trim(), verified: quoteSeen || numSeen },
    ask: single
      ? { min: lo, max: hi, target: hi }
      : { min: roundPay(lo + (hi - lo) * 0.5, period), max: hi, target: roundPay(lo + (hi - lo) * 0.75, period) },
    rationale: single
      ? "The posting states one amount; ask for that."
      : "The posting states the pay band. For a strong match, ask in the upper half of the band (about 75% of the way up); asking above the top of a posted band rarely works.",
    confidence: "high",
    sources: [],
  };
}

const PROMPT = `You research the market pay for a job so the candidate knows what salary to ask for.

The candidate works fully remote from the United States. Research BASE salary (not total comp) for this exact role and seniority, at this kind of company (size, stage, industry), for remote US.

Search the web. Good sources, best first:
- This company's own salary ranges: its other postings that list pay (pay-transparency states like CA, CO, NY, WA show ranges), Levels.fyi / Glassdoor pages for this company and title.
- Levels.fyi, Glassdoor, Built In, Indeed, LinkedIn Salary, Payscale for the title and level in the US / remote.
Match the seniority the posting asks for (years of experience, "Senior", "Staff", "Lead"...).

Then recommend what to ask for: a range and one target number, usually around the 60th-75th percentile of the market for a strong-match candidate, adjusted for company size and funding (startups often pay less base).
If the posting itself states a pay range, use it as the employer's band and keep the ask inside it.
Never make up a number or a source. Finish with a short summary: market low / median / high (annual USD unless the role is hourly), the recommended ask range and target, 1-2 sentences of reasoning, and each source with its URL and the figure it gave.`;

const MarketSchema = z.object({
  currency: z.string().describe("ISO code, e.g. USD"),
  period: z.enum(["year", "hour", "month"]),
  marketLow: z.number().describe("Low end (about 25th percentile) of base pay; 0 if unknown"),
  marketMedian: z.number().describe("Median base pay; 0 if unknown"),
  marketHigh: z.number().describe("High end (about 75th-90th percentile) of base pay; 0 if unknown"),
  askMin: z.number(),
  askMax: z.number(),
  askTarget: z.number(),
  rationale: z.string().describe("1-2 sentences: why this ask"),
  confidence: z.enum(["high", "medium", "low"]).describe("high = several consistent sources incl. company-specific data; low = thin data"),
  sources: z.array(z.object({ name: z.string(), url: z.string(), figure: z.string().describe("The figure this source gave, as stated") })),
});

/** Market pay for the role, researched on the web. */
export async function researchSalary(
  job: { jobDescription: string; title?: string; company?: string; location?: string },
  signal?: AbortSignal,
): Promise<SalaryInfo> {
  const client = new Anthropic();
  const head = [
    job.title && `Job title: ${job.title}`,
    job.company && `Company: ${job.company}`,
    job.location && `Location: ${job.location}`,
  ]
    .filter(Boolean)
    .join("\n");
  const content = `${head}\n\n<job_description>\n${job.jobDescription.slice(0, 8000)}\n</job_description>`;

  const messages: Anthropic.MessageParam[] = [{ role: "user", content }];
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
          { type: "web_search_20260209", name: "web_search", max_uses: 5 },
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
  if (!research || research.stop_reason === "pause_turn") throw new Error("Salary research took too long.");

  const summary = research.content
    .filter((b): b is Anthropic.TextBlock => b.type === "text")
    .map((b) => b.text)
    .join("\n")
    .trim();
  if (!summary) throw new Error("Salary research returned no findings.");

  const extracted = await client.messages.parse(
    {
      model: MODEL,
      max_tokens: 2000,
      output_config: { effort: "low", format: zodOutputFormat(MarketSchema) },
      messages: [
        {
          role: "user",
          content: `Extract the salary findings from this research summary. Copy numbers exactly as plain numbers (e.g. 165000); add nothing.\n\n${head}\n\n<research>\n${summary}\n</research>`,
        },
      ],
    },
    { signal },
  );
  const m = extracted.parsed_output;
  if (!m) throw new Error("Could not read the salary research result.");
  if (!(m.askTarget > 0)) throw new Error("Salary research found no usable pay data.");

  const seen = squash(JSON.stringify(toolResults));
  const sources = m.sources.map((s) => ({
    ...s,
    verified: !!s.url && seen.includes(squash(s.url.replace(/^https?:\/\/(www\.)?/i, "").replace(/\/$/, ""))),
  }));
  return {
    source: "market",
    currency: m.currency || "USD",
    period: m.period,
    market: m.marketMedian > 0 ? { low: m.marketLow, median: m.marketMedian, high: m.marketHigh } : undefined,
    ask: { min: m.askMin, max: m.askMax, target: m.askTarget },
    rationale: m.rationale,
    // Without a single source seen in the actual search results, don't claim more than low confidence.
    confidence: sources.some((s) => s.verified) ? m.confidence : "low",
    sources,
  };
}

