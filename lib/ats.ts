export type Keyword = {
  term: string;
  aliases: string[];
  importance: "required" | "preferred";
};

export type AtsResult = {
  score: number; // 0-100
  matched: Keyword[];
  missing: Keyword[];
};

const REQUIRED_WEIGHT = 2;
const PREFERRED_WEIGHT = 1;

function escapeRegex(s: string) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** Whole-term, case-insensitive match that also works for terms like "C++", "Node.js", "CI/CD". */
function containsTerm(haystack: string, term: string): boolean {
  const t = term.trim().toLowerCase();
  if (!t) return false;
  const re = new RegExp(`(?<![a-z0-9])${escapeRegex(t)}(?![a-z0-9])`, "i");
  return re.test(haystack);
}

/**
 * Deterministic ATS-style keyword score: what share of the job's keywords
 * (required ones count double) literally appear in the resume text.
 * This mirrors how keyword-based applicant tracking systems filter resumes.
 */
export function scoreResume(resumeText: string, keywords: Keyword[]): AtsResult {
  const text = resumeText.toLowerCase();
  const matched: Keyword[] = [];
  const missing: Keyword[] = [];
  let got = 0;
  let total = 0;

  for (const kw of keywords) {
    const weight = kw.importance === "required" ? REQUIRED_WEIGHT : PREFERRED_WEIGHT;
    total += weight;
    const hit = [kw.term, ...kw.aliases].some((t) => containsTerm(text, t));
    if (hit) {
      got += weight;
      matched.push(kw);
    } else {
      missing.push(kw);
    }
  }

  return { score: total ? Math.round((got / total) * 100) : 0, matched, missing };
}
