import Anthropic from "@anthropic-ai/sdk";
import { NextResponse } from "next/server";
import { answerQuestions, splitQuestions } from "@/lib/interview";

export const runtime = "nodejs";
export const maxDuration = 120;

export async function POST(req: Request) {
  let body: { resumeId?: string; jobDescription?: string; questions?: string };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid request body." }, { status: 400 });
  }

  const questions = splitQuestions(body.questions ?? "");
  if (questions.length === 0) return NextResponse.json({ error: "Enter at least one question." }, { status: 400 });
  if (!body.resumeId) return NextResponse.json({ error: "Analyze a job first." }, { status: 400 });

  try {
    const answers = await answerQuestions(body.resumeId, (body.jobDescription ?? "").trim(), questions);
    return NextResponse.json({ answers });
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
