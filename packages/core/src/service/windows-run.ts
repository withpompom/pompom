// Keeping the server running on Windows (D15): a value under the user's own `Run` key starts a
// small VBScript through `wscript.exe` at sign-in. wscript shows no window, needs no admin rights
// and no signing (a scheduled task at sign-in needs admin rights; an unsigned program of Pompom's
// own meets SmartScreen). The script is the keeper, as on the Mac and Linux: it lives in Pompom's
// machine folder, outside the install, starts Pompom with no window, starts it again after a
// failure, more slowly each time, and removes the service when Pompom has been removed. Windows has
// no socket activation, so nothing holds the port while Pompom is stopped; the server binds
// 127.0.0.1 and ::1 itself (docs/windows-build.md). The value and the script hold paths, never a
// secret. The registry is read and written through PowerShell with the data on its input.
import { spawn } from "node:child_process";
import {
  closeSync,
  existsSync,
  openSync,
  readFileSync,
  readSync,
  rmSync,
  statSync,
  writeSync,
} from "node:fs";
import { isAbsolute, join } from "node:path";
import { machineDir } from "../commands/config.ts";
import { CommandError } from "../commands/registry.ts";
import {
  askServer,
  processExists,
  recordedServer,
  type ServerRecord,
} from "../commands/server-file.ts";
import { makePrivateDir, writePrivateFile } from "../platform/private.ts";
import { NotBack, type ServiceOptions, type ServiceStatus } from "../platform/types.ts";
import { powershell, system32, windowsCommandLine } from "../platform/windows-programs.ts";
import { cachePathFor } from "../search/cache.ts";
import { resolveStable } from "../update/stage.ts";
import { TRIAL_COUNT_VARIABLE, TRIAL_FILE, TRIAL_STARTS } from "../update/trial.ts";
import { realPathOf } from "../vault/paths.ts";
import { serviceLabel } from "./launchd.ts";
import { KEEPER_NUMBER, keeperIsOlder, portArgument, SERVICE_FOLDERS } from "./launcher.ts";

/** The user's own Run key, as PowerShell names it, and as the script's RegRead names it. */
export const RUN_KEY = "HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Run";
const RUN_KEY_WSH = "HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run";

/** The value's name for a vault: one per vault, from its real path, as the Mac's label is. */
export function runName(vault: string): string {
  return `pompom-${serviceLabel(vault).slice("local.pompom.".length)}`;
}

/** Pompom's values under the Run key, by name, with what each starts; tests give one in memory. */
export interface RunKey {
  list(): Promise<Record<string, string>>;
  set(name: string, command: string): Promise<void>;
  delete(name: string): Promise<boolean>;
}

/**
 * The Run key through PowerShell: names and command lines go on its input, never on a command
 * line. Only values named `pompom-…` are ever listed, written or removed.
 */
export function runKeyThrough(program?: string): RunKey {
  const run = async (data: unknown, script: string) => {
    const r = await powershell(script, data, program ? { program } : {});
    if (r.code !== 0) throw new Error("Windows did not change Pompom's sign-in setting.");
    return r.answer;
  };
  const named = (name: string) => {
    if (!/^pompom-[0-9a-f]{12}$/.test(name)) throw new Error(`Not one of Pompom's: ${name}`);
  };
  return {
    async list() {
      const a = (await run(
        null,
        `$o = @{}
$k = Get-Item -LiteralPath '${RUN_KEY}' -ErrorAction SilentlyContinue
if ($k) { foreach ($n in $k.GetValueNames()) { if ($n -like 'pompom-*') { $o[$n] = [string]$k.GetValue($n, $null, 'DoNotExpandEnvironmentNames') } } }
Out-Pompom $o`,
      )) as Record<string, unknown> | null;
      const out: Record<string, string> = {};
      for (const [k, v] of Object.entries(a ?? {}))
        if (/^pompom-[0-9a-f]{12}$/.test(k) && typeof v === "string") out[k] = v;
      return out;
    },
    async set(name, command) {
      named(name);
      await run(
        { name, command },
        `[void][Microsoft.Win32.Registry]::CurrentUser.CreateSubKey('${RUN_KEY_WSH.slice("HKCU\\".length)}').Close()
New-ItemProperty -LiteralPath '${RUN_KEY}' -Name $data.name -Value $data.command -PropertyType String -Force | Out-Null
Out-Pompom $true`,
      );
    },
    async delete(name) {
      named(name);
      return (await run(
        { name },
        `$k = Get-Item -LiteralPath '${RUN_KEY}' -ErrorAction SilentlyContinue
if ($k -and $k.GetValueNames() -contains $data.name) { Remove-ItemProperty -LiteralPath '${RUN_KEY}' -Name $data.name; Out-Pompom $true } else { Out-Pompom $false }`,
      )) as boolean;
    },
  };
}

/** A VBScript string literal: quotes doubled. A line break cannot be carried, so it is refused. */
export function vbsString(s: string): string {
  if (/[\0\r\n]/.test(s)) throw new Error("A path for Pompom's service cannot hold a line break.");
  return `"${s.replace(/"/g, '""')}"`;
}

/**
 * The version `current.txt` names, as VBScript: the keeper and the Markdown launcher
 * (platform/windows-files.ts) look it up the same way, so after an update both run the new version.
 * Needs `fso`, a FileSystemObject.
 */
export function versionLookup(root: string): string {
  return `Const POINTER = ${vbsString(`${root}\\current.txt`)}
Const VERSIONS = ${vbsString(`${root}\\versions\\`)}

' The folder of the version current.txt names, with its closing backslash; "" when it names none.
Function VersionDir()
  Dim f, t, re
  VersionDir = ""
  On Error Resume Next
  Set f = fso.OpenTextFile(POINTER, 1)
  t = Trim(f.ReadLine)
  f.Close
  If Err.Number <> 0 Then
    Err.Clear
    Exit Function
  End If
  Set re = New RegExp
  re.Pattern = "^[0-9A-Za-z][0-9A-Za-z.-]*$"
  If Len(t) > 0 And Len(t) <= 64 Then
    If re.Test(t) Then VersionDir = VERSIONS & t & "\\"
  End If
End Function
`;
}

/** Variables the keeper clears, so the Node in the bundle runs as it was built and tested. */
export const CLEARED = [
  "NODE_OPTIONS",
  "NODE_PATH",
  "NODE_PRESERVE_SYMLINKS",
  "NODE_COMPILE_CACHE",
  "NODE_V8_COVERAGE",
  "NODE_REPL_EXTERNAL_MODULE",
  "UV_THREADPOOL_SIZE",
  "NAPI_RS_NATIVE_LIBRARY_PATH",
  "NAPI_RS_ENFORCE_VERSION_CHECK",
];

/** The variable the keeper names the log in; the CLI writes what it says there (logToFile). */
export const LOG_VARIABLE = "POMPOM_LOG_FILE";
/** The variable that tells Pompom the login service started it, so it may restart into an update. */
export const SERVICE_VARIABLE = "POMPOM_LOGIN_SERVICE";
/**
 * The variable holding a lone `%`. WScript.Shell's Run expands `%NAME%` in the command line, so a
 * vault named `C:\Notes\%USERNAME%` would reach Pompom as another folder. Each `%` is written as
 * `%POMPOM_PERCENT%`, which Run expands back to `%` in its one pass, leaving the rest as written.
 */
export const PERCENT_VARIABLE = "POMPOM_PERCENT";

/** A command line for WScript.Shell's Run: every `%` kept as itself (PERCENT_VARIABLE). */
export const keptPercents = (line: string) => line.replace(/%/g, `%${PERCENT_VARIABLE}%`);

/** How long the keeper waits for a missing program (an update moving the version) before it decides Pompom is gone. */
export const KEEPER_WAIT_SECONDS = 300;

/**
 * The keeper: a VBScript that wscript runs at sign-in. It waits five minutes for a program that is
 * missing (an update, or an install run again, moves the `current` folder), removes the service if
 * Pompom is still gone, and stops
 * when its Run value has been removed (`pompom stop`) or Pompom stopped cleanly (exit 0).
 * Any other end starts Pompom again, after 2 seconds, doubling to a minute while it keeps failing.
 * Written as UTF-16 with a byte order mark, which wscript reads whole: a path in Chinese stays whole.
 */
export function keeperScript(o: {
  name: string;
  program: string[];
  env: Record<string, string>;
  log: string;
  definition: string;
  waitSeconds?: number;
}): string {
  const first = o.program[0];
  if (!first) throw new Error("No program for the service.");
  // A program through the install's `current` stands for the version `current.txt` names: the
  // keeper looks it up each time, so a restart after an update runs the new version, and no folder
  // link is followed (Windows 11 refuses one a standard user made).
  const stable = /^(.*)\\current\\libexec\\node\.exe$/i.exec(first);
  const root = stable?.[1];
  // With `versions` still there, Pompom has not been removed: `current.txt` is damaged.
  const stillThere = root ? `fso.FolderExists(${vbsString(`${root}\\versions`)})` : "False";
  const programNow = root ? "Through(program, VersionDir(), False)" : "program";
  const env = Object.entries({
    ...o.env,
    [LOG_VARIABLE]: o.log,
    [SERVICE_VARIABLE]: "1",
    [PERCENT_VARIABLE]: "%",
  });
  for (const [k] of env)
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(k)) throw new Error(`Not a variable name: ${k}`);
  // Part of a file's name in the trial's count (2.1).
  if (!/^[A-Za-z0-9._-]{1,100}$/.test(o.name)) throw new Error(`Not a service's name: ${o.name}`);
  return `' Pompom's login service for one notebook, written by Pompom (service/windows-run.ts). Pompom keeper ${KEEPER_NUMBER}.
' pompom stop takes it away. It starts Pompom with no window, starts it again after a
' failure, and removes itself when Pompom has been removed.
Option Explicit
Const RUN_VALUE = ${vbsString(`${RUN_KEY_WSH}\\${o.name}`)}
Dim sh, fso, env, program, line, code, delay, waited, began, said, refused, wentBack
Set sh = CreateObject("WScript.Shell")
Set fso = CreateObject("Scripting.FileSystemObject")
program = ${vbsString(first)}
line = ${vbsString(keptPercents(windowsCommandLine(o.program)))}
Set env = sh.Environment("Process")
On Error Resume Next
${CLEARED.map((v) => `env.Remove ${vbsString(v)}`).join("\n")}
On Error GoTo 0
${env.map(([k, v]) => `env(${vbsString(k)}) = ${vbsString(v)}`).join("\n")}

${
  root
    ? `Const STABLE = ${vbsString(`${root}\\current\\`)}
${versionLookup(root)}
' The command line has every % written as %${PERCENT_VARIABLE}% (keptPercents), so the folders it is searched
' and changed by are written that way too.
Function Kept(text)
  Kept = Replace(text, "%", "%${PERCENT_VARIABLE}%")
End Function

' A version that will not start goes back by itself: the
' folder to start, counting a start of the version on trial; at ${TRIAL_STARTS} with nothing proven, the
' version before it, leaving the marker its server finishes from. Never moves current.txt.
Const ROOT = ${vbsString(root)}
Function TrialDir()
  Dim f, id, vFrom, vTo, re, k, t, countFile
  TrialDir = VersionDir()
  On Error Resume Next
  env.Remove "${TRIAL_COUNT_VARIABLE}"
  Err.Clear
  If TrialDir = "" Or Not fso.FileExists(ROOT & "\\${TRIAL_FILE}") Then Exit Function
  Set f = fso.OpenTextFile(ROOT & "\\${TRIAL_FILE}", 1)
  id = Trim(f.ReadLine)
  vFrom = Trim(f.ReadLine)
  vTo = Trim(f.ReadLine)
  f.Close
  If Err.Number <> 0 Then
    Err.Clear
    Exit Function
  End If
  Set re = New RegExp
  re.Pattern = "^[0-9a-f]{16}$"
  If Not re.Test(id) Then Exit Function
  re.Pattern = "^[0-9A-Za-z][0-9A-Za-z.+-]{0,63}$"
  If Not re.Test(vFrom) Or Not re.Test(vTo) Then Exit Function
  If StrComp(TrialDir, VERSIONS & vTo & "\\", 1) <> 0 Then Exit Function
  If fso.FileExists(ROOT & "\\update-proven-" & id) Then Exit Function
  countFile = ROOT & "\\update-count-" & id & "-${o.name}"
  k = 0
  If fso.FileExists(countFile) Then
    Set f = fso.OpenTextFile(countFile, 1)
    t = Trim(f.ReadLine)
    f.Close
    re.Pattern = "^[0-9]{1,6}$"
    If Err.Number = 0 And re.Test(t) Then k = CLng(t)
    Err.Clear
  End If
  If k >= ${TRIAL_STARTS} And fso.FileExists(VERSIONS & vFrom & "\\libexec\\node.exe") Then
    Set f = fso.CreateTextFile(ROOT & "\\update-back-" & id, True)
    f.Close
    ' Said once for each trial: with the version before it refused too, every try comes through here,
    ' and only a server that starts trims the log.
    If wentBack <> id Then
      wentBack = id
      Set f = fso.OpenTextFile(${vbsString(o.log)}, 8, True)
      f.WriteLine "Pompom " & vTo & " did not start ${TRIAL_STARTS} times, so the keeper starts " & vFrom & "."
      f.Close
    End If
    Err.Clear
    TrialDir = VERSIONS & vFrom & "\\"
  Else
    Set f = fso.CreateTextFile(countFile, True)
    f.WriteLine CStr(k + 1)
    f.Close
    If Err.Number = 0 Then env("${TRIAL_COUNT_VARIABLE}") = countFile
    Err.Clear
  End If
End Function

Function Through(text, dir, isLine)
  If dir = "" Then
    Through = text
  ElseIf isLine Then
    Through = Replace(text, Kept(STABLE), Kept(dir), 1, 2, 1)
  Else
    Through = Replace(text, STABLE, dir, 1, 2, 1)
  End If
End Function
`
    : ""
}

' Gone only when Windows says the value is not found (80070002, for a value or its key gone): a read
' that failed for another reason never ends the keeper.
Function StillInstalled()
  Dim v
  On Error Resume Next
  v = sh.RegRead(RUN_VALUE)
  StillInstalled = (Err.Number <> &H80070002)
  Err.Clear
End Function

Sub RemoveSelf()
  On Error Resume Next
  sh.RegDelete RUN_VALUE
  fso.DeleteFile ${vbsString(o.definition)}, True
  fso.DeleteFile WScript.ScriptFullName, True
  WScript.Quit 0
End Sub

Sub SayDamaged()
  Dim f
  If said Then Exit Sub
  said = True
  On Error Resume Next
  Set f = fso.OpenTextFile(${vbsString(o.log)}, 8, True)
  f.WriteLine "Pompom's program is missing, but its versions are still there, so its login service stays. Pasting the install line again repairs it."
  f.Close
End Sub

' Windows could not start the program at all: said once until a start is let through, by its number, since the words Windows
' gives are in its own language and the log is written as plain text.
Sub SayRefused(number)
  Dim f
  If refused Then Exit Sub
  refused = True
  On Error Resume Next
  Set f = fso.OpenTextFile(${vbsString(o.log)}, 8, True)
  f.WriteLine "Windows could not start Pompom (error " & Hex(number) & "). The keeper goes on trying."
  f.Close
End Sub

said = False
refused = False
wentBack = ""
delay = 2
Do
  waited = 0
  Do While Not fso.FileExists(${programNow}) And waited < ${o.waitSeconds ?? KEEPER_WAIT_SECONDS}
    WScript.Sleep 1000
    waited = waited + 1
  Loop
  If Not fso.FileExists(${programNow}) And Not ${stillThere} Then RemoveSelf
  If Not StillInstalled() Then WScript.Quit 0
  If fso.FileExists(${programNow}) Then
    began = Now
    ' Run raises an error, not an exit code, when Windows refuses the program (a damaged file, one
    ' held by another program). Unguarded, that ended the keeper: a failed start like any other.
    code = 1
    On Error Resume Next
    code = sh.Run(${root ? "Through(line, TrialDir(), True)" : "line"}, 0, True)
    If Err.Number <> 0 Then
      SayRefused Err.Number
    Else
      refused = False
    End If
    Err.Clear
    On Error GoTo 0
    If code = 0 Then WScript.Quit 0
    If Not StillInstalled() Then WScript.Quit 0
    If DateDiff("s", began, Now) > 120 Then delay = 2
    WScript.Sleep delay * 1000
    delay = delay * 2
    If delay > 60 Then delay = 60
  Else
    SayDamaged
    WScript.Sleep 60000
  End If
Loop
`;
}

/** The keeper as wscript reads it: UTF-16 little-endian with a byte order mark, Windows line ends. */
export const keeperBytes = (source: string) =>
  Buffer.concat([
    Buffer.from([0xff, 0xfe]),
    Buffer.from(source.replace(/\r?\n/g, "\r\n"), "utf16le"),
  ]);

/** The value's command: wscript in batch mode, no logo, the keeper's path. */
export function runCommand(wscript: string, keeper: string): string {
  return windowsCommandLine([wscript, "//B", "//Nologo", keeper]);
}

/** What `start` wrote for a vault, kept beside the keeper. */
interface Definition {
  vault: string;
  program: string[];
  log: string;
  /** What the keeper sets, so a rewrite keeps it; none in a definition from before 1.11. */
  env?: Record<string, string>;
}

/** The running server for a vault, and how to stop it cleanly; tests give stand-ins. */
export interface ServerControl {
  running(vault: string, program: string[]): { pid: number } | null;
  /** True once it has stopped; false when it was left running (it could not be told apart). */
  stop(vault: string, program: string[]): Promise<boolean>;
  /**
   * Ask the running server to end for a restart, then wait for a new one to prove itself serving
   * HTTPS: `restarted`; `by hand` when the running server was not started by its login service
   * (it would not come back, so it is not asked); `not back` when none proved itself in time.
   */
  restart(vault: string, program: string[]): Promise<"restarted" | "by hand" | "not back">;
}

/** How long a restart in place waits for the new server: the keeper's longest wait is a minute. */
export const RESTART_WAIT_MS = 90_000;

/**
 * The cache the service's server uses: the one its command names, else the vault's usual one. Only
 * found, to read its server record: a cache now refused still lets the service be stopped (Codex,
 * cache check recheck).
 */
function cacheOf(vault: string, program: string[]): string {
  const at = program.indexOf("--cache-dir");
  return at >= 0 && program[at + 1] ? (program[at + 1] as string) : cachePathFor(realPathOf(vault));
}

/** Alive, counting another logon session's process (EPERM): only for a server that proved itself. */
const alive = (pid: number) => processExists(pid);

/** The server's own word, over the proofs, that it is the instance recorded with this process. */
async function provesItself(r: ServerRecord, path: string, method: "GET" | "POST") {
  try {
    const a = await askServer(r.socket, method, path, method === "POST" ? {} : undefined, 5000);
    return a.status === 200 && (a.json as { instance?: unknown }).instance === r.instance;
  } catch {
    return false;
  }
}

/**
 * The server recorded in the vault's cache, and a clean stop through the CLI's way in
 * (`/control/stop`): it finishes what it was doing, as on the other systems. Windows reuses process
 * numbers, and a record left by a crash names one that may now be another program's: so a process
 * is waited for, or ended, only once the server has proved itself (the proofs) and said it is the
 * instance recorded with that number, and ended by force only if it still says so after `waitMs`.
 */
export function serverControl(o: { waitMs?: number; restartWaitMs?: number } = {}): ServerControl {
  return {
    running(vault, program) {
      const r = recordedServer(cacheOf(vault, program));
      return r ? { pid: r.pid } : null;
    },
    async stop(vault, program) {
      // The desktop's server, asked from another logon session (SSH), answers EPERM: still found.
      const r = recordedServer(cacheOf(vault, program), { otherSession: true });
      if (!r) return true;
      // Not this server: nothing is waited for or ended, whatever has that number now.
      // Unproven, an EPERM is not counted: most likely a number Windows gave to another process.
      if (!(await provesItself(r, "/control/stop", "POST"))) return !processExists(r.pid, "strict");
      const until = Date.now() + (o.waitMs ?? 60_000);
      while (Date.now() < until && alive(r.pid)) await new Promise((s) => setTimeout(s, 100));
      if (!alive(r.pid)) return true;
      // Still the same server, by its own word just now: it is that process, so it may be ended.
      if (!(await provesItself(r, "/api/status", "GET"))) return false;
      try {
        process.kill(r.pid);
      } catch {
        // Another logon session's process cannot be ended from this one: said as left running.
        return false;
      }
      return true;
    },
    async restart(vault, program) {
      const cache = cacheOf(vault, program);
      const before = recordedServer(cache);
      if (before) {
        try {
          const a = await askServer(before.socket, "POST", "/control/restart", {}, 5000);
          const j = a.json as { instance?: unknown; byHand?: unknown };
          // Started by hand, by its own word: it would end and not come back, so it is left running.
          if (a.status === 409 && j.byHand === true && j.instance === before.instance)
            return "by hand";
        } catch {
          // Gone or ending already (a server still on plain HTTP ends itself once moved): the new
          // one is waited for all the same.
        }
      }
      // A new server, recorded in this vault's cache, proving over the proofs that it is the
      // instance recorded and that it serves HTTPS.
      const until = Date.now() + (o.restartWaitMs ?? RESTART_WAIT_MS);
      while (Date.now() < until) {
        const now = recordedServer(cache);
        if (now && now.instance !== before?.instance) {
          try {
            const a = await askServer(now.socket, "GET", "/control/https", undefined, 3000);
            const j = a.json as { https?: unknown; instance?: unknown };
            if (a.status === 200 && j.https === true && j.instance === now.instance)
              return "restarted";
          } catch {
            // Still starting: asked again.
          }
        }
        await new Promise((s) => setTimeout(s, 500));
      }
      return "not back";
    },
  };
}

export const recordedControl = serverControl();

/** Pompom's keepers running for one keeper file, and ending them; tests give stand-ins. */
export interface Keepers {
  /**
   * End every wscript running this keeper file; how many were ended. With `servers`, then the
   * servers they started too, in the same script, all but `keep` (the recorded one, stopped
   * cleanly by its caller, and any that `record` names when it is ended): a server still
   * starting, unrecorded, which nothing else would end (Claude and Codex reviews, 17 November
   * 2026). Each is known by its parent and its age, and ended through a handle to that very
   * process, so a number reused meanwhile is never ended; its keeper is ended first, so none starts
   * one unseen in between; and one that does not end throws, never said as ended.
   */
  end(keeper: string, o?: { servers?: boolean; keep?: number; record?: string }): Promise<number>;
  /**
   * End the keepers of this file unless one has a server of its own running now (still starting,
   * perhaps): true then, and nothing is ended. In one script, so a keeper cannot start its server
   * between the look and the end unseen: a child started in that moment, younger than the script
   * (about a second), is ended with its keeper. A server that young has not yet read its notebook
   * or begun to listen (that takes it two seconds and more), so nothing it does is cut short.
   */
  endUnlessServing(keeper: string): Promise<boolean>;
  /**
   * The server a keeper of this file started and that still runs, recorded or not (still starting
   * on a busy computer): its process number, or null. Known by its parent, a keeper of this file of
   * this user, and by being younger than it, so a number reused by another program is never taken
   * for Pompom (Codex review, 17 November 2026).
   */
  serverOf(keeper: string): Promise<number | null>;
}

/**
 * The keepers through PowerShell: wscript processes of this user whose command line names this
 * keeper file, found and ended in one script, so a number is never ended after it was reused.
 */
export function keepersThrough(program?: string): Keepers {
  return {
    async end(keeper, o = {}) {
      const r = await powershell(
        `$me = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value
# Ended through a handle to the very process found (its start time checked against the one found),
# so a number reused meanwhile is never ended; true once it is gone (Codex review, round 3).
function End-Exact($cim, $skip) {
  try { $h = [Diagnostics.Process]::GetProcessById([int]$cim.ProcessId) } catch { return $true }
  # Its start time unreadable: gone, or the number now another's (a protected process); either way
  # not the one found, unless it is still there to be read as running.
  try { $born = $h.StartTime.ToUniversalTime() } catch { try { return $h.HasExited } catch { return $true } }
  try { $found = $cim.CreationDate.ToUniversalTime() } catch { return $false }
  if ([Math]::Abs(($born - $found).TotalSeconds) -ge 1) { return $true }
  # Asked once more just before the end: one that recorded itself meanwhile keeps its clean stop.
  if ($skip -and (& $skip)) { return $true }
  try { $h.Kill() } catch { }
  try { return $h.WaitForExit(5000) } catch { return $false }
}
# The server this vault has recorded now, read again before each end: one that recorded itself
# since the caller looked is left for its clean stop, never ended hard.
function Recorded-Now() {
  if (-not $data.record) { return 0 }
  try { return [int]((Get-Content -LiteralPath ([string]$data.record) -Raw -ErrorAction Stop | ConvertFrom-Json).pid) } catch { return 0 }
}
$n = 0
$mine = @()
$failed = $false
foreach ($p in @(Get-CimInstance Win32_Process -Filter "Name='wscript.exe'")) {
  if (-not $p.CommandLine -or $p.CommandLine.IndexOf([string]$data.keeper, [StringComparison]::OrdinalIgnoreCase) -lt 0) { continue }
  if ((Invoke-CimMethod -InputObject $p -MethodName GetOwnerSid).Sid -ne $me) { continue }
  if ($data.servers) { if (-not (End-Exact $p $null)) { $failed = $true } }
  else { Stop-Process -Id $p.ProcessId -Force -ErrorAction SilentlyContinue }
  $mine += $p
  $n++
}
if ($data.servers) {
  foreach ($k in $mine) {
    foreach ($c in @(Get-CimInstance Win32_Process -Filter "Name='node.exe' AND ParentProcessId=$($k.ProcessId)" | Where-Object { $_.CreationDate -ge $k.CreationDate })) {
      if ($c.ProcessId -eq [int]$data.keep -or $c.ProcessId -eq (Recorded-Now)) { continue }
      $id = $c.ProcessId
      if (-not (End-Exact $c { (Recorded-Now) -eq $id })) { $failed = $true }
    }
  }
}
# One that would not end fails the whole: the caller says so, never that it stopped.
if ($failed) { exit 3 }
Out-Pompom $n`,
        { keeper, servers: !!o.servers, keep: o.keep ?? 0, record: o.record ?? "" },
        program ? { program } : {},
      );
      if (r.code !== 0) throw new Error("Windows did not say which of Pompom's keepers run.");
      return Number(r.answer ?? 0);
    },
    async endUnlessServing(keeper) {
      const r = await powershell(
        `$me = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value
$start = Get-Date
$all = @(Get-CimInstance Win32_Process -Filter "Name='wscript.exe' or Name='node.exe'")
$mine = @(foreach ($p in @($all | Where-Object { $_.Name -ieq 'wscript.exe' })) {
  if (-not $p.CommandLine -or $p.CommandLine.IndexOf([string]$data.keeper, [StringComparison]::OrdinalIgnoreCase) -lt 0) { continue }
  if ((Invoke-CimMethod -InputObject $p -MethodName GetOwnerSid).Sid -ne $me) { continue }
  $p
})
# A child is one started after its keeper: a number kept by a process that ended may be reused.
function Get-Children($k, $from) { @(Get-CimInstance Win32_Process -Filter "Name='node.exe' AND ParentProcessId=$($k.ProcessId)" | Where-Object { $_.CreationDate -ge $from }) }
$serving = $false
foreach ($k in $mine) {
  if (@($all | Where-Object { $_.Name -ieq 'node.exe' -and $_.ParentProcessId -eq $k.ProcessId -and $_.CreationDate -ge $k.CreationDate }).Count -gt 0) { $serving = $true }
}
if (-not $serving) {
  foreach ($k in $mine) {
    Stop-Process -Id $k.ProcessId -Force -ErrorAction SilentlyContinue
    foreach ($c in @(Get-Children $k $start)) { Stop-Process -Id $c.ProcessId -Force -ErrorAction SilentlyContinue }
  }
}
Out-Pompom $serving`,
        { keeper },
        program ? { program } : {},
      );
      if (r.code !== 0) throw new Error("Windows did not say which of Pompom's keepers run.");
      return r.answer === true;
    },
    async serverOf(keeper) {
      const r = await powershell(
        `$me = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value
$all = @(Get-CimInstance Win32_Process -Filter "Name='wscript.exe' or Name='node.exe'")
$found = $null
foreach ($k in @($all | Where-Object { $_.Name -ieq 'wscript.exe' })) {
  if (-not $k.CommandLine -or $k.CommandLine.IndexOf([string]$data.keeper, [StringComparison]::OrdinalIgnoreCase) -lt 0) { continue }
  if ((Invoke-CimMethod -InputObject $k -MethodName GetOwnerSid).Sid -ne $me) { continue }
  $c = @($all | Where-Object { $_.Name -ieq 'node.exe' -and $_.ParentProcessId -eq $k.ProcessId -and $_.CreationDate -ge $k.CreationDate })
  if ($c.Count -gt 0) { $found = [int]$c[0].ProcessId; break }
}
Out-Pompom $found`,
        { keeper },
        program ? { program } : {},
      );
      if (r.code !== 0) throw new Error("Windows did not say which of Pompom's keepers run.");
      return typeof r.answer === "number" ? r.answer : null;
    },
  };
}

/** The parts a service uses: the user's own, or a test's stand-ins. */
function partsOf(o: ServiceOptions) {
  // Under the test runner, the user's own registry and programs are never touched.
  if (process.env.VITEST && (!o.runKey || !o.wscript || !o.serverControl || !o.keepers))
    throw new Error(
      "Tests must give their own Run key, wscript, keepers and server, never the real ones.",
    );
  return {
    runKey: o.runKey ?? runKeyThrough(),
    wscript: o.wscript ?? system32("wscript.exe"),
    server: o.serverControl ?? recordedControl,
    keepers: o.keepers ?? keepersThrough(),
    bin: join(machineDir(), "bin"),
  };
}

const files = (bin: string, name: string) => ({
  keeper: join(bin, `${name}.vbs`),
  definition: join(bin, `${name}.json`),
});

function readDefinition(file: string): Definition | null {
  try {
    const d = JSON.parse(readFileSync(file, "utf8")) as Definition;
    return typeof d.vault === "string" && Array.isArray(d.program) ? d : null;
  } catch {
    return null;
  }
}

/**
 * This vault's keeper written again, if the one there is older (update plan, 1.11). The keeper
 * running goes on as it is, so it takes effect at the next sign-in. A definition from before this
 * has no environment, so what the login service set is read from this server's own, which it gave.
 */
export function refreshKeeper(o: { vault: string }, own: NodeJS.ProcessEnv = process.env): boolean {
  const f = files(join(machineDir(), "bin"), runName(o.vault));
  const def = readDefinition(f.definition);
  if (!def) return false;
  let text: string | null = null;
  try {
    text = readFileSync(f.keeper, "utf16le");
  } catch {
    // None: the service was removed.
  }
  if (!keeperIsOlder(text)) return false;
  const env =
    def.env ??
    Object.fromEntries(
      SERVICE_FOLDERS.flatMap((k) => (own[k] ? [[k, own[k] as string] as const] : [])),
    );
  writePrivateFile(f.definition, `${JSON.stringify({ ...def, env }, null, 2)}\n`);
  writePrivateFile(
    f.keeper,
    keeperBytes(
      keeperScript({
        name: runName(o.vault),
        program: def.program,
        env,
        log: def.log,
        definition: f.definition,
      }),
    ),
  );
  return true;
}

/**
 * Start the keeper now, with no window, apart from this process. A wscript that cannot be started
 * must not end this process with an uncaught error: the Run key still starts the keeper at the
 * next sign-in, and the status says the server is not running (Windows CI: a stand-in that
 * Windows cannot run ended the test runner's worker).
 */
function startKeeper(wscript: string, keeper: string) {
  const child = spawn(wscript, ["//B", "//Nologo", keeper], {
    detached: true,
    stdio: "ignore",
    windowsHide: true,
  });
  child.on("error", () => {});
  child.unref();
}

/** Whether the service is installed, where its value points, and whether its server runs. */
export async function serviceStatus(o: ServiceOptions): Promise<ServiceStatus> {
  const p = partsOf(o);
  const name = runName(o.vault);
  const f = files(p.bin, name);
  const value = (await p.runKey.list())[name];
  const def = readDefinition(f.definition);
  const installed = value !== undefined && existsSync(f.keeper);
  // Recorded, or still starting: the server its keeper started, which records itself only once
  // it serves, so a slow start on a busy computer is waited for, never removed (17 November
  // 2026). Asked of Windows only when nothing is recorded.
  let running = def ? p.server.running(o.vault, def.program) : null;
  let unsure = false;
  if (!running && installed) {
    try {
      const pid = await p.keepers.serverOf(f.keeper);
      if (pid !== null) running = { pid };
    } catch {
      unsure = true;
    }
  }
  return {
    label: name,
    definition: f.keeper,
    installed,
    running: running !== null,
    ...(running ? { pid: running.pid } : {}),
    log: join(machineDir(), "logs", `${name}.log`),
    ...(unsure ? { unsure: true as const } : {}),
    ...(installed
      ? {
          // Through `current`, the version `current.txt` names (the keeper's own lookup).
          programFound: !!def?.program[0] && existsSync(resolveStable(def.program[0])),
          pointsHere: value === runCommand(p.wscript, f.keeper),
        }
      : {}),
  };
}

/**
 * Install the service and start it. Installing again replaces it: its keeper, which holds the old
 * command, is ended and its server stopped cleanly first, so the new definition is the one running
 * and only one keeper runs for a vault.
 */
export async function installService(
  o: ServiceOptions & { program: string[]; env?: Record<string, string>; port?: number },
): Promise<ServiceStatus> {
  const p = partsOf(o);
  const name = runName(o.vault);
  makePrivateDir(p.bin);
  const logs = makePrivateDir(join(machineDir(), "logs"));
  const f = files(p.bin, name);
  const log = join(logs, `${name}.log`);
  // The server the old definition started is found by its own command (Codex: looked for with the
  // new one, a server on another cache was missed, and kept running beside the new).
  const before = readDefinition(f.definition);
  const old = before?.program;
  // The old keeper ended and the old server stopped first, while the definition still names it,
  // so a failure leaves the old definition, which signing in again starts (Codex). The keeper goes
  // first, or it would start the server again.
  const changed = old !== undefined && JSON.stringify(old) !== JSON.stringify(o.program);
  if (changed) await p.keepers.end(f.keeper);
  if (
    old &&
    JSON.stringify(old) !== JSON.stringify(o.program) &&
    !(await p.server.stop(o.vault, old))
  )
    throw new CommandError(
      "failed",
      "The Pompom already running for this notebook did not stop, so nothing was changed. Sign out and in again, then try once more.",
    );
  const def: Definition = { vault: o.vault, program: o.program, log, env: o.env ?? {} };
  writePrivateFile(f.definition, `${JSON.stringify(def, null, 2)}\n`);
  writePrivateFile(
    f.keeper,
    keeperBytes(
      keeperScript({ name, program: o.program, env: o.env ?? {}, log, definition: f.definition }),
    ),
  );
  await p.runKey.set(name, runCommand(p.wscript, f.keeper));
  if (!changed) await p.keepers.end(f.keeper);
  // Never gated on running(): from another logon session (SSH) that sees nothing, while stop finds
  // the desktop's server and asks it to prove itself (Codex).
  if (!(await p.server.stop(o.vault, o.program)))
    throw new CommandError(
      "failed",
      "Pompom's login service is set up, but the Pompom already running for this notebook did not stop, so it was not started again. Sign out and in again to start it.",
    );
  startKeeper(p.wscript, f.keeper);
  return serviceStatus(o);
}

/**
 * Start the service now, if it is installed and its server is not running. A keeper whose server is
 * running but not yet recorded (starting, or starting again into an update) is left to it: true,
 * as it is starting. Ending that keeper left its server running beside a second one, which could
 * not take the vault (the Windows 11 test machine, 4 November 2026: pompom open while the server moved to an update).
 * A keeper waiting to start Pompom again (after a failure) is ended first, so only one runs for a
 * vault.
 */
export async function startService(o: ServiceOptions): Promise<boolean> {
  const s = await serviceStatus(o);
  if (!s.installed) return false;
  const p = partsOf(o);
  const def = readDefinition(files(p.bin, runName(o.vault)).definition);
  if (def && p.server.running(o.vault, def.program)) return false;
  // Its keeper's server runs, not recorded yet: still starting, so it was asked to start.
  if (s.running) return true;
  if (await p.keepers.endUnlessServing(s.definition)) return true;
  startKeeper(p.wscript, s.definition);
  return true;
}

/**
 * Restart the service's server in place (the move to HTTPS, docs/windows-https-plan.md section 3):
 * the server, asked through the terminal's way in, ends with exit 75 and its keeper starts it
 * again; true once the new one proves itself serving HTTPS. False when the service is not installed
 * or its server was started by hand; `NotBack` when the new server did not prove itself in time.
 */
export async function restartService(o: ServiceOptions): Promise<boolean> {
  const p = partsOf(o);
  const name = runName(o.vault);
  const f = files(p.bin, name);
  const def = readDefinition(f.definition);
  if (!def || (await p.runKey.list())[name] === undefined || !existsSync(f.keeper)) return false;
  const how = await p.server.restart(o.vault, def.program);
  if (how === "restarted") return true;
  if (how === "by hand") return false;
  throw new NotBack(Math.round(RESTART_WAIT_MS / 1000));
}

/** The vaults of Pompom's services installed for this person, as each definition names its vault. */
export async function installedVaults(o: Omit<ServiceOptions, "vault">): Promise<string[]> {
  const p = partsOf(o as ServiceOptions);
  const values = await p.runKey.list();
  const vaults: string[] = [];
  for (const name of Object.keys(values)) {
    const def = readDefinition(files(p.bin, name).definition);
    if (def) vaults.push(def.vault);
  }
  return vaults;
}

/** The port the vault's installed definition gives Pompom, or null when none is installed. */
export async function definedPort(o: ServiceOptions): Promise<number | null> {
  // The definition file, whatever the Run key says: an update's hidden start (install.ps1) finds
  // services by these files, and must keep their port, never look for another.
  const p = partsOf(o);
  const def = readDefinition(files(p.bin, runName(o.vault)).definition);
  return def ? portArgument(def.program) : null;
}

/**
 * Remove the value, then stop the server cleanly; the keeper sees its value gone and stops too.
 * Its files go last. True if there was one.
 */
export async function removeService(o: ServiceOptions): Promise<boolean> {
  const p = partsOf(o);
  const name = runName(o.vault);
  const f = files(p.bin, name);
  const def = readDefinition(f.definition);
  const had = (await p.runKey.delete(name)) || existsSync(f.keeper) || def !== null;
  // A keeper waiting to start Pompom again would see its value gone only when it wakes. A server
  // it started that has not recorded itself yet (still starting) is ended with it, as nothing else
  // would end it; it records itself once it listens, so it has served a moment at most. The
  // recorded one, the desktop's too when asked from SSH, is kept for its clean stop below. A
  // Windows that cannot say fails the removal, never leaving a server running unsaid (Codex review).
  const cache = def ? cacheOf(o.vault, def.program) : null;
  const recorded = cache
    ? recordedServer(cache, { otherSession: true, system: "win32" })
    : undefined;
  try {
    await p.keepers.end(f.keeper, {
      servers: def !== null,
      ...(recorded ? { keep: recorded.pid } : {}),
      ...(cache ? { record: join(cache, "server.json") } : {}),
    });
  } catch (error) {
    if (!def) throw error;
    throw new CommandError(
      "failed",
      "Pompom no longer starts at sign-in, but Windows did not end the Pompom starting for this notebook. Sign out and in again, or end it in Task Manager.",
    );
  }
  // stop itself finds the server, the desktop's one too when asked from SSH; running() would not.
  const stopped = !def || (await p.server.stop(o.vault, def.program));
  for (const file of [f.keeper, f.definition]) rmSync(file, { force: true });
  if (!stopped)
    throw new CommandError(
      "failed",
      "Pompom no longer starts at sign-in, but the Pompom running for this notebook did not stop. Sign out and in again, or end it in Task Manager.",
    );
  return had;
}

/** How long the log may grow, and how much of its end is kept when it is cut, as on Linux. */
const LOG_KEEP = { most: 4 * 1024 * 1024, kept: 1024 * 1024 };

/**
 * Where the login service named a log (Windows, where wscript cannot pass one on), what Pompom
 * says goes there instead of a console no one sees. Taken once at start and removed, so nothing
 * Pompom starts sees it; the log is cut to its last mebibyte once it passes four, as on Linux.
 */
export function takeLogFile(env: NodeJS.ProcessEnv): void {
  const file = env[LOG_VARIABLE];
  delete env[LOG_VARIABLE];
  if (!file || !isAbsolute(file)) return;
  try {
    const size = statSync(file).size;
    if (size > LOG_KEEP.most) {
      const fd = openSync(file, "r");
      const keep = Buffer.alloc(LOG_KEEP.kept);
      try {
        readSync(fd, keep, 0, keep.length, size - keep.length);
      } finally {
        closeSync(fd);
      }
      writePrivateFile(file, keep);
    }
  } catch {
    // Not there yet, or not readable: written afresh below.
  }
  let fd: number;
  try {
    fd = openSync(file, "a", 0o600);
  } catch {
    return;
  }
  const to =
    (_was: typeof process.stdout.write) =>
    (chunk: string | Uint8Array, ...rest: unknown[]): boolean => {
      try {
        writeSync(fd, typeof chunk === "string" ? Buffer.from(chunk) : chunk);
      } catch {
        // A full disk: nothing more can be said.
      }
      const done = rest.find((r) => typeof r === "function") as (() => void) | undefined;
      done?.();
      return true;
    };
  process.stdout.write = to(process.stdout.write) as typeof process.stdout.write;
  process.stderr.write = to(process.stderr.write) as typeof process.stderr.write;
}
