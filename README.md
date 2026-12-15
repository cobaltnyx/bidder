# pumbaaX

Paste a job description and get:

- **Best resume** out of your library (with a fit ranking of every version)
- **ATS score**: share of the job's keywords found in that resume's text (required keywords count double), plus matched / missing keyword list
- **Email subject + body** written as that candidate, ready to copy or open in Gmail / your mail app
- **Extra cover letters**: when two or more candidates are in the job's industry with 85%+ ATS, a cover letter (same email format)
  for each of the other qualifying candidates too, each from that candidate's own best resume
- **Skipped industries**: jobs at HR / recruiting, defense, government, blockchain / crypto and cybersecurity
  companies are skipped before the resumes are scored (rules in `lib/prescreen.ts`)
- Every email and cover letter ends with the candidate's LinkedIn URL (the `LinkedIn:` line in their resume files)
- Quick, truthful edits that would raise the ATS match
- **Hiring contact** (optional): give the company website and it researches the web for the one person most
  responsible for hiring engineers (name, role, LinkedIn, evidence, sources). A direct LinkedIn profile is shown
  only if that URL was actually found online; otherwise you get a LinkedIn search link. This step uses
  web search, so each lookup costs a bit more and takes 1-3 minutes.

## Setup

1. Install Node.js 20+ (https://nodejs.org).
2. In this folder:
   ```
   npm install
   copy .env.local.example .env.local
   ```
3. Put your Anthropic API key in `.env.local`.
4. Run `npm run dev` and open http://localhost:3000

## Adding or editing resumes

Each resume is a `.txt` file in `resumes/`:

```
Candidate: Jane Doe
Label: backend
Role: Backend Engineer
PDF: Jane_Doe_Backend.pdf
---
(full resume text)
```

Add a file and refresh the page. New candidates show up in the dropdown automatically.

To import a `resume_data*.py` file (the content used by `build_resumes.py`, 7 stack versions per candidate):

```
python scripts/import-resume-data.py path/to/resume_data_3.py "Mark Mito" --replace
```

`--replace` deletes that candidate's old `resumes/<name>__*.txt` first.

## How it works

One Claude call (`claude-opus-5-5`, structured JSON output) reads the job description against all
resumes, extracts the ATS keywords, ranks the resumes and writes the email. The resume library is
sent as a cached system prompt, so repeat runs are cheaper and faster. The ATS score itself is computed
in code (`lib/ats.ts`) from the extracted keywords, so it's consistent and explainable.
