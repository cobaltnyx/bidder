// No server-only imports here: the browser uses this too.

/**
 * True if the pasted job description looks copied from LinkedIn: its page furniture
 * ("Meet the hiring team", "Easy Apply", "About the job"...) or a linkedin.com/jobs link.
 */
export function isLinkedInJob(text: string): boolean {
  const signals = [
    /linkedin\.com\/(jobs|comm\/jobs)/i,
    /meet the hiring team/i,
    /\beasy apply\b/i,
    /promoted by hirer/i,
    /responses managed off linkedin/i,
    /\bjob poster\b/i,
    /\b\d[\d,]* (applicants|people clicked apply)\b/i,
    /see how you compare to (other|\d+) applicants/i,
    /^about the job\s*$/im,
  ];
  return signals.filter((re) => re.test(text)).length >= 1;
}

/** True if the text (a pasted job description or a URL) comes from Remote Rocketship (remoterocketship.com). */
export function isRemoteRocketshipJob(text: string): boolean {
  return /remote\s*rocketship/i.test(text) || /remoterocketship\.com/i.test(text);
}
