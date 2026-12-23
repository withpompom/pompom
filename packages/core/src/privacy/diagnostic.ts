// What a log may say about an error: its kind and system code, never its message or stack. A
// message can hold note text, a title or a private path without anyone meaning it to (decision 10,
// the Logs row of the audience table). POMPOM_DEBUG does not change this: logs outlive a session.

/**
 * "TypeError", "Error ENOENT", "Error EPERM in rename", "CommandError not_found": safe to write to
 * a log. A system call's name is a fixed word, never a path, and says which step failed.
 */
export function diagnostic(error: unknown): string {
  if (!(error instanceof Error)) return "Unknown error";
  const code = (error as { code?: unknown }).code;
  const safe = typeof code === "string" && /^[A-Za-z0-9_]{1,40}$/.test(code) ? ` ${code}` : "";
  const name = /^[A-Za-z]{1,40}$/.test(error.name) ? error.name : "Error";
  const call = (error as { syscall?: unknown }).syscall;
  const step = safe && typeof call === "string" && /^[a-z_]{1,20}$/.test(call) ? ` in ${call}` : "";
  return `${name}${safe}${step}`;
}
