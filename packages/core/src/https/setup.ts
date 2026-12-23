// "Give Pompom a safe address" (docs/windows-https-plan.md, section 4, decision W2): a Windows
// install that updated itself in the background has no terminal to move from, so the button opens
// one. The window runs exactly `pompom open` for this notebook through the stable launcher, which
// is the terminal's move with everything it does; nothing from the request reaches it. At most one
// such window at a time and three a day, counted in the machine folder (shared by every notebook's
// server, kept across restarts). The window is started on its own, never as a child a restart of
// the server would end.
import { existsSync, readFileSync } from "node:fs";
import { join, win32 } from "node:path";
import { makePrivateDir, writePrivateFile } from "../platform/private.ts";
import { powershell, powershellPath } from "../platform/windows-programs.ts";
import { HttpsBusy, readHttpsFile, withHttpsLock } from "./state.ts";

/** What Settings and Today show: the button, the button to finish, the words for one by hand. */
export type SafeAddressOffer = "offer" | "finish" | "by hand";

/**
 * Whether this server offers the button: only on Windows, only by a server its keeper started (one
 * started by hand would end at the move and not come back, so it says to run pompom open), and
 * only while `https.json` says plain, keyed or trusted (a move whose gate refused: "Finish").
 * Nothing once moved or blocked (section 5), or while no file says (a first setup moves at init).
 */
export function safeAddressOffer(o: {
  system: string;
  machine: string;
  byService: boolean;
}): SafeAddressOffer | undefined {
  if (o.system !== "win32") return undefined;
  const file = readHttpsFile(o.machine);
  if (typeof file === "string") return undefined;
  if (file.state !== "plain" && file.state !== "keyed" && file.state !== "trusted")
    return undefined;
  if (!o.byService) return "by hand";
  return file.state === "plain" ? "offer" : "finish";
}

/** The record of windows opened: the one open now, and today's count. */
interface SetupRecord {
  day: string;
  opened: number;
  /** The window open now, by process number and start, until it has ended. */
  window?: { pid: number; started: number };
}

export const SETUP_RECORD = "https-setup.json";
/**
 * Today's quiet line put away with Not now: a file of its own in the machine folder (not the
 * vault), so it and the windows' record never write over each other (Codex, step 6).
 */
export const NOT_NOW_RECORD = "https-setup-not-now";
export const MOST_A_DAY = 3;

const dayOf = (now: number) => new Date(now).toISOString().slice(0, 10);

function readRecord(machine: string, now: number): SetupRecord {
  try {
    const r = JSON.parse(readFileSync(join(machine, SETUP_RECORD), "utf8")) as Partial<SetupRecord>;
    if (r.day !== dayOf(now) || typeof r.opened !== "number") return { day: dayOf(now), opened: 0 };
    const w = r.window;
    return {
      day: r.day,
      opened: Math.max(0, Math.floor(r.opened)),
      ...(w && typeof w.pid === "number" && typeof w.started === "number"
        ? { window: { pid: w.pid, started: w.started } }
        : {}),
    };
  } catch {
    return { day: dayOf(now), opened: 0 };
  }
}

function writeRecord(machine: string, r: SetupRecord) {
  makePrivateDir(machine);
  writePrivateFile(join(machine, SETUP_RECORD), `${JSON.stringify(r)}\n`);
}

/** Whether Today's quiet line was put away with Not now. */
export const safeAddressNotNow = (machine: string, _now = Date.now()) =>
  existsSync(join(machine, NOT_NOW_RECORD));

/** Not now on Today's line: kept in the machine folder, so it shows once, whichever notebook. */
export function putSafeAddressAway(machine: string, _now = Date.now()): void {
  makePrivateDir(machine);
  writePrivateFile(join(machine, NOT_NOW_RECORD), "");
}

/**
 * The window's fixed script. It runs the launcher named in its environment, then says Done and
 * closes after ten seconds, but only when `pompom open` ended well and `https.json` says moved
 * (the restart's proof came and the browser was opened); otherwise it stays open with what to do.
 */
export const SETUP_SCRIPT = `$Host.UI.RawUI.WindowTitle = 'Pompom: a safe address'
& $env:POMPOM_LAUNCHER open
$ok = $LASTEXITCODE -eq 0
$moved = $false
try { $moved = (Get-Content -LiteralPath $env:POMPOM_HTTPS_FILE -Raw -Encoding UTF8 | ConvertFrom-Json).state -eq 'moved' } catch { }
if ($ok -and $moved) {
  Write-Host ''
  Write-Host 'Done. Pompom is open at its safe address.'
  Start-Sleep -Seconds 10
} else {
  Write-Host ''
  Write-Host 'Pompom does not have its safe address yet. Run pompom open in PowerShell to try again, or pompom doctor to see why.'
  Read-Host 'Press Return to close this window' | Out-Null
}
`;

/**
 * PowerShell's arguments for the window: interactive (it waits for Return when something is left
 * to do), the fixed script encoded, and nothing read from standard input, which is the window's.
 */
export const SETUP_ARGS = [
  "-NoLogo",
  "-NoProfile",
  "-ExecutionPolicy",
  "Bypass",
  "-EncodedCommand",
  Buffer.from(SETUP_SCRIPT, "utf16le").toString("base64"),
];

export interface SetupWindow {
  machine: string;
  /** This notebook's folder, given to the launcher as POMPOM_VAULT. */
  vault: string;
  /** The stable launcher's fixed path (`%LOCALAPPDATA%\Programs\Pompom\pompom.cmd`). */
  launcher: string;
  /** Starts a program on its own, in a new window, with these added to its environment; its number. */
  start?(program: string, args: string[], env: Record<string, string>): Promise<number>;
  alive?(pid: number): boolean;
  now?: number;
  env?: NodeJS.ProcessEnv;
}

export type SetupAnswer =
  | { opened: true }
  | { opened: false; reason: "open already" | "too many" | "failed"; why: string };

/** How long a window is taken for still open: Windows reuses a process's number soon after it ends. */
const WINDOW_MS = 2 * 60 * 60 * 1000;

const OPEN_ALREADY: SetupAnswer = {
  opened: false,
  reason: "open already",
  why: "The window that gives Pompom its safe address is already open: look for it on the taskbar.",
};

/**
 * Opens the window, within its limits; a window that could not be started uses up nothing. Under
 * the HTTPS lock, so two presses at once open one window, and a move under way (the window's own,
 * or a terminal's) is answered as a window already open.
 */
export async function openSetupWindow(o: SetupWindow): Promise<SetupAnswer> {
  try {
    return await withHttpsLock(o.machine, () => openSetupWindowHeld(o), 0);
  } catch (error) {
    if (error instanceof HttpsBusy) return OPEN_ALREADY;
    throw error;
  }
}

async function openSetupWindowHeld(o: SetupWindow): Promise<SetupAnswer> {
  const now = o.now ?? Date.now();
  const alive =
    o.alive ??
    ((pid: number) => {
      try {
        process.kill(pid, 0);
        return true;
      } catch {
        return false;
      }
    });
  const r = readRecord(o.machine, now);
  // Its number alone could be another program's by now: taken for the window only for a while.
  if (r.window && now - r.window.started < WINDOW_MS && alive(r.window.pid)) return OPEN_ALREADY;
  if (r.opened >= MOST_A_DAY)
    return {
      opened: false,
      reason: "too many",
      why: "The window was opened three times today. Run pompom open in PowerShell instead.",
    };
  const env = o.env ?? process.env;
  let pid: number;
  try {
    pid = await (o.start ?? startWindow)(powershellPath(env), SETUP_ARGS, {
      POMPOM_VAULT: o.vault,
      POMPOM_LAUNCHER: o.launcher,
      POMPOM_HTTPS_FILE: win32.join(o.machine, "https.json"),
    });
  } catch {
    return {
      opened: false,
      reason: "failed",
      why: "The window could not be opened. Run pompom open in PowerShell instead.",
    };
  }
  const { window: _w, ...rest } = r;
  writeRecord(o.machine, { ...rest, opened: r.opened + 1, window: { pid, started: now } });
  return { opened: true };
}

/**
 * Windows' own way to open a program in a window of its own: Start-Process, from a hidden
 * PowerShell, which ends at once; the window is not its child, nor the server's, so a restart of
 * the server never ends it. The environment is given as data, never on a command line.
 */
const START_SCRIPT = `foreach ($k in @('POMPOM_VAULT', 'POMPOM_LAUNCHER', 'POMPOM_HTTPS_FILE')) { Set-Item -LiteralPath ("env:" + $k) -Value ([string]$data.env.$k) }
$p = Start-Process -FilePath ([string]$data.program) -ArgumentList @($data.args) -PassThru
Out-Pompom @{ pid = $p.Id }
`;

async function startWindow(
  program: string,
  args: string[],
  env: Record<string, string>,
): Promise<number> {
  const r = await powershell(START_SCRIPT, { program, args, env }, { timeoutMs: 20_000 });
  const pid = (r.answer as { pid?: unknown } | null)?.pid;
  if (r.code !== 0 || typeof pid !== "number") throw new Error("The window could not be opened.");
  return pid;
}
