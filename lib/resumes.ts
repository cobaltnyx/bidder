import fs from "node:fs";
import path from "node:path";

export type Resume = {
  id: string; // file name without .txt
  candidate: string;
  label: string; // short label: ai, backend, data, devops, full stack, ml
  role: string;
  pdf: string;
  linkedin: string; // LinkedIn profile URL, added under every email's signature; "" if none
  text: string;
};

const RESUME_DIR = path.join(process.cwd(), "resumes");

/**
 * Each file in /resumes is plain text with a small header:
 *
 *   Candidate: Jane Doe
 *   Label: backend
 *   Role: Backend Engineer
 *   PDF: Jane_Doe_Backend.pdf
 *   LinkedIn: https://www.linkedin.com/in/jane-doe   (optional)
 *   ---
 *   <full resume text>
 *
 * Drop a new .txt file in the folder to add a resume; no code changes needed.
 */
export function loadResumes(): Resume[] {
  const files = fs
    .readdirSync(RESUME_DIR)
    .filter((f) => f.toLowerCase().endsWith(".txt"))
    .sort();

  return files.map((file) => {
    const raw = fs.readFileSync(path.join(RESUME_DIR, file), "utf8").replace(/\r\n/g, "\n");
    const sep = raw.indexOf("\n---\n");
    const header = sep >= 0 ? raw.slice(0, sep) : "";
    const text = (sep >= 0 ? raw.slice(sep + 5) : raw).trim();

    const field = (name: string) =>
      header.match(new RegExp(`^${name}:\\s*(.+)$`, "mi"))?.[1].trim() ?? "";

    const id = file.replace(/\.txt$/i, "");
    return {
      id,
      candidate: field("Candidate") || id.split("__")[0],
      label: field("Label") || field("Role") || id,
      role: field("Role") || id.split("__")[1] || id,
      pdf: field("PDF"),
      linkedin: field("LinkedIn"),
      text,
    };
  });
}
