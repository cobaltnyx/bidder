import { listJobs } from "@/lib/jobLog";
import { loadResumes } from "@/lib/resumes";
import History, { type HistoryRow, type ResumeInfo } from "./History";

export const dynamic = "force-dynamic";
export const metadata = { title: "Applied jobs · pumbaaX" };

export default async function HistoryPage() {
  const jobs = await listJobs();
  const rows: HistoryRow[] = jobs.map((j) => ({
    id: j.id,
    savedAt: j.savedAt,
    company: j.company,
    companyUrl: j.companyUrl ?? "",
    jobTitle: j.jobTitle,
    techStack: j.techStack ?? [],
    candidate: j.candidate,
    resumeLabel: j.resumeLabel,
    resumeFile: j.resumeFile,
    atsScore: j.atsScore,
    size: j.companySize?.size ?? "unknown",
    linkedinMembers: j.companySize?.linkedinMembers ?? 0,
    linkedinUrl: j.companySize?.linkedinUrl ?? "",
    emailTo: j.emailTo,
    contactName: j.hiringContact?.name ?? "",
    followUps: j.followUps ?? [],
    jobDescription: j.jobDescription ?? "", // shown (one line + copy) in the follow-up panel
    emailSubject: j.emailSubject ?? "",
    emailBody: j.emailBody ?? "", // only saved for jobs analyzed after 2026-11-18
    salary: j.salary ?? null, // posted pay and/or market research, plus the ask; absent on older jobs
    industry: j.industry ?? "",
    industryCategory: j.industryCategory ?? "",
    industryMatch: j.industryMatch ?? "",
  }));
  const resumes: ResumeInfo[] = loadResumes().map((r) => ({ candidate: r.candidate, label: r.label, pdf: r.pdf }));
  return <History rows={rows} resumes={resumes} />;
}
