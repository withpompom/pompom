// What doctor adds about HTTPS on Windows (docs/windows-https-plan.md, section 9), beyond what
// every system says (trust, expiry, the key): an authority of Pompom's in the current user's Root
// store that this computer's list does not know (an earlier install, or another computer's, carried
// by a roaming profile), Firefox's restart where it is the default browser, and a server that
// would stop a move. Worked out here from what was read, so it is checked on any system.
import type { HttpsFile, HttpsState } from "./state.ts";

export interface WindowsHttpsFacts {
  state: HttpsState;
  file?: HttpsFile;
  /** Pompom's authorities in the current user's Root store; null when PowerShell could not say. */
  inStore?: Array<{ fingerprint: string; name: string }> | null;
  /** Whether Firefox is the default browser for links. */
  firefoxDefault?: boolean;
  /** Why a move would stop now (another notebook's server started by hand, one not answering). */
  moveStopped?: string;
}

/** Problems (each a clause for "But …") and hints (whole sentences), in plain words. */
export function windowsHttpsNotes(f: WindowsHttpsFacts): { problems: string[]; hints: string[] } {
  const problems: string[] = [];
  const hints: string[] = [];
  const known = new Set((f.file?.authorities ?? []).map((a) => a.fingerprint));
  const strangers = (f.inStore ?? []).filter((a) => !known.has(a.fingerprint));
  if (strangers.length)
    problems.push(
      `${strangers.length === 1 ? "a Pompom certificate this computer did not make is" : `${strangers.length} Pompom certificates this computer did not make are`} trusted for you (from an earlier install, or another computer through a roaming profile); remove ${strangers.length === 1 ? "it" : "them"} in certmgr.msc under Trusted Root Certification Authorities if you do not use Pompom there`,
    );
  if (f.state !== "moved" && f.state !== "blocked" && f.moveStopped)
    problems.push(`a move to HTTPS would stop now: ${f.moveStopped.replace(/\.$/, "")}`);
  if (f.firefoxDefault && f.state === "moved")
    hints.push(
      "Firefox, your default browser, reads Pompom's certificate when it starts: if it warns at Pompom's address, close it and open it again.",
    );
  return { problems, hints };
}
