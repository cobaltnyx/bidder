import { promises as dns } from "node:dns";

/** One domain that was checked, and what DNS said about it. */
export type DomainCheck = {
  domain: string;
  source: "website" | "job posting" | "contact search";
  /** True when the domain has real MX (mail server) records, so it can receive email. */
  verified: boolean;
  mx: string[]; // mail servers, lowest priority number first
  provider: string; // e.g. "Google Workspace", "Microsoft 365", or ""
  note: string;
};

export type EmailDomain = {
  /** The company's verified email domain (e.g. "acme.com"), or "" if none could be verified. */
  domain: string;
  provider: string;
  checks: DomainCheck[];
};

const FREE_MAIL = new Set([
  "gmail.com", "googlemail.com", "yahoo.com", "outlook.com", "hotmail.com", "live.com", "icloud.com",
  "me.com", "aol.com", "proton.me", "protonmail.com", "gmx.com", "yandex.com", "zoho.com", "mail.com",
]);

// Job boards / applicant tracking systems: their addresses are not the company's own domain.
const ATS_DOMAINS = [
  "greenhouse.io", "lever.co", "ashbyhq.com", "workable.com", "smartrecruiters.com", "myworkdayjobs.com",
  "workday.com", "bamboohr.com", "recruitee.com", "jobvite.com", "breezy.hr", "linkedin.com", "indeed.com",
  "wellfound.com", "ycombinator.com", "notion.site", "remoterocketship.com",
];

const PROVIDERS: [RegExp, string][] = [
  [/google\.com$|googlemail\.com$/i, "Google Workspace"],
  [/outlook\.com$|protection\.outlook\.com$/i, "Microsoft 365"],
  [/pphosted\.com$/i, "Proofpoint"],
  [/mimecast\.com$/i, "Mimecast"],
  [/zoho\.(com|eu)$/i, "Zoho Mail"],
  [/secureserver\.net$/i, "GoDaddy"],
  [/messagingengine\.com$/i, "Fastmail"],
  [/protonmail\.ch$/i, "Proton Mail"],
  [/amazonaws\.com$/i, "Amazon SES/WorkMail"],
];

const isAtsDomain = (d: string) => ATS_DOMAINS.some((a) => d === a || d.endsWith(`.${a}`));

function domainOfEmail(email: string): string {
  const m = email.trim().toLowerCase().match(/@([a-z0-9.-]+\.[a-z]{2,})$/);
  return m ? m[1] : "";
}

function domainOfUrl(url: string): string {
  try {
    return new URL(/^https?:\/\//i.test(url) ? url : `https://${url}`).hostname.toLowerCase().replace(/^www\./, "");
  } catch {
    return "";
  }
}

/** "careers.eu.acme.co.uk" -> ["careers.eu.acme.co.uk", "eu.acme.co.uk", "acme.co.uk"] */
function withParents(domain: string): string[] {
  const parts = domain.split(".");
  // Keep 3 labels for two-part suffixes like co.uk / com.au.
  const min = parts.length >= 3 && /^(co|com|org|net|ac|gov)$/.test(parts[parts.length - 2]) ? 3 : 2;
  const out: string[] = [];
  for (let i = 0; parts.length - i >= min; i++) out.push(parts.slice(i).join("."));
  return out;
}

function withTimeout<T>(p: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<T>((_, rej) => { timer = setTimeout(() => rej(new Error("DNS timeout")), ms); });
  return Promise.race([p, timeout]).finally(() => clearTimeout(timer));
}

async function checkMx(domain: string): Promise<{ verified: boolean; mx: string[]; note: string }> {
  try {
    const records = await withTimeout(dns.resolveMx(domain), 5000);
    const real = records.filter((r) => r.exchange && r.exchange !== ".").sort((a, b) => a.priority - b.priority);
    if (real.length === 0) return { verified: false, mx: [], note: "Domain says it does not accept email (null MX)." };
    return { verified: true, mx: real.map((r) => r.exchange.toLowerCase()), note: "" };
  } catch (err) {
    const code = (err as { code?: string }).code;
    if (code === "ENOTFOUND") return { verified: false, mx: [], note: "Domain does not exist." };
    if (code === "ENODATA") return { verified: false, mx: [], note: "No mail servers (MX records) for this domain." };
    return { verified: false, mx: [], note: `DNS lookup failed (${code ?? (err as Error).message}).` };
  }
}

const providerOf = (mx: string[]) => PROVIDERS.find(([re]) => mx.some((h) => re.test(h)))?.[1] ?? "";

/**
 * Finds the company's email domain and verifies it with a DNS MX lookup (does the domain
 * have mail servers?). Candidates: the company website's domain (and its parent domains),
 * then the domains of the posting's email and the contact search's email.
 * Free-mail and job-board domains are reported but never chosen as the company domain.
 */
export async function verifyEmailDomain(input: {
  companyUrl?: string | null;
  postingEmail?: string;
  contactEmail?: string;
}): Promise<EmailDomain> {
  const candidates: { domain: string; source: DomainCheck["source"] }[] = [];
  const add = (domain: string, source: DomainCheck["source"]) => {
    if (domain && !candidates.some((c) => c.domain === domain)) candidates.push({ domain, source });
  };
  const site = input.companyUrl ? domainOfUrl(input.companyUrl) : "";
  for (const d of site ? withParents(site) : []) add(d, "website");
  add(domainOfEmail(input.postingEmail ?? ""), "job posting");
  add(domainOfEmail(input.contactEmail ?? ""), "contact search");

  const checks: DomainCheck[] = await Promise.all(
    candidates.map(async ({ domain, source }) => {
      if (FREE_MAIL.has(domain)) {
        return { domain, source, verified: false, mx: [], provider: "", note: "Free email provider, not a company domain." };
      }
      if (isAtsDomain(domain)) {
        return { domain, source, verified: false, mx: [], provider: "", note: "Job board / applicant tracking domain, not the company's." };
      }
      const r = await checkMx(domain);
      return { domain, source, ...r, provider: providerOf(r.mx) };
    }),
  );

  // Prefer the shortest verified website domain (acme.com over careers.acme.com), then email domains.
  const verified = checks.filter((c) => c.verified);
  const fromSite = verified.filter((c) => c.source === "website").sort((a, b) => a.domain.length - b.domain.length);
  const best = fromSite[0] ?? verified[0];
  // Drop failed parent/sub-domain probes of the website once one of them verified: they're just noise.
  const shown = checks.filter((c) => c.source !== "website" || c.verified || !fromSite.length);
  return { domain: best?.domain ?? "", provider: best?.provider ?? "", checks: shown };
}
