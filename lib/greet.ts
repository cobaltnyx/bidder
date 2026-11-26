// Pure helper, used by the page and the API route.

/** Replace the greeting line ("Hi X Team,") with "Hi <firstName>,". */
export function greet(body: string, firstName: string): string {
  const lines = body.split(/\r?\n/);
  if (lines[0] && /^(hi|hello|dear)\b/i.test(lines[0].trim())) {
    lines[0] = `Hi ${firstName},`;
    return lines.join("\n");
  }
  return `Hi ${firstName},\n\n${body}`;
}
