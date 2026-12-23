// On this Mac's guarded folders (docs/markdown-reader-plan.md, "Finding and choosing files from
// Pompom", 1, "When Spotlight leaves out Documents, Desktop and Downloads"). Spotlight asked by a
// program macOS has not allowed those folders leaves their matches out without a word, and asks
// nothing when asked across the home folder (the test account's spike, 4 November 2026). But asked
// about one guarded folder alone (`mdfind -onlyin ~/Documents`), macOS asks the user about it in Pompom's
// name, unbidden, as the first search goes (on the test account, 4 November 2026). So nothing
// inside these folders is looked at until the user presses the button, Spotlight included: a folder is
// named until the server has read it once. The button reads each folder never asked about, which
// is what makes macOS ask; once macOS has asked about every folder named, a press reads them again
// (macOS asks nothing), so one turned on since in System Settings stops being named, and opens
// System Settings at Files and Folders only for those still refused.
import { execFile } from "node:child_process";
import { mkdirSync, readFileSync, realpathSync, statSync } from "node:fs";
import { readdir } from "node:fs/promises";
import { dirname, join } from "node:path";
import { writeGrantsFile } from "../privacy/grants.ts";

/** The three folders macOS guards in the home folder that Spotlight leaves out. */
export const GUARDED_FOLDERS = ["Documents", "Desktop", "Downloads"] as const;
export type GuardedFolder = (typeof GUARDED_FOLDERS)[number];

/** How long a read again may take before macOS is taken to be asking after all. */
export const READ_AGAIN_MS = 2000;
/** How long macOS's question may wait for the user before the button gives up waiting. */
export const ASK_TIMEOUT_MS = 120_000;

/** System Settings at Privacy & Security, Files and Folders: a fixed address, nothing else. */
export const FILES_AND_FOLDERS =
  "x-apple.systempreferences:com.apple.preference.security?Privacy_FilesAndFolders";

/** What this Mac remembers (the machine folder, rule 2): which folders macOS was asked about, and what read. */
export interface GuardedState {
  v: 1;
  /** The folders the button made macOS ask about; macOS asks only once per folder. */
  asked?: GuardedFolder[];
  /**
   * Folders the server could read when the button tried: allowed, even if Spotlight finds nothing
   * in them. Not read again by itself: after a reset of macOS's answers a read would ask the user
   * without a press, so a folder turned off later in System Settings is not named (Claude review).
   */
  readable?: GuardedFolder[];
  /**
   * The program macOS asked about (the server's Node, its real path): macOS keeps its answers by
   * program, so a record made for another one (a Node update moved it) counts as nothing asked,
   * so a press reads (and macOS may ask) rather than opening System Settings (Claude review).
   */
  by?: string;
}

const isFolderName = (n: unknown): n is GuardedFolder =>
  (GUARDED_FOLDERS as readonly unknown[]).includes(n);

/**
 * The state file, or none: a file Pompom did not write counts as nothing asked, and so does one
 * made for another program than `program` when it is given.
 */
export function readGuardedState(path: string, program?: string): GuardedState {
  try {
    const raw = JSON.parse(readFileSync(path, "utf8")) as GuardedState;
    if (raw?.v !== 1) throw new Error();
    if (program !== undefined && raw.by !== program) throw new Error();
    return {
      v: 1,
      ...(typeof raw.by === "string" ? { by: raw.by } : {}),
      ...(Array.isArray(raw.asked) ? { asked: raw.asked.filter(isFolderName) } : {}),
      ...(Array.isArray(raw.readable) ? { readable: raw.readable.filter(isFolderName) } : {}),
    };
  } catch {
    return { v: 1 };
  }
}

/**
 * What the section is told: the folders left out, and whether macOS was asked about every one of
 * them already (then the button opens System Settings).
 */
export interface GuardedAnswer {
  leftOut: GuardedFolder[];
  asked: boolean;
  /** macOS's question from a press is still open (past the press's time): the button waits. */
  waiting: boolean;
}

/** What the button did: the folders macOS was asked about, or System Settings opened. */
export interface AllowResult {
  asked: GuardedFolder[];
  settings: boolean;
  leftOut: GuardedFolder[];
}

export interface GuardedOptions {
  home: string;
  /** The state file in the machine folder. */
  statePath: string;
  /** Reads a folder, which is what makes macOS ask; tests give a stand-in. */
  read?: (folder: string) => Promise<unknown>;
  /** Opens System Settings at Files and Folders; tests give a stand-in. */
  openSettings?: () => Promise<void>;
  /** How long a read again may take before macOS is taken to be asking; tests give a short one. */
  timeout?: number;
  /** How long a read waits for macOS's question to be answered; tests give a short one. */
  askTimeout?: number;
  /** The program macOS keeps its answers for: the server's Node; tests give a name. */
  program?: string;
}

/** The server's own Node, as macOS names the program it asks about. */
function realProgram(): string {
  try {
    return realpathSync(process.execPath);
  } catch {
    return process.execPath;
  }
}

const openFilesAndFolders = () =>
  new Promise<void>((resolve, reject) =>
    execFile("/usr/bin/open", [FILES_AND_FOLDERS], { timeout: 10_000 }, (e) =>
      e ? reject(e) : resolve(),
    ),
  );

/**
 * The guarded folders for the whole server: which the server has not read yet, and the button:
 * macOS asked about each folder once, then a read again, then System Settings.
 */
export class GuardedFolders {
  readonly #o: Required<GuardedOptions>;
  #allowing: Promise<AllowResult> | undefined;
  /** Folders asked about in this run, kept also when the state file cannot be written (Claude review). */
  readonly #askedNow = new Set<GuardedFolder>();
  /** Folders read in this run, kept also when the state file cannot be written (Codex review). */
  readonly #readableNow = new Set<GuardedFolder>();
  /** A read macOS has not let finish yet (its question unanswered): no second one starts meanwhile. */
  #reading: Promise<void> | undefined;

  constructor(o: GuardedOptions) {
    this.#o = {
      read: o.read ?? ((folder) => readdir(folder)),
      openSettings: o.openSettings ?? openFilesAndFolders,
      timeout: o.timeout ?? READ_AGAIN_MS,
      askTimeout: o.askTimeout ?? ASK_TIMEOUT_MS,
      home: o.home,
      statePath: o.statePath,
      program: o.program ?? realProgram(),
    };
  }

  /** Set as the server stops: no read or state write starts after it (Codex review). */
  #stopped = false;

  /** Stop anything a press would do next, as the server stops. */
  stop(): void {
    this.#stopped = true;
  }

  /**
   * A read macOS has not let finish yet, past the press's time, or undefined: the page's window
   * limit is held until it settles, so no other window shows over macOS's question (Codex review).
   */
  get waiting(): Promise<void> | undefined {
    return this.#reading;
  }

  #state(): GuardedState {
    return readGuardedState(this.#o.statePath, this.#o.program);
  }

  #asked(): Set<GuardedFolder> {
    return new Set([...(this.#state().asked ?? []), ...this.#askedNow]);
  }

  #save(change: Partial<GuardedState>): void {
    try {
      mkdirSync(dirname(this.#o.statePath), { recursive: true, mode: 0o700 });
      writeGrantsFile(this.#o.statePath, { ...this.#state(), ...change, by: this.#o.program });
    } catch {
      // Not remembered on disk: this run still knows what it asked (#askedNow).
    }
  }

  /** The folders that exist here (looking at a folder itself asks macOS nothing). */
  #present(): GuardedFolder[] {
    return GUARDED_FOLDERS.filter((name) => {
      try {
        return statSync(join(this.#o.home, name)).isDirectory();
      } catch {
        return false;
      }
    });
  }

  /**
   * The folders named now: those here the server has not read. Nothing inside them is looked at,
   * Spotlight included, since Spotlight asked about one alone makes macOS ask (4 November 2026).
   */
  async leftOut(): Promise<GuardedAnswer> {
    if (this.#stopped) return { leftOut: [], asked: true, waiting: false };
    const readable = new Set([...(this.#state().readable ?? []), ...this.#readableNow]);
    const leftOut = this.#present().filter((name) => !readable.has(name));
    const asked = this.#asked();
    return {
      leftOut,
      asked: leftOut.every((name) => asked.has(name)),
      waiting: this.#reading !== undefined,
    };
  }

  /**
   * The button: read each folder left out that macOS has not been asked about, so macOS asks the user
   * about it in Pompom's name, and remember it was asked and whether it could be read. When every
   * folder left out was asked about already, open System Settings at Files and Folders, where macOS
   * keeps the answers (it lists only folders it asked about). One press at a time.
   */
  allow(): Promise<AllowResult> {
    this.#allowing ??= this.#allow().finally(() => {
      this.#allowing = undefined;
    });
    return this.#allowing;
  }

  /** A folder the server could read, remembered so it is no longer named. */
  #markReadable(name: GuardedFolder): void {
    if (this.#stopped) return;
    this.#readableNow.add(name);
    this.#save({
      readable: GUARDED_FOLDERS.filter(
        (n) => n === name || (this.#state().readable ?? []).includes(n),
      ),
    });
  }

  async #allow(): Promise<AllowResult> {
    const nothing = (leftOut: GuardedFolder[]) => ({ asked: [], settings: false, leftOut });
    const { leftOut } = await this.leftOut();
    if (leftOut.length === 0 || this.#stopped) return nothing(leftOut);
    // macOS's question from an earlier press still open: it is answered there first, before
    // another question or System Settings (Codex review).
    if (this.#reading) return nothing(leftOut);
    const before = this.#asked();
    const asking = leftOut.filter((name) => !before.has(name));
    if (asking.length === 0) {
      // macOS asked about each already, so a read asks nothing: one allowed since (in System
      // Settings, or a folder Spotlight finds nothing in) is remembered as readable, and System
      // Settings opens only for those still refused.
      // A read answered late (macOS asking after all, its answers reset) is remembered whenever it
      // ends, and while one is unanswered the page waits and System Settings stays shut.
      const still: GuardedFolder[] = [];
      let unanswered = false;
      for (const name of leftOut) {
        if (this.#stopped) break;
        let settled = false;
        const read = this.#o.read(join(this.#o.home, name)).then(
          () => {
            this.#markReadable(name);
            return true;
          },
          () => false,
        );
        const reading: Promise<void> = read.then(() => {
          settled = true;
          if (this.#reading === reading) this.#reading = undefined;
        });
        this.#reading = reading;
        const ok = await withTimeout(read, this.#o.timeout).catch(() => false);
        if (!settled) {
          unanswered = true;
          still.push(name, ...leftOut.slice(leftOut.indexOf(name) + 1));
          break;
        }
        if (!ok) still.push(name);
      }
      if (this.#stopped || unanswered || still.length === 0) {
        return { asked: [], settings: false, leftOut: still };
      }
      await this.#o.openSettings();
      return { asked: [], settings: true, leftOut: still };
    }
    // One folder at a time: macOS shows its questions one by one, and each unanswered read holds
    // one of Node's few file threads, which saves share (Claude review).
    const asked: GuardedFolder[] = [];
    for (const name of asking) {
      if (this.#stopped) break;
      // Remembered first, so a server stopped while macOS asks never asks again on the next press.
      this.#askedNow.add(name);
      this.#save({ asked: GUARDED_FOLDERS.filter((n) => this.#asked().has(n)) });
      asked.push(name);
      let settled = false;
      // A read that works is remembered whenever it ends, even after the press stopped waiting
      // for it (the user answering macOS late, Codex review).
      const read = this.#o.read(join(this.#o.home, name)).then(
        () => this.#markReadable(name),
        () => {},
      );
      const reading = read.finally(() => {
        settled = true;
        if (this.#reading === reading) this.#reading = undefined;
      });
      this.#reading = reading;
      await withTimeout(reading, this.#o.askTimeout).catch(() => {});
      // Still waiting on macOS past the time: the rest wait for a later press.
      if (!settled) break;
    }
    if (this.#stopped) return { asked, settings: false, leftOut };
    const after = await this.leftOut();
    return { asked, settings: false, leftOut: after.leftOut };
  }
}

function withTimeout<T>(p: Promise<T>, ms: number): Promise<T> {
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error("timed out")), ms);
    t.unref?.();
    p.then(
      (v) => {
        clearTimeout(t);
        resolve(v);
      },
      (e) => {
        clearTimeout(t);
        reject(e);
      },
    );
  });
}
