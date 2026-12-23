// Pompom as an app for Markdown files on Windows (docs/markdown-reader-step4-plan.md, part 4): the
// file type under the user's own Classes, Pompom among Settings' default apps, a Start menu
// shortcut, and the launcher a double-click runs with no window. Written for this person only (no
// administrator), each part only where absent or still Pompom's own; only the uninstall script
// removes them. The default app itself is never written: Windows lets only the user choose it,
// in its own Settings, which Pompom opens.
import { randomBytes } from "node:crypto";
import { existsSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { release } from "node:os";
import { join, win32 } from "node:path";
import type { DefaultApps } from "../opened/default-app.ts";
import {
  CLEARED,
  keeperBytes,
  PERCENT_VARIABLE,
  vbsString,
  versionLookup,
} from "../service/windows-run.ts";
import { ownInstall } from "../update/stage.ts";
import { readProgId } from "./browsers.ts";
import { isBundle } from "./shipped.ts";
import { powershell, ranOutOfTime, system32, windowsCommandLine } from "./windows-programs.ts";

/** The file type's name: what Explorer and Settings know Pompom's Markdown files by. */
export const PROG_ID = "Pompom.Markdown";
/** The extensions Pompom offers to open, as Windows names them. */
export const WINDOWS_EXTENSIONS = [".md", ".markdown", ".mdown", ".mkd"] as const;
/** The launcher and the icon, in the install's own folder, so an update never moves them. */
export const LAUNCHER = "open.vbs";
export const ICON = "pompom.ico";
/** Where Settings finds Pompom's page, under HKCU. */
export const CAPABILITIES = "Software\\Pompom\\Capabilities";
/** The value under the type's key that says it is Pompom's own, naming the install it serves. */
export const MARK = "PompomInstall";

/**
 * The launcher: wscript runs it for a double-click (no console window flashes, as `pompom.cmd`
 * would), it finds the version `current.txt` names as the login keeper does, and starts
 * `pompom open --launched -- <paths>` hidden, without waiting. Each path is quoted again as Node
 * reads a command line (backslashes before the closing quote doubled), and each `%` kept as itself
 * through Run's one expansion. UTF-16 with a byte order mark, so a Chinese path stays whole.
 */
export function launcherScript(root: string): string {
  return `' Pompom's launcher for Markdown files, written by Pompom (platform/windows-files.ts).
' Explorer runs it when a Markdown file is opened with Pompom; the Start menu runs it with none.
Option Explicit
Dim sh, fso, env, dir, line, i, a
Set sh = CreateObject("WScript.Shell")
Set fso = CreateObject("Scripting.FileSystemObject")
${versionLookup(root)}
' One word as Node reads it back: quoted, the backslashes before the closing quote doubled.
Function Q(s)
  Dim n
  n = 0
  Do While n < Len(s)
    If Mid(s, Len(s) - n, 1) <> "\\" Then Exit Do
    n = n + 1
  Loop
  Q = """" & s & String(n, "\\") & """"
End Function

dir = VersionDir()
If dir = "" Then WScript.Quit 1
Set env = sh.Environment("Process")
On Error Resume Next
${CLEARED.map((v) => `env.Remove ${vbsString(v)}`).join("\n")}
On Error GoTo 0
env(${vbsString(PERCENT_VARIABLE)}) = "%"
line = Q(dir & "libexec\\node.exe") & " " & Q(dir & "lib\\main.js") & " open --launched --"
For i = 0 To WScript.Arguments.Count - 1
  a = WScript.Arguments(i)
  ' No Windows name holds a quote; one that does was not passed by Explorer.
  If InStr(a, """") = 0 And Len(a) > 0 Then line = line & " " & Q(a)
Next
sh.Run Replace(line, "%", "%${PERCENT_VARIABLE}%"), 0, False
`;
}

/** The launcher as wscript reads it. */
export const launcherBytes = (root: string) => keeperBytes(launcherScript(root));

/** What the file type runs: wscript in batch mode, the launcher, the file Explorer names. */
export function openCommand(wscript: string, root: string): string {
  return `${windowsCommandLine([wscript, "//B", "//Nologo", win32.join(root, LAUNCHER)])} "%1"`;
}

/**
 * One registry value under HKCU: the key, the value's name ("" for the key's default), its text,
 * and which of Pompom's registrations it belongs to, each owned on its own (Codex review): the
 * type (with Open with), Settings' Capabilities, and the RegisteredApplications line.
 */
export interface RegValue {
  key: string;
  name: string;
  value: string;
  part: "type" | "capabilities" | "registered";
}

/**
 * Every value Pompom writes, each a plain string (REG_SZ) with every path resolved when written,
 * so no variable in it is expanded later. Explorer still reads its own `%` tokens in the command
 * (`%1`, `%L`, `%*` and the like), which nothing escapes, so a root with `%` in it is not
 * registered at all (refreshWindowsFiles; Claude and Codex reviews).
 */
export function fileTypeValues(o: { root: string; wscript: string }): RegValue[] {
  const icon = `${win32.join(o.root, ICON)},0`;
  const type = `Software\\Classes\\${PROG_ID}`;
  const t = "type" as const;
  const c = "capabilities" as const;
  return [
    { key: type, name: "", value: "Markdown file", part: t },
    { key: type, name: MARK, value: o.root, part: t },
    { key: `${type}\\DefaultIcon`, name: "", value: icon, part: t },
    // Who opens it. Without these, Settings and Open with call it by the program the command
    // starts, "Microsoft Windows Based Script Host" (seen on the PC, 13 December 2026).
    { key: `${type}\\Application`, name: "ApplicationName", value: "Pompom", part: t },
    { key: `${type}\\Application`, name: "ApplicationIcon", value: icon, part: t },
    { key: `${type}\\shell\\open`, name: "FriendlyAppName", value: "Pompom", part: t },
    {
      key: `${type}\\shell\\open\\command`,
      name: "",
      value: openCommand(o.wscript, o.root),
      part: t,
    },
    ...WINDOWS_EXTENSIONS.map((ext) => ({
      key: `Software\\Classes\\${ext}\\OpenWithProgids`,
      name: PROG_ID,
      value: "",
      part: t,
    })),
    { key: CAPABILITIES, name: "ApplicationName", value: "Pompom", part: c },
    {
      key: CAPABILITIES,
      name: "ApplicationDescription",
      value: "Read and write your notes",
      part: c,
    },
    { key: CAPABILITIES, name: "ApplicationIcon", value: icon, part: c },
    ...WINDOWS_EXTENSIONS.map((ext) => ({
      key: `${CAPABILITIES}\\FileAssociations`,
      name: ext,
      value: PROG_ID,
      part: c,
    })),
    {
      key: "Software\\RegisteredApplications",
      name: "Pompom",
      value: CAPABILITIES,
      part: "registered" as const,
    },
  ];
}

/** The shortcut in this person's Start menu: Pompom in the browser, through the launcher. */
export function shortcutOf(o: { root: string; wscript: string }) {
  return {
    target: o.wscript,
    // Always quoted, so the uninstall script reads the launcher's folder back the same way.
    args: `//B //Nologo "${win32.join(o.root, LAUNCHER)}"`,
    icon: `${win32.join(o.root, ICON)},0`,
    description: "Read and write your notes",
  };
}

/**
 * Settings at Pompom's own page, where recent Windows 11 sets every type with one click; builds
 * before Windows 11 23H2 (22631) have no such page, so Default apps itself opens there.
 */
export function settingsLink(build = windowsBuild()): string {
  return build >= 22631
    ? "ms-settings:defaultapps?registeredAppUser=Pompom"
    : "ms-settings:defaultapps";
}

/** The build number, as `os.release()` gives it ("10.0.22631"); 0 when unread. */
export function windowsBuild(text = release()): number {
  return Number(/^\d+\.\d+\.(\d+)/.exec(text)?.[1] ?? 0);
}

/**
 * The fixed script that opens Settings: Start-Process gives the link to Windows' own ShellExecute,
 * as the Run box does, in a window shown as usual. Before, explorer.exe was started hidden with the
 * link, and on a Windows 11 PC nothing appeared (11 December 2026); why is inferred, not shown.
 */
export const OPEN_SETTINGS_SCRIPT = "Start-Process -FilePath ([string]$data.link)";

/**
 * Ask Windows to open its Settings at the default apps. True once Windows has taken the request,
 * which does not show that the window came; false when PowerShell did not start or Windows
 * refused it. Out of time, Windows may have taken it all the same, so that is not called a refusal.
 */
export async function openDefaultAppsSettings(
  run: typeof powershell = powershell,
  link = settingsLink(),
): Promise<boolean> {
  return run(OPEN_SETTINGS_SCRIPT, { link }, { timeoutMs: 30_000 }).then(
    (r) => r.code === 0,
    (e) => ranOutOfTime(e),
  );
}

/** What the refresh found: written, already right, a type someone else made, or not writable. */
export type FilesState = "written" | "same" | "hand-made" | "unwritable" | "percent";

/**
 * The PowerShell that brings the values and the shortcut up to date: a value is written only where
 * it differs, and each registration only where it is absent or Pompom's own for this install (Codex
 * review): the type where it carries Pompom's mark for this root (one made otherwise is left whole,
 * and nothing that would point at it is written: Claude review); Settings' Capabilities where its
 * icon is this install's; the RegisteredApplications line where it names Pompom's Capabilities;
 * the shortcut where absent or running exactly this launcher. Explorer is told once, when anything
 * changed.
 */
export const REFRESH_SCRIPT = `$changed = $false
$cu = [Microsoft.Win32.Registry]::CurrentUser
function Read-Value($key, $name) {
  $k = $cu.OpenSubKey($key)
  if (-not $k) { return $null }
  $v = $k.GetValue($name, $null, 'DoNotExpandEnvironmentNames')
  $k.Close()
  return $v
}
$owns = @{}
$mark = Read-Value 'Software\\Classes\\${PROG_ID}' '${MARK}'
$owns['type'] = ($null -eq $cu.OpenSubKey('Software\\Classes\\${PROG_ID}')) -or (($mark -is [string]) -and ($mark -ieq $data.root))
$icon = Read-Value '${CAPABILITIES}' 'ApplicationIcon'
$owns['capabilities'] = $owns['type'] -and (($null -eq $cu.OpenSubKey('${CAPABILITIES}')) -or (($icon -is [string]) -and ($icon -ieq $data.icon)))
$reg = Read-Value 'Software\\RegisteredApplications' 'Pompom'
$owns['registered'] = $owns['capabilities'] -and (($null -eq $reg) -or (($reg -is [string]) -and ($reg -ieq '${CAPABILITIES}')))
foreach ($v in $data.values) {
  if (-not $owns[$v.part]) { continue }
  $k = $cu.CreateSubKey($v.key)
  $now = $k.GetValue($v.name, $null, 'DoNotExpandEnvironmentNames')
  if ($now -ne $v.value -or $k.GetValueKind($v.name) -ne 'String') {
    $k.SetValue($v.name, $v.value, 'String'); $changed = $true
  }
  $k.Close()
}
$lnk = Join-Path ([Environment]::GetFolderPath('Programs')) 'Pompom.lnk'
$sh = New-Object -ComObject WScript.Shell
$write = $true
if (Test-Path -LiteralPath $lnk) {
  $s = $sh.CreateShortcut($lnk)
  $write = ($s.TargetPath -ieq $data.shortcut.target) -and ($s.Arguments -ieq $data.shortcut.args) -and ($s.IconLocation -ne $data.shortcut.icon)
}
if ($write) {
  $s = $sh.CreateShortcut($lnk)
  $s.TargetPath = $data.shortcut.target; $s.Arguments = $data.shortcut.args
  $s.IconLocation = $data.shortcut.icon; $s.Description = $data.shortcut.description
  $s.Save(); $changed = $true
}
if ($changed) {
  Add-Type -Namespace Pompom -Name Shell -MemberDefinition '[DllImport("shell32.dll")] public static extern void SHChangeNotify(int e, uint f, System.IntPtr a, System.IntPtr b);'
  [Pompom.Shell]::SHChangeNotify(0x08000000, 0, [System.IntPtr]::Zero, [System.IntPtr]::Zero)
}
Out-Pompom @{ changed = $changed; own = ($owns['type'] -and $owns['capabilities'] -and $owns['registered']) }`;

/**
 * Bring the launcher, the icon, the values and the shortcut up to date for the install at `root`.
 * The files are written whole beside themselves and put in place in one step.
 */
export async function refreshWindowsFiles(o: {
  root: string;
  icon: Buffer;
  env?: NodeJS.ProcessEnv;
  program?: string;
}): Promise<FilesState> {
  const wscript = system32("wscript.exe", o.env);
  // Each file written whole under a name of its own and put in place in one step; one in use or
  // not writable is tried again at the next start, and the registry step runs all the same.
  let failed = false;
  const put = (name: string, bytes: Buffer) => {
    const path = win32.join(o.root, name);
    const part = `${path}.${process.pid}.${randomBytes(4).toString("hex")}.new`;
    try {
      if (existsSync(path) && readFileSync(path).equals(bytes)) return false;
      writeFileSync(part, bytes);
      renameSync(part, path);
      return true;
    } catch {
      failed = true;
      rmSync(part, { force: true });
      return false;
    }
  };
  // A root with `%` in its name: Explorer reads its own tokens there (`%1`, `%L`), which no
  // quoting escapes, so the launcher's path could become another; not offered (Codex review).
  if (o.root.includes("%")) return "percent";
  try {
    const launcher = launcherBytes(o.root);
    const files = [put(LAUNCHER, launcher), put(ICON, o.icon)].some(Boolean);
    // Nothing points at a launcher that is not exactly Pompom's (Codex review).
    if (!readFileSync(win32.join(o.root, LAUNCHER)).equals(launcher)) return "unwritable";
    const r = await powershell(
      REFRESH_SCRIPT,
      {
        root: o.root,
        icon: `${win32.join(o.root, ICON)},0`,
        values: fileTypeValues({ root: o.root, wscript }),
        shortcut: shortcutOf({ root: o.root, wscript }),
      },
      o.program ? { program: o.program } : {},
    );
    if (r.code !== 0) return "unwritable";
    const a = r.answer as { changed?: boolean; own?: boolean } | null;
    if (a?.own === false) return "hand-made";
    if (failed) return "unwritable";
    return a?.changed || files ? "written" : "same";
  } catch {
    return "unwritable";
  }
}

/** Whether wscript and VBScript are there: since 24H2 VBScript is a feature that can be removed. */
export function vbscriptHere(env: NodeJS.ProcessEnv = process.env): boolean {
  return existsSync(system32("wscript.exe", env)) && existsSync(system32("vbscript.dll", env));
}

/** Where Explorer keeps the user's choice for an extension. */
const FILE_EXTS = "HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\FileExts";

/**
 * The fixed script that asks Windows which type opens each extension when nothing was chosen:
 * with Pompom the only app on offer, a double click opens it, though no choice is written anywhere
 * (seen on the PC, 13 December 2026). 20 is ASSOCSTR_PROGID. With two on offer Windows says
 * "Unknown", and asks the user.
 */
export const OFFERED_SCRIPT = `Add-Type -Namespace Pompom -Name Assoc -MemberDefinition '[DllImport("shlwapi.dll", CharSet=CharSet.Unicode)] public static extern int AssocQueryString(int flags, int str, string assoc, string extra, System.Text.StringBuilder found, ref int len);'
$ids = @{}
foreach ($e in $data.extensions) {
  $b = New-Object System.Text.StringBuilder 1024
  $len = 1024
  if ([Pompom.Assoc]::AssocQueryString(0, 20, [string]$e, $null, $b, [ref]$len) -eq 0) { $ids[[string]$e] = $b.ToString() }
}
Out-Pompom $ids`;

/** The extensions (".md") a double click opens in Pompom with no choice made; none if unread. */
export async function offeredToPompom(
  extensions: string[],
  run: typeof powershell = powershell,
): Promise<Set<string>> {
  try {
    const r = await run(OFFERED_SCRIPT, { extensions }, { timeoutMs: 10_000 });
    const ids = (r.code === 0 && r.answer ? r.answer : {}) as Record<string, unknown>;
    // Windows compares these names without regard to case.
    const own = PROG_ID.toLowerCase();
    return new Set(extensions.filter((e) => String(ids[e]).toLowerCase() === own));
  } catch {
    return new Set();
  }
}

/**
 * Windows' default app for Markdown files: read as the default browser is (`UserChoiceLatest`,
 * then `UserChoice`), asking Windows itself only where nothing was chosen, and chosen only in Settings, which `settings` opens. Each extension is its
 * own type, as Windows has it.
 */
export function windowsDefaultApps(
  read: (key: string) => Promise<string | undefined> = (key) => readProgId(key),
  open: () => Promise<boolean> = () => openDefaultAppsSettings(),
  offered: (extensions: string[]) => Promise<Set<string>> = (e) => offeredToPompom(e),
): DefaultApps {
  return {
    own: PROG_ID,
    async status(extensions) {
      const chosen = await Promise.all(
        extensions.map(async (e) => ({ e, id: await read(`${FILE_EXTS}\\.${e}`) })),
      );
      const open = chosen.filter((c) => !c.id).map((c) => `.${c.e}`);
      const ours = open.length ? await offered(open) : new Set<string>();
      return chosen.map(({ e, id }) => {
        const bundle = id || (ours.has(`.${e}`) ? PROG_ID : undefined);
        return { ext: e, type: `.${e}`, ...(bundle ? { app: { bundle } } : {}) };
      });
    },
    // Never called: with `settings`, the commands open Settings instead.
    set: async (types) => types.map((type) => ({ type, ok: false })),
    restore: async () => false,
    settings: open,
  };
}

/** The install's own folder when this runs from one the install script made; else undefined. */
export function windowsRootHere(): string | undefined {
  return isBundle ? ownInstall(join(import.meta.dirname, ".."))?.data : undefined;
}
