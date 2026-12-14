import Anthropic from "@anthropic-ai/sdk";
import { NextResponse } from "next/server";
import { analyzeJob, SKIP_NON_REMOTE, writeCoverLetters, type AnalyzeResult } from "@/lib/analyze";
import { isRemoteRocketshipJob, normalizeCompanyUrl } from "@/lib/contact";
import { findAppliedCompany, saveJob } from "@/lib/jobLog";
import { verifyEmailDomain } from "@/lib/emailDomain";
import { dealBreakers, prescreenJob } from "@/lib/prescreen";
import { researchSalary, salaryFromPosting, type SalaryInfo } from "@/lib/salary";

export const runtime = "nodejs";
export const maxDuration = 300;

export async function POST(req: Request) {
  let body: { jobDescription?: string; candidates?: string[]; candidate?: string; companyUrl?: string };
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

  try {
    const salaryAbort = new AbortController();
    const stopAll = () => { salaryAbort.abort(); };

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

    // No candidate has done the work the job wants (task fit "weak" for everyone): recommend skipping.
    // Stop the lookups and don't save the job. The ATS score and industry never skip a job; a chosen
    // candidate with weak task fit still applies when another candidate shows the work, since
    // industry and stack come first. Hybrid / onsite: the user only applies to fully remote jobs.
    const skipReasons: string[] = [];
    if (result.analysis.noTaskFit) {
      const wants = result.analysis.hiringIntent.primaryDeliverable;
      skipReasons.push(`No resume shows the work this job wants${wants ? `: ${wants}` : ""}.`);
    }
    // Remote / clearance again, from the analysis, in case the pre-check failed.
    skipReasons.push(...dealBreakers(result.analysis.job, SKIP_NON_REMOTE));
    if (skipReasons.length > 0) {
      stopAll();
      result.skipRecommended = true;
      result.skipReasons = skipReasons;
      return NextResponse.json(result);
    }

    // Two or more candidates above the ATS bar: a cover letter for each (runs alongside the salary lookup).
    const lettersPromise = writeCoverLetters(jd, result);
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
      });
    } catch (domainErr) {
      console.error("Email domain check failed:", domainErr);
    }

    const letters = await lettersPromise; // never rejects: a failed letter carries `error`
    if (letters.length > 0) result.coverLetters = letters;

    try {
      await saveJob({
        company: result.analysis.job.company,
        jobTitle: result.analysis.job.title,
        techStack: result.analysis.job.techStack,
        candidate: result.best.candidate,
        resumeLabel: result.best.label,
        resumeFile: result.best.pdf,
        atsScore: result.best.atsScore,
        emailTo: result.analysis.email.to.trim(),
        emailToSource: result.analysis.email.to.trim() ? "job posting" : "",
        emailSubject: result.analysis.email.subject,
        emailBody: result.analysis.email.body,
        // The website typed in; otherwise the verified email domain.
        companyUrl: companyUrl || (result.emailDomain?.domain ? `https://${result.emailDomain.domain}` : ""),
        emailDomain: result.emailDomain?.domain ?? "",
        salary: result.salary,
        industry: result.analysis.job.industry,
        industryCategory: result.analysis.job.industryCategory,
        industryMatch: result.analysis.industryMatch,
        workplace: result.analysis.job.workplace,
        location: result.analysis.job.location,
        hiringContact: null,
        coverLetters: (result.coverLetters ?? [])
          .filter((l) => !l.error)
          .map((l) => ({
            candidate: l.candidate,
            resumeLabel: l.label,
            resumeFile: l.pdf,
            atsScore: l.atsScore,
            emailSubject: l.subject,
            emailBody: l.body,
          })),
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
