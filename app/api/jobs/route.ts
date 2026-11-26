import { NextResponse } from "next/server";
import { removeJob } from "@/lib/jobLog";

export const runtime = "nodejs";

/** Remove a saved job from data/jobs.json. Body: { jobId }. */
export async function DELETE(req: Request) {
  let body: { jobId?: string };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid request body." }, { status: 400 });
  }
  if (!body.jobId) return NextResponse.json({ error: "No job given." }, { status: 400 });
  try {
    const removed = await removeJob(body.jobId);
    return NextResponse.json({ removed: { id: removed.id, company: removed.company, jobTitle: removed.jobTitle } });
  } catch (err) {
    return NextResponse.json({ error: err instanceof Error ? err.message : "Could not remove the job." }, { status: 404 });
  }
}
