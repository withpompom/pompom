// A version that will not start goes back by itself (docs/update-resilience-plan.md, 2.1).
//
// Before `current` moves, the updater writes `update-trial` in the install folder: three lines, a
// number unique to this move, the version moved from, the version moved to. The login service's
// keeper (launcher.ts, systemd.ts, windows-run.ts) counts each start of the version on trial in a
// file of its own beside it (`update-count-<id>-<service>`), only while `current` leads to `to`
// and nothing has proven it. At four starts with nothing proven it starts `versions/<from>`
// instead and leaves a marker (`update-back-<id>`); the keeper never moves `current`. The earlier
// version's server sees the marker and finishes going back under the install lock (finishGoingBack).
// A server the login service started proves its version after ten minutes of serving
// (`update-proven-<id>`), and the counting stops.
import { randomBytes } from "node:crypto";
import { readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { NOT_THE_VERSION } from "./not-the-version.ts";
import { currentName, type Install } from "./stage.ts";

export { notTheVersion } from "./not-the-version.ts";

export const TRIAL_FILE = "update-trial";
/** The start count a keeper keeps, the server's to set back after a fault that is not the version's. */
export const TRIAL_COUNT_VARIABLE = "POMPOM_TRIAL_COUNT";
/** Starts a version on trial gets before its keeper starts the version before it. */
export const TRIAL_STARTS = 4;
/** How long a server the login service started serves before its version counts as proven. */
export const PROVEN_AFTER_MS = 10 * 60 * 1000;

export interface Trial {
  id: string;
  from: string;
  to: string;
}

/** A version's name as the keepers accept it: nothing a shell or a path could read otherwise. */
export const VERSION_NAME = /^[0-9A-Za-z][0-9A-Za-z.+-]{0,63}$/;
const ID = /^[0-9a-f]{16}$/;

/** The trial in the install folder, or undefined when there is none or it is not whole. */
export function readTrial(install: Install): Trial | undefined {
  let text: string;
  try {
    text = readFileSync(join(install.data, TRIAL_FILE), "utf8");
  } catch {
    return undefined;
  }
  const [id, from, to] = text.split(/\r?\n/);
  if (!id || !from || !to || !ID.test(id) || !VERSION_NAME.test(from) || !VERSION_NAME.test(to))
    return undefined;
  return { id, from, to };
}

/** Pompom's trial files, other than the trial itself: counts, markers and proofs. */
const TRIAL_PART = /^update-(count|back|proven)-([0-9a-f]{16})(-.*)?$/;

/**
 * Written under the install lock just before `current` moves; throws, and nothing moves, if it
 * cannot be written. A later move starts afresh: the earlier trial's counts, markers and proofs go.
 */
export function writeTrial(install: Install, from: string, to: string): Trial {
  if (!VERSION_NAME.test(from) || !VERSION_NAME.test(to))
    throw new Error(`A version's name the keeper cannot read: ${from} to ${to}.`);
  const trial = { id: randomBytes(8).toString("hex"), from, to };
  const path = join(install.data, TRIAL_FILE);
  const tmp = `${path}.${process.pid}.tmp`;
  writeFileSync(tmp, `${trial.id}\n${from}\n${to}\n`, { mode: 0o600, flush: true });
  renameSync(tmp, path);
  clearTrialParts(install, trial.id);
  return trial;
}

/** The counts, markers and proofs of every trial but `keep`, removed quietly. */
function clearTrialParts(install: Install, keep?: string): void {
  let names: string[];
  try {
    names = readdirSync(install.data);
  } catch {
    return;
  }
  for (const name of names) {
    const m = TRIAL_PART.exec(name);
    if (m && m[2] !== keep) rmSync(join(install.data, name), { force: true });
  }
}

/**
 * This version proven by ten minutes of serving, if it is the one on trial and `current` leads to
 * it. Only a server the login service started calls this. Returns whether it proved it.
 */
export function proveTrial(install: Install, version: string): boolean {
  const trial = readTrial(install);
  if (!trial || trial.to !== version || currentName(install) !== version) return false;
  writeFileSync(join(install.data, `update-proven-${trial.id}`), "", { mode: 0o600 });
  return true;
}

/** The trial a keeper went back from, if its marker is there and the trial is still the same. */
export function wentBackFrom(install: Install): Trial | undefined {
  const trial = readTrial(install);
  if (!trial) return undefined;
  try {
    readFileSync(join(install.data, `update-back-${trial.id}`));
  } catch {
    return undefined;
  }
  return trial;
}

/**
 * The trial ended: its file first, so no keeper counts by it any more, then every count, marker and
 * proof. Once a going back is finished, and whenever the install script moves `current`, so a
 * version installed again by hand is never sent back by the counts of its last trial (Claude review).
 */
export function endTrial(install: Install): void {
  rmSync(join(install.data, TRIAL_FILE), { force: true });
  clearTrialParts(install);
}

/** Whether this trial's version was proven by ten minutes of serving. */
export function trialProven(install: Install, trial: Trial): boolean {
  try {
    readFileSync(join(install.data, `update-proven-${trial.id}`));
    return true;
  } catch {
    return false;
  }
}

/** The marker taken away, once `current` leads to the version gone back to. */
export function clearWentBack(install: Install, trial: Trial): void {
  rmSync(join(install.data, `update-back-${trial.id}`), { force: true });
}

/** A count file's number moved by `by`, never below none; quietly left as it is if it cannot be. */
function addToCount(file: string, by: number): void {
  try {
    let n = 0;
    try {
      n = Number.parseInt(readFileSync(file, "utf8"), 10);
    } catch {
      // No count yet: none.
    }
    if (!Number.isFinite(n) || n < 0) n = 0;
    writeFileSync(file, `${Math.max(0, n + by)}\n`);
  } catch {
    // The count stays; at worst a good version is skipped once, and the next one comes as usual.
  }
}

/**
 * This start of a version on trial, as the keeper counted it (`POMPOM_TRIAL_COUNT`). Only this
 * start's own one is ever taken back, never the starts before it (ultrareview), so a forgiven
 * start never hides a real failure counted earlier.
 */
export class StartCount {
  #state: "counted" | "settled" | "done" = "counted";
  readonly file: string;

  private constructor(file: string) {
    this.file = file;
  }

  /** This start's count, if the keeper named one. */
  static of(env: NodeJS.ProcessEnv = process.env): StartCount | undefined {
    const file = countFile(env);
    return file ? new StartCount(file) : undefined;
  }

  /**
   * Not a failed start, for good: it stopped for a cause that is not the version's (the port
   * held, no vault, the disk full), or normally (the user stopped Pompom, or it restarts as
   * asked), so stopping a new version a few times never sends it back.
   */
  takeBack(): void {
    if (this.#state === "counted") addToCount(this.file, -1);
    this.#state = "done";
  }

  /**
   * Serving for a while (SETTLED_AFTER_MS): this start is taken back for now, so a session ended
   * by signing out or shutting down, which ends the server with no signal on Windows, is not
   * counted against the version (ultrareview). Counted again if the server then fails (`failed`).
   */
  settle(): void {
    if (this.#state !== "counted") return;
    addToCount(this.file, -1);
    this.#state = "settled";
  }

  /** The server ended with an error after it settled: the start counts again. */
  failed(): void {
    if (this.#state !== "settled") return;
    addToCount(this.file, 1);
    this.#state = "counted";
  }
}

/** How long a start serves before it is taken back for now (StartCount.settle). */
export const SETTLED_AFTER_MS = 60 * 1000;

/** This start taken back for good (StartCount.takeBack), for the command's own `noVault`. */
export function takeBackStart(env: NodeJS.ProcessEnv = process.env): void {
  StartCount.of(env)?.takeBack();
}

/** The count file the keeper named for this start, if it is one. */
function countFile(env: NodeJS.ProcessEnv): string | undefined {
  const count = env[TRIAL_COUNT_VARIABLE];
  return count && /[\\/]update-count-[0-9a-f]{16}-[^\\/]+$/.test(count) ? count : undefined;
}

/** Whether an error that stops a start is one of the faults that are not the version's. */
export function notTheVersions(error: unknown): boolean {
  // Through its causes, a few deep: Pompom's own errors keep the system's as their cause.
  for (let e = error, n = 0; e && n < 5; e = (e as { cause?: unknown }).cause, n++) {
    // Pompom's own word for a fault of this computer that carries no system code (the port held
    // for the login service, the vault open in another process; ultrareview).
    if ((e as { [NOT_THE_VERSION]?: unknown })[NOT_THE_VERSION] === true) return true;
    const code = (e as { code?: unknown }).code;
    // SQLite says a full disk its own way (better-sqlite3's code), as the index or a lock file meets it.
    if (code === "EADDRINUSE" || code === "ENOSPC" || code === "EDQUOT" || code === "SQLITE_FULL")
      return true;
  }
  return false;
}

/**
 * The keepers' shell lines (macOS and Linux): run with the program to start in "$1" and the
 * service's own name in "$svc". Counts a start of the version on trial, or, at four starts with
 * nothing proven, starts the version before it instead and leaves the marker. Never moves
 * `current`, never takes the lock. Anything it cannot read leaves the start as it was.
 */
export const KEEPER_TRIAL = `# A version that will not start goes back by itself.
t=$1 m=0
while [ -L "$t" ] && [ $m -lt 16 ]; do
  l=$(readlink "$t")
  case $l in /*) t=$l ;; *) t=\${t%/*}/$l ;; esac
  m=$((m + 1))
done
case $t in */current/bin/pompom) d=\${t%/current/bin/pompom} ;; *) d= ;; esac
if [ -n "$d" ] && [ -f "$d/${TRIAL_FILE}" ]; then
  { read -r id; read -r from; read -r to; } < "$d/${TRIAL_FILE}"
  c=$(readlink "$d/current" 2>/dev/null)
  c=\${c%/}
  case "$id:$from:$to" in
    *[!0-9A-Za-z.+:-]*) ;;
    *)
      if [ \${#id} -eq 16 ] && [ -n "$from" ] && [ -n "$to" ] && [ "\${c##*/}" = "$to" ] && [ ! -e "$d/update-proven-$id" ]; then
        f="$d/update-count-$id-$svc"
        k=$(cat "$f" 2>/dev/null)
        case $k in '' | *[!0-9]*) k=0 ;; esac
        if [ "$k" -ge ${TRIAL_STARTS} ] && [ -x "$d/versions/$from/bin/pompom" ]; then
          echo "Pompom $to did not start ${TRIAL_STARTS} times, so the keeper starts $from." >&2
          : > "$d/update-back-$id"
          shift
          set -- "$d/versions/$from/bin/pompom" "$@"
        else
          echo $((k + 1)) > "$f"
          ${TRIAL_COUNT_VARIABLE}=$f
          export ${TRIAL_COUNT_VARIABLE}
        fi
      fi
      ;;
  esac
fi`;
