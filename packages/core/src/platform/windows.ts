// The Windows side of the platform layer (release plan, stage 5): `%LOCALAPPDATA%\Pompom`, the
// Credential Manager through `@napi-rs/keyring`, the `Run` key starting a VBScript keeper through
// wscript (D15), toasts and the folder dialog through Windows PowerShell with the data on its
// input, Git for Windows found through its own registry entry, and access lists read with
// PowerShell's Get-Acl. docs/windows-build.md says what was chosen and why, and what only a
// Windows machine can confirm.
import { execFileSync } from "node:child_process";
import { existsSync, lstatSync, readFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join, resolve, win32 } from "node:path";
import { CommandError } from "../commands/registry.ts";
import { CredentialManager } from "../secrets/credential-manager.ts";
import {
  definedPort,
  installedVaults,
  installService,
  refreshKeeper,
  removeService,
  restartService,
  serviceStatus,
  startService,
} from "../service/windows-run.ts";
import { appSettingsFor } from "./app-paths.ts";
import { browsersOn } from "./browsers.ts";
import { plainText } from "./dialog-text.ts";
import { windowsMachineDir } from "./machine-dir.ts";
import { oneAnswer } from "./markdown-dialog.ts";
import { APP_NAME } from "./name.ts";
import { windowsTrust } from "./trust.ts";
import {
  type MarkdownChoice,
  NoDialog,
  NotOnThisSystem,
  overSsh,
  type Platform,
  type SourceChoice,
} from "./types.ts";
import {
  ownProgram,
  powershell,
  powershellPath,
  powershellSync,
  system32,
  windowsDir,
} from "./windows-programs.ts";

/** Stand-ins for Windows' own programs, which tests give; never the system's under the test runner. */
const standIns: { powershell?: string; reg?: string; gitDirs?: string[]; rereadMs?: number } = {};

/** For tests: the programs and folders to use in place of Windows' own. */
export function useStandIns(o: typeof standIns): void {
  for (const k of Object.keys(standIns) as Array<keyof typeof standIns>) delete standIns[k];
  Object.assign(standIns, o);
  gitFound = undefined;
  acls.clear();
  together.clear();
}

const psOptions = () => (standIns.powershell ? { program: standIns.powershell } : {});

/**
 * For reading an access list only: a stand-in a test gives, else Windows PowerShell itself, run
 * for real under the test runner too where a test reads the real lists (it changes nothing, as
 * windows-facts.ts and the `reg export` of OneDrive's folders; most tests are given an answer
 * instead, useAclAnswer). Every program that changes something (a notification, a dialog) still
 * needs a stand-in there (ownProgram). Each answer is kept per path (acls), so a real run costs
 * one PowerShell per folder not read before.
 */
export const aclReadOptions = () => ({ program: standIns.powershell ?? powershellPath() });

// ---------------------------------------------------------------------------------------------
// Notifications

/**
 * A toast through Windows' own notification API, from Windows PowerShell. The title and text are
 * data on its input, put into the toast's XML as text nodes, so nothing in them is read as XML or
 * as a command. Shown as coming from Windows PowerShell, whose app id Windows already knows: an
 * app id of Pompom's own needs a Start menu shortcut carrying it (a later design).
 */
export const TOAST_SCRIPT = `[Windows.UI.Notifications.ToastNotificationManager, Windows.UI.Notifications, ContentType = WindowsRuntime] | Out-Null
[Windows.Data.Xml.Dom.XmlDocument, Windows.Data.Xml.Dom.XmlDocument, ContentType = WindowsRuntime] | Out-Null
$xml = New-Object Windows.Data.Xml.Dom.XmlDocument
$xml.LoadXml('<toast><visual><binding template="ToastGeneric"><text></text><text></text></binding></visual></toast>')
$texts = $xml.GetElementsByTagName('text')
$texts.Item(0).AppendChild($xml.CreateTextNode([string]$data.title)) | Out-Null
$texts.Item(1).AppendChild($xml.CreateTextNode([string]$data.body)) | Out-Null
$toast = New-Object Windows.UI.Notifications.ToastNotification $xml
$app = '{1AC14E77-02E7-4E5D-B744-2EB1AE5198B7}\\WindowsPowerShell\\v1.0\\powershell.exe'
[Windows.UI.Notifications.ToastNotificationManager]::CreateToastNotifier($app).Show($toast)
Out-Pompom $true`;

export async function notifyWindows(title: string, body: string): Promise<void> {
  const r = await powershell(TOAST_SCRIPT, { title, body }, { ...psOptions(), timeoutMs: 20_000 });
  // Its output is never logged: it could echo the text.
  if (r.code !== 0) throw new Error("The notification could not be shown.");
}

// ---------------------------------------------------------------------------------------------
// Choosing a notebook

/**
 * The system's own dialog, from Windows PowerShell: a folder, or a zip file. The prompt is data on
 * its input; the path comes back the same way, so a name in any language stays whole. The dialog
 * is owned by a window kept on top, so it never opens behind the browser.
 */
export const CHOOSE_SCRIPT = `Add-Type -AssemblyName System.Windows.Forms
$owner = New-Object System.Windows.Forms.Form
$owner.TopMost = $true
$owner.ShowInTaskbar = $false
if ($data.kind -eq 'folder') {
  $d = New-Object System.Windows.Forms.FolderBrowserDialog
  $d.Description = [string]$data.prompt
  $d.ShowNewFolderButton = $false
  if ($data.at) { $d.SelectedPath = [string]$data.at }
  if ($d.ShowDialog($owner) -eq [System.Windows.Forms.DialogResult]::OK) { Out-Pompom $d.SelectedPath } else { Out-Pompom $null }
} else {
  $d = New-Object System.Windows.Forms.OpenFileDialog
  $d.Title = [string]$data.prompt
  $d.Filter = [string]$data.filter
  $d.Multiselect = $false
  if ($data.at) { $d.InitialDirectory = [string]$data.at }
  if ($d.ShowDialog($owner) -eq [System.Windows.Forms.DialogResult]::OK) { Out-Pompom $d.FileName } else { Out-Pompom $null }
}
$owner.Dispose()`;

/** An open dialog's filter: "Label (*.a;*.b)|*.a;*.b". */
export function windowsFilter(o: SourceChoice): string {
  const [label, exts] = o.kind === "file" ? [o.label, o.extensions] : ["Zip files", ["zip"]];
  const globs = exts.map((e) => `*.${e}`).join(";");
  return `${label} (${globs})|${globs}`;
}

/** Said where no dialog can be shown: over SSH. */
export const NO_DIALOG =
  "No dialog can be shown here. In a terminal, give the notebook's path instead: pompom import <folder or .zip>.";

export async function chooseWindows(
  o: SourceChoice,
  env: NodeJS.ProcessEnv = process.env,
): Promise<string | null> {
  if (overSsh(env)) throw new CommandError("usage", NO_DIALOG);
  // As on the Mac: a run that stands in for the dialog (the screenshots) never shows the real one.
  if (env.POMPOM_NO_DIALOGS === "1")
    throw new Error("The system's dialogs are off in this run: never the system's own here.");
  const r = await powershell(
    CHOOSE_SCRIPT,
    { kind: o.kind === "folder" ? "folder" : "file", prompt: o.prompt, filter: windowsFilter(o) },
    { ...psOptions(), sta: true, timeoutMs: 10 * 60_000 },
  );
  if (r.code !== 0) throw new CommandError("failed", "The dialog could not be shown.");
  const path = r.answer;
  return typeof path === "string" && path ? path.replace(/([^:])[\\/]$/, "$1") : null;
}

/** The Markdown filter for Windows' open dialog. */
export const MARKDOWN_FILTER =
  "Markdown files (*.md;*.markdown;*.mdown;*.mkd)|*.md;*.markdown;*.mdown;*.mkd";

/**
 * Windows' own dialog for a Markdown file or a folder, through the same script as choosing a
 * notebook, for the user's own act. The path chosen, undefined if cancelled; NoDialog over SSH; refused for
 * an answer that is not one full path.
 */
export async function chooseMarkdownWindows(
  o: MarkdownChoice,
  env: NodeJS.ProcessEnv = process.env,
): Promise<string | undefined> {
  if (overSsh(env)) throw new NoDialog("Reached over SSH.");
  if (env.POMPOM_NO_DIALOGS === "1")
    throw new Error("The system's dialogs are off in this run: never the system's own here.");
  const r = await powershell(
    CHOOSE_SCRIPT,
    {
      kind: o.kind,
      prompt: plainText(o.message),
      filter: MARKDOWN_FILTER,
      ...(o.at !== undefined ? { at: o.at } : {}),
    },
    { ...psOptions(), sta: true, timeoutMs: 60 * 60_000 },
  );
  if (r.code !== 0) throw new CommandError("failed", "The dialog could not be shown.");
  if (typeof r.answer !== "string") return undefined;
  const path = oneAnswer(r.answer, (p) => /^[A-Za-z]:[\\/]/.test(p) || p.startsWith("\\\\"));
  if (path === null)
    throw new CommandError("refused", "The dialog's answer was not one full path.");
  return path?.replace(/([^:])[\\/]$/, "$1");
}

/**
 * An error message box, for a launch from File Explorer that has no console. The text is data on
 * its input, shown as plain text, owned by a window kept on top so it never opens behind another.
 */
export const ERROR_SCRIPT = `Add-Type -AssemblyName System.Windows.Forms
$owner = New-Object System.Windows.Forms.Form
$owner.TopMost = $true
$owner.ShowInTaskbar = $false
[System.Windows.Forms.MessageBox]::Show($owner, [string]$data.text, 'Pompom', [System.Windows.Forms.MessageBoxButtons]::OK, [System.Windows.Forms.MessageBoxIcon]::Error) | Out-Null
$owner.Dispose()
Out-Pompom $true`;

export async function showErrorWindows(
  text: string,
  env: NodeJS.ProcessEnv = process.env,
): Promise<boolean> {
  if (overSsh(env) || env.POMPOM_NO_DIALOGS === "1") return false;
  const r = await powershell(
    ERROR_SCRIPT,
    { text: plainText(text) },
    { ...psOptions(), sta: true, timeoutMs: 10 * 60_000 },
  );
  return r.code === 0;
}

// ---------------------------------------------------------------------------------------------
// git

/** Git for Windows' own record of where it is installed, machine-wide first, then for this person. */
export const GIT_KEYS = ["HKLM\\SOFTWARE\\GitForWindows", "HKCU\\Software\\GitForWindows"];

/** The fixed folders Git for Windows installs into, after its registry entry. */
export function gitDirs(home = homedir()): string[] {
  return ["C:\\Program Files\\Git", win32.join(home, "AppData", "Local", "Programs", "Git")];
}

/** The command that installs Git for Windows, as `init` and `doctor` say it. */
export const GIT_INSTALL = "winget install --id Git.Git -e --source winget";

/** `reg query`'s answer for one value: its data, or null. */
export function parseRegValue(out: string, name: string): string | null {
  for (const line of out.split(/\r?\n/)) {
    const m = /^\s+(.+?)\s{2,}REG_(?:SZ|EXPAND_SZ)\s{2,}(.*)$/.exec(line);
    if (m && m[1] === name) return (m[2] as string).trim() || null;
  }
  return null;
}

/**
 * Where Git for Windows is: the `InstallPath` its installer records (machine-wide or for this
 * person), else its usual folders; never the PATH or any other variable. The program is its
 * `cmd\git.exe`, which sets up the rest of Git for Windows for itself.
 */
export function findGitForWindows(
  o: {
    reg?: (key: string) => string | null;
    dirs?: string[];
    exists?: (p: string) => boolean;
  } = {},
): string | null {
  const exists = o.exists ?? existsSync;
  const program = (dir: string) => win32.join(dir, "cmd", "git.exe");
  for (const key of GIT_KEYS) {
    const dir = o.reg ? o.reg(key) : null;
    if (dir && /^[A-Za-z]:\\/.test(dir) && exists(program(dir))) return program(dir);
  }
  for (const dir of o.dirs ?? gitDirs()) if (exists(program(dir))) return program(dir);
  return null;
}

/** One registry value through `reg.exe`, run without a shell, holding only the key's name. */
export function regInstallPath(key: string): string | null {
  ownProgram(standIns.reg);
  try {
    const out = execFileSync(
      standIns.reg ?? system32("reg.exe"),
      ["query", key, "/v", "InstallPath"],
      {
        encoding: "utf8",
        timeout: 10_000,
        windowsHide: true,
        stdio: ["ignore", "pipe", "ignore"],
      },
    );
    return parseRegValue(out, "InstallPath");
  } catch {
    return null;
  }
}

let gitFound: string | null | undefined;

/** Said when no Git for Windows is found: Pompom works, and keeps no history until it is installed. */
export const NO_GIT = `Git for Windows was not found, so Pompom keeps no history. Install it with: ${GIT_INSTALL}`;

function windowsGit(): string {
  // A test's folders stand in for the registry too, which no test may read (Windows CI: every
  // server test stopped at reg.exe).
  gitFound ??= findGitForWindows(
    standIns.gitDirs ? { dirs: standIns.gitDirs } : { reg: regInstallPath },
  );
  if (!gitFound) throw new CommandError("failed", NO_GIT);
  return gitFound;
}

/** What git needs on Windows: the Windows folder, and git's own folders and System32 on its PATH. */
export function gitEnv(
  program: string,
  env: NodeJS.ProcessEnv = process.env,
): Record<string, string> {
  const root = win32.dirname(win32.dirname(program));
  const windows = windowsDir(env);
  return {
    SystemRoot: windows,
    PATH: [
      win32.join(root, "cmd"),
      win32.join(root, "mingw64", "bin"),
      win32.join(root, "usr", "bin"),
      win32.join(windows, "System32"),
    ].join(";"),
    TEMP: tmpdir(),
    TMP: tmpdir(),
  };
}

// ---------------------------------------------------------------------------------------------
// Access lists

/** What Get-Acl gives for one path: its owner and its allow and deny entries, by SID. */
export interface Acl {
  owner: string;
  /**
   * [sid, "Allow" | "Deny", rights, propagation flags, inheritance flags], numbers as Windows keeps
   * them; the inheritance flags are missing from lists read before they were asked for (none).
   */
  rules: Array<[string, string, number, number, number?]>;
}

/** The access lists of these paths, by SID: never names, which Windows gives in its own language. */
export const ACL_SCRIPT = `$me = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value
$out = @()
foreach ($p in $data.paths) {
  try {
    $acl = Get-Acl -LiteralPath $p
    $rules = @()
    foreach ($r in $acl.GetAccessRules($true, $true, [Security.Principal.SecurityIdentifier])) {
      $rules += ,@([string]$r.IdentityReference.Value, [string]$r.AccessControlType, [int]$r.FileSystemRights, [int]$r.PropagationFlags, [int]$r.InheritanceFlags)
    }
    $out += ,@{ path = $p; owner = [string]$acl.GetOwner([Security.Principal.SecurityIdentifier]).Value; rules = $rules }
  } catch { $out += ,@{ path = $p; error = $true } }
}
Out-Pompom @{ me = $me; acls = $out }`;

/** Accounts that may hold any right: the system, administrators, Windows' installer (NT SERVICE\TrustedInstaller, whose SID is fixed by its name; it owns C:\ on Windows Server 2025, found there 28 October 2026). */
const TRUSTED = new Set([
  "S-1-5-18",
  "S-1-5-32-544",
  "S-1-5-80-956008885-3418522649-1831038044-1853292631-2271478464",
]);
/** OWNER RIGHTS: whoever owns it; the user, when they do. */
const OWNER_RIGHTS = "S-1-3-4";
/**
 * CREATOR OWNER: stands for whoever makes something inside the folder later. In Pompom's own
 * folders that is Pompom (you): anyone else would need an entry of their own, which counts.
 */
const CREATOR_OWNER = "S-1-3-0";

/**
 * An app package or one of its capabilities (S-1-15-2-…, S-1-15-3-…): an entry for one lets in
 * only a sandboxed app (an AppContainer) that Windows has also let in through its own account's
 * entries, since such an app passes both checks or neither. It never lets another person in. A
 * sandboxed app on the computer may leave one on AppData (a friend's Windows 11, 30 October 2026:
 * an S-1-15-3 entry with full control on AppData made Pompom refuse the whole of LOCALAPPDATA).
 */
const APP_PACKAGE = /^S-1-15-[23]-/;

/** The usual groups in plain words, with the name Windows shows for them in brackets. */
const KNOWN: Record<string, string> = {
  "S-1-1-0": "everyone (Everyone)",
  "S-1-5-11": "every account that can sign in (Authenticated Users)",
  "S-1-5-32-545": "every user of this computer (Users)",
  "S-1-5-4": "anyone signed in at this computer (INTERACTIVE)",
  "S-1-5-7": "anyone, without an account (ANONYMOUS LOGON)",
  "S-1-5-32-546": "guests (Guests)",
  "S-1-5-2": "anyone over the network (NETWORK)",
  "S-1-3-0": "whoever makes something there (CREATOR OWNER)",
};
/** Who a SID is, in plain words: never the SID itself, which means nothing to a person. */
export const said = (sid: string) => KNOWN[sid] ?? "another account on this computer";

/** Rights that change what is in a folder, the folder itself or its access (not adding new entries). */
const CHANGES =
  0x40 /* delete what is in it */ |
  0x10000 /* delete it */ |
  0x40000 /* change its access */ |
  0x80000 /* take ownership */ |
  0x10000000; /* everything */
/** Rights that let anyone in at all: anything but waiting on it. */
const ANY = ~0x100000;
const INHERIT_ONLY = 2;
/** Passed on to files (1) or folders (2) made inside later. */
const INHERITED_BY_NEW = 1 | 2;

/**
 * Who else an access list lets in (or, with `change`, lets change the folder's entries or its
 * access), or null. For Pompom's own folders an entry counts both for the folder itself and for
 * what is made inside it later (a file made there takes the folder's inheritable entries, so an
 * entry "for files only" letting everyone read would open the next key Pompom writes). For the
 * folders above, only what applies to the folder itself: their entries for what is made inside
 * later reach what is already there only as entries of its own, read when it is. Entries that deny
 * give nothing. A folder owned by anyone untrusted is that owner's to open. Adding a new entry is
 * not a change here: as with a folder carrying the sticky bit on Linux, whoever can only add
 * cannot replace what is there (C:\ lets every user add folders).
 */
export function aclWho(acl: Acl, me: string, change: boolean): string | null {
  const trusted = (sid: string) =>
    sid === me || TRUSTED.has(sid) || (sid === OWNER_RIGHTS && acl.owner === me);
  if (!trusted(acl.owner)) return `its owner, ${said(acl.owner)}`;
  for (const [sid, type, rights, propagation, inheritance = 0] of acl.rules) {
    if (type !== "Allow" || trusted(sid) || APP_PACKAGE.test(sid)) continue;
    const forItself = !(propagation & INHERIT_ONLY);
    const forNew = (inheritance & INHERITED_BY_NEW) !== 0;
    if (change ? !forItself : (!forItself && !forNew) || sid === CREATOR_OWNER) continue;
    if (((rights >>> 0) & (change ? CHANGES : ANY)) !== 0) return said(sid);
  }
  return null;
}

/** The access lists read, by path, with the folder's state and when each was read. */
const acls = new Map<string, { seen: string | null; acl: Acl | null; me: string; at: number }>();
/** Paths being read again in the background. */
const rereading = new Set<string>();
/** A list whose folder has changed is read again, in the background, at most this often. */
export const ACL_REREAD_MS = 60_000;

const seenOf = (path: string): string | null => {
  try {
    const st = lstatSync(path);
    return `${st.dev}:${st.ino}:${st.ctimeMs}:${st.mode}`;
  } catch {
    return null;
  }
};

/** A path and every folder above it. */
export function chainOf(path: string): string[] {
  const out: string[] = [];
  for (let at = resolve(path); ; at = dirname(at)) {
    out.push(at);
    if (dirname(at) === at) return out;
  }
}

/**
 * For tests: the access lists' answer given directly, with no PowerShell (or undefined: read them).
 * On Windows each new folder's list costs a PowerShell start of a second or more, which made the
 * whole unit suite overrun its time; test/setup.ts gives every folder a list of its owner only, and
 * the tests of the lists themselves read them for real. A path the answer leaves out counts as a
 * list that could not be read (open). Used only under the test runner (VITEST).
 */
export type AclAnswerFn = (paths: readonly string[]) => AclAnswer;
let aclAnswer: AclAnswerFn | undefined;
/** Returns the answer given before, to put back. */
export function useAclAnswer(fn: AclAnswerFn | undefined): AclAnswerFn | undefined {
  const was = aclAnswer;
  aclAnswer = fn;
  acls.clear();
  together.clear();
  return was;
}

export type AclAnswer = {
  me?: string;
  acls?: Array<{ path: string; owner?: string; rules?: Acl["rules"]; error?: boolean }>;
} | null;

function keep(a: AclAnswer) {
  const me = String(a?.me ?? "");
  for (const x of a?.acls ?? []) {
    // A list that could not be read is not kept, so the next ask reads it afresh: one miss (a file
    // gone while PowerShell started) must not refuse it from then on.
    if (!me || x.error || !x.owner) {
      acls.delete(x.path);
      continue;
    }
    acls.set(x.path, {
      seen: seenOf(x.path),
      me,
      at: Date.now(),
      acl: { owner: x.owner, rules: x.rules ?? [] },
    });
  }
}

/**
 * A path's access list. The first time, it is read with the lists of every folder above it not yet
 * known, in one call to PowerShell, waited for (a fraction of a second, at start). After that the
 * list kept is used, never waited for again: when the folder has changed (its change time moves
 * whenever anything inside it does), it is read again in the background, at most once a minute,
 * and what is found is used from then on. A reading that fails drops what was kept, so the next
 * ask reads it afresh.
 */
function aclOf(path: string): { acl: Acl | null; me: string } {
  // Only under the test runner: nothing outside tests can make every folder owner-only.
  if (aclAnswer && process.env.VITEST) {
    // Only the answer given now counts: a path it leaves out is unreadable, never an older answer.
    const chain = chainOf(path);
    for (const p of chain) acls.delete(p);
    keep(aclAnswer(chain));
    return acls.get(path) ?? { acl: null, me: "" };
  }
  let was = acls.get(path);
  // One look at the file for both questions below.
  const seen = was ? seenOf(path) : null;
  // Read together with others a moment before: the first ask is still told of a file that has
  // taken the name since, as when each list was read at its own turn (Codex, 16 December 2026).
  if (was && together.delete(path) && seen !== was.seen) {
    acls.delete(path);
    was = undefined;
  }
  if (was) {
    if (
      seen !== was.seen &&
      Date.now() - was.at >= (standIns.rereadMs ?? ACL_REREAD_MS) &&
      !rereading.has(path)
    ) {
      rereading.add(path);
      powershell(ACL_SCRIPT, { paths: [path] }, { ...aclReadOptions(), background: true })
        .then((r) => (r.code === 0 ? keep(r.answer as AclAnswer) : acls.delete(path)))
        .catch(() => acls.delete(path))
        .finally(() => rereading.delete(path));
    }
    return was;
  }
  const paths = chainOf(path).filter((p) => !acls.has(p));
  keep(powershellSync(ACL_SCRIPT, { paths }, aclReadOptions()) as AclAnswer);
  return acls.get(path) ?? { acl: null, me: "" };
}

/** Paths whose list was read with others' and has not been asked for since. */
const together = new Set<string>();

/** How many lists one PowerShell start reads: a few seconds' work, far inside its time limit. */
export const ACL_BATCH = 200;

/**
 * The lists of many paths, one PowerShell start for each `ACL_BATCH` of them rather than one each
 * (about a third of a second a start: 182 files in Pompom's folder took a start over a minute,
 * 16 December 2026). Only paths with no list kept yet. A path that changed while its batch was read
 * or before it is first asked about is not kept, nor is one that could not be read, and a batch that
 * fails keeps nothing: `aclOf` then reads each of those on its own, as ever, so nothing is let
 * through that was refused before.
 */
export function readAccessLists(paths: readonly string[]): void {
  if (aclAnswer && process.env.VITEST) return;
  const unknown = paths.filter((p) => !acls.has(p));
  for (let i = 0; i < unknown.length; i += ACL_BATCH) {
    const batch = unknown.slice(i, i + ACL_BATCH);
    const before = new Map(batch.map((p) => [p, seenOf(p)]));
    let a: AclAnswer;
    try {
      a = powershellSync(ACL_SCRIPT, { paths: batch }, aclReadOptions()) as AclAnswer;
    } catch {
      continue;
    }
    keep(a);
    for (const [p, seen] of before) {
      if (seen === null || acls.get(p)?.seen !== seen) acls.delete(p);
      else together.add(p);
    }
  }
}

/** For tests: wait for the lists being read again in the background. */
export async function aclsSettled(): Promise<void> {
  while (rereading.size) await new Promise((r) => setTimeout(r, 10));
}

/** Who else may reach (or change) a path; one whose list could not be read counts as open. */
export function windowsAllowed(path: string, change: boolean): string | null {
  const { acl, me } = aclOf(path);
  if (!acl || !me) return "someone (its access list could not be read)";
  return aclWho(acl, me, change);
}

// ---------------------------------------------------------------------------------------------

/**
 * The install's stable command (release/install.ps1): started from a version's own Node,
 * `<Pompom>\versions\<v>\libexec\node.exe`, or through `<Pompom>\current`, which stands for the
 * version `<Pompom>\current.txt` names (a folder link there is refused by Windows 11 for a standard
 * user): the login service's keeper puts that version's folder in place of `current` each time it
 * starts Pompom. Its Node is run directly, never through cmd.exe, which would read `%` and `^` in a
 * vault's path.
 */
export function stableCommand(
  execPath: string,
  exists: (p: string) => boolean = existsSync,
): string[] | null {
  const m = /^(.*)\\(?:versions\\[^\\]+|current)\\libexec\\node\.exe$/i.exec(execPath);
  if (!m) return null;
  const current = win32.join(m[1] as string, "current");
  const node = win32.join(current, "libexec", "node.exe");
  return exists(win32.join(m[1] as string, "current.txt"))
    ? [node, win32.join(current, "lib", "main.js")]
    : null;
}

/** The install script's folder: `%LOCALAPPDATA%\\Programs\\Pompom`. */
const windowsInstallRoot = (home: string, env: NodeJS.ProcessEnv) =>
  win32.join(
    env.LOCALAPPDATA && /^[A-Za-z]:\\/.test(env.LOCALAPPDATA)
      ? env.LOCALAPPDATA
      : win32.join(home, "AppData", "Local"),
    "Programs",
    APP_NAME,
  );

/** The install script's stable launcher, `%LOCALAPPDATA%\\Programs\\Pompom\\pompom.cmd`, by its fixed path. */
export const windowsLauncher = (home: string, env: NodeJS.ProcessEnv) =>
  win32.join(windowsInstallRoot(home, env), "pompom.cmd");

/**
 * Node and the code of the version `<root>\\current.txt` names, by their real paths, for a program
 * that starts Pompom without the keeper (an MCP client): the name is read when this is asked, so
 * it is the version current now. Without a pointer, the version folder a program runs from.
 */
export function realCommand(root: string, read: (p: string) => string = readPointerFile): string[] {
  const name = read(win32.join(root, "current.txt")).trim();
  const dir = /^[0-9A-Za-z][0-9A-Za-z.-]{0,63}$/.test(name)
    ? win32.join(root, "versions", name)
    : win32.join(root, "current");
  return [win32.join(dir, "libexec", "node.exe"), win32.join(dir, "lib", "main.js")];
}

const readPointerFile = (p: string) => {
  try {
    return readFileSync(p, "utf8");
  } catch {
    return "";
  }
};

const explorer = () => win32.join(windowsDir(), "explorer.exe");

export const windows: Platform = {
  system: "win32",
  appSettings: (app, home, env) => appSettingsFor("win32", app, home, env),
  // An outside program (an MCP client) cannot follow `current`, which only the keeper and the
  // update watch resolve: the real folder of the version current.txt names. Pompom's install is
  // under Programs\\Pompom (release/install.ps1), and its records in machineDir.
  installedMcpCommand: (home, env) => realCommand(windowsInstallRoot(home, env)),
  machineDir: (home, env) => windowsMachineDir(home, env),
  // Not a named pipe: another account could make the pipe first and, once the CLI wrote to it, act
  // as the CLI (Node cannot ask for identification only). A loopback port instead, written with the
  // key for the proofs in this owner-only file (server-file.ts, docs/windows-build.md).
  socketPath: (dir, key) => join(dir, "run", `${key}.key`),
  cliOverLoopback: true,
  syncedFolders: () => [
    { folder: "OneDrive", by: "OneDrive" },
    { folder: "Dropbox", by: "Dropbox" },
    { folder: "Google Drive", by: "Google Drive" },
    { folder: "iCloudDrive", by: "iCloud Drive" },
    { folder: "Box", by: "Box" },
  ],
  chooseSource: (o) => chooseWindows(o),
  showError: (text) => showErrorWindows(text),
  chooseMarkdown: (o) => chooseMarkdownWindows(o),
  hasDesktop: (env) => !overSsh(env),
  secrets: (_forTests, o) => new CredentialManager({ background: !!o?.background }),
  service: {
    status: (o) => serviceStatus(o),
    install: (o) => installService(o),
    remove: (o) => removeService(o),
    start: (o) => startService(o),
    refreshKeeper: (o) => refreshKeeper(o),
    // Only the move to HTTPS restarts in place: exit 75, and the keeper starts it again.
    restart: (o) => restartService(o),
    vaults: (o) => installedVaults(o),
    definedPort: (o) => definedPort(o),
  },
  trust: windowsTrust,
  stableCommand: (execPath) => stableCommand(execPath),
  // The switch and the path are two arguments: one quoted "/select,C:\\My Vault\\a.md" is ignored.
  reveal: (real, isDir) => [explorer(), isDir ? [real] : ["/select,", real]],
  // A browser found is given the page by its own program. Explorer, which gives it to the app set
  // for .html, only when that app is the default browser (or none is found): on some computers it
  // is Word (open-sign-in.ts, windowsBrowserFor).
  open: (file, browser) =>
    browser ? [browser.program, [...browser.args, file]] : [explorer(), [file]],
  browsers: () => browsersOn("win32"),
  othersAllowed: (path) => windowsAllowed(path, false),
  readAccessLists: (paths) => readAccessLists(paths),
  othersMayChange: (path) => windowsAllowed(path, true),
  watchEachFolder: false,
  watchStartsDeaf: false,
  folderChangeIsNoise: true,
  secretsName: "the Credential Manager",
  executableBits: false,
  flushesFolders: false,
  heldCodes: ["EPERM", "EBUSY", "EACCES"],
  watchLimit: () => null,
  notify: (title, body) => notifyWindows(title, body),
  git: {
    program: windowsGit,
    // Not used: Git for Windows is given an empty file and an empty folder in the cache (git.ts).
    nullFile: "NUL",
    nullInCache: true,
    // Release plan, "Safe writes and git on Windows".
    settings: ["core.symlinks=false", "core.autocrlf=false", "core.longpaths=true"],
    env: () => gitEnv(windowsGit()),
    install: GIT_INSTALL,
  },
};
