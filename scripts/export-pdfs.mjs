// Renders resumes/*.txt to one-page PDFs in resumes/pdf using headless Edge/Chrome.
// Page width is Letter (8.5in); if the content doesn't fit on 11in, the page is made taller until it fits on one page.
// Usage: node scripts/export-pdfs.mjs [filename-prefix]   e.g. node scripts/export-pdfs.mjs namanh-nguyen
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { execFileSync } from "node:child_process";
import { pathToFileURL, fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const resumeDir = path.join(root, "resumes");
const outDir = path.join(resumeDir, "pdf");
const prefix = process.argv[2] ?? "";

const browser = [
  "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
  "C:/Program Files/Microsoft/Edge/Application/msedge.exe",
  "C:/Program Files/Google/Chrome/Application/chrome.exe",
].find((p) => fs.existsSync(p));
if (!browser) throw new Error("Edge or Chrome not found");

const esc = (s) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

function parse(text) {
  const lines = text.split("\n").map((l) => l.trim());
  const r = { name: lines[0], title: lines[1], contact: lines[2].split("|").map((s) => s.trim()), summary: [], jobs: [], education: [], skills: [] };
  let section = "summary";
  for (const line of lines.slice(3)) {
    if (!line) continue;
    if (line === "PROFESSIONAL EXPERIENCE") { section = "exp"; continue; }
    if (line === "EDUCATION") { section = "edu"; continue; }
    if (line === "SKILLS") { section = "skills"; continue; }
    if (section === "summary") r.summary.push(line);
    else if (section === "exp") {
      const m = line.match(/^(.*?)\s+-\s+(\d{2}\/\d{4})\s+-\s+(.*)$/);
      if (m) {
        const head = m[1];
        const c = head.indexOf(", ");
        r.jobs.push({ company: (c > 0 ? head.slice(0, c) : head).replace(/\s*\|\s*/g, " - "), location: c > 0 ? head.slice(c + 2) : "", dates: `${m[2]} – ${m[3]}`, role: "", bullets: [] });
      } else if (line.startsWith("- ")) r.jobs.at(-1).bullets.push(line.slice(2));
      else if (r.jobs.length && !r.jobs.at(-1).role) r.jobs.at(-1).role = line;
      else if (r.jobs.length) r.jobs.at(-1).intro = line; // one-line description of the job, shown above its bullets
    } else if (section === "edu") {
      const m = line.match(/^(.*?),\s*(.*?)\s+-\s+(.*)$/);
      r.education.push(m ? { school: m[1].replace("José", "Jose"), location: m[2], degree: m[3].replace(/^(Bachelor of Science|Master of Science|Bachelor of Arts)\s*,\s*/, "$1 in ") } : { school: line, location: "", degree: "" });
    } else if (section === "skills") {
      const i = line.indexOf(":");
      r.skills.push(i > 0 ? { label: line.slice(0, i), items: line.slice(i + 1).trim() } : { label: "", items: line });
    }
  }
  return r;
}

function contactItem(s) {
  if (/linkedin\.com/i.test(s)) {
    const href = s.startsWith("http") ? s : `https://${s}`;
    return `<a href="${esc(href)}">LinkedIn</a>`;
  }
  if (/@/.test(s)) return `<a class="plain" href="mailto:${esc(s)}">${esc(s)}</a>`;
  return esc(s);
}

function toHtml(r, pageHeightIn) {
  const skillCol = (list) => `<ul>${list.map((s) => `<li>${s.label ? `<b>${esc(s.label)}:</b> ` : ""}${esc(s.items)}</li>`).join("")}</ul>`;
  return `<!doctype html><html><head><meta charset="utf-8"><title>${esc(r.name)}</title><style>
  @page { size: 8.5in ${pageHeightIn}in; margin: 0; }
  * { box-sizing: border-box; }
  html, body { margin: 0; padding: 0; }
  body { font-family: Georgia, "Times New Roman", serif; font-size: 10pt; color: #000; line-height: 1.3; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
  .band { background: #d1bba9; text-align: center; padding: 16px 0.45in 12px; }
  .band h1 { margin: 0; color: #fff; font-size: 27pt; font-weight: 700; line-height: 1.1; }
  .band .title { margin-top: 4px; font-size: 14pt; font-weight: 700; color: #000; letter-spacing: 0.2px; }
  .page { padding: 10px 0.45in 0.35in; }
  .contact { display: flex; justify-content: space-between; font-size: 10pt; padding: 0 0.1in 2px 0; }
  .contact a { color: #1155cc; }
  .contact a.plain { color: #000; text-decoration: none; }
  h2 { color: #b8957a; font-size: 13pt; font-weight: 700; margin: 11px 0 5px; padding-bottom: 3px; border-bottom: 1.5px solid #b8957a; }
  p { margin: 0; }
  ul { margin: 0; padding-left: 26px; }
  li { margin: 0 0 4px; padding-left: 4px; }
  li::marker { color: #c4a58b; }
  .skills ul { columns: 2; column-gap: 18px; column-fill: balance; padding-left: 0; list-style-position: outside; }
  .skills li { break-inside: avoid; margin-left: 24px; }
  .job { margin-top: 7px; page-break-inside: avoid; }
  .job .role { font-weight: 700; text-transform: uppercase; font-size: 10.5pt; }
  .job .meta { color: #b08968; margin: 2px 0 4px; }
  .job .meta b { color: #b08968; }
  .job .intro { font-style: italic; margin: 0 0 4px; }
  .edu b { display: block; }
  .edu i { display: block; margin: 2px 0; }
  </style></head><body>
  <div class="band"><h1>${esc(r.name.replace(/\b(\w)(\w*)/g, (_, a, b) => a + b.toLowerCase()))}</h1><div class="title">${esc(r.title)}</div></div>
  <div class="page">
    <div class="contact">${r.contact.map((c) => `<span>${contactItem(c)}</span>`).join("")}</div>
    <h2>Summary</h2>${r.summary.map((s) => `<p>${esc(s)}</p>`).join("")}
    <h2>Skills</h2><div class="skills">${skillCol(r.skills)}</div>
    <h2>Work Experience</h2>
    ${r.jobs.map((j) => `<div class="job"><div class="role">${esc(j.role)}</div>
      <div class="meta">${esc(j.company)}${j.location ? ` | ${esc(j.location)}` : ""} | <b>${esc(j.dates)}</b></div>
      ${j.intro ? `<p class="intro">${esc(j.intro)}</p>` : ""}<ul>${j.bullets.map((b) => `<li>${esc(b)}</li>`).join("")}</ul></div>`).join("")}
    <h2>Education</h2>
    ${r.education.map((e) => `<div class="edu"><b>${esc(e.school)}</b><i>${esc(e.degree)}</i>${esc(e.location)}</div>`).join("")}
  </div></body></html>`;
}

const pageCount = (file) => (fs.readFileSync(file).toString("latin1").match(/\/Type\s*\/Page[^s]/g) ?? []).length;

function render(htmlPath, out) {
  execFileSync(browser, ["--headless", "--disable-gpu", "--no-pdf-header-footer", "--print-to-pdf-no-header", `--print-to-pdf=${out}`, pathToFileURL(htmlPath).href], { stdio: "ignore" });
}

fs.mkdirSync(outDir, { recursive: true });
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "resume-pdf-"));
const files = fs.readdirSync(resumeDir).filter((f) => f.endsWith(".txt") && f.startsWith(prefix));

for (const file of files) {
  const raw = fs.readFileSync(path.join(resumeDir, file), "utf8").replace(/^\uFEFF/, "").replace(/\r\n/g, "\n");
  const sep = raw.indexOf("\n---\n");
  const header = sep >= 0 ? raw.slice(0, sep) : "";
  const text = (sep >= 0 ? raw.slice(sep + 5) : raw).trim();
  const pdfName = header.match(/^PDF:\s*(.+)$/m)?.[1].trim() || file.replace(/\.txt$/, ".pdf");
  const out = path.join(outDir, pdfName);
  const htmlPath = path.join(tmp, file.replace(/\.txt$/, ".html"));
  const resume = parse(text);

  const fits = (h) => { fs.writeFileSync(htmlPath, toHtml(resume, h)); render(htmlPath, out); return pageCount(out) <= 1; };
  // Smallest height (in 0.25in steps, 11..20in) that fits on one page, via binary search.
  let height = 11;
  if (!fits(11)) {
    let lo = 44, hi = 80; // quarter-inches: lo fails, hi assumed to fit
    while (hi - lo > 1) { const mid = (lo + hi) >> 1; if (fits(mid / 4)) hi = mid; else lo = mid; }
    height = hi / 4;
    fits(height);
  }
  console.log(`${pageCount(out) === 1 ? "ok  " : "FAIL"} ${pdfName}  (8.5 x ${height} in)`);
}
fs.rmSync(tmp, { recursive: true, force: true });
