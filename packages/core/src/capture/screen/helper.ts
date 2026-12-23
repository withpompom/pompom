// Pompom Capture from Node (docs/capture-step5-plan.md, part C items 1 and 2): the server's one
// long-lived Capture, which holds Pompom's key and runs the crosshair when asked (the Dock menu).
// Started through pompom-disclaim, so macOS judges Screen Recording by Capture's own signature,
// as Pompom, never by whatever started the server. Spoken to only through its input and output, in
// section 8's frames: no socket, no port, so nothing else can ask it for a capture.
//
// It is started again when it ends (System Settings' Quit & Reopen ends it after Screen Recording is
// switched on, and macOS's own relaunch of it starts it bare, which ends at once), after a pause
// that grows while it keeps ending soon after a start, and given up after six such ends in a row.
import { type ChildProcess, spawn } from "node:child_process";
import { encodeFrame, FRAME_VERSION, FrameError, FrameReader } from "../../helper/frames.ts";
import type { HeldKey } from "./key.ts";

export const CAPTURE_LIMITS = {
  /** An answer to status or key. */
  answerMs: 5_000,
  /** The crosshair waits for the user: Capture itself closes it after 10 minutes. */
  screenMs: 11 * 60 * 1000,
  /** The first pause before a start again; doubled after each quick end, at most `mostPauseMs`. */
  pauseMs: 1_000,
  mostPauseMs: 60_000,
  /** A run shorter than this counts as a quick end. */
  quickMs: 30_000,
  /** Quick ends in a row, after which it is not started again until asked. */
  quickEnds: 6,
};

/** Capture's whole environment: a plain path, nothing of the server's (rule 10). */
export const CAPTURE_ENV: NodeJS.ProcessEnv = { PATH: "/usr/bin:/bin:/usr/sbin:/sbin" };

/** A capture's file as Capture names it: 32 lower-case hexadecimal digits and `.png`. */
export const SCREEN_FILE = /^[0-9a-f]{32}\.png$/;

/** Why a capture made no picture: the user pressed Escape, Screen Recording is off, or it failed. */
export type ScreenRefusal = "cancelled" | "no-permission" | "failed" | "busy" | "gone";
const REFUSALS = new Set<string>(["cancelled", "no-permission", "failed", "busy"]);

/** A picture Capture made, and whether it is on the clipboard now (the key with Control, or Control at the finish). */
export type ScreenResult = { file: string; copied: boolean } | { refused: ScreenRefusal };

/** Why a picture was not copied: Capture no longer holds it, or the user copied something since. */
export type CopyResult = { copied: true } | { refused: "gone" | "changed" | "failed" };

/** A capture's id as Capture takes it for the clipboard (it checks the same). */
export const CLIPBOARD_ID = /^[A-Za-z0-9_-]{1,128}$/;

export interface CaptureStatus {
  version: number;
  /** Whether macOS lets Capture record the screen, as it says now (asking nothing). */
  recording: boolean;
  /** Whether the key is held. */
  held: boolean;
  /** The key Capture holds, as it says; undefined when none. */
  key?: { code: number; mods: number };
}

export interface CaptureHelperOptions {
  /** pompom-disclaim, which becomes Pompom Capture. */
  program: string;
  /** The key to hold at each start, or none. */
  key: () => HeldKey | null;
  /**
   * A picture the key's press made, by its file name in the machine's screen-captures folder, and
   * whether it is on the clipboard now.
   */
  captured: (file: string, copied: boolean) => void;
  /** The key's press made none: why (Escape is "cancelled", said nowhere). */
  failed?: (reason: ScreenRefusal) => void;
  log: (line: string) => void;
  limits?: Partial<typeof CAPTURE_LIMITS>;
}

type Waiting = { resolve: (a: { ok: boolean; fields: Record<string, unknown> }) => void };

export class CaptureHelper {
  #o: CaptureHelperOptions;
  #limits: typeof CAPTURE_LIMITS;
  #child: ChildProcess | undefined;
  #id = 0;
  #waiting = new Map<number, Waiting>();
  #closed = false;
  #quick = 0;
  #startedAt = 0;
  #again: NodeJS.Timeout | undefined;

  constructor(o: CaptureHelperOptions) {
    this.#o = o;
    this.#limits = { ...CAPTURE_LIMITS, ...o.limits };
    this.#start();
  }

  /** Whether a Capture is running now. */
  get running(): boolean {
    return this.#child !== undefined;
  }

  /** A crosshair the key opened is waiting for the user: a restart waits for it (Codex review). */
  #keyOpen = false;
  get crosshairOpen(): boolean {
    return this.#keyOpen;
  }

  #start(): void {
    if (this.#closed || this.#child) return;
    this.#startedAt = Date.now();
    let child: ChildProcess;
    try {
      // Nothing of the server's environment reaches it: no key or token a shell set (rule 10).
      child = spawn(this.#o.program, [], {
        stdio: ["pipe", "pipe", "ignore"],
        env: CAPTURE_ENV,
      });
    } catch {
      this.#ended(undefined);
      return;
    }
    this.#child = child;
    const reader = new FrameReader();
    let over = false;
    const end = () => {
      if (over) return;
      over = true;
      this.#ended(child);
    };
    child.on("error", end);
    child.on("exit", end);
    child.stdin?.on("error", () => child.kill());
    child.stdout?.on("data", (chunk: Buffer) => {
      let frames: unknown[];
      try {
        frames = reader.push(chunk);
        for (const f of frames) this.#take(f);
      } catch (error) {
        // Out of protocol: it is ended, and started again as after any end.
        this.#o.log(
          `Pompom Capture spoke out of protocol (${error instanceof FrameError ? error.message : "?"}).`,
        );
        child.kill();
      }
    });
    // The key, at each start: a Capture started again holds it again.
    void this.setKey(this.#o.key());
  }

  #ended(child: ChildProcess | undefined): void {
    if (child && this.#child !== child) return;
    this.#child = undefined;
    this.#keyOpen = false;
    for (const [, w] of this.#waiting) w.resolve({ ok: false, fields: { reason: "gone" } });
    this.#waiting.clear();
    if (this.#closed) return;
    const quick = Date.now() - this.#startedAt < this.#limits.quickMs;
    this.#quick = quick ? this.#quick + 1 : 0;
    if (this.#quick >= this.#limits.quickEnds) {
      this.#o.log("Pompom Capture keeps ending as it starts; it is not started again until asked.");
      return;
    }
    const pause = Math.min(
      this.#limits.mostPauseMs,
      this.#limits.pauseMs * 2 ** Math.max(0, this.#quick - 1),
    );
    this.#again = setTimeout(() => {
      this.#again = undefined;
      this.#start();
    }, pause);
    this.#again.unref();
  }

  /** A frame from Capture: an answer to one of ours, or what a press of its key made. */
  #take(f: unknown): void {
    if (typeof f !== "object" || f === null || Array.isArray(f))
      throw new FrameError("Not a frame.");
    const o = f as Record<string, unknown>;
    if (o.v !== FRAME_VERSION || typeof o.fields !== "object" || o.fields === null)
      throw new FrameError("Not this protocol's version.");
    const fields = o.fields as Record<string, unknown>;
    if (typeof o.ev === "string") {
      if (o.ev === "capture-open") {
        this.#keyOpen = true;
        return;
      }
      if (o.ev === "captured" && typeof fields.file === "string" && SCREEN_FILE.test(fields.file)) {
        this.#keyOpen = false;
        this.#o.captured(fields.file, fields.copied === true);
        return;
      }
      if (
        o.ev === "capture-failed" &&
        typeof fields.reason === "string" &&
        REFUSALS.has(fields.reason)
      ) {
        this.#keyOpen = false;
        this.#o.failed?.(fields.reason as ScreenRefusal);
        return;
      }
      throw new FrameError("Not one of Capture's events.");
    }
    if (!Number.isSafeInteger(o.id) || typeof o.ok !== "boolean")
      throw new FrameError("Not an answer.");
    const w = this.#waiting.get(o.id as number);
    if (!w) {
      // A capture answered after its wait was given up (a stalled Capture): the user chose it,
      // so it is taken as a key's capture is, never left in the folder (Claude review).
      if (o.ok && typeof fields.file === "string" && SCREEN_FILE.test(fields.file))
        this.#o.captured(fields.file, fields.copied === true);
      // Any other answer to nothing asked, or asked and given up: ignored.
      return;
    }
    this.#waiting.delete(o.id as number);
    w.resolve({ ok: o.ok, fields });
  }

  #ask(
    op: "capture-status" | "capture-key" | "capture-screen" | "capture-copy",
    fields: Record<string, unknown>,
    timeoutMs: number,
  ): Promise<{ ok: boolean; fields: Record<string, unknown> }> {
    const child = this.#child;
    if (!child?.stdin || child.stdin.destroyed)
      return Promise.resolve({ ok: false, fields: { reason: "gone" } });
    const id = ++this.#id;
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        this.#waiting.delete(id);
        resolve({ ok: false, fields: { reason: "gone" } });
      }, timeoutMs);
      timer.unref();
      this.#waiting.set(id, {
        resolve: (a) => {
          clearTimeout(timer);
          resolve(a);
        },
      });
      child.stdin?.write(encodeFrame({ v: FRAME_VERSION, id, op, fields }));
    });
  }

  /**
   * Capture's state now; undefined when it is not running or did not answer within `waitMs` (its
   * usual limit when not given; the page's tray asks with a short one, so it never waits on it).
   */
  async status(waitMs = this.#limits.answerMs): Promise<CaptureStatus | undefined> {
    const a = await this.#ask("capture-status", {}, waitMs);
    if (!a.ok || !Number.isSafeInteger(a.fields.version) || typeof a.fields.recording !== "boolean")
      return undefined;
    const k = a.fields.key as { code?: unknown; mods?: unknown } | null;
    const key =
      k !== null &&
      typeof k === "object" &&
      Number.isSafeInteger(k.code) &&
      Number.isSafeInteger(k.mods)
        ? { code: k.code as number, mods: k.mods as number }
        : undefined;
    return {
      version: a.fields.version as number,
      recording: a.fields.recording,
      held: k !== null && typeof k === "object",
      ...(key ? { key } : {}),
    };
  }

  /** Hold this key, or none: whether Capture holds it now. */
  async setKey(key: HeldKey | null): Promise<boolean> {
    const a = await this.#ask(
      "capture-key",
      { key: key ? { code: key.code, mods: key.mods } : null },
      this.#limits.answerMs,
    );
    if (!a.ok && key) this.#o.log(`Pompom Capture could not hold ${key.name}.`);
    return a.ok && a.fields.held === (key !== null);
  }

  /** Waits before a crosshair, each ended early when this helper closes. */
  #waits = new Set<() => void>();
  #wait(ms: number): Promise<void> {
    return new Promise((resolve) => {
      const done = () => {
        clearTimeout(timer);
        this.#waits.delete(done);
        resolve();
      };
      const timer = setTimeout(done, ms);
      this.#waits.add(done);
    });
  }

  /**
   * The crosshair now, for the Dock menu: waits for the user's choice. Never called for anyone
   * but the user at this Mac (the Dock menu, never a route or a tool). Started at once first if it
   * is not running (given up, or waiting to start again). `delay` seconds are waited here, with
   * nothing on screen, and only then is the crosshair asked for: `screencapture -i -T` took the
   * mouse at once, so nobody could switch windows or open a menu meanwhile (8 December 2026).
   */
  async screen(delay = 0): Promise<ScreenResult> {
    if (delay > 0 && !this.#closed) await this.#wait(delay * 1000);
    if (this.#closed) return { refused: "gone" };
    if (!this.#child) {
      if (this.#again) clearTimeout(this.#again);
      this.#again = undefined;
      this.#quick = 0;
      this.#start();
    }
    const a = await this.#ask("capture-screen", {}, this.#limits.screenMs);
    if (a.ok && typeof a.fields.file === "string" && SCREEN_FILE.test(a.fields.file))
      return { file: a.fields.file, copied: a.fields.copied === true };
    const reason = String(a.fields.reason);
    return { refused: REFUSALS.has(reason) ? (reason as ScreenRefusal) : "gone" };
  }

  /**
   * Puts a capture Capture made in the last minute on the clipboard, with its id once staged
   * (docs/capture-step5-plan.md, item 17). Where Capture copied it already, it is written again
   * only if nothing was copied since.
   */
  async copy(file: string, id?: string): Promise<CopyResult> {
    if (!SCREEN_FILE.test(file) || (id !== undefined && !CLIPBOARD_ID.test(id)))
      return { refused: "failed" };
    const a = await this.#ask(
      "capture-copy",
      id === undefined ? { file } : { file, id },
      this.#limits.answerMs,
    );
    if (a.ok && a.fields.copied === true) return { copied: true };
    const reason = a.fields.reason;
    return { refused: reason === "gone" || reason === "changed" ? reason : "failed" };
  }

  close(): void {
    this.#closed = true;
    for (const done of [...this.#waits]) done();
    this.#keyOpen = false;
    if (this.#again) clearTimeout(this.#again);
    this.#again = undefined;
    const child = this.#child;
    this.#child = undefined;
    for (const [, w] of this.#waiting) w.resolve({ ok: false, fields: { reason: "gone" } });
    this.#waiting.clear();
    child?.stdin?.end();
    child?.kill();
  }
}
