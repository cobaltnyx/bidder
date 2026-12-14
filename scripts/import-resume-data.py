"""Turn a resume_data*.py file (the content used by build_resumes.py) into resumes/*.txt for this app.

Usage:
    python scripts/import-resume-data.py <path/to/resume_data_N.py> "<Candidate Name>" [--linkedin URL] [--replace]

Writes one file per resume in the data file, e.g. resumes/brad__fullstack.txt, resumes/brad__python-ai.txt.
--linkedin adds the candidate's LinkedIn URL to each file's header; the app puts it under every email's signature.
--replace first deletes the candidate's existing resumes/<slug>__*.txt files, so old versions don't linger.

The data file is executed as Python. A candidate-name placeholder such as `RESUMES = [Brad]` is
treated as `RESUMES = []`, so the file doesn't need editing first.
"""

import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
RESUME_DIR = ROOT / "resumes"

# build_resumes.py file stem -> short focus slug used in the .txt file name
FOCUS = {
    "1_FullStack_Resume": "fullstack",
    "2_Python_AI_Resume": "python-ai",
    "3_Java_Resume": "java",
    "4_CSharp_DotNet_Resume": "csharp-dotnet",
    "5_Go_DevOps_Resume": "go-devops",
    "6_Ruby_Resume": "ruby",
    "7_PHP_Resume": "php",
}


def load_data(path: Path) -> dict:
    src = path.read_text(encoding="utf-8")
    src = re.sub(r"^RESUMES\s*=\s*\[[^\]\n]*\]", "RESUMES = []", src, count=1, flags=re.M)
    scope: dict = {"__name__": "resume_data", "__file__": str(path)}
    exec(compile(src, str(path), "exec"), scope)
    if not scope.get("RESUMES") or not scope.get("JOBS"):
        raise SystemExit(f"{path}: no RESUMES or JOBS found")
    return scope


def job_line(title: str, company: str, location: str, dates: str) -> str:
    parts = [f"{title}, {company}"]
    if location:
        parts.append(location)
    parts.append(dates)
    return " | ".join(parts)


def render(name: str, data: dict, r: dict) -> str:
    out = [name, r["headline"], "", "SUMMARY", r["summary"], "", "SKILLS"]
    out += [f"{label}: {items}" for label, items in r["skills"]]
    out += ["", "EXPERIENCE"]
    for (title, company, location, dates), bullets in zip(data["JOBS"], r["bullets"]):
        out += ["", job_line(title, company, location, dates)]
        out += [f"- {b}" for b in bullets]
    projects = r.get("projects") or []
    if projects:
        out += ["", "PROJECTS"]
        for pname, period, location, summary, bullets in projects:
            out += ["", " | ".join(p for p in (pname, location, period) if p), summary]
            out += [f"- {b}" for b in bullets]
    edu = data.get("EDUCATION")
    if edu:
        degree, school, period = edu
        degree = re.sub(r"\s+in\s+\[[^\]]*\]", "", degree)  # drop an unfilled "[Major]" placeholder
        out += ["", "EDUCATION", f"{degree}, {school} | {period}"]
    return "\n".join(out).strip() + "\n"


def main() -> None:
    argv = sys.argv[1:]
    linkedin = ""
    if "--linkedin" in argv:
        i = argv.index("--linkedin")
        if i + 1 >= len(argv):
            raise SystemExit("--linkedin needs a URL")
        linkedin = argv[i + 1].strip()
        del argv[i : i + 2]
    args = [a for a in argv if not a.startswith("--")]
    if len(args) != 2:
        raise SystemExit(__doc__)
    path, name = Path(args[0]), args[1].strip()
    data = load_data(path)
    slug = re.sub(r"[^a-z0-9]+", "-", name.lower()).strip("-")
    first = slug.split("-")[0]
    out_dir = data.get("OUTPUT_DIR", "output")

    if "--replace" in sys.argv:
        for old in RESUME_DIR.glob(f"{slug}__*.txt"):
            old.unlink()
            print(f"removed {old.relative_to(ROOT)}")

    for i, r in enumerate(data["RESUMES"], 1):
        focus = FOCUS.get(r["file"], re.sub(r"[^a-z0-9]+", "-", r["file"].lower()).strip("-"))
        header = "\n".join([
            f"Candidate: {name}",
            f"Label: {first}-{i}",
            f"Role: {r['headline']}",
            f"PDF: {out_dir}/{r['file']}.pdf",
            *([f"LinkedIn: {linkedin}"] if linkedin else []),
            "---",
        ])
        target = RESUME_DIR / f"{slug}__{focus}.txt"
        target.write_text(header + "\n" + render(name, data, r), encoding="utf-8", newline="\n")
        print(f"wrote {target.relative_to(ROOT)}")


if __name__ == "__main__":
    main()
