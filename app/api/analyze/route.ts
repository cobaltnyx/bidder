import Anthropic from "@anthropic-ai/sdk";
import { NextResponse } from "next/server";
import { analyzeJob, MIN_ATS_SCORE, MIN_ATS_SCORE_NO_INDUSTRY_FIT, SKIP_NON_REMOTE, type AnalyzeResult } from "@/lib/analyze";
import { containsEmail, findHiringContact, isLinkedInJob, isRemoteRocketshipJob, normalizeCompanyUrl } from "@/lib/contact";
import { findAppliedCompany, saveJob } from "@/lib/jobLog";
import { findCompanySize, isLargeCompany, isTooLargeToApply, MAX_COMPANY_MEMBERS, type CompanySize } from "@/lib/companySize";
import { verifyEmailDomain } from "@/lib/emailDomain";
import { dealBreakers, prescreenJob } from "@/lib/prescreen";
import { greet } from "@/lib/greet";
import { researchSalary, salaryFromPosting, type SalaryInfo } from "@/lib/salary";

export const runtime = "nodejs";
export const maxDuration = 300;

export async function POST(req: Request) {
  let body: { jobDescription?: string; candidates?: string[]; candidate?: string; companyUrl?: string; fromLinkedIn?: boolean; fromRocketship?: boolean };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid request body." }, { status: 400 });
  }

  const jd = (body.jobDescription ?? "").trim();
  if (jd.length < 50) {
    return NextResponse.json({ error: "Please paste the full job description." }, { status: 400 });
  }

  const typedUrl = (body.companyUrl ?? "").trim();
  // A Remote Rocketship job link pasted into the website box is not the company's site: drop it.
  const rocketshipUrl = isRemoteRocketshipJob(typedUrl);
  const rawUrl = rocketshipUrl ? "" : typedUrl;
  const companyUrl = rawUrl ? normalizeCompanyUrl(rawUrl) : null;
  if (rawUrl && !companyUrl) {
    return NextResponse.json({ error: "The company website doesn't look like a valid URL." }, { status: 400 });
  }

  // Already applied to this company (same website)? Skip before spending anything.
  if (companyUrl) {
    const applied = await findAppliedCompany({ url: companyUrl }).catch(() => null);
    if (applied) return NextResponse.json({ alreadyApplied: applied });
  }

  // A LinkedIn job: research the hiring manager even at a large company (the user emails them directly).
  const fromLinkedIn = body.fromLinkedIn === true || isLinkedInJob(jd);
  // A Remote Rocketship job: same rule, always find the person responsible for hiring, whatever the company size.
  const fromRocketship = body.fromRocketship === true || rocketshipUrl || isRemoteRocketshipJob(jd);
  const alwaysSearch = fromLinkedIn || fromRocketship;

  try {
    // Contact email priority: the job posting's own contact email first; web search only when there is none.
    // If the JD has no email at all, start the search right away so it runs alongside the analysis.
    // If it has one, wait for the analysis to judge whether it is a real application contact
    // (and not, say, an accommodations or privacy address).
    // Company size (LinkedIn) decides whether the contact search is worth it: only for companies
    // of SMALL_COMPANY_MAX employees or fewer. With a website, the size lookup starts now.
    const sizeAbort = new AbortController();
    const contactAbort = new AbortController();
    const salaryAbort = new AbortController();
    const stopAll = () => { sizeAbort.abort(); contactAbort.abort(); salaryAbort.abort(); };

    let sizePromise: Promise<CompanySize> | null = companyUrl
      ? findCompanySize({ url: companyUrl }, sizeAbort.signal)
      : null;
    sizePromise?.catch(() => {});

    // If the JD has no email, start the contact search right away too (for speed), and cancel it
    // the moment the size lookup says the company is large.
    // LinkedIn jobs are never cancelled for size.
    let contactPromise =
      companyUrl && !containsEmail(jd)
        ? findHiringContact(companyUrl, jd, contactAbort.signal, { linkedin: alwaysSearch })
        : null;
    contactPromise?.catch(() => {}); // avoid an unhandled rejection if analyzeJob throws first
    if (!alwaysSearch) sizePromise?.then((s) => { if (isLargeCompany(s)) contactAbort.abort(); }, () => {});

    // Deal-breaker pre-check (remote / clearance) on the JD alone, in parallel with the full analysis.
    // It finishes first; if the job must be skipped, the resume scoring is cancelled right away.
    const analysisAbort = new AbortController();
    // Checked candidates; empty = all resumes. (`candidate` is the old single-pick field.)
    const picked = Array.isArray(body.candidates)
      ? body.candidates.filter((c): c is string => typeof c === "string" && c.trim() !== "")
      : body.candidate ? [body.candidate] : [];
    const analysisPromise = analyzeJob(jd, picked.length ? picked : null, analysisAbort.signal);
    analysisPromise.catch(() => {});
    const pre = await prescreenJob(jd, analysisAbort.signal).catch((e) => {
      console.error("Prescreen failed, relying on the full analysis:", e);
      return null;
    });
    const preReasons = pre ? dealBreakers(pre, SKIP_NON_REMOTE) : [];
    if (pre && preReasons.length > 0) {
      analysisAbort.abort();
      stopAll();
      return NextResponse.json({ prescreenSkip: { ...pre, reasons: preReasons } });
    }

    // Salary: the posting's own pay range if it states one (no search), else market research on the web.
    // Starts now, alongside the rest of the analysis; cancelled by stopAll() if the job is skipped.
    const posted = pre ? salaryFromPosting(pre, jd) : null;
    const salaryPromise: Promise<SalaryInfo> = posted
      ? Promise.resolve(posted)
      : researchSalary({ jobDescription: jd, title: pre?.title, company: pre?.company, location: pre?.location }, salaryAbort.signal);
    salaryPromise.catch(() => {});

    let result: AnalyzeResult;
    try {
      result = await analysisPromise;
    } catch (err) {
      stopAll();
      throw err;
    }
    // The focused pre-check is the authority on workplace and clearance (keeps the UI consistent).
    if (pre) {
      const { workplace, location, workplaceNote, clearance, clearanceNote } = pre;
      Object.assign(result.analysis.job, { workplace, location, workplaceNote, clearance, clearanceNote });
    }

    // Already applied to this company (same company name)? Skip: stop the lookups, don't save.
    const applied = await findAppliedCompany({ name: result.analysis.job.company }).catch(() => null);
    if (applied) {
      stopAll();
      result.alreadyApplied = applied;
      return NextResponse.json(result);
    }

    // Weak match: recommend skipping. Stop the lookups and don't save the job.
    // A missing score (null) is "unknown", not 0: never recommend skipping on it.
    // Hybrid / onsite: the user only applies to fully remote jobs. Same handling.
    const skipReasons: string[] = [];
    if (result.best.atsScore !== null && result.best.atsScore < MIN_ATS_SCORE) {
      skipReasons.push(`The best resume scores only ${result.best.atsScore}% (below ${MIN_ATS_SCORE}%).`);
    } else if (
      result.analysis.industryMatch === "different" &&
      result.best.atsScore !== null &&
      result.best.atsScore < MIN_ATS_SCORE_NO_INDUSTRY_FIT
    ) {
      // No candidate with a same or related industry: only a very strong match is worth applying.
      skipReasons.push(
        `No candidate has a same or related industry (${result.analysis.job.industryCategory}), and the top resume scores only ${result.best.atsScore}% (below ${MIN_ATS_SCORE_NO_INDUSTRY_FIT}%).`,
      );
    }
    // Remote / clearance again, from the analysis, in case the pre-check failed.
    skipReasons.push(...dealBreakers(result.analysis.job, SKIP_NON_REMOTE));
    if (skipReasons.length > 0) {
      stopAll();
      result.skipRecommended = true;
      result.skipReasons = skipReasons;
      return NextResponse.json(result);
    }

    // No website: look up the size by the company name from the posting.
    if (!sizePromise && result.analysis.job.company.trim()) {
      sizePromise = findCompanySize({ name: result.analysis.job.company }, sizeAbort.signal);
      sizePromise.catch(() => {});
    }

    if (sizePromise) {
      try {
        result.companySize = await sizePromise;
      } catch (sizeErr) {
        console.error("Company size lookup failed:", sizeErr); // unknown size: the contact search still runs
      }
    }

    // Too big: more than MAX_COMPANY_MEMBERS people on LinkedIn. Skip the job: stop the lookups, don't save.
    if (result.companySize && isTooLargeToApply(result.companySize)) {
      stopAll();
      const cs = result.companySize;
      result.skipRecommended = true;
      result.skipReasons = [
        `${cs.company || "The company"} has ${
          cs.linkedinMembers > 0 ? `${cs.linkedinMembers.toLocaleString()} people on LinkedIn` : `${cs.size} employees on LinkedIn`
        } (more than ${MAX_COMPANY_MEMBERS}).`,
      ];
      return NextResponse.json(result);
    }

    result.fromLinkedIn = fromLinkedIn;
    result.fromRocketship = fromRocketship;
    const companyName = result.analysis.job.company.trim();
    // Without a website, a LinkedIn / Remote Rocketship job is still researched by company name.
    const canSearch = !!companyUrl || (alwaysSearch && !!companyName);
    if (canSearch && !contactPromise && result.analysis.email.to.trim()) {
      result.contactSkipped = true; // the posting has its own contact email
    } else if (canSearch && !alwaysSearch && result.companySize && isLargeCompany(result.companySize)) {
      contactAbort.abort();
      contactPromise = null;
      result.contactSkippedLargeCompany = true;
    } else if (canSearch && !contactPromise) {
      contactPromise = findHiringContact(companyUrl ?? "", jd, contactAbort.signal, { linkedin: alwaysSearch, companyName });
    }

    if (contactPromise) {
      try {
        result.contact = await contactPromise;
      } catch (contactErr) {
        console.error("Hiring contact lookup failed:", contactErr);
        result.contactError =
          contactErr instanceof Anthropic.RateLimitError
            ? "Rate limited while looking up the hiring contact. Try again in a moment."
            : contactErr instanceof Error
              ? contactErr.message
              : "Hiring contact lookup failed.";
      }
    }

    try {
      result.salary = await salaryPromise;
    } catch (salaryErr) {
      console.error("Salary research failed:", salaryErr);
      result.salaryError = salaryErr instanceof Error ? salaryErr.message : "Salary research failed.";
    }

    // Company email domain, verified by DNS (MX records). Fast, no model call.
    try {
      result.emailDomain = await verifyEmailDomain({
        companyUrl,
        postingEmail: result.analysis.email.to,
        contactEmail: result.contact?.email,
      });
    } catch (domainErr) {
      console.error("Email domain check failed:", domainErr);
    }

    try {
      await saveJob({
        company: result.analysis.job.company,
        jobTitle: result.analysis.job.title,
        techStack: result.analysis.job.techStack,
        candidate: result.best.candidate,
        resumeLabel: result.best.label,
        resumeFile: result.best.pdf,
        atsScore: result.best.atsScore,
        emailTo: result.analysis.email.to.trim() || result.contact?.email || "",
        emailToSource: result.analysis.email.to.trim() ? "job posting" : result.contact?.email ? "web search" : "",
        emailSubject: result.analysis.email.subject,
        // Same greeting the page applies: "Hi <contact first name>," when a contact was found.
        emailBody:
          result.contact?.found && result.contact.name && result.analysis.email.body
            ? greet(result.analysis.email.body, result.contact.name.trim().split(/\s+/)[0])
            : result.analysis.email.body,
        // The website typed in; otherwise the one the company-size lookup found; otherwise the verified email domain.
        companyUrl:
          companyUrl ||
          result.companySize?.website ||
          (result.emailDomain?.domain ? `https://${result.emailDomain.domain}` : ""),
        companySize: result.companySize
          ? {
              size: result.companySize.size,
              linkedinMembers: result.companySize.linkedinMembers,
              linkedinUrl: result.companySize.linkedinUrl,
              source: result.companySize.sizeSource,
              verified: result.companySize.verified,
            }
          : null,
        emailDomain: result.emailDomain?.domain ?? "",
        salary: result.salary,
        industry: result.analysis.job.industry,
        industryMatch: result.analysis.industryMatch,
        workplace: result.analysis.job.workplace,
        location: result.analysis.job.location,
        hiringContact: result.contact
          ? {
              name: result.contact.name,
              role: result.contact.role,
              email: result.contact.email,
              linkedin: result.contact.linkedinUrl || result.contact.linkedinSearchUrl,
              linkedinVerified: result.contact.linkedinVerified,
              confidence: result.contact.confidence,
              evidence: result.contact.evidence,
            }
          : null,
        jobDescription: jd,
      });
      result.savedTo = "data/jobs.json";
    } catch (saveErr) {
      // Saving is a side feature; still return the analysis.
      console.error("Could not save job to data/jobs.json:", saveErr);
    }
    return NextResponse.json(result);
  } catch (err) {
    console.error(err);
    const noCredentials = err instanceof Error && err.message.includes("Could not resolve authentication method");
    if (err instanceof Anthropic.AuthenticationError || noCredentials) {
      return NextResponse.json(
        { error: "Anthropic API key is missing or invalid. Set ANTHROPIC_API_KEY in .env.local and restart." },
        { status: 500 },
      );
    }
    if (err instanceof Anthropic.RateLimitError) {
      return NextResponse.json({ error: "Rate limited by the API. Wait a moment and try again." }, { status: 429 });
    }
    if (err instanceof Anthropic.APIConnectionError) {
      return NextResponse.json({ error: "Could not reach the Anthropic API. Check your connection." }, { status: 502 });
    }
    if (err instanceof Anthropic.APIError) {
      return NextResponse.json({ error: `API error: ${err.message}` }, { status: 502 });
    }
    return NextResponse.json({ error: err instanceof Error ? err.message : "Unknown error" }, { status: 500 });
  }
}
