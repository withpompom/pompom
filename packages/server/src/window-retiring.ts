// The window copy being retired (docs/dock-steps4-6-plan.md, 4.6). A copy come back after a restart
// and told `retire` at its hello (another window version, after an update) keeps its windows until
// the user closes them, however long that takes, and no new copy may start beside it: two copies
// would be two Dock tiles. The record keeps that wait across a server restart. It names the copy's
// process by its id and its start time, taken when the copy was adopted (never after it may have
// gone), so a process id reused by another program never holds a start back. Written to the vault's
// cache, a file only this person can read; anything unreadable is no record. A start time that
// cannot be read at the moment (`ps` failing or slow) holds, and is asked again: only the process
// gone, or another start time, lets the wait end.
import { execFile } from "node:child_process";
import { readFileSync, rmSync } from "node:fs";
import { platform, writePrivateFile } from "@pompom/core";

/** The record: the copy's process, its start time as `ps` gives it (if found), and when written. */
export interface Retiring {
  pid: number;
  started?: string;
  at: number;
}

/** A process's start time: found, no such process, or `ps` could not say. */
export type StartTime = { kind: "found"; started: string } | { kind: "none" } | { kind: "failed" };

/** How long a record with no start time holds starts back, at most, from when it was written. */
export const NO_START_TIME_CAP_MS = 10 * 60_000;

/**
 * A process's start time as `ps -o lstart=` gives it, in the C locale and UTC so the same process
 * reads alike from any server, whatever its language or the Mac's time zone (Claude review). Never
 * blocks the server: `ps` runs as a child.
 */
export function processStart(pid: number): Promise<StartTime> {
  if (platform().system === "win32") return Promise.resolve({ kind: "failed" });
  return new Promise((resolve) => {
    execFile(
      "/bin/ps",
      ["-o", "lstart=", "-p", String(pid)],
      { env: { LC_ALL: "C", TZ: "UTC0" }, timeout: 5_000, encoding: "utf8" },
      (error, stdout) => {
        const out = String(stdout ?? "").trim();
        if (!error && out.length > 0 && out.length <= 64)
          return resolve({ kind: "found", started: out });
        // `ps -p` of no such process says nothing and exits 1; anything else is a failure.
        const code = (error as { code?: unknown } | null)?.code;
        if (error && code === 1 && out.length === 0) return resolve({ kind: "none" });
        resolve({ kind: "failed" });
      },
    );
  });
}

/** Whether process `pid` is there (it may be another's: the start time tells). */
export function processAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

export class RetiringRecord {
  readonly #path: string;
  readonly #startOf: (pid: number) => Promise<StartTime>;
  readonly #now: () => number;

  /** `path` is in the vault's cache; `startOf` and `now` are for tests. */
  constructor(
    path: string,
    o: { startOf?: (pid: number) => Promise<StartTime>; now?: () => number } = {},
  ) {
    this.#path = path;
    this.#startOf = o.startOf ?? processStart;
    this.#now = o.now ?? Date.now;
  }

  /** The start time of `pid`, as this record reads them. */
  startOf(pid: number): Promise<StartTime> {
    return this.#startOf(pid);
  }

  /** The record, checked: anything else (missing, damaged, written by hand) is none. */
  read(): Retiring | undefined {
    let x: unknown;
    try {
      const text = readFileSync(this.#path, "utf8");
      if (text.length > 512) return undefined;
      x = JSON.parse(text);
    } catch {
      return undefined;
    }
    if (typeof x !== "object" || x === null || Array.isArray(x)) return undefined;
    const o = x as Record<string, unknown>;
    const keys = Object.keys(o).sort().join();
    if (keys !== "at,pid" && keys !== "at,pid,started") return undefined;
    if (!Number.isSafeInteger(o.pid) || (o.pid as number) <= 1) return undefined;
    if (typeof o.at !== "number" || !Number.isFinite(o.at)) return undefined;
    if (o.started !== undefined && (typeof o.started !== "string" || o.started.length > 64))
      return undefined;
    return {
      pid: o.pid as number,
      at: o.at,
      ...(typeof o.started === "string" ? { started: o.started } : {}),
    };
  }

  /** The copy is retiring: written at once, before it is told (throws when it cannot be). */
  write(copy: { pid: number; started?: string }): Retiring {
    const record: Retiring = {
      pid: copy.pid,
      at: this.#now(),
      ...(copy.started ? { started: copy.started } : {}),
    };
    writePrivateFile(this.#path, JSON.stringify(record));
    return record;
  }

  clear(): void {
    rmSync(this.#path, { force: true });
  }

  /** Whether the record on disk holds starts back (`holdsFor`). */
  async holds(): Promise<boolean> {
    const r = this.read();
    return r ? this.holdsFor(r) : false;
  }

  /**
   * Whether `r` holds starts back: its process is there with the start time written, or `ps`
   * cannot say just now. With no start time written, while its process id is there, for
   * NO_START_TIME_CAP_MS at most.
   */
  async holdsFor(r: Retiring): Promise<boolean> {
    if (!processAlive(r.pid)) return false;
    if (r.started === undefined) {
      const age = this.#now() - r.at;
      return age >= -60_000 && age < NO_START_TIME_CAP_MS;
    }
    const now = await this.#startOf(r.pid);
    if (now.kind === "failed") return true;
    return now.kind === "found" && now.started === r.started;
  }
}
