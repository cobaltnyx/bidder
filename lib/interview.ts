import Anthropic from "@anthropic-ai/sdk";
import { zodOutputFormat } from "@anthropic-ai/sdk/helpers/zod";
import { z } from "zod";
import { loadResumes } from "./resumes";
import { formatPay, formatPayRange } from "./pay";
import type { SalaryInfo } from "./salary";

/** How to answer salary questions: the ask saved with the job, so follow-ups match it. */
function salaryRule(s?: SalaryInfo | null): string {
  if (!s) return "a reasonable market range for this role and seniority, flexible for the right fit.";
  const range = formatPayRange(s.ask.min, s.ask.max, s.period, s.currency);
  const target = formatPay(s.ask.target, s.period, s.currency);
  const posted = s.posted ? ` (the posting's own band is ${formatPayRange(s.posted.min, s.posted.max, s.period, s.currency)})` : "";
  return `use exactly the saved ask${posted}: a range of ${range} base, targeting ${target}, flexible for the right fit. Don't quote any other numbers.`;
}

const MODEL = "claude-opus-5-5";
export const MAX_ANSWER_WORDS = 30;
export const MAX_QUESTIONS = 20;

const AnswersSchema = z.object({
  answers: z
    .array(
      z.object({
        question: z.string().describe("The question, as given (or shortened from the client's message)"),
        answer: z.string().describe(`First-person answer, under ${MAX_ANSWER_WORDS} words`),
      }),
    )
    .describe("One entry per question, in the same order"),
});

export type QA = { question: string; answer: string };

/** Split pasted text into questions: one per line, ignoring blanks and list markers. */
export function splitQuestions(text: string): string[] {
  return text
    .split(/\r?\n/)
    .map((l) => l.replace(/^\s*(?:[-*•]|\d+[.)])\s*/, "").trim())
    .filter(Boolean)
    .slice(0, MAX_QUESTIONS);
}

/**
 * input: a list of questions, or `reply` = the client's whole reply email, from which the
 * model picks out every question it asks (bonus questions after applying).
 */
export async function answerQuestions(
  resumeId: string,
  jobDescription: string,
  input: string[] | { reply: string },
): Promise<QA[]> {
  const resume = loadResumes().find((r) => r.id === resumeId);
  if (!resume) throw new Error(`Resume "${resumeId}" not found.`);

  const userContent = Array.isArray(input)
    ? input.map((q, i) => `${i + 1}. ${q}`).join("\n")
    : `I already applied for this job, and the company replied with the message below. Find EVERY question or request for information in it (numbered or not, including "tell us about..." requests) and answer each one. Put the question in short, clear form in "question". Ignore greetings, scheduling logistics and sign-offs. If the message asks no questions, return an empty list.

<client_reply>
${input.reply}
</client_reply>`;

  const client = new Anthropic();
  const response = await client.messages.parse({
    model: MODEL,
    max_tokens: 4000,
    output_config: { effort: "low", format: zodOutputFormat(AnswersSchema) },
    system: `You are ${resume.candidate}, applying for the job below. Answer interview and application-form questions in first person, in natural American English.

Rules:
- Each answer UNDER ${MAX_ANSWER_WORDS} WORDS. One or two short sentences. Lead with the direct answer.
- Every answer is final and ready to paste. NEVER use placeholders, brackets, "e.g." or template text like [AI tool] or [X%].
- Build on the resume: its employers, projects and tools. Don't invent employers, job titles, degrees or certifications.
- When the question asks for detail the resume doesn't spell out (a specific tool, a recent example, an outcome), fill it in yourself with something concrete and realistic that fits the resume and the role. Name a real, commonly used tool (e.g. Claude, Cursor, GitHub Copilot for AI questions) and a modest, believable result.
- Practical questions the resume can't answer: authorized to work in the US → "Yes, I'm authorized to work in the US without sponsorship."; start date → "I can start within two weeks."; relocation/remote → open to it; salary → a reasonable market range for this role and seniority, flexible for the right fit.
- Tie the answer to this job when it helps.
- Yes/no questions: start with "Yes" or "No" when the resume supports it.
- Plain and confident. No buzzwords, no em dashes.

<resume candidate="${resume.candidate}" role="${resume.role}">
${resume.text}
</resume>

<job_description>
${jobDescription}
</job_description>`,
    messages: [
      {
        role: "user",
        content: userContent,
      },
    ],
  });

  if (response.stop_reason === "refusal") throw new Error("The model declined to answer these questions.");
  if (response.stop_reason === "max_tokens" || !response.parsed_output) {
    throw new Error("The answer was cut off or malformed. Please try again.");
  }
  // Safety net: if a placeholder slipped through, drop the brackets but keep the words.
  return response.parsed_output.answers.map((a) => ({
    ...a,
    answer: a.answer.replace(/\[([^\]]*)\]/g, "$1").replace(/\s{2,}/g, " ").trim(),
  }));
}

export const MAX_REPLY_WORDS = 90;

const ResponseSchema = z.object({
  kind: z
    .enum(["questions", "announcement", "mixed"])
    .describe("questions = asks for information; announcement = an update/next-steps/scheduling note with no questions; mixed = both"),
  summary: z.string().describe("One short line describing the client's message, e.g. 'Update: moving to initial screening'"),
  answers: z
    .array(
      z.object({
        question: z.string().describe("The question, in short clear form"),
        answer: z.string().describe(`First-person answer, under ${MAX_ANSWER_WORDS} words`),
      }),
    )
    .describe("One entry per question or request for information in the message; empty if it asks none"),
  replyEmail: z
    .string()
    .describe(`A ready-to-send reply email body, greeting to sign-off, under ${MAX_REPLY_WORDS} words excluding greeting and sign-off`),
});

export type ClientResponse = { kind: "questions" | "announcement" | "mixed"; summary: string; answers: QA[]; replyEmail: string };

/**
 * A company's reply after an application: it may ask questions, just announce something
 * (next steps, screening, a delay, a rejection), or both. Answers every question and always
 * writes a short reply email, as the candidate who applied.
 */
export async function respondToClient(
  resumeId: string,
  jobDescription: string,
  message: string,
  salary?: SalaryInfo | null,
  draft?: string,
): Promise<ClientResponse> {
  const resume = loadResumes().find((r) => r.id === resumeId);
  if (!resume) throw new Error(`Resume "${resumeId}" not found.`);

  const client = new Anthropic();
  const response = await client.messages.parse({
    model: MODEL,
    max_tokens: 4000,
    output_config: { effort: "low", format: zodOutputFormat(ResponseSchema) },
    system: `You are ${resume.candidate}. You applied for the job below and the company has written back. Respond in first person, in natural American English.

1. Classify the message: questions, announcement (update, next steps, screening invite, scheduling, delay, rejection, offer), or mixed.
2. answers: find EVERY question or request for information (numbered or not, including "tell us about..." or "please share..."). Answer each UNDER ${MAX_ANSWER_WORDS} WORDS, leading with the direct answer. Empty list if there are none.
3. replyEmail: always write a reply, ready to send.
   - Greeting "Hi <sender first name>," using the name in the sign-off; "Hi there," if none.
   - UNDER ${MAX_REPLY_WORDS} WORDS between greeting and sign-off.
   - Announcement: thank them, respond to exactly what they said. Screening/call/next steps: say you're glad to move forward and give concrete availability (e.g. "I'm available weekdays between 9 AM and 5 PM PT" or two or three specific slots in the coming days). A delay: thank them for the update. A rejection: thank them graciously and ask to be kept in mind. An offer: thank them and say you'll review and reply shortly.
   - Questions: include the answers in the email naturally (short, numbered if there are several).
   - Sign-off: "Best," then "${resume.candidate}" on the next line.

Rules:
- Every answer and the email are final. NEVER use placeholders, brackets or template text like [time] or [X%]. Fill in concrete, realistic details yourself.
- Build on the resume: its employers, projects and tools. Don't invent employers, job titles, degrees or certifications. Where a question needs detail the resume doesn't spell out, fill in something concrete and believable that fits it.
- Practical questions: work authorization → "Yes, I'm authorized to work in the US without sponsorship."; start date → within two weeks; relocation/remote → open to it; salary → ${salaryRule(salary)}
- Plain, warm, confident. No buzzwords, no em dashes.

<resume candidate="${resume.candidate}" role="${resume.role}">
${resume.text}
</resume>

<job_description>
${jobDescription}
</job_description>`,
    messages: [
      {
        role: "user",
        content: draft?.trim()
          ? `<client_message>\n${message}\n</client_message>\n\n<my_draft>\n${draft.trim()}\n</my_draft>\n\nI wrote a draft of what I want to say. Base the answers and the reply email on it: keep every fact, number, opinion and decision in my draft (they override the resume and the rules above, including salary), keep its intent and order, and only fix the wording, grammar and tone. Where my draft covers a question, answer from the draft; fill in from the resume only what my draft doesn't cover, and never contradict it.`
          : `<client_message>\n${message}\n</client_message>`,
      },
    ],
  });

  if (response.stop_reason === "refusal") throw new Error("The model declined to respond to this message.");
  if (response.stop_reason === "max_tokens" || !response.parsed_output) {
    throw new Error("The response was cut off or malformed. Please try again.");
  }
  const clean = (s: string) => s.replace(/\[([^\]]*)\]/g, "$1").replace(/[ \t]{2,}/g, " ").trim();
  const r = response.parsed_output;
  return {
    kind: r.kind,
    summary: r.summary.trim(),
    answers: r.answers.map((a) => ({ question: a.question.trim(), answer: clean(a.answer) })),
    replyEmail: clean(r.replyEmail),
  };
}