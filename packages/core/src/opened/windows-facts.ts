// What Windows alone knows of a file a grant reaches (docs/markdown-reader-step4-plan.md, part 1):
// its hidden and system attributes, which make it hidden as a name starting with "." does, and for
// the writer, an access list of its own, which a save by rename would lose (Windows' copy keeps a
// file's attributes and named streams, the "downloaded from the internet" mark among them, but
// gives the copy its folder's access list). Node reads none of these, so a fixed PowerShell script
// does, its data on standard input (windows-programs.ts), for many paths in a few calls, in
// cmdlets and properties only. Each answer is kept with the path's status as Node sees it (change
// time, write time, size), taken before asking, and asked again once that moves: Windows moves a
// file's change time whenever its attributes or access list change.
import { lstatSync } from "node:fs";
import { powershell, powershellPath, powershellSync } from "../platform/windows-programs.ts";

export const ATTR_READONLY = 0x1;
export const ATTR_HIDDEN = 0x2;
export const ATTR_SYSTEM = 0x4;

export interface WinFacts {
  /** Windows' attributes, as `GetFileAttributes` gives them. */
  attrs: number;
  /** For the writer: entries of its own (not inherited from its folder), or inheritance turned off. */
  ownAcl?: boolean;
  /** For the writer: the file's security descriptor in SDDL (owner, group, access list). */
  sddl?: string;
  /** For the writer: the file's owner, by SID. */
  owner?: string;
  /**
   * For the writer: who Pompom runs as, by SID: the user, and the owner Windows gives what they
   * make (the Administrators group for an administrator's elevated process, on Windows Server).
   */
  me?: string[];
  /**
   * Its owner and access list were shown, at this status, to be what a copy made beside it gets
   * (Pompom's own saved file), so a save need not compare them again.
   */
  verified?: boolean;
}

/** The owner in an SDDL string (`O:S-1-5-21-…G:…D:…`, or an alias such as `O:BA`), or undefined. */
export const sddlOwner = (sddl: string) => /^O:(.*?)(?=G:|D:|S:|$)/.exec(sddl)?.[1];

/** The access list in an SDDL string, its flags and entries (`D:AI(A;;FA;;;SY)…`), or undefined. */
export const sddlDacl = (sddl: string) => /D:(.*?)(?=S:|$)/.exec(sddl)?.[1];

/**
 * Whether a copy's security descriptor differs from the original's (Codex: a file moved from
 * elsewhere keeps the entries it inherited there, while the copy inherits its present folder's).
 * The owner and the access list are compared; the group and the audit list are not. Unreadable
 * counts as differing.
 */
export function securityDiffers(original: string, copy: string): boolean {
  const o = { owner: sddlOwner(original), dacl: daclKey(sddlDacl(original)) };
  const c = { owner: sddlOwner(copy), dacl: daclKey(sddlDacl(copy)) };
  return !o.owner || !o.dacl || o.owner !== c.owner || o.dacl !== c.dacl;
}

/**
 * An access list as it decides who may do what: its entries and its flags (`P`, protected from its
 * folder's; `NO_ACCESS_CONTROL`). The auto-inherited flags (`AI`, `AR`) say how it was made, not who may read,
 * and differ between a file made by one program and its copy.
 */
function daclKey(dacl: string | undefined): string | undefined {
  if (dacl === undefined) return undefined;
  const at = dacl.indexOf("(");
  const flags = at < 0 ? dacl : dacl.slice(0, at);
  return `${flags.replace(/AI|AR/g, "")}${at < 0 ? "" : dacl.slice(at)}`;
}

/** One path to ask about, and whether the writer's facts are wanted too. */
export interface FactsAsk {
  p: string;
  deep: boolean;
}

/** The answer for each path asked, or null for one that could not be read. */
export type FactsRun = (asks: FactsAsk[]) => Map<string, WinFacts | null>;

export const FACTS_SCRIPT = `$id = [System.Security.Principal.WindowsIdentity]::GetCurrent()
$me = @([string]$id.User.Value, [string]$id.Owner.Value)
$sid = [System.Security.Principal.SecurityIdentifier]
$out = foreach ($q in $data.asks) {
  try {
    $item = Get-Item -LiteralPath $q.p -Force
    $o = @{ path = $q.p; attrs = [int]$item.Attributes.value__ }
    if ($q.deep) {
      $acl = Get-Acl -LiteralPath $q.p
      $own = [bool]$acl.AreAccessRulesProtected
      foreach ($r in $acl.Access) { if (-not $r.IsInherited) { $own = $true } }
      $o.ownAcl = $own
      $o.sddl = [string]$acl.Sddl
      $o.owner = [string]$acl.GetOwner($sid).Value
      $o.me = $me
    }
    $o
  } catch { @{ path = $q.p; error = $true } }
}
Out-Pompom @($out)`;

/** Paths asked in one call, so the data stays well within what Windows PowerShell's JSON reads. */
export const FACTS_CHUNK = 500;

interface FactsAnswer {
  path?: unknown;
  attrs?: unknown;
  ownAcl?: unknown;
  sddl?: unknown;
  owner?: unknown;
  me?: unknown;
  error?: unknown;
}

/** Read PowerShell's answer: anything not of the script's own shape counts as unread. */
export function readFactsAnswer(answer: unknown): Map<string, WinFacts | null> {
  const out = new Map<string, WinFacts | null>();
  if (!Array.isArray(answer)) return out;
  for (const x of answer as FactsAnswer[]) {
    if (!x || typeof x.path !== "string") continue;
    if (x.error || typeof x.attrs !== "number") {
      out.set(x.path, null);
      continue;
    }
    const facts: WinFacts = { attrs: x.attrs };
    if (typeof x.ownAcl === "boolean") facts.ownAcl = x.ownAcl;
    if (typeof x.sddl === "string" && x.sddl) facts.sddl = x.sddl;
    if (typeof x.owner === "string" && x.owner) facts.owner = x.owner;
    if (Array.isArray(x.me) && x.me.length > 0 && x.me.every((m) => typeof m === "string" && m))
      facts.me = x.me as string[];
    out.set(x.path, facts);
  }
  return out;
}

/** PowerShell itself: named, so it runs on the Windows test runner too, where it only reads. */
const livePowerShell: FactsRun = (asks) => {
  try {
    const answer = powershellSync(
      FACTS_SCRIPT,
      { asks },
      { program: powershellPath(), timeoutMs: 30_000 },
    );
    return readFactsAnswer(answer);
  } catch {
    return new Map();
  }
};

/** Ask in chunks of FACTS_CHUNK, one call each. */
function inChunks(asks: FactsAsk[]): Map<string, WinFacts | null> {
  const out = new Map<string, WinFacts | null>();
  for (let i = 0; i < asks.length; i += FACTS_CHUNK)
    for (const [p, f] of runner(asks.slice(i, i + FACTS_CHUNK))) out.set(p, f);
  return out;
}

/** The same, not waited for: a folder's answer read again in the background. */
const livePowerShellLater = (asks: FactsAsk[]) =>
  powershell(
    FACTS_SCRIPT,
    { asks },
    { program: powershellPath(), timeoutMs: 15_000, background: true },
  ).then((r) => (r.code === 0 ? readFactsAnswer(r.answer) : new Map<string, WinFacts | null>()));

let runner: FactsRun = livePowerShell;
let later: (asks: FactsAsk[]) => Promise<Map<string, WinFacts | null>> = livePowerShellLater;
const refreshing = new Set<string>();

/** For tests: answer in place of PowerShell (undefined puts PowerShell back). */
export function useFactsRunner(run: FactsRun | undefined): void {
  runner = run ?? livePowerShell;
  later = run ? async (asks) => run(asks) : livePowerShellLater;
  seen.clear();
  refreshing.clear();
}

/** For tests: wait for the folders being read again in the background. */
export async function factsSettled(): Promise<void> {
  while (refreshing.size) await new Promise((r) => setTimeout(r, 5));
}

const seen = new Map<string, { stamp: string; at: number; facts: WinFacts }>();

/**
 * How long a folder's answer is taken as it is. A folder's change time moves with every file saved
 * or made in it, so it cannot tell an attribute changed; its answer is kept by its identity
 * instead, and once older than this it is still used while it is read again in the background, so
 * neither a save nor a page's request waits on PowerShell. A folder hidden meanwhile is reached
 * until that answer comes, a few seconds after this.
 */
export const FOLDER_KEEP_MS = 30_000;

/** The writer's facts are all there. */
const deepKnown = (f: WinFacts) =>
  f.ownAcl !== undefined && f.sddl !== undefined && f.owner !== undefined && f.me !== undefined;

/** A path's status as Node sees it (a folder's: its identity), or undefined if it is gone. */
function stampOf(p: string): string | undefined {
  try {
    const st = lstatSync(p);
    if (st.isDirectory()) return `folder:${st.dev}:${st.ino}`;
    return `${st.ctimeMs}:${st.mtimeMs}:${st.size}:${st.ino}`;
  } catch {
    return undefined;
  }
}

/**
 * The facts of each path (null: not known, so the caller refuses or opens read-only), in one call
 * for every path not already known at its present status. `deep` names the paths the writer's
 * facts are wanted for.
 */
export function windowsFacts(
  paths: readonly string[],
  deep: readonly string[] = [],
  now = Date.now(),
): Map<string, WinFacts | null> {
  const out = new Map<string, WinFacts | null>();
  const asks: FactsAsk[] = [];
  const stale: FactsAsk[] = [];
  const stamps = new Map<string, string>();
  for (const p of new Set([...paths, ...deep])) {
    const wantDeep = deep.includes(p);
    const stamp = stampOf(p);
    if (stamp === undefined) {
      out.set(p, null);
      continue;
    }
    const was = seen.get(p);
    if (was && was.stamp === stamp && (!wantDeep || deepKnown(was.facts))) {
      out.set(p, was.facts);
      if (stamp.startsWith("folder:") && now - was.at >= FOLDER_KEEP_MS && !refreshing.has(p))
        stale.push({ p, deep: false });
      continue;
    }
    stamps.set(p, stamp);
    asks.push({ p, deep: wantDeep });
  }
  if (asks.length > 0) {
    const got = inChunks(asks);
    // Above any listing's files and folders, so a large folder's listing keeps its answers.
    if (seen.size > 200_000) seen.clear();
    for (const { p } of asks) {
      const facts = got.get(p) ?? null;
      out.set(p, facts);
      const stamp = stamps.get(p);
      if (facts && stamp !== undefined) seen.set(p, { stamp, at: now, facts });
    }
  }
  if (stale.length > 0) refreshLater(stale);
  return out;
}

/** Read folders' answers again without waiting; one not read is dropped, so the next ask waits for it. */
function refreshLater(asks: FactsAsk[]): void {
  const stamps = new Map(asks.map((a) => [a.p, stampOf(a.p)]));
  for (const a of asks) refreshing.add(a.p);
  later(asks)
    .then((got) => {
      for (const { p } of asks) {
        const facts = got.get(p) ?? null;
        const stamp = stamps.get(p);
        if (facts && stamp !== undefined) seen.set(p, { stamp, at: Date.now(), facts });
        else seen.delete(p);
      }
    })
    .catch(() => {
      for (const { p } of asks) seen.delete(p);
    })
    .finally(() => {
      for (const { p } of asks) refreshing.delete(p);
    });
}

/**
 * Pompom's own saved file at `p`: no access list of its own, the security descriptor its copy was
 * shown to carry, as of its present status.
 */
export function knownPlain(p: string, was: WinFacts, sddl: string): void {
  const stamp = stampOf(p);
  if (stamp !== undefined)
    seen.set(p, { stamp, at: Date.now(), facts: { ...was, ownAcl: false, sddl, verified: true } });
}

/** Forget what is known of `p` (the writer's temporary copy, once looked at). */
export function forgetFacts(p: string): void {
  seen.delete(p);
}

/** Hidden to Windows: the hidden or the system attribute. */
export const attrsHidden = (attrs: number) => (attrs & (ATTR_HIDDEN | ATTR_SYSTEM)) !== 0;
