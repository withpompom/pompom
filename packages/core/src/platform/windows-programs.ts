// The Windows programs Pompom runs, found in fixed places, and PowerShell driven safely: a fixed
// script given as `-EncodedCommand` (never built from anything a person typed), its data on
// standard input as base64 of UTF-8 JSON, and its answer the same way on standard output. Base64
// keeps every character whole whatever code page the console uses (a Chinese title, a path with
// an accent), and nothing a note holds ever reaches a command line or a shell. Tests give
// stand-ins for every program; docs/windows-build.md says what only a Windows machine can confirm.
import { execFile, execFileSync } from "node:child_process";
import { win32 } from "node:path";

/** The Windows folder: `SystemRoot` when it names a plain Windows folder on a drive, else C:\Windows. */
export function windowsDir(env: NodeJS.ProcessEnv = process.env): string {
  const root = env.SystemRoot ?? env.SYSTEMROOT;
  return root && /^[A-Za-z]:\\Windows$/i.test(root) ? root : "C:\\Windows";
}

/** A program in the Windows folder's System32: never one found through PATH. */
export const system32 = (name: string, env: NodeJS.ProcessEnv = process.env) =>
  win32.join(windowsDir(env), "System32", name);

/** Windows PowerShell 5.1, which every Windows 11 has, and which can reach Windows' own toast API. */
export const powershellPath = (env: NodeJS.ProcessEnv = process.env) =>
  win32.join(windowsDir(env), "System32", "WindowsPowerShell", "v1.0", "powershell.exe");

/**
 * What every script starts with: stop at the first error, read the data from standard input, and a
 * function to give the answer back. `ConvertTo-Json -InputObject` keeps a list of one a list.
 */
const PRELUDE = `$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
# The system's own modules, by their paths, before any command of theirs is named: otherwise PowerShell looks for the command
# through every installed module first (29 of a call's 30 seconds for one access list with 1,500 of them and nothing cached;
# 17 December 2026), and a module of the same command's name earlier in the path would answer in its place. One that
# cannot be imported is left to PowerShell to find, as before.
foreach ($m in 'Management', 'Utility', 'Security') { try { Import-Module "$PSHOME\\Modules\\Microsoft.PowerShell.$m\\Microsoft.PowerShell.$m.psd1" } catch {} }
$pompomIn = [Console]::In.ReadToEnd().Trim()
$data = $null
if ($pompomIn) { $data = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($pompomIn)) | ConvertFrom-Json }
# Windows PowerShell 5.1 turns $null into no text at all, which GetBytes refuses: null is written as JSON's own.
function Out-Pompom($v) { $j = if ($null -eq $v) { 'null' } else { ConvertTo-Json -InputObject $v -Compress -Depth 6 }; [Console]::Out.Write([Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes([string]$j))) }
`;

/** PowerShell's arguments for a fixed script: no profile, no prompts, the script encoded as it asks. */
export function powershellArgs(script: string, o: { sta?: boolean } = {}): string[] {
  return [
    "-NoLogo",
    "-NoProfile",
    "-NonInteractive",
    ...(o.sta ? ["-STA"] : []),
    "-ExecutionPolicy",
    "Bypass",
    "-EncodedCommand",
    Buffer.from(PRELUDE + script, "utf16le").toString("base64"),
  ];
}

/**
 * PowerShell's arguments for a script that stays and answers line by line, so without the prelude,
 * which reads its input to the end.
 */
export function powershellLineArgs(script: string): string[] {
  return [
    "-NoLogo",
    "-NoProfile",
    "-NonInteractive",
    "-ExecutionPolicy",
    "Bypass",
    "-EncodedCommand",
    Buffer.from(script, "utf16le").toString("base64"),
  ];
}

/** The data for a script's standard input. */
export const powershellInput = (data: unknown) =>
  Buffer.from(JSON.stringify(data ?? null), "utf8").toString("base64");

/** A script's answer, from its standard output. */
export function powershellAnswer(out: string): unknown {
  const text = out.trim();
  if (!text) return null;
  return JSON.parse(Buffer.from(text, "base64").toString("utf8"));
}

export interface RunOptions {
  /** The program: Windows PowerShell, unless a test gives a stand-in. */
  program?: string;
  timeoutMs?: number;
  /** For a dialog, which needs a single-threaded apartment. */
  sta?: boolean;
  /** Never keeps this process running while it waits (a check made in the background). */
  background?: boolean;
  /** Told the process number once it has started, so a window left over can be found later. */
  onStart?: (pid: number) => void;
}

/** Under the test runner, the system's own programs are never run: a test gives its own. */
export function ownProgram(program: string | undefined): void {
  if (process.env.VITEST && !program)
    throw new Error("Tests must give their own programs, never the system's.");
}

/**
 * The environment Windows PowerShell runs in: this one without `PSModulePath`. PowerShell 7 puts
 * its own module folders there, and Windows PowerShell started from it (`pompom` typed in pwsh, or
 * a CI step) then cannot load its own modules: `Get-Acl` is not found, and every access list reads
 * as unknown. Without the variable, Windows PowerShell sets its own.
 */
export function powershellEnv(env: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const out: NodeJS.ProcessEnv = {};
  for (const [k, v] of Object.entries(env)) if (k.toLowerCase() !== "psmodulepath") out[k] = v;
  return out;
}

/** Whether a script was ended for taking too long: what it was asked may have been done. */
export const ranOutOfTime = (e: unknown): boolean =>
  ((e as { cause?: { timedOut?: unknown } } | null)?.cause?.timedOut ?? false) === true;

/** Run a fixed script with this data and give its answer. */
export function powershell(
  script: string,
  data: unknown,
  o: RunOptions = {},
): Promise<{ answer: unknown; code: number }> {
  return new Promise((resolve, reject) => {
    ownProgram(o.program);
    const child = execFile(
      o.program ?? powershellPath(),
      powershellArgs(script, { sta: !!o.sta }),
      {
        timeout: o.timeoutMs ?? 60_000,
        windowsHide: true,
        maxBuffer: 16 * 1024 * 1024,
        env: powershellEnv(),
      },
      (error, out) => {
        const code = error ? Number((error as { code?: number }).code ?? 1) : 0;
        if (error && !(typeof (error as { code?: unknown }).code === "number"))
          return reject(
            new Error("PowerShell could not be run.", {
              cause: { timedOut: (error as { killed?: boolean }).killed === true },
            }),
          );
        try {
          resolve({ answer: code === 0 ? powershellAnswer(String(out)) : null, code });
        } catch {
          reject(new Error("PowerShell's answer could not be read."));
        }
      },
    );
    child.stdin?.end(powershellInput(data));
    if (o.onStart && typeof child.pid === "number") o.onStart(child.pid);
    if (o.background) {
      child.unref();
      for (const s of [child.stdout, child.stderr]) (s as { unref?: () => void } | null)?.unref?.();
    }
  });
}

/** The same, waiting for it: for the few questions asked where nothing can wait (access lists). */
export function powershellSync(script: string, data: unknown, o: RunOptions = {}): unknown {
  ownProgram(o.program);
  const out = execFileSync(o.program ?? powershellPath(), powershellArgs(script), {
    input: powershellInput(data),
    env: powershellEnv(),
    timeout: o.timeoutMs ?? 30_000,
    windowsHide: true,
    encoding: "utf8",
    stdio: ["pipe", "pipe", "ignore"],
    maxBuffer: 16 * 1024 * 1024,
  });
  return powershellAnswer(out);
}

/**
 * One argument on a Windows command line, as a program built with Microsoft's C runtime (Node
 * among them) reads it back: quoted when it has a space, a tab or a quote, with the backslashes
 * before a quote, and at the end, doubled. Never run through cmd.exe, which reads `%` and `^` too.
 */
export function windowsArg(s: string): string {
  if (/[\0\r\n]/.test(s))
    throw new Error("A word on a Windows command line cannot hold a line break.");
  if (s !== "" && !/[\s"]/.test(s)) return s;
  let out = '"';
  let slashes = 0;
  for (const c of s) {
    if (c === "\\") {
      slashes++;
      continue;
    }
    if (c === '"') {
      out += "\\".repeat(slashes * 2 + 1);
      out += '"';
    } else out += "\\".repeat(slashes) + c;
    slashes = 0;
  }
  return `${out}${"\\".repeat(slashes * 2)}"`;
}

/** A command line from its words, each as `windowsArg` gives it. */
export const windowsCommandLine = (words: string[]) => words.map(windowsArg).join(" ");
