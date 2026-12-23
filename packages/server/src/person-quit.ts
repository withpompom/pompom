// The user's Quit of the Dock app, kept until the next login or until they open Pompom
// (docs/dock-steps4-6-plan.md, 6.1; card 4). Stop's and uninstall's quit are not this: they stay in
// the server's memory as before. The record names the login it belongs to by the `loginwindow`
// running as this user (its process id and start time): another login has another, so the Quit
// lapses with it. A login that cannot be read is not a new one: the Quit is kept. It lapses only on
// a verified change. Not a boundary: any program running as this user can open Pompom, and that
// counts as opening it; the record only keeps a restart, an update or a crash from bringing back a
// tile the user quit. Kept in its own file beside `window-state.json` (machine state).

import { execFile } from "node:child_process";
import { closeSync, constants, fstatSync, mkdirSync, openSync, readSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { platform, writeAtomic } from "@pompom/core";
import { processStart } from "./window-retiring.ts";

export const PERSON_QUIT_FILE = "window-quit.json";
const MOST = 1024;

/** A login, by its `loginwindow`'s process id and start time; "unknown" when it cannot be read. */
export type Login = { pid: number; started: string } | "unknown";

/**
 * The process id of this user's one `loginwindow` in `ps -axo pid=,uid=,comm=` output; undefined
 * for none, or more than one (not a login that can be named). Another user's is never theirs.
 */
export function loginwindowOf(ps: string, uid: number): number | undefined {
  const mine = ps
    .split("\n")
    .map((l) => /^\s*(\d+)\s+(\d+)\s+(.*)$/.exec(l))
    .filter((m): m is RegExpExecArray => m !== null)
    .filter((m) => Number(m[2]) === uid && /(^|\/)loginwindow$/.test((m[3] ?? "").trim()))
    .map((m) => Number(m[1]));
  return mine.length === 1 ? mine[0] : undefined;
}

/** This user's `loginwindow`, read with `ps` as a child, never blocking the server. */
export function currentLogin(): Promise<Login> {
  if (platform().system !== "darwin" || typeof process.getuid !== "function")
    return Promise.resolve("unknown");
  const uid = process.getuid();
  return new Promise((resolve) => {
    execFile(
      "/bin/ps",
      ["-axo", "pid=,uid=,comm="],
      { env: { LC_ALL: "C" }, timeout: 5_000, encoding: "utf8", maxBuffer: 4 * 1024 * 1024 },
      (error, stdout) => {
        if (error) return resolve("unknown");
        const pid = loginwindowOf(String(stdout), uid);
        if (pid === undefined) return resolve("unknown");
        void processStart(pid).then(
          (s) => resolve(s.kind === "found" ? { pid, started: s.started } : "unknown"),
          () => resolve("unknown"),
        );
      },
    );
  });
}

interface Record {
  v: 1;
  /** The login the Quit belongs to, or null when it could not be read then. */
  login: { pid: number; started: string } | null;
  at: number;
}

function readRecord(path: string): Record | undefined {
  let fd: number;
  try {
    fd = openSync(
      path,
      constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0),
    );
  } catch {
    return undefined;
  }
  try {
    const st = fstatSync(fd);
    if (!st.isFile() || st.size > MOST) return undefined;
    const buf = Buffer.alloc(MOST + 1);
    const n = readSync(fd, buf, 0, buf.length, 0);
    if (n > MOST) return undefined;
    const r = JSON.parse(buf.subarray(0, n).toString("utf8")) as Partial<Record>;
    if (r?.v !== 1 || typeof r.at !== "number") return undefined;
    const l = r.login;
    if (l === null) return { v: 1, login: null, at: r.at };
    if (
      typeof l === "object" &&
      Number.isSafeInteger(l?.pid) &&
      typeof l?.started === "string" &&
      l.started.length <= 64
    )
      return { v: 1, login: { pid: l.pid, started: l.started }, at: r.at };
    return undefined;
  } catch {
    return undefined;
  } finally {
    closeSync(fd);
  }
}

export interface PersonQuitOptions {
  login?: () => Promise<Login>;
  now?: () => number;
  log?: (line: string) => void;
}

export class PersonQuit {
  readonly #path: string | undefined;
  readonly #login: () => Promise<Login>;
  readonly #o: PersonQuitOptions;
  /** Counted on by each `clear`: a `record` still reading the login when the user opens Pompom writes nothing. */
  #cleared = 0;

  /** `machine` is the folder of this computer's own state; none keeps nothing (tests, the CLI). */
  constructor(machine: string | undefined, o: PersonQuitOptions = {}) {
    this.#path = machine ? join(machine, PERSON_QUIT_FILE) : undefined;
    this.#login = o.login ?? currentLogin;
    this.#o = o;
  }

  /** The user quit the copy: kept for this login. */
  async record(): Promise<void> {
    if (!this.#path) return;
    const cleared = this.#cleared;
    const login = await this.#login().catch((): Login => "unknown");
    if (cleared !== this.#cleared) return;
    const r: Record = {
      v: 1,
      login: login === "unknown" ? null : login,
      at: (this.#o.now ?? Date.now)(),
    };
    try {
      mkdirSync(dirname(this.#path), { recursive: true, mode: 0o700 });
      writeAtomic(this.#path, `${JSON.stringify(r)}\n`, 0o600);
    } catch {
      this.#o.log?.("The Dock app's Quit could not be kept; a restart may bring it back.");
    }
  }

  /**
   * Whether a Quit of the user's holds now: kept for this login, or for a login that cannot be
   * told from this one. A verified other login lets it go (and the record with it).
   */
  async holds(): Promise<boolean> {
    if (!this.#path) return false;
    const r = readRecord(this.#path);
    if (!r) return false;
    if (!r.login) return true;
    const now = await this.#login().catch((): Login => "unknown");
    if (now === "unknown") return true;
    if (now.pid === r.login.pid && now.started === r.login.started) return true;
    this.clear();
    return false;
  }

  /** The user opened Pompom: the Quit is over. */
  clear(): void {
    this.#cleared++;
    if (!this.#path) return;
    try {
      rmSync(this.#path, { force: true });
    } catch {
      // Gone already, or not removable: the next login lets it go.
    }
  }
}
