// The Read process from Node (docs/capture-step5-plan.md, part A, items 1 and 2): Pompom Read, the
// helper inside the Pompom app that reads a picture's words with Apple's Vision in macOS's App
// Sandbox. One process per queue root, started when first wanted and kept for 30 seconds after
// its last job, so a burst does not pay the start each time. One job at a time, at most 4 waiting.
//
// What comes back is checked as step 4 checks its readers' frames: the protocol's version and
// shape, 64 KB a frame, 2 MB and 20,000 lines and codes a picture, 1 MB of text a picture (past it
// the picture is not read in full), boxes between 0 and 1, the parts counted. A job past its 30
// seconds is cancelled; a process that does not answer the cancel within 2 seconds, or that grows
// past 1 GB, or that breaks the protocol, is ended. A job whose process ended is tried once more in
// a new process; a second failure leaves the picture not read.
import { type ChildProcess, spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import {
  constants,
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { type FileHandle, open } from "node:fs/promises";
import { join } from "node:path";
import type { Writable } from "node:stream";
import {
  checkAnswer,
  encodeFrame,
  FRAME_VERSION,
  FrameError,
  FrameReader,
} from "../../helper/frames.ts";
import { appPaths } from "../../macapp/app.ts";
import { inBackgroundBand } from "../../platform/low-priority.ts";
import { platform } from "../../platform/platform.ts";
import { closeOwnFile } from "../../platform/private.ts";
import { residentBytes } from "../pdf/pdf-reader.ts";
import { checkPicture, type NotReadFormat } from "./paddle/check.ts";

export const READ_LIMITS = {
  /**
   * One picture, from its turn to its last frame, where no processor watch works (Windows, or a
   * watch that failed or went stale): past it the picture is hard (`time`).
   */
  pictureMs: 30_000,
  /**
   * One picture's wall clock where the processor watch works (docs/capture-fixes-plan.md, D): the
   * processor judges (`pictureCpuMs`), and a picture still under its processor time at this point
   * was starved, not hard, so it comes back `later`, to be read again.
   */
  pictureWallMs: 120_000,
  /** A processor sample older than this counts as no watch. */
  cpuStaleMs: 3_000,
  /** A cancelled job's answer, at most, before its process is ended. */
  cancelMs: 2_000,
  /** The process is kept this long after its last job. */
  idleMs: 30_000,
  /** Jobs waiting behind the one in hand. */
  waiting: 4,
  /** All of one picture's frames on the wire. */
  bytes: 2 * 1024 * 1024,
  /** Lines and codes of one picture. */
  items: 20_000,
  /** Text of one picture, in UTF-8 bytes; past it the picture is not read in full. */
  text: 1024 * 1024,
  /** The process's resident memory. */
  rssBytes: 1024 * 1024 * 1024,
  /** How often its memory is read while a job is in hand. */
  watchMs: 1_000,
  /** The status call, which may load Vision. */
  statusMs: 15_000,
  /** A status that loads the models too: the first after the machine starts took 8 s on two cores. */
  warmMs: 30_000,
  /**
   * Linux and Windows (a reader whose processor time can be read from outside, `cpu`): one
   * picture's processor time, twice its 30 seconds on two threads less what Node uses idle; past
   * it the process is ended, as one past its memory is (docs/picture-reader-plan.md, step 3).
   */
  pictureCpuMs: 20_000,
  /** The wall's ceiling on the process's whole life (`pompom-wall --cpu`). */
  lifeCpuMs: 600_000,
  /** Starting and loading the models, at most: renewed before a picture could reach the ceiling. */
  startCpuMs: 15_000,
  /** How often its processor time is read while a job is in hand. */
  cpuWatchMs: 200,
  /** A walled reader: the largest picture sent to it (as the reader's own `MOST_BYTES`). */
  fileBytes: 200 * 1024 * 1024,
};
export type ReadLimits = typeof READ_LIMITS;

/** A box as fractions of the picture as shown, origin at the top left: x, y, width, height. */
export type Box = [number, number, number, number];
export interface ReadLine {
  text: string;
  box: Box;
  confidence: number;
  /** The text as recognised, where a number's letters were read as digits (the quotation check). */
  raw?: string;
}
export interface ReadCode {
  kind: "qr";
  text: string;
  box: [number, number, number, number];
}

/** Why a picture was not read. */
export type NotRead =
  | "no-reader" // no Pompom Read on this computer
  | "failed" // the process ended or broke the protocol, twice
  | "time" // past its processor time, or its 30 seconds where no processor watch works
  | "later" // starved: the wall clock ran out with its processor time unspent; read again later
  | "too-large" // past 40 megapixels or 200 MB, or its answer past 2 MB
  | "not-a-picture"
  | "cancelled"
  | "busy"
  | "yielded"; // a background picture (a scanned page) stopped for a capture's picture: read again

export type PictureRead =
  | {
      ok: true;
      lines: ReadLine[];
      codes: ReadCode[];
      width: number;
      height: number;
      /** Frames in the file; only the first is read. */
      frames: number;
      /** False when the text passed 1 MB and the rest was left out, or the reader left some out. */
      complete: boolean;
    }
  | {
      ok: false;
      reason: NotRead;
      /** A kind of picture Pompom knows and does not read here, so the card can name it. */
      format?: NotReadFormat;
    };

export interface ReaderOptions {
  /** Pompom Read's program. */
  program: string;
  /** The queue root it may read under (its `jobs/` folder). */
  root: string;
  limits?: Partial<ReadLimits>;
  /** For tests: what starts the process. */
  start?: (program: string, args: string[]) => ChildProcess;
  /** For tests: a process's memory. */
  rss?: (pid: number) => Promise<number | null>;
  /**
   * A process's processor time in milliseconds, read from outside (Linux: `processorMs`). Given,
   * each picture has `pictureCpuMs` and the process is renewed before `lifeCpuMs`.
   */
  cpu?: (pid: number) => Promise<number | null>;
  /**
   * Windows: the process is the wall's helper, which takes `budget <ms> <id>` on its fourth
   * descriptor (`stdio[3]`), sets the reader's Job to end it past that much processor time, and
   * answers `ok <id>` on the same pipe. Each picture waits for that answer before it is sent, so it
   * never runs under the last one's limit, and `budget 0 <id>` ends the limit after it (Codex).
   */
  budgetPipe?: boolean;
  /**
   * The reader runs inside `pompom-wall` (Linux, Windows), and a takeover of it is planned for:
   * each picture's bytes go over its input, so it never holds a job folder (`read-bytes`); a status
   * answered before any picture is sent is what says the wall stands, so only a refusal before that
   * counts as no wall; it must say whether a reading is whole, and a picture's kind and frames are
   * judged here, from its own bytes, and never on its word.
   */
  walled?: boolean;
  /**
   * Told what the reader last found of itself: well once it has read a picture or loaded its models
   * (a plain status says only that the process started), unwell when it cannot start, does not
   * answer its status, is lost for good, or cannot load its models. A picture's own trouble (too
   * large, past its time) says nothing about the reader.
   */
  onHealth?: (well: boolean) => void;
  /** A process has answered its status: for a walled reader, the wall stands on this machine. */
  onAnswered?: () => void;
}

/** One picture sent to a walled reader, in pieces that fit a frame with room to spare. */
const BYTES_PIECE = 45_000;
/** The wall's helper found no free AppContainer of its own (Windows): try again later. */
const WALL_BUSY = 122;

type ReaderStatus = { version: number; languages: string[]; warmed?: boolean };

/** A reader's own exit codes for "no wall here" (125) and "the wall could not be built" (126). */
const WALL_REFUSED = new Set([125, 126]);
/** The Windows helper's codes for a reader its Job ended: past its processor time, its memory. */
const JOB_ENDED = new Map<number, NotRead>([
  [120, "time"],
  [121, "too-large"],
]);

const isNum = (x: unknown): x is number => typeof x === "number" && Number.isFinite(x);
const inUnit = (x: unknown): x is number => isNum(x) && x >= 0 && x <= 1;
const isBox = (x: unknown): x is Box => Array.isArray(x) && x.length === 4 && x.every(inUnit);

class ProtocolError extends Error {}

interface Pending {
  id: number;
  job: string;
  file: string;
  resolve: (r: PictureRead) => void;
  tries: number;
  /** A scanned page's picture: waits behind every capture's, and gives way to one that comes. */
  background: boolean;
  /** From a private source, known before it is read. */
  privateSource: boolean;
  /** Told each time it is taken from the queue to be read (its turn has come). */
  onStart?: () => void;
  /**
   * Told each time it leaves the reader's hands: answered, or put back in the queue to wait for a
   * new process or its turn again (renewal, a crash's retry), so a caller's clock is paired with
   * `onStart` and never runs while it waits (review round 4).
   */
  onStop?: () => void;
}

/** A caller's hook told, never letting its error reach the reader. */
function told(hook: (() => void) | undefined): void {
  try {
    hook?.();
  } catch {
    // Only the caller's timing: the picture is read whatever it does.
  }
}

/** One process and what it is doing. */
interface Live {
  child: ChildProcess;
  frames: FrameReader;
  ended: boolean;
  /** Its processor time when last read, in milliseconds. */
  cpuMs: number;
  /** When its processor time was last read (Date.now()); 0 before any reading. */
  cpuAt: number;
  /**
   * The latest sample since `cpuAt` failed (a slow or failed `ps`): one such miss is judged on the
   * next sample, never at once; a second in a row is no watch (review nit 2).
   */
  cpuMissed: boolean;
  /** Whether it has sent a frame: a wall that could not be built never gets that far. */
  answered: boolean;
  /** A walled reader: it has answered a status, and no picture had been sent before that. */
  ready: boolean;
  /** Pictures sent to it so far. */
  served: number;
  /** A walled reader: the handshake's status has been sent. */
  shaking: boolean;
  /** A walled reader: it has read a picture from a private source, so no other goes to it. */
  sawPrivate: boolean;
  /** Windows: the helper's acknowledgements awaited, by id; its pipe's text not yet a line. */
  acks: Map<number, () => void>;
  ackText: string;
}

/** The job in hand. */
interface Current {
  p: Pending;
  proc: Live;
  lines: ReadLine[];
  codes: ReadCode[];
  bytes: number;
  text: number;
  parts: number;
  complete: boolean;
  timer: NodeJS.Timeout;
  watch: NodeJS.Timeout;
  cpuWatch: NodeJS.Timeout | null;
  cancelling: NodeJS.Timeout | null;
  why: NotRead | null;
  /** Its picture has gone to the reader, so a cancel must be asked of it. */
  sent: boolean;
  /** Windows: waiting for the helper to say the picture's limit stands. */
  awaitingBudget: boolean;
  /** Processor time when this picture started. */
  base: number | null;
  /** Its wall clock has run on past `pictureMs`, the processor watch judging. */
  extended: boolean;
  /** A processor sample for this picture has been asked for and has not answered yet. */
  sampling: boolean;
  started: number;
  /** A walled reader: the frames in the file, counted here from its own bytes. */
  frames: number | null;
}

let nextId = 1;
const live = new Set<ChildProcess>();

/** Whether a process and its pipes keep this one's event loop alive. */
function hold(proc: Live, on: boolean): void {
  // The fourth is Windows' control pipe to the wall's helper, where there is one.
  const handles = [
    proc.child,
    proc.child.stdin,
    proc.child.stdout,
    proc.child.stdio?.[3],
  ] as unknown as ({ ref?: () => void; unref?: () => void } | null | undefined)[];
  for (const h of handles) (on ? h?.ref : h?.unref)?.call(h);
}
process.once("exit", () => {
  for (const c of live) c.kill("SIGKILL");
});

export class Reader {
  readonly #o: ReaderOptions;
  readonly #limits: ReadLimits;
  #proc: Live | null = null;
  #queue: Pending[] = [];
  #current: Current | null = null;
  #status = new Map<number, { proc: Live; done: (v: ReaderStatus | null) => void }>();
  #idle: NodeJS.Timeout | null = null;
  #closed = false;
  #refused: string | null = null;
  #noWallHere = false;
  /** Walled readers in a row that ended before answering their status. */
  #startFailures = 0;

  constructor(o: ReaderOptions) {
    this.#o = o;
    this.#limits = { ...READ_LIMITS, ...o.limits };
  }

  /** The reader's version and Vision's languages, or null when it could not answer; `warm` loads Vision. */
  status(warm = false): Promise<ReaderStatus | null> {
    if (this.#closed) return Promise.resolve(null);
    const proc = this.#ensure();
    if (!proc) {
      this.#health(false);
      return Promise.resolve(null);
    }
    const id = nextId++;
    return new Promise((resolve) => {
      const timer = setTimeout(
        () => {
          this.#status.delete(id);
          this.#health(false);
          resolve(null);
        },
        warm ? this.#limits.warmMs : this.#limits.statusMs,
      );
      // A status never keeps a terminal command waiting for it.
      timer.unref?.();
      this.#status.set(id, {
        proc,
        done: (v) => {
          clearTimeout(timer);
          if (v) this.#o.onAnswered?.();
          // A plain status says the process started, not that it can read.
          if (!v || warm) this.#health(v !== null && v.warmed !== false);
          resolve(v);
        },
      });
      this.#send(proc, id, "read-status", { warm });
      this.#armIdle();
    });
  }

  /**
   * Why the reader will not start again, or null: its wall could not be built here (exit 125 or
   * 126). Kept for this Reader's life; the status card says it (step 5).
   */
  get refused(): string | null {
    return this.#refused;
  }

  /** The wall said it cannot be built here at all (125), not that a step of it failed (126). */
  get noWallHere(): boolean {
    return this.#noWallHere;
  }

  /** Start the process and load Vision, so the next picture does not pay for it. Never waits. */
  warm(): void {
    void this.status(true);
  }

  /**
   * Read the picture in `<root>/jobs/<file>` (a name `stageJob` gave). Never rejects: a picture
   * that could not be read comes back with why. A `background` picture (a scanned PDF page) waits
   * behind every capture's picture, and one being read is stopped when a capture's picture comes,
   * coming back `yielded`, to be read again: so a screenshot never waits behind a scanned page
   * (docs/capture-step5-plan.md, part A item 4). `privateSource` says the picture is known to be
   * private before it is read (one in the Private folder): a walled reader that has read one is
   * never given another kind, so what a takeover kept of it cannot come back as a public picture's
   * words.
   */
  read(
    file: string,
    o: {
      background?: boolean;
      privateSource?: boolean;
      signal?: AbortSignal;
      /**
       * Told when its turn comes and it is sent to be read, so a caller can time the reading
       * without the wait behind other pictures (capture fixes, review round 3).
       */
      onStart?: () => void;
      /** Told whenever it leaves the reader's hands (answered, or put back to wait again). */
      onStop?: () => void;
    } = {},
  ): Promise<PictureRead> {
    if (o.signal?.aborted) return Promise.resolve({ ok: false, reason: "cancelled" });
    if (this.#closed) return Promise.resolve({ ok: false, reason: "failed" });
    if (this.#queue.length >= this.#limits.waiting)
      return Promise.resolve({ ok: false, reason: "busy" });
    const background = o.background === true;
    return new Promise((resolve) => {
      const job = `job-${randomBytes(6).toString("hex")}`;
      const privateSource = o.privateSource === true;
      const cancel = () => {
        const index = this.#queue.indexOf(p);
        if (index >= 0) {
          this.#queue.splice(index, 1);
          p.resolve({ ok: false, reason: "cancelled" });
        } else if (this.#current?.p === p) this.#cancel("cancelled");
      };
      const p: Pending = {
        id: 0,
        job,
        file,
        resolve: (result) => {
          o.signal?.removeEventListener("abort", cancel);
          resolve(result);
        },
        tries: 0,
        background,
        privateSource,
        ...(o.onStart ? { onStart: o.onStart } : {}),
        ...(o.onStop ? { onStop: o.onStop } : {}),
      };
      o.signal?.addEventListener("abort", cancel, { once: true });
      const at = background ? -1 : this.#queue.findIndex((q) => q.background);
      if (at < 0) this.#queue.push(p);
      else this.#queue.splice(at, 0, p);
      if (!background && this.#current?.p.background) this.#cancel("yielded");
      this.#next();
    });
  }

  /** End the process now; jobs waiting come back not read. */
  close(): void {
    this.#closed = true;
    if (this.#idle) clearTimeout(this.#idle);
    const queued = this.#queue.splice(0);
    for (const p of queued) p.resolve({ ok: false, reason: "cancelled" });
    if (this.#current) this.#finish({ ok: false, reason: "cancelled" });
    this.#end();
  }

  #health(well: boolean): void {
    // A Reader closed says nothing of the one that comes after it.
    if (!this.#closed) this.#o.onHealth?.(well);
  }

  #ensure(): Live | null {
    if (this.#proc && !this.#proc.ended) return this.#proc;
    if (this.#refused || !existsSync(this.#o.program)) return null;
    const start =
      this.#o.start ??
      ((program: string, args: string[]) =>
        // Nothing of this process's environment: a shell's keys never reach the reader (Codex).
        // In the Mac's background band, as when the whole server was (heavy-work-priority-plan.md).
        {
          const how = inBackgroundBand({ command: program, args });
          return spawn(how.command, how.args, { stdio: ["pipe", "pipe", "ignore"], env: {} });
        });
    let child: ChildProcess;
    try {
      child = start(this.#o.program, ["--root", this.#o.root]);
    } catch {
      return null;
    }
    const proc: Live = {
      child,
      frames: new FrameReader(),
      ended: false,
      cpuMs: 0,
      cpuAt: 0,
      cpuMissed: false,
      answered: false,
      ready: false,
      served: 0,
      shaking: false,
      sawPrivate: false,
      acks: new Map(),
      ackText: "",
    };
    live.add(child);
    this.#proc = proc;
    // Held only while a picture is in hand: an idle reader never keeps the CLI from ending.
    hold(proc, false);
    child.on("error", () => this.#lost(proc));
    child.on("close", (code) => this.#lost(proc, code));
    child.stdin?.on("error", () => {});
    const control = child.stdio?.[3] as NodeJS.ReadWriteStream | null | undefined;
    control?.on?.("error", () => {});
    if (this.#o.budgetPipe)
      control?.on?.("data", (chunk: Buffer) => {
        proc.ackText += chunk.toString("latin1");
        for (let at = proc.ackText.indexOf("\n"); at >= 0; at = proc.ackText.indexOf("\n")) {
          const line = proc.ackText.slice(0, at);
          proc.ackText = proc.ackText.slice(at + 1);
          const id = Number(/^ok (\d+)$/.exec(line)?.[1]);
          proc.acks.get(id)?.();
          proc.acks.delete(id);
        }
      });
    child.stdout?.on("data", (chunk: Buffer) => {
      if (proc.ended) return;
      proc.answered = true;
      try {
        for (const frame of proc.frames.push(chunk)) this.#take(checkAnswer(frame));
      } catch (error) {
        if (error instanceof FrameError || error instanceof ProtocolError) this.#broken(proc);
        else throw error;
      }
    });
    return proc;
  }

  #send(
    proc: Live,
    id: number,
    op: "read-picture" | "read-bytes" | "read-status" | "read-cancel",
    fields: Record<string, unknown>,
  ): boolean {
    return proc.child.stdin?.write(encodeFrame({ v: FRAME_VERSION, id, op, fields })) ?? false;
  }

  /** A walled reader's first question: answered, it stands inside its wall. Sent once. */
  #handshake(proc: Live): void {
    if (proc.shaking) return;
    proc.shaking = true;
    const id = nextId++;
    const timer = setTimeout(() => this.#broken(proc), this.#limits.statusMs);
    this.#status.set(id, {
      proc,
      done: (v) => {
        clearTimeout(timer);
        if (proc.ended) return; // #lost says what happens to the jobs waiting
        if (!v) {
          this.#broken(proc);
          return;
        }
        proc.ready = true;
        this.#startFailures = 0;
        this.#o.onAnswered?.();
        hold(proc, false);
        this.#next();
      },
    });
    this.#send(proc, id, "read-status", {});
  }

  #next(): void {
    if (this.#current || this.#closed) return;
    const p = this.#queue[0];
    if (!p) {
      this.#armIdle();
      return;
    }
    if (this.#idle) clearTimeout(this.#idle);
    // What a takeover kept from a private picture never comes back as another picture's words.
    if (this.#o.walled && !p.privateSource && this.#proc?.sawPrivate) this.#end();
    const proc = this.#ensure();
    if (!proc) {
      this.#health(false);
      for (const q of this.#queue.splice(0)) q.resolve({ ok: false, reason: "no-reader" });
      return;
    }
    if (this.#o.walled && !proc.ready) {
      // Nothing is sent until it has answered; it stays first in the queue meanwhile.
      hold(proc, true);
      this.#handshake(proc);
      return;
    }
    this.#queue.shift();
    p.id = nextId++;
    p.tries++;
    told(p.onStart);
    hold(proc, true);
    const timer = setTimeout(() => this.#wall(p, proc, Date.now()), this.#limits.pictureMs);
    const rss = this.#o.rss ?? residentBytes;
    const watch = setInterval(() => {
      const pid = proc.child.pid;
      // Windows: the process held is the wall's helper, whose Job caps the reader's memory.
      if (pid === undefined || this.#o.budgetPipe) return;
      rss(pid).then(
        (bytes) => {
          // Only for this picture: a late answer never ends the process reading the next one.
          if (this.#current?.p !== p || this.#proc !== proc) return;
          if (bytes !== null && bytes > this.#limits.rssBytes) {
            // Past its memory: ended, the picture's own doing, and not tried again.
            p.tries = 2;
            if (this.#current) this.#current.why = "too-large";
            this.#broken(proc);
          }
        },
        () => {},
      );
    }, this.#limits.watchMs);
    const cpu = this.#o.cpu;
    let sampling = false;
    const cpuWatch = cpu
      ? setInterval(() => {
          const pid = proc.child.pid;
          if (this.#current?.extended) this.#wall(p, proc, Date.now());
          if (pid === undefined || sampling || this.#current?.cancelling) return;
          sampling = true;
          if (this.#current?.p === p) this.#current.sampling = true;
          cpu(pid)
            .catch(() => null)
            .then(
              (ms) => {
                sampling = false;
                const c = this.#current;
                if (c?.p !== p || this.#proc !== proc) return;
                c.sampling = false;
                if (ms === null) {
                  // One miss is judged on the next sample (a slow `ps` on a loaded Mac is what
                  // starves the reader in the first place); two in a row are no watch.
                  if (proc.cpuAt > 0 && !proc.cpuMissed) {
                    proc.cpuMissed = true;
                    return;
                  }
                  proc.cpuAt = 0;
                  proc.cpuMissed = false;
                  if (c.extended) this.#wall(p, proc, Date.now());
                  return;
                }
                proc.cpuMissed = false;
                proc.cpuMs = ms;
                proc.cpuAt = Date.now();
                if (c.base === null) c.base = ms;
                else if (ms - c.base > this.#limits.pictureCpuMs) {
                  // Past its processor time: ended, and the picture is not tried again.
                  p.tries = 2;
                  c.why = "time";
                  this.#broken(proc);
                }
              },
              () => {},
            );
        }, this.#limits.cpuWatchMs)
      : null;
    const current: Current = {
      p,
      proc,
      lines: [],
      codes: [],
      bytes: 0,
      text: 0,
      parts: 0,
      complete: true,
      timer,
      watch,
      cpuWatch,
      cancelling: null,
      why: null,
      sent: false,
      awaitingBudget: false,
      base: null,
      extended: false,
      sampling: false,
      started: Date.now(),
      frames: null,
    };
    this.#current = current;
    this.#deliver(current).catch(() => this.#broken(proc));
  }

  /**
   * Everything between a job's turn and its picture reaching the reader, in order: for a walled
   * reader the bytes read and judged here; the processor time so far, for this picture's count and
   * the process's life; Windows' budget, acknowledged; then the picture. Each wait is followed by
   * asking whether the job is still in hand.
   */
  async #deliver(c: Current): Promise<void> {
    const { p, proc } = c;
    const gone = () => this.#current !== c || proc.ended || c.cancelling !== null;
    let bytes: Buffer | null = null;
    if (this.#o.walled) {
      const got = await readStaged(jobsDir(this.#o.root), p.file, this.#limits.fileBytes);
      if (gone()) return;
      if (!got.ok) return this.#finish({ ok: false, reason: got.reason });
      const checked = checkPicture(got.bytes);
      if (!checked.ok) return this.#finish(checked);
      bytes = got.bytes;
      c.frames = checked.frames;
    }
    const cpu = this.#o.cpu;
    if (cpu && proc.child.pid !== undefined) {
      const ms = await cpu(proc.child.pid).catch(() => null);
      if (gone()) return;
      if (ms === null) {
        proc.cpuAt = 0;
        proc.cpuMissed = false;
      }
      if (ms !== null) {
        proc.cpuMissed = false;
        proc.cpuMs = ms;
        proc.cpuAt = Date.now();
        c.base = ms;
        // Near the wall's ceiling on its life: renewed first, so no picture is cut by the ceiling.
        // The Mac's reader has no such ceiling; renewing it there costs one start, rarely.
        const l = this.#limits;
        if (proc.served > 0 && ms > l.lifeCpuMs - l.pictureCpuMs - l.startCpuMs)
          return this.#renew(c);
      }
    }
    if (this.#o.budgetPipe) {
      c.awaitingBudget = true;
      await this.#budget(proc, this.#limits.pictureCpuMs);
      c.awaitingBudget = false;
      if (gone()) return;
    }
    c.sent = true;
    proc.served++;
    if (!bytes) {
      this.#send(proc, p.id, "read-picture", { job: p.job, file: p.file });
      return;
    }
    if (p.privateSource) proc.sawPrivate = true;
    this.#send(proc, p.id, "read-picture", { job: p.job, size: bytes.length });
    for (let at = 0; at < bytes.length; at += BYTES_PIECE) {
      const data = bytes.toString("base64", at, at + BYTES_PIECE);
      if (!this.#send(proc, p.id, "read-bytes", { job: p.job, at, data }) && proc.child.stdin)
        await drained(proc.child.stdin);
      if (gone()) return;
    }
  }

  /** Windows: the helper told a picture's budget; resolved when it says the limit is in place. */
  #budget(proc: Live, ms: number): Promise<void> {
    const id = nextId++;
    return new Promise((resolve) => {
      // A helper that never answers: the picture's own time limit ends the process, which ends this.
      proc.acks.set(id, resolve);
      const pipe = proc.child.stdio?.[3] as NodeJS.WritableStream | null | undefined;
      pipe?.write(`budget ${ms} ${id}\n`);
    });
  }

  /** The job goes back first in the queue and the process is replaced. */
  #renew(c: Current): void {
    this.#clear(c);
    this.#current = null;
    told(c.p.onStop);
    hold(c.proc, false);
    c.p.tries--;
    this.#queue.unshift(c.p);
    this.#end();
    this.#next();
  }

  #clear(c: Current): void {
    clearTimeout(c.timer);
    clearInterval(c.watch);
    if (c.cpuWatch) clearInterval(c.cpuWatch);
    if (c.cancelling) clearTimeout(c.cancelling);
  }

  /**
   * The picture's wall clock ran out (`pictureMs` from its turn). Where the processor watch works
   * (a fresh sample, under the picture's processor time) the processor judges: the clock runs on to
   * `pictureWallMs`, and a picture still under its processor time then was starved by a busy
   * computer, not hard, so it comes back `later`. A missing, failed or stale sample is no watch,
   * and the 30 seconds judge, as before (docs/capture-fixes-plan.md, D).
   */
  #wall(p: Pending, proc: Live, at: number): void {
    const c = this.#current;
    if (!c || c.p !== p || c.proc !== proc || c.cancelling) return;
    const l = this.#limits;
    // A sample missed or still on its way gets one more sample's time before the watch is stale.
    const staleMs = l.cpuStaleMs * (proc.cpuMissed || c.sampling ? 2 : 1);
    const watched =
      this.#o.cpu !== undefined &&
      c.base !== null &&
      proc.cpuAt > 0 &&
      at - proc.cpuAt <= staleMs &&
      proc.cpuMs - c.base <= l.pictureCpuMs;
    if (!watched) {
      this.#cancel("time");
      return;
    }
    const rest = c.started + l.pictureWallMs - at;
    if (rest <= 0) {
      this.#cancel("later");
      return;
    }
    c.extended = true;
    clearTimeout(c.timer);
    // Recheck at sample expiry even when the sampler hangs during the extended interval.
    const freshFor = Math.max(1, proc.cpuAt + staleMs + 1 - at);
    c.timer = setTimeout(() => this.#wall(p, proc, Date.now()), Math.min(rest, freshFor));
  }

  /** Stop the job in hand: asked first, then its process ended if it does not answer. */
  #cancel(why: NotRead): void {
    const c = this.#current;
    const proc = this.#proc;
    if (!c || !proc || c.cancelling) return;
    if (!c.sent) {
      if (c.awaitingBudget) {
        // The helper has not said its limit stands: it is not to be trusted with another picture.
        c.why = why;
        c.p.tries = 2;
        this.#broken(proc);
        return;
      }
      // Not with the reader yet, so there is nothing to ask it to stop.
      this.#finish({ ok: false, reason: why });
      return;
    }
    c.why = why;
    this.#send(proc, nextId++, "read-cancel", { job: c.p.job });
    c.cancelling = setTimeout(() => {
      c.p.tries = 2;
      this.#broken(proc);
    }, this.#limits.cancelMs);
  }

  #take(a: { id: number; ok: boolean; fields: Record<string, unknown> }): void {
    const done = this.#status.get(a.id)?.done;
    if (done) {
      this.#status.delete(a.id);
      const f = a.fields;
      const ok =
        a.ok &&
        Number.isSafeInteger(f.version) &&
        Array.isArray(f.languages) &&
        f.languages.every((x) => typeof x === "string");
      done(
        ok
          ? {
              version: f.version as number,
              languages: f.languages as string[],
              // Sent by a Mac reader asked to warm: whether Vision did load.
              ...(f.warmed === false ? { warmed: false } : {}),
            }
          : null,
      );
      return;
    }
    const c = this.#current;
    if (!c || a.id !== c.p.id) return; // a cancel's own answer, or one from before a restart
    const f = a.fields;
    if (!a.ok) {
      const reason = f.reason;
      // Its models would not load: no fault of this picture's, which is taken again later.
      if (reason === "models" && !c.why) {
        this.#health(false);
        this.#finish({ ok: false, reason: "no-reader" });
        return;
      }
      const known: NotRead[] = ["too-large", "not-a-picture", "cancelled", "busy"];
      const why: NotRead =
        c.why ??
        (typeof reason === "string" && (known as string[]).includes(reason)
          ? (reason as NotRead)
          : "failed");
      this.#finish({ ok: false, reason: why });
      return;
    }
    if (f.done === true) {
      const { width, height, parts, frames, complete } = f;
      if (
        !Number.isSafeInteger(width) ||
        !Number.isSafeInteger(height) ||
        (width as number) <= 0 ||
        (height as number) <= 0 ||
        parts !== c.parts ||
        !Number.isSafeInteger(frames) ||
        (frames as number) < 1 ||
        (complete !== undefined && typeof complete !== "boolean") ||
        (this.#o.walled && complete === undefined)
      )
        throw new ProtocolError("A last frame out of protocol.");
      if (c.why) {
        this.#finish({ ok: false, reason: c.why });
        return;
      }
      this.#health(true);
      this.#finish({
        ok: true,
        lines: c.lines,
        codes: c.codes,
        width: width as number,
        height: height as number,
        // A walled reader's count of frames is not taken: an animated picture read as still would
        // release a private picture's hold (Codex review).
        frames: c.frames ?? (frames as number),
        // A reader that left regions, codes or a payload out says so (Linux and Windows); the
        // Mac's says nothing, and its text past 1 MB is counted here.
        complete: c.complete && complete !== false && (c.frames === null || c.frames === 1),
      });
      return;
    }
    // A part: checked line by line.
    const { part, lines, codes } = f;
    if (part !== c.parts || !Array.isArray(lines) || !Array.isArray(codes))
      throw new ProtocolError("A part out of protocol.");
    c.parts++;
    c.bytes += Buffer.byteLength(JSON.stringify(f), "utf8");
    if (c.bytes > this.#limits.bytes) {
      c.why = "too-large";
      this.#cancel("too-large");
      return;
    }
    if (c.lines.length + c.codes.length + lines.length + codes.length > this.#limits.items) {
      c.why = "too-large";
      this.#cancel("too-large");
      return;
    }
    for (const l of lines as unknown[]) {
      const o = l as Record<string, unknown>;
      if (
        typeof o !== "object" ||
        o === null ||
        typeof o.text !== "string" ||
        !isBox(o.box) ||
        !inUnit(o.confidence) ||
        (o.raw !== undefined && typeof o.raw !== "string")
      )
        throw new ProtocolError("A line out of protocol.");
      const raw = o.raw as string | undefined;
      const size = Buffer.byteLength(o.text, "utf8") + Buffer.byteLength(raw ?? "", "utf8");
      if (c.text + size > this.#limits.text) {
        c.complete = false;
        continue;
      }
      c.text += size;
      c.lines.push({
        text: o.text,
        box: o.box,
        confidence: o.confidence,
        ...(raw !== undefined ? { raw } : {}),
      });
    }
    for (const x of codes as unknown[]) {
      const o = x as Record<string, unknown>;
      if (
        typeof o !== "object" ||
        o === null ||
        o.kind !== "qr" ||
        typeof o.text !== "string" ||
        !isBox(o.box)
      )
        throw new ProtocolError("A code out of protocol.");
      const size = Buffer.byteLength(o.text, "utf8");
      if (c.text + size > this.#limits.text) {
        c.complete = false;
        continue;
      }
      c.text += size;
      c.codes.push({ kind: "qr", text: o.text, box: o.box });
    }
  }

  #finish(r: PictureRead): void {
    const c = this.#current;
    if (!c) return;
    this.#clear(c);
    this.#current = null;
    told(c.p.onStop);
    hold(c.proc, false);
    if (this.#o.budgetPipe && c.sent && !c.proc.ended) {
      const pipe = c.proc.child.stdio?.[3] as NodeJS.WritableStream | null | undefined;
      pipe?.write(`budget 0 ${nextId++}\n`);
    }
    c.p.resolve(r);
    this.#next();
  }

  /** The process broke the protocol, would not stop, or grew too large: ended at once. */
  #broken(proc: Live): void {
    proc.child.kill("SIGKILL");
    this.#lost(proc);
  }

  /** The process ended: the job in hand is tried once more in a new one, or comes back failed. */
  #lost(proc: Live, code?: number | null): void {
    if (proc.ended) return;
    proc.ended = true;
    live.delete(proc.child);
    if (this.#proc === proc) this.#proc = null;
    for (const done of proc.acks.values()) done();
    proc.acks.clear();
    const started = this.#o.walled ? proc.ready : proc.answered;
    if (code != null && WALL_REFUSED.has(code) && !started && !this.#refused) {
      // No wall here: nothing is read, now or later, and every hold stays (rule 9). Only from a
      // process that never answered: a reader that had started and exits so is a crash. A walled
      // reader is sent no picture before it has answered, so a decoder's exit can never say this.
      this.#refused =
        code === 125 ? "no wall can be built on this system" : "the reader's wall failed to start";
      this.#noWallHere = code === 125;
    }
    // Only what this process held: an older one closing late never touches a newer one's work.
    for (const [id, s] of this.#status) {
      if (s.proc !== proc) continue;
      this.#status.delete(id);
      s.done(null);
    }
    const c = this.#current;
    if (!c || c.proc !== proc) {
      // A walled reader that ended before its status, with pictures waiting for it.
      if (!c && this.#o.walled && !proc.ready && !this.#proc && this.#queue.length > 0)
        this.#notStarted(code);
      return;
    }
    this.#clear(c);
    this.#current = null;
    told(c.p.onStop);
    const ended = code != null ? JOB_ENDED.get(code) : undefined;
    if (ended && !c.why) {
      // Its Job ended it (Windows): past its budget or memory, not tried again.
      c.why = ended;
      c.p.tries = 2;
    }
    if (this.#refused) {
      this.#health(false);
      c.p.resolve({ ok: false, reason: "no-reader" });
      for (const q of this.#queue.splice(0)) q.resolve({ ok: false, reason: "no-reader" });
      return;
    }
    // A starved picture whose cancel the reader ignored stays `later`, never `failed`.
    if (
      c.why === "time" ||
      c.why === "too-large" ||
      c.why === "yielded" ||
      c.why === "later" ||
      c.why === "cancelled"
    )
      c.p.resolve({ ok: false, reason: c.why });
    else if (c.p.tries < 2 && !this.#closed) {
      // Tried again first among its kind: a scanned page still after every capture's picture.
      const at = c.p.background ? this.#queue.findIndex((q) => q.background) : 0;
      if (at < 0) this.#queue.push(c.p);
      else this.#queue.splice(at, 0, c.p);
    } else {
      this.#health(false);
      c.p.resolve({ ok: false, reason: "failed" });
    }
    this.#next();
  }

  /** A walled reader ended before answering: the jobs wait for one more try, or come back. */
  #notStarted(code?: number | null): void {
    const answer = (reason: NotRead) => {
      for (const q of this.#queue.splice(0)) q.resolve({ ok: false, reason });
    };
    if (this.#refused) {
      this.#health(false);
      answer("no-reader");
    } else if (code === WALL_BUSY) answer("busy");
    else if (++this.#startFailures >= 2) {
      this.#startFailures = 0;
      this.#health(false);
      // No fault of the pictures': they are taken again once a reader starts (`failed` would
      // record them as unreadable).
      answer("no-reader");
    } else this.#next();
  }

  #armIdle(): void {
    if (this.#idle) clearTimeout(this.#idle);
    this.#idle = setTimeout(() => {
      if (!this.#current && this.#queue.length === 0 && this.#status.size === 0) this.#end();
    }, this.#limits.idleMs);
    this.#idle.unref?.();
  }

  #end(): void {
    const proc = this.#proc;
    if (!proc) return;
    // Its input closed, it ends by itself; ended outright if it has not within the cancel's time.
    proc.child.stdin?.end();
    const t = setTimeout(() => {
      if (!proc.ended) proc.child.kill("SIGKILL");
    }, this.#limits.cancelMs);
    t.unref?.();
    this.#proc = null;
  }
}

/**
 * Pompom Read's program on this computer, or null where there is none: Linux, Windows, a Mac whose
 * app is not built yet, and under the test runner (a test gives its own reader).
 */
export function readProgram(): string | null {
  if (platform().system !== "darwin" || process.env.VITEST) return null;
  const prog = appPaths().readProgram;
  return existsSync(prog) ? prog : null;
}

// MARK: - Job files

/** The folder the Read process reads from, under a queue root. */
export const jobsDir = (root: string): string => join(root, "jobs");

/**
 * Put a picture where the Read process may read it, and give its name there: a copy-on-write clone
 * of `source` on APFS (nearly free), or `bytes` written. The name carries this process's id, so a
 * crash's leftovers are found by `sweepJobs`. The caller removes it with `dropJob` when done.
 */
export function stageJob(
  root: string,
  from: { path: string } | { bytes: Uint8Array },
  ext = "png",
): string {
  const dir = jobsDir(root);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  if (!realFolder(dir)) throw new Error("The jobs folder is not a folder of its own.");
  const safeExt = /^[a-z0-9]{1,8}$/.test(ext) ? ext : "bin";
  const name = `${process.pid}-${randomBytes(8).toString("hex")}.${safeExt}`;
  const to = join(dir, name);
  try {
    if ("path" in from) {
      copyFileSync(from.path, to, constants.COPYFILE_FICLONE | constants.COPYFILE_EXCL);
      // A copy takes its source's mode: closed to others at once (security review, area 5).
      closeOwnFile(to);
    } else writeFileSync(to, from.bytes, { flag: "wx", mode: 0o600 });
  } catch (e) {
    // A copy or a drawing cut short (a full disk) is never left behind in jobs/ (Codex, merge 1b).
    rmSync(to, { force: true });
    throw e;
  }
  return name;
}

/** Resolves when a stream can take more, or never will. */
function drained(s: Writable): Promise<void> {
  return new Promise((resolve) => {
    const done = () => {
      s.off("drain", done);
      s.off("close", done);
      s.off("error", done);
      resolve();
    };
    s.once("drain", done);
    s.once("close", done);
    s.once("error", done);
  });
}

/** A staged picture's bytes, for a reader that may open nothing itself. */
async function readStaged(
  dir: string,
  name: string,
  most: number,
): Promise<{ ok: true; bytes: Buffer } | { ok: false; reason: NotRead }> {
  let h: FileHandle;
  try {
    // A link or a pipe put in its place is never followed or waited on.
    h = await open(
      join(dir, name),
      constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0),
    );
  } catch {
    return { ok: false, reason: "failed" };
  }
  try {
    const st = await h.stat();
    if (!st.isFile()) return { ok: false, reason: "failed" };
    if (st.size > most) return { ok: false, reason: "too-large" };
    if (st.size === 0) return { ok: false, reason: "not-a-picture" };
    return { ok: true, bytes: await h.readFile() };
  } catch {
    return { ok: false, reason: "failed" };
  } finally {
    await h.close().catch(() => {});
  }
}

/** A folder itself, not a link to one. */
function realFolder(path: string): boolean {
  try {
    return lstatSync(path).isDirectory();
  } catch {
    return false;
  }
}

export function dropJob(root: string, name: string): void {
  rmSync(join(jobsDir(root), name), { force: true });
}

const alive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === "EPERM";
  }
};

/** Remove job files no live process claims: what a crash of the server, the CLI or the reader left. */
export function sweepJobs(root: string): number {
  let removed = 0;
  let names: string[];
  // A link in its place is never followed: nothing outside the queue is removed.
  if (!realFolder(jobsDir(root))) return 0;
  try {
    names = readdirSync(jobsDir(root));
  } catch {
    return 0;
  }
  for (const name of names) {
    const pid = Number(/^(\d+)-/.exec(name)?.[1]);
    if (Number.isSafeInteger(pid) && pid > 0 && pid !== process.pid && alive(pid)) continue;
    if (pid === process.pid) continue;
    rmSync(join(jobsDir(root), name), { force: true, recursive: true });
    removed++;
  }
  return removed;
}
