import Anthropic from "@anthropic-ai/sdk";
import { NextResponse } from "next/server";
import { respondToClient } from "@/lib/interview";
import { addFollowUps, getJob, type FollowUp } from "@/lib/jobLog";
import { loadResumes } from "@/lib/resumes";

export const runtime = "nodejs";
export const maxDuration = 120;

/** Answer the bonus questions in a company's reply to an application already in data/jobs.json. */
export async function POST(req: Request) {
  let body: { jobId?: string; reply?: string; draft?: string };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid request body." }, { status: 400 });
  }

  const reply = (body.reply ?? "").trim();
  const draft = (body.draft ?? "").trim();
  if (!body.jobId) return NextResponse.json({ error: "Pick the job the reply is about." }, { status: 400 });
  if (reply.length < 5) return NextResponse.json({ error: "Paste the client's reply or questions." }, { status: 400 });

  const job = await getJob(body.jobId);
  if (!job) return NextResponse.json({ error: "That job is no longer in data/jobs.json." }, { status: 404 });

  // The resume this job was applied with: same candidate and label (or the same PDF).
  const resumes = loadResumes();
  const resume =
    resumes.find((r) => r.candidate === job.candidate && r.label === job.resumeLabel) ??
    resumes.find((r) => r.pdf && r.pdf === job.resumeFile);
  if (!resume) {
    return NextResponse.json(
      { error: `The resume used for this job (${job.candidate}, ${job.resumeLabel}) is no longer in /resumes.` },
      { status: 404 },
    );
  }

  try {
    // Questions get answers; an announcement (or anything else) gets a reply email. Always both when relevant.
    const r = await respondToClient(resume.id, job.jobDescription, reply, job.salary, draft);
    const items: Omit<FollowUp, "askedAt">[] = [
      ...r.answers.map((a) => ({ ...a, kind: "answer" as const })),
      ...(r.replyEmail ? [{ question: r.summary || "Reply to client", answer: r.replyEmail, kind: "reply" as const }] : []),
    ];
    let followUps = null;
    try {
      followUps = await addFollowUps(job.id, items);
    } catch (saveErr) {
      console.error("Could not save follow-up answers:", saveErr);
    }
    return NextResponse.json({ kind: r.kind, summary: r.summary, items, followUps });
  } catch (err) {
    console.error(err);
    if (err instanceof Anthropic.RateLimitError) {
      return NextResponse.json({ error: "Rate limited by the API. Wait a moment and try again." }, { status: 429 });
    }
    if (err instanceof Anthropic.APIError) {
      return NextResponse.json({ error: `API error: ${err.message}` }, { status: 502 });
    }
    return NextResponse.json({ error: err instanceof Error ? err.message : "Unknown error" }, { status: 500 });
  }
}
