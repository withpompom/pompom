// The Dock app's window copy (docs/dock-step2-plan.md, 2.2): `Pompom.app --window`, started by the
// default vault's server as a detached child holding a channel of frames (helper/channel.ts) on its
// input and output, so the Dock tile is there whenever Pompom runs (card 4). Detached, in a process
// group of its own, because launchd ends the server's whole group on every restart and update
// (point 6), and the server never quits it on SIGTERM: only Quit, stop and uninstall end it (2.7).
// At most one copy; started again when it ends without Quit, never more than three times a minute,
// and given up after six starts in a row that never settled, or at once when it is not Open.
// After a restart the copy comes back over the control socket with its token (2.6): the new server
// waits for it up to 10 seconds from its own start and adopts it, or ends its window sessions and
// starts a fresh copy.
import { type ChildProcess, spawn as nodeSpawn } from "node:child_process";
import type { Socket } from "node:net";
import type { Readable, Writable } from "node:stream";
import {
  ChannelClosed,
  type CloseReason,
  type HelperEvent as Event,
  RequestFailed,
  RequestTimedOut,
  WindowChannel,
  type WindowSlot,
} from "@pompom/core";
import type { PersonQuit } from "./person-quit.ts";
import { type AttachTokens, newCopyId } from "./window-attach.ts";
import type { Retiring, RetiringRecord } from "./window-retiring.ts";
import { WindowStateStore } from "./window-state.ts";

/**
 * Held back until step 3's change sets it: the minimal window built in step 2 is never started
 * before the window's own rules exist. Code, reviewed and merged like any line, never a setting
 * (rule 2); `startServer` takes it as an option for tests only, and no CLI flag or environment
 * variable reaches that option.
 */
export const WINDOW_BUILT = false;

/** Held back until step 1's WebKit gate passes: until then `show()` keeps to browser tabs (2.4). */
export const WEBKIT_GATE_PASSED = false;

/**
 * The writing aids macOS would otherwise turn on in the window, each turned off by a launch argument
 * (docs/dock-step3-plan.md, 3.5, card 3): the argument domain wins over the user's own System
 * Settings choice in the copy alone and writes no file. The same list as `WRITING_AID_KEYS` in
 * apps/open/rules.swift, whose `windowLaunchOK` refuses any other argument; a test keeps the two equal.
 */
export const WRITING_AID_KEYS = [
  "NSAutomaticSpellingCorrectionEnabled",
  "NSAutomaticQuoteSubstitutionEnabled",
  "NSAutomaticDashSubstitutionEnabled",
  "NSAutomaticTextReplacementEnabled",
  "WebAutomaticSpellingCorrectionEnabled",
  "WebAutomaticQuoteSubstitutionEnabled",
  "WebAutomaticDashSubstitutionEnabled",
  "WebAutomaticTextReplacementEnabled",
] as const;

/** The copy's whole start: `--window`, then each writing aid's `-Key NO` pair. */
export const WINDOW_ARGS: readonly string[] = [
  "--window",
  ...WRITING_AID_KEYS.flatMap((key) => [`-${key}`, "NO"]),
];

/** Starts allowed in any minute, a retired copy's replacement included. */
export const MOST_STARTS_A_MINUTE = 3;

/** Starts in a row that never settled (attached for a minute) before the server gives up. */
export const MOST_UNSETTLED = 6;

/** How long a copy whose channel ended may take to exit by itself before it is ended. */
const EXIT_GRACE_MS = 5_000;

/** Opens waiting for their peer check, at most; more are dropped, so a flood never piles up. */
export const MOST_WAITING_OPENS = 16;

/** Events of every kind waiting to be told, at most; past it the copy is not following the protocol. */
export const MOST_WAITING_EVENTS = 100;

/**
 * The events that carry an open or a file the user dropped on the tile: each told only after the
 * peer check passes again, and counted toward MOST_WAITING_OPENS (docs/dock-steps4-6-plan.md, 4.3).
 */
const OPEN_EVENTS: ReadonlySet<string> = new Set(["received", "stage-ask", "staged", "dropped"]);

/** How long after a start that failed outright the next is tried. */
const FAILED_START_RETRY_MS = 10_000;

/** How long a new server waits for a copy to come back, from its own start (2.6). */
export const RETURN_WAIT_MS = 10_000;

/** How long the user opening Pompom waits for the copy their kept Quit held back to attach (6.1). */
export const REOPEN_ATTACH_MS = 5_000;

/** How long a retired copy may keep its channel before the server lets it go (2.6). */
const RETIRE_GRACE_MS = 30_000;

/** How often a copy the server did not start is looked for, once its channel has ended. */
const GONE_POLL_MS = 100;

/** How long it is looked for, at most. */
const GONE_WAIT_MS = 30_000;

/** How often a retiring copy is looked for while new starts wait for it to go (4.6). */
const RETIRING_POLL_MS = 1_000;

/** A code directory hash as a copy says it in `ready` and codesign reads it: 20 bytes in hex (6.2). */
const CODE_HASH = /^[0-9a-f]{40}$/;

/** How long a copy has to answer `attach-token` before it is let go (2.6). */
const TOKEN_ANSWER_MS = 60 * 60_000;

/**
 * How long `quit` waits for the copy's answer, its question to the user included (2.7): under the
 * CLI's own 10 seconds, so a stop is never held past them.
 */
export const QUIT_WAIT_MS = 8_000;

/**
 * What a copy told `quit` did: it quit; it kept its window, the user keeping unsaved words; it
 * did not answer in time; or no copy was attached.
 */
export type QuitOutcome = "quit" | "kept" | "no-answer" | "none";

export type Spawn = (program: string, args: string[]) => ChildProcess;

/** Why a copy's generation ended. */
export type EndReason = CloseReason | "exited" | "not-genuine" | "quit";

export interface WindowCopyOptions {
  /** The machine folder, passed by the CLI; tests give a temporary folder. */
  machine?: string;
  /** Open's program in Pompom.app; tests give a stand-in. */
  program: string;
  /** In place of WINDOW_ARGS: tests start a stand-in with its own arguments. */
  args?: string[];
  /**
   * Whether the genuine Open, as the process `pid`, is at the other end of the copy's channel
   * (opened/peer.ts). Asked at the hello and again before each open the copy received is told.
   */
  peerCheck: (connection: Socket, o: { pid: number }) => Promise<boolean>;
  /**
   * Told when a copy is attached (its hello answered, found genuine), before any of its events, with
   * a way to ask the peer check again for this copy (false once it has ended).
   */
  onAttach?: (channel: WindowChannel, genuine: () => Promise<boolean>, generation: number) => void;
  /** Each event of the copy now attached, with its generation, in order. */
  onEvent: (event: Event, generation: number) => void;
  /** Told when a copy's generation ends, however it ended. */
  onEnd?: (generation: number, why: EndReason) => void;
  log: (message: string) => void;
  now?: () => number;
  spawn?: Spawn;
  helloTimeoutMs?: number;
  /** How long the copy may take to exit after its channel ends; tests shorten it. */
  exitGraceMs?: number;
  /**
   * The re-attach tokens' hashes in the cache (2.6): each copy is given a token at attach and may
   * come back with it after a restart. Without it, no copy can come back.
   */
  tokens?: AttachTokens;
  /**
   * Told once the wait for a copy to come back is over (`begin`): with the generation adopted, or
   * undefined when none came and the hashes were cleared, before a fresh copy starts.
   */
  onWaitOver?: (adopted: number | undefined) => void;
  /** How long a retired copy may keep its channel; tests shorten it. */
  retireGraceMs?: number;
  /**
   * The record of a copy retired at its hello (4.6), in the cache: while its process is there no
   * copy starts, across a restart too. Without it, a retired copy is waited for as any copy come
   * back is (GONE_WAIT_MS at most).
   */
  retiring?: RetiringRecord;
  /** How often a retiring copy is looked for; tests shorten it. */
  retiringPollMs?: number;
  /** How long a copy come back and gone from its channel is looked for; tests shorten it. */
  goneWaitMs?: number;
  /** How long a copy has to answer `attach-token`; tests shorten it. */
  tokenAnswerMs?: number;
  /** How long `quit` waits for the copy's answer; tests shorten it. */
  quitWaitMs?: number;
  /**
   * Settled once Pompom.app is up to date: an update that changed its sources rebuilds it in the
   * background as the server starts (macapp/app.ts, `refreshAppAfterUpdate`). No copy starts before
   * then, so none starts from the old program, which may not speak this server's frames and would
   * end at once, start after start, until the server gave up (the Mac's second test account round, 18 November 2026).
   * Waited for at most `appReadyWaitMs`, counted from the server's start (when the copy is made); a
   * failed build starts the copy from the app in place.
   */
  appReady?: Promise<unknown>;
  /** How long starts wait for `appReady`, at most, counted from construction; tests shorten it. */
  appReadyWaitMs?: number;
  /**
   * The user's Quit, kept until the next login or until they open Pompom (dock-steps4-6-plan 6.1):
   * read before the first copy starts or comes back, written when they quit, cleared by `reopen`.
   */
  personQuit?: PersonQuit;
  /**
   * The installed Open's code directory hash (dock-steps4-6-plan 6.2), read once the app is up to
   * date (`appReady`): a copy whose `ready` names another is from before an update, and is retired
   * keeping its windows. Undefined (not built, codesign could not say) keeps the copy.
   */
  installedCode?: () => Promise<string | undefined>;
}

/** How long starts wait for the app's rebuild after an update, at most, from the server's start. */
export const APP_READY_WAIT_MS = 10 * 60_000;

/** Why an attach over the control socket was not taken: refused for good, or not now. */
export type AttachRefusal = "refused" | "busy";

/** The copy's own start: detached, in a process group of its own. */
export const detachedSpawn: Spawn = (program, args) =>
  nodeSpawn(program, args, {
    // A group of its own: launchd's end of the server's group never reaches it.
    detached: true,
    stdio: ["pipe", "pipe", "ignore"],
  });

interface Running {
  /** The process the server started; none for a copy adopted after a restart (2.6). */
  child?: ChildProcess;
  /** Its process id, and the connection its peer check is asked about. */
  pid: number;
  peer: Socket;
  channel: WindowChannel;
  generation: number;
  /** The copy's id, which its token belongs to with the generation. */
  copy: string;
  /** The hash of the token it came back with, kept beside the new one until acknowledged. */
  kept?: string;
  adopted: boolean;
  attached: boolean;
  /** Told to retire already. */
  retiring?: boolean;
  /** Retired from before an update, keeping its windows until the user closes them (6.2). */
  keepsWindows?: boolean;
  /** Ended as gone already: its end is told once, however it was found gone. */
  gone?: boolean;
  /** A copy come back: its start time, read as it was adopted, which names it in the record (4.6). */
  started?: string;
  /** When it attached, to tell a copy that settled from one that keeps failing. */
  attachedAt?: number;
  /** Its events while the peer check runs, told once it is found genuine, dropped if not. */
  held: Event[];
  /** Events are told one after another, each `received` after its own peer check. */
  telling: Promise<void>;
  /** Events queued and not yet told, and of them the opens. */
  waiting: number;
  waitingOpens: number;
  why?: EndReason;
}

/** Channel endings that mean the copy is not following the protocol: it is ended at once. */
const UNTRUSTED: ReadonlySet<EndReason> = new Set([
  "out-of-protocol",
  "bad-hello",
  "second-hello",
  "no-hello",
  "broken",
  "not-genuine",
]);

export class WindowCopy {
  #o: WindowCopyOptions;
  #state: WindowStateStore;
  #running: Running | undefined;
  #generation = 0;
  #starts: number[] = [];
  #unsettled = 0;
  #stopped = false;
  #quitAsked = false;
  /** The quit is the user's own (Quit from the copy, or kept from earlier in this login), not stop's. */
  #byPerson = false;
  /** The kept Quit being read at `begin`: no copy starts or comes back meanwhile (6.1). */
  #quitChecking = false;
  /** The user opened Pompom while the kept Quit was read: it no longer holds. */
  #reopenedWhileChecking = false;
  /** Counts each quit-asked received and each `reopen`, in the order they came (6.1). */
  #heard = 0;
  #reopenedAt = 0;
  /** When each quit-asked was received, by that count. */
  #quitHeard = new WeakMap<Event, number>();
  /** Quit-asked events heard and not yet told (one dropped with a copy found not genuine stays). */
  #quitsWaiting = 0;
  #gaveUp = false;
  #retry: NodeJS.Timeout | undefined;
  /** Waiting for a copy to come back (`begin`), and whether its time is past. */
  #waiting = false;
  #waitTimer: NodeJS.Timeout | undefined;
  #waitPast = false;
  /** An attach being checked: no other is taken meanwhile. */
  #adopting = false;
  /** Told the next copy's channel once one attaches (`nextAttach`). */
  #attachWaiters: ((channel: WindowChannel) => void)[] = [];
  /** The app's rebuild after an update still under way (`appReady`), and a start held for it. */
  #appPending = false;
  #startHeld = false;
  /** Starts held while a retiring copy, named by the record, is still there (4.6). */
  #retiringWatch = false;
  /** The copy retiring, kept here too: a record that could not be written still holds (4.6). */
  #retiringHeld: Retiring | undefined;
  /** Settled once the app in place is up to date, or the wait for it is over (`appReady`). */
  #appSettled: Promise<void> = Promise.resolve();

  constructor(o: WindowCopyOptions) {
    this.#o = o;
    this.#state = new WindowStateStore(o.machine);
    if (o.appReady) {
      this.#appPending = true;
      let timer: NodeJS.Timeout | undefined;
      const waited = new Promise<void>((resolve) => {
        timer = setTimeout(resolve, o.appReadyWaitMs ?? APP_READY_WAIT_MS);
        timer.unref();
      });
      this.#appSettled = Promise.race([o.appReady.then(undefined, () => {}), waited]).then(
        () => {},
      );
      void this.#appSettled.then(() => {
        clearTimeout(timer);
        this.#appPending = false;
        if (!this.#startHeld) return;
        this.#startHeld = false;
        this.start();
      });
    }
    // A fresh copy's generation counts on from the one the cache names, never meeting an old one's.
    this.#generation = o.tokens?.generation() ?? 0;
    // A copy retired by an earlier server may still be there: no start until it has gone (4.6).
    if (o.retiring?.read()) this.#watchRetiring();
  }

  /** Each request that may make a window carries its slot and latest kept state (3.8). */
  windowFields(slot: WindowSlot) {
    return this.#state.fields(slot);
  }

  /** The copy's generation now, or 0 before the first. */
  get generation(): number {
    return this.#generation;
  }

  /** The channel of the copy attached now: its hello read, its version ours, found genuine. */
  get channel(): WindowChannel | undefined {
    return this.#running?.attached ? this.#running.channel : undefined;
  }

  /** The copy's process id, while one runs; for tests and the by-hand checks. */
  get pid(): number | undefined {
    return this.#running?.pid;
  }

  /** Whether the copy attached now came back after a restart, rather than being started here. */
  get adopted(): boolean {
    return this.#running?.attached === true && this.#running.adopted;
  }

  /**
   * The first copy: if the cache holds a hash, a copy may come back within `waitMs` (counted by the
   * caller from the server's own start) and is adopted; otherwise, or when none comes, the hashes
   * are cleared and a fresh copy starts.
   */
  begin(o: { waitMs: number }): void {
    const kept = this.#o.personQuit;
    if (!kept) {
      this.#begin(o);
      return;
    }
    // A Quit of the user's kept from earlier in this login holds across a restart, an update or a
    // crash: no copy starts, and none comes back (6.1). Read first; the wait is counted from the
    // server's start all the same.
    this.#quitChecking = true;
    const started = (this.#o.now ?? Date.now)();
    void kept
      .holds()
      .catch(() => false)
      .then((holds) => {
        this.#quitChecking = false;
        if (this.#stopped || this.#quitAsked) return;
        if (holds && !this.#reopenedWhileChecking) {
          this.#quitAsked = true;
          this.#byPerson = true;
          // As a wait with no copy come back: every window session and hash ends.
          this.#waitPast = true;
          this.#clearTokens();
          this.#o.onWaitOver?.(undefined);
          return;
        }
        this.#begin({ waitMs: o.waitMs - ((this.#o.now ?? Date.now)() - started) });
      });
  }

  #begin(o: { waitMs: number }): void {
    if (o.waitMs > 0 && this.#o.tokens?.held()) {
      this.#waiting = true;
      this.#waitTimer = setTimeout(() => {
        this.#waitPast = true;
        if (!this.#adopting) this.#noReturn();
      }, o.waitMs);
      this.#waitTimer.unref();
      return;
    }
    this.#noReturn();
  }

  /** No copy came back: no window session or hash of the old one stays, and a fresh copy starts. */
  #noReturn(): void {
    if (!this.#waiting && this.#waitPast) return;
    this.#waiting = false;
    this.#waitPast = true;
    clearTimeout(this.#waitTimer);
    if (this.#stopped) return;
    this.#clearTokens();
    this.#o.onWaitOver?.(undefined);
    this.start();
  }

  /**
   * A copy coming back over the control socket (2.6), at most one, and only while the server waits
   * for one: its token must match a hash in the cache and its peer must be the genuine Open as
   * process `pid`. `accept` is called once both hold, to answer the upgrade, and the channel then
   * runs on `socket`. A refusal says whether the copy should give up ("refused") or not ("busy").
   */
  async adopt(
    socket: Socket,
    o: { token: string; pid: number; accept: () => boolean },
  ): Promise<AttachRefusal | undefined> {
    // Once quit is asked no copy comes back, though the wait is not over (Opus, 2.7).
    if (this.#quitAsked) return "refused";
    // The user's kept Quit is still being read: asked again shortly (6.1).
    if (this.#quitChecking) return "busy";
    if (!this.#waiting || this.#waitPast || this.#adopting || this.#running || this.#stopped)
      return this.#waiting && !this.#waitPast && !this.#stopped ? "busy" : "refused";
    if (!Number.isSafeInteger(o.pid) || o.pid <= 1) return "refused";
    const tokens = this.#o.tokens;
    const found = tokens?.redeem(o.token);
    if (!tokens || !found) return "refused";
    this.#adopting = true;
    const genuine = await this.#o.peerCheck(socket, { pid: o.pid }).catch(() => false);
    // Its start time, read while it is surely there, names it should it be retired (4.6).
    const start = genuine && this.#o.retiring ? await this.#o.retiring.startOf(o.pid) : undefined;
    this.#adopting = false;
    if (!genuine || this.#stopped || this.#quitAsked || socket.destroyed || !o.accept()) {
      tokens.unredeem();
      if (!genuine) this.#o.log("A copy coming back was not Pompom's own Open; refused.");
      if (this.#waitPast) this.#noReturn();
      return "refused";
    }
    this.#waiting = false;
    this.#waitPast = true;
    clearTimeout(this.#waitTimer);
    this.#generation = Math.max(this.#generation, found.generation);
    this.#o.onWaitOver?.(found.generation);
    this.#run({
      ...(start?.kind === "found" ? { started: start.started } : {}),
      pid: o.pid,
      peer: socket,
      input: socket,
      output: socket,
      generation: found.generation,
      copy: found.copy,
      kept: found.kept,
    });
    return undefined;
  }

  /**
   * The copy now attached, told to retire (2.6: an adopted copy with no window session, when a
   * window is wanted). It quits once its windows close; once it has ended a fresh copy starts.
   */
  retire(): void {
    const running = this.#running;
    // Once per copy: a show that comes while it goes asks nothing more of it (Opus).
    if (!running?.attached || running.retiring) return;
    running.retiring = true;
    const { channel } = running;
    void channel.request("retire", {}, { timeoutMs: 5_000 }).catch(() => {});
    // A copy that keeps its channel past the grace is let go, and ended as any copy whose channel
    // ended is.
    setTimeout(() => {
      if (this.#running === running) channel.close("closed");
    }, this.#o.retireGraceMs ?? RETIRE_GRACE_MS).unref();
  }

  /**
   * The copy's own code hash, from its `ready` (dock-steps4-6-plan 6.2), against the installed
   * Open's, read once the app in place is up to date. Differing, the copy is from before an update
   * and is retired keeping its windows; the same, missing, or unreadable, it is kept.
   */
  async #checkCode(running: Running, code: unknown): Promise<void> {
    const installed = this.#o.installedCode;
    if (!installed || typeof code !== "string" || !CODE_HASH.test(code)) return;
    await this.#appSettled;
    // Not while a Quit is being decided: the user's answer comes first (Claude review).
    const still = () =>
      this.#running === running &&
      running.attached &&
      !running.retiring &&
      !this.#stopped &&
      !this.#quitAsked;
    if (!still()) return;
    let now: string | undefined;
    try {
      now = await installed();
    } catch {
      now = undefined;
    }
    if (now === undefined || now === code || !still()) return;
    await this.#retireForUpdate(running);
  }

  /**
   * A copy from before an update (6.2), retired as one of another window version is at its hello
   * (4.6): written down in the retiring record first, so no copy starts beside it, across a restart
   * too; then told `retire` with `keep`, so it quits once the user has closed its windows, however
   * long that takes, and at once if none is open. Its channel then ends as retired, and the next
   * copy starts only once it has gone. RETIRE_GRACE_MS does not apply: a copy keeping windows is
   * never ended for it.
   */
  async #retireForUpdate(running: Running): Promise<void> {
    const record = this.#o.retiring;
    // With no record there is nothing to wait by: retired as an adopted copy without a window
    // session is (2.6).
    if (!record) return this.retire();
    running.retiring = true;
    running.keepsWindows = true;
    let started = running.started;
    if (!started) {
      const s = await record.startOf(running.pid);
      if (s.kind === "found") started = s.started;
    }
    if (this.#running !== running || !running.attached || this.#stopped || this.#quitAsked) return;
    const copy = { pid: running.pid, ...(started ? { started } : {}) };
    this.#retiringHeld = { ...copy, at: (this.#o.now ?? Date.now)() };
    try {
      record.write(copy);
    } catch {
      this.#o.log("The Dock app's retiring window copy could not be noted in the cache.");
    }
    this.#o.log(
      "The Dock app's window copy is from before an update: it goes once its windows are closed.",
    );
    const { channel } = running;
    // Waited for as long as the copy may hold its main thread (a question it asks the user), as
    // `attach-token` is: closed sooner, a retire still queued there would never be taken (Codex).
    await channel
      .request("retire", { keep: true }, { timeoutMs: this.#o.tokenAnswerMs ?? TOKEN_ANSWER_MS })
      .catch(() => {});
    channel.close("retired");
  }

  /**
   * A copy started here, retired keeping its windows (6.2): while it runs, its record is written
   * again whenever it is missing (a write that failed, the cache full), so a restart still waits for
   * it (Codex). Its own `close` ends the wait.
   */
  async #keepRecord(running: Running, child: ChildProcess): Promise<void> {
    const record = this.#o.retiring;
    while (
      record &&
      !this.#stopped &&
      child.exitCode === null &&
      child.signalCode === null &&
      this.#retiringHeld?.pid === running.pid
    ) {
      if (!record.read()) {
        try {
          record.write(this.#retiringHeld);
        } catch {
          // Tried again at the next look.
        }
      }
      await new Promise((r) => setTimeout(r, this.#o.retiringPollMs ?? RETIRING_POLL_MS).unref());
    }
  }

  /**
   * Quit, asked by the CLI's stop or the uninstall before the server is booted out (2.7). No copy
   * starts or comes back from now: the copy attached is told `quit` (it asks its page, and the
   * user only if words are unsaved, then quits), and whatever it answers within the wait its
   * generation ends (its window sessions and codes) and every hash is cleared. Its channel stays
   * open: a copy keeping unsaved words keeps its window, as a tab does, and is never ended here.
   */
  quit(): Promise<QuitOutcome> {
    // A stop and an uninstall at once ask the copy once, and both are told its answer.
    this.#quitting ??= this.#quit();
    return this.#quitting;
  }

  #quitting: Promise<QuitOutcome> | undefined;
  async #quit(): Promise<QuitOutcome> {
    this.#quitAsked = true;
    // Stop's and uninstall's quit: the server is going, and the user opening Pompom does not
    // bring the copy back to this one. The kept record is neither set nor cleared (6.1).
    this.#byPerson = false;
    clearTimeout(this.#retry);
    this.#retry = undefined;
    const running = this.#running;
    let outcome: QuitOutcome = "none";
    if (running?.attached) {
      outcome = await running.channel
        .request("quit", {}, { timeoutMs: this.#o.quitWaitMs ?? QUIT_WAIT_MS })
        .then(
          (): QuitOutcome => "quit",
          (error): QuitOutcome =>
            error instanceof RequestFailed && error.fields.reason === "kept"
              ? "kept"
              : error instanceof ChannelClosed
                ? "quit"
                : "no-answer",
        );
      this.#end(running, "quit");
    }
    // Every hash, the adopted copy's and any waited for: none may come back to a later server.
    this.#clearTokens();
    return outcome;
  }

  /**
   * The user opened Pompom (the `pompom` command, Open given a document or started by an own act):
   * their kept Quit is over, and a copy they quit starts again (6.1). Never after stop or uninstall.
   * Whether a copy started, so the caller can wait for it to attach before showing the place.
   */
  reopen(): boolean {
    this.#o.personQuit?.clear();
    // A quit-asked received before this open, still waiting its turn, is not the user's last
    // word: told later, it neither keeps a Quit nor holds the copy (Codex, 6.1).
    this.#reopenedAt = ++this.#heard;
    if (this.#stopped) return false;
    // The kept Quit still being read: it no longer holds, and the copy starts once it is read.
    if (this.#quitChecking) {
      this.#reopenedWhileChecking = true;
      return true;
    }
    // A Quit heard and not yet told, its copy gone: when told it is passed over, and the copy
    // starts then; waited for as one started now (Codex recheck).
    if (!this.#byPerson) return this.#quitsWaiting > 0 && !this.#quitAsked;
    this.#byPerson = false;
    this.#quitAsked = false;
    this.#quitting = undefined;
    // A start held for the app's rebuild still comes: waited for as one started now.
    return this.start() || this.#startHeld;
  }

  /** The next copy's channel once it attaches, or undefined after `ms`. */
  nextAttach(ms: number): Promise<WindowChannel | undefined> {
    return new Promise((resolve) => {
      const told = (channel: WindowChannel) => {
        clearTimeout(timer);
        resolve(channel);
      };
      const timer = setTimeout(() => {
        this.#attachWaiters = this.#attachWaiters.filter((w) => w !== told);
        resolve(undefined);
      }, ms);
      timer.unref();
      this.#attachWaiters.push(told);
    });
  }

  /**
   * The copy's state, for `pompom doctor` (6.3): running (attached), quit by the user, retired and
   * waiting for its windows to close, given up after failed starts, or starting (none attached yet).
   */
  get state(): "running" | "quit" | "stopped" | "retiring" | "gaveUp" | "starting" {
    if (this.#gaveUp) return "gaveUp";
    if (this.#byPerson) return "quit";
    // Quit by stop or the uninstall, or the server stopping: no copy starts from this server.
    if (this.#quitAsked || this.#stopped) return "stopped";
    // Retired after an update and keeping its windows, whichever server retired it (4.6).
    if (this.#retiringWatch || this.#retiringHeld) return "retiring";
    if (this.#running?.attached) return "running";
    return "starting";
  }

  /** Whether the server stopped starting copies (not Open, or failing start after start). */
  get gaveUp(): boolean {
    return this.#gaveUp;
  }

  /**
   * Starts a copy unless one runs, the server is stopping, the user quit it, the server gave up,
   * or three have started in the last minute (then tried again once the minute allows). While the
   * app is rebuilt after an update, held and started once it is. Whether one started.
   */
  start(): boolean {
    if (
      this.#running ||
      this.#stopped ||
      this.#quitAsked ||
      this.#gaveUp ||
      this.#waiting ||
      this.#quitChecking
    )
      return false;
    // Held until the app in place is the one this server was built with; not counted as a start.
    if (this.#appPending) {
      this.#startHeld = true;
      return false;
    }
    // Never beside a copy still retiring, whichever server retired it: started once it has gone,
    // with no window and without the focus, as any start is (4.6).
    if (this.#retiringWatch) return false;
    const now = (this.#o.now ?? Date.now)();
    this.#starts = this.#starts.filter((t) => now - t < 60_000);
    if (this.#starts.length >= MOST_STARTS_A_MINUTE) {
      this.#o.log("The Dock app's window copy ended three times in a minute; trying again later.");
      this.#later(60_000 - (now - (this.#starts[0] ?? now)));
      return false;
    }
    this.#starts.push(now);
    let child: ChildProcess;
    try {
      child = (this.#o.spawn ?? detachedSpawn)(this.#o.program, this.#o.args ?? [...WINDOW_ARGS]);
    } catch {
      this.#failedStart();
      return false;
    }
    const { stdout, stdin } = child;
    const pid = child.pid;
    if (!stdout || !stdin || pid === undefined) {
      // The program gone or not runnable since it was looked for: its error comes later, and is
      // heard here rather than thrown at the server.
      child.on("error", () => {});
      child.kill("SIGKILL");
      this.#failedStart();
      return false;
    }
    const running = this.#run({
      child,
      pid,
      peer: stdout as Socket,
      input: stdout,
      output: stdin,
      generation: ++this.#generation,
      copy: newCopyId(),
    });
    child.on("error", () => running.channel.close("broken"));
    // `close`, not `exit`: by then everything the copy wrote has been read (a last quit-asked).
    child.on("close", () => {
      // Retired from before an update and gone now its windows are closed (6.2): nothing holds
      // the next start back.
      if (running.keepsWindows && this.#retiringHeld?.pid === running.pid) this.#retiringGone();
      this.#gone(running);
    });
    return true;
  }

  /** A copy's channel run, from its hello to its end: one started here, or one come back. */
  #run(o: {
    child?: ChildProcess;
    pid: number;
    peer: Socket;
    input: Readable;
    output: Writable;
    generation: number;
    copy: string;
    kept?: string;
    started?: string;
  }): Running {
    const { child, generation } = o;
    const channel = new WindowChannel({
      input: o.input,
      output: o.output,
      // A copy come back and retired at its hello keeps its windows (4.6): written down before it
      // is told, so neither a crash nor a failed write lets a copy start beside it. A copy started
      // here never has a window at its hello, and goes as before.
      onRetiring: () => {
        if (child || !this.#o.retiring) return;
        const copy = { pid: o.pid, ...(o.started ? { started: o.started } : {}) };
        this.#retiringHeld = { ...copy, at: (this.#o.now ?? Date.now)() };
        try {
          this.#o.retiring.write(copy);
        } catch {
          this.#o.log("The Dock app's retiring window copy could not be noted in the cache.");
        }
      },
      onEvent: (event) => {
        if (event.ev === "quit-asked") {
          this.#quitHeard.set(event, ++this.#heard);
          this.#quitsWaiting++;
        }
        // Only a copy found genuine is listened to; until then its events are held.
        if (!running.attached) {
          if (running.held.length >= MOST_WAITING_EVENTS)
            throw new Error("Too many events before the check.");
          if (
            OPEN_EVENTS.has(event.ev) &&
            running.held.filter((e) => OPEN_EVENTS.has(e.ev)).length >= MOST_WAITING_OPENS
          ) {
            this.#droppedOpen(channel, event);
            return;
          }
          running.held.push(event);
          return;
        }
        this.#queue(running, event);
      },
      ...(this.#o.helloTimeoutMs !== undefined ? { helloTimeoutMs: this.#o.helloTimeoutMs } : {}),
    });
    const running: Running = {
      ...(child ? { child } : {}),
      pid: o.pid,
      peer: o.peer,
      channel,
      generation,
      copy: o.copy,
      ...(o.kept ? { kept: o.kept } : {}),
      // Read as it was adopted, so a retire later names it the same way (6.2, Codex).
      ...(o.started ? { started: o.started } : {}),
      adopted: !child,
      attached: false,
      held: [],
      telling: Promise.resolve(),
      waiting: 0,
      waitingOpens: 0,
    };
    this.#running = running;
    // The peer check runs as the hello is answered: the genuine Open, signed as this Mac's
    // Pompom.app, as the very process started, at the other end of the copy's channel (a socket
    // pair, whose peer macOS can name).
    // The check is the first thing told, so a copy's end waits for it as for any event.
    running.telling = channel.ready.then(
      async (hello) => {
        if (hello.kind === "retired") return;
        if (!(await this.#genuine(running))) return;
        if (this.#running !== running || !channel.open) {
          // Found genuine only after it ended: of what it said, a quit still counts (Codex recheck).
          for (const event of running.held.splice(0))
            if (event.ev === "quit-asked") this.#queue(running, event);
          return;
        }
        // Quit asked while it was checked: told quit as an attached copy is, never given a token
        // or told to the server, and its generation ends (Opus, 2.7).
        if (this.#quitAsked) {
          void channel
            .request("quit", {}, { timeoutMs: this.#o.quitWaitMs ?? QUIT_WAIT_MS })
            .catch(() => {});
          this.#end(running, "quit");
          return;
        }
        running.attached = true;
        running.attachedAt = (this.#o.now ?? Date.now)();
        void channel.request("window-state", this.#state.snapshot()).catch(() => {});
        this.#giveToken(running);
        this.#o.onAttach?.(
          channel,
          async () => running.attached && (await this.#genuine(running)),
          generation,
        );
        for (const event of running.held.splice(0)) this.#queue(running, event);
        for (const told of this.#attachWaiters.splice(0)) told(channel);
      },
      () => {},
    );
    void channel.closed.then((why) => {
      running.why ??= why;
      this.#end(running, why);
      // Come back and retired at its hello (another window version, 4.6): it keeps its windows
      // until the user closes them, so it is waited for with no cap, and the record keeps the wait
      // across a restart. So is one come back from before an update (6.2), however its channel
      // ended once it was told: it may have taken the retire before the channel broke (Codex).
      if (
        (why === "retired" || running.keepsWindows) &&
        !child &&
        this.#retiringHeld &&
        !this.#stopped
      ) {
        void this.#untilRetired(running);
        return;
      }
      // One started here from before an update keeps its windows however long (6.2): never ended,
      // and its own `close` ends the wait (no cap from the record's start time, Claude review).
      if (child && running.keepsWindows && !this.#stopped) {
        void this.#keepRecord(running, child);
        return;
      }
      // A copy come back has no `close` to wait for: it is looked for until it has gone. It is never
      // signalled, since the server did not start it: with its channel closed and its token cleared
      // it can reach nothing, and it quits once refused (2.6).
      if (!child) {
        void this.#untilGone(running);
        return;
      }
      const alive = () => child.exitCode === null && child.signalCode === null;
      const kill = () => child.kill("SIGKILL");
      if (!alive()) return;
      // The server stopping lets its end go and leaves the copy running (point 6), however long the
      // rest of its stop takes; only a copy breaking the protocol is ended even then.
      if (this.#stopped && !UNTRUSTED.has(why)) return;
      // Not following the protocol: not trusted a moment longer. Otherwise (it ended its side,
      // as a copy quitting does, or it retired) it has a moment to finish, its words included.
      if (UNTRUSTED.has(why)) kill();
      else
        setTimeout(() => {
          // A server stopping meanwhile leaves the copy running (Codex recheck).
          if (this.#stopped) return;
          if (alive()) kill();
        }, this.#o.exitGraceMs ?? EXIT_GRACE_MS).unref();
    });
    return running;
  }

  /**
   * A copy come back, whose channel has ended: looked for every GONE_POLL_MS until its process has
   * gone, then ended as a started copy's `close` ends it. Left alone once the server stops.
   */
  async #untilGone(running: Running): Promise<void> {
    // Looked for a while at most: its pid may be another process's by then, and a copy still there
    // after it has no channel and no token, and gave up its Dock tile when refused (Opus).
    const end = Date.now() + (this.#o.goneWaitMs ?? GONE_WAIT_MS);
    while (processAlive(running.pid) && Date.now() < end) {
      if (this.#stopped) return;
      await new Promise((r) => setTimeout(r, GONE_POLL_MS).unref());
    }
    if (this.#stopped) return;
    this.#gone(running);
  }

  /**
   * A copy come back and retired at its hello (4.6): looked for, with no cap, while the record says
   * its process is there with the same start time, then ended as a copy gone is. Left alone once
   * the server stops, the record kept for the next server.
   */
  async #untilRetired(running: Running): Promise<void> {
    while (await this.#retiringHolds()) {
      if (this.#stopped) return;
      await new Promise((r) => setTimeout(r, this.#o.retiringPollMs ?? RETIRING_POLL_MS).unref());
    }
    if (this.#stopped) return;
    this.#retiringGone();
    this.#gone(running);
  }

  /** Whether a copy retiring still holds starts back: by the record, or by this server's own note. */
  async #retiringHolds(): Promise<boolean> {
    const record = this.#o.retiring;
    if (!record) return false;
    if (await record.holds()) return true;
    const held = this.#retiringHeld;
    if (!held || !(await record.holdsFor(held))) return false;
    // Only this server knows of it (its write failed): written again, so a restart waits too
    // (Codex recheck).
    if (!record.read()) {
      try {
        record.write(held);
      } catch {
        // Tried again at the next look.
      }
    }
    return true;
  }

  /** The retiring copy has gone: its record and note cleared. */
  #retiringGone(): void {
    this.#retiringHeld = undefined;
    try {
      this.#o.retiring?.clear();
    } catch {
      this.#o.log("The Dock app's retired window copy's note could not be cleared from the cache.");
    }
  }

  /**
   * A start held for a copy still retiring, named by the record (a server restarted while it was
   * waited for): looked for until it has gone, then the record is cleared and the copy started.
   */
  #watchRetiring(): void {
    if (this.#retiringWatch) return;
    this.#retiringWatch = true;
    void (async () => {
      while (await this.#retiringHolds()) {
        if (this.#stopped) break;
        await new Promise((r) => setTimeout(r, this.#o.retiringPollMs ?? RETIRING_POLL_MS).unref());
      }
      this.#retiringWatch = false;
      if (this.#stopped) return;
      this.#retiringGone();
      this.start();
    })();
  }

  /** A copy's process has gone: once what it sent is told, it is started again if that helps. */
  #gone(running: Running): void {
    // Once: a copy started here and retired keeping its windows is found gone by its `close` and
    // by the wait for it (6.2).
    if (running.gone) return;
    running.gone = true;
    running.channel.close("ended");
    this.#end(running, "exited");
    if (this.#running === running) this.#running = undefined;
    // Once the events it sent are told, the first check included: a last quit-asked behind a
    // check still counts. Read again after each wait, since telling one may queue another.
    void (async () => {
      for (let t = running.telling; ; t = running.telling) {
        await t.catch(() => {});
        if (t === running.telling) break;
      }
      this.#afterEnd(running);
    })();
  }

  /**
   * A token for the copy just attached (2.6): its hash written to the cache before it is sent,
   * beside the one it came back with, and that one dropped once the copy says it has the new.
   */
  #giveToken(running: Running): void {
    const tokens = this.#o.tokens;
    // After quit, no hash is written again: none may come back (Opus, 2.7).
    if (!tokens || this.#quitAsked) return;
    let token: string;
    try {
      token = tokens.issue(running.copy, running.generation, running.kept);
    } catch {
      // The cache could not be written: the copy cannot come back after a restart, and a new
      // server starts a fresh one.
      this.#o.log("The Dock app's window copy's token could not be kept; it cannot come back.");
      return;
    }
    // Waited for as long as the copy may hold its main thread (a question it asks the user): an
    // answer given up for would leave the old token valid after the copy took the new (Codex). A
    // copy that never answers is let go, which ends its generation and its hashes.
    void running.channel
      .request("attach-token", { token }, { timeoutMs: this.#o.tokenAnswerMs ?? TOKEN_ANSWER_MS })
      .then(
        () => {
          if (this.#running === running && running.attached && !tokens.acknowledged(token))
            this.#o.log(
              "The Dock app's window copy's old token could not be dropped from the cache.",
            );
        },
        (error) => {
          if (error instanceof RequestTimedOut) running.channel.close("broken");
        },
      );
  }

  /**
   * The server is stopping, restarting or updating: its end of the channel goes, and the copy is
   * left running, never sent `quit` (point 6; 2.6 lets it re-attach to the next server).
   */
  stop(): void {
    this.#stopped = true;
    this.#state.flush();
    clearTimeout(this.#retry);
    clearTimeout(this.#waitTimer);
    const running = this.#running;
    if (!running) return;
    running.channel.close("closed");
    running.child?.unref();
  }

  /** Whether the copy is the genuine Open as the process started; if not, it is ended and given up. */
  async #genuine(running: Running): Promise<boolean> {
    const { channel } = running;
    const yes = await this.#o.peerCheck(running.peer, { pid: running.pid }).catch(() => false);
    if (yes) return true;
    // A copy that ended while it was checked: its replacement is judged on its own, never given up
    // for it.
    if (this.#ended.has(running.generation)) return false;
    this.#o.log("The Dock app's window copy was not Pompom's own Open; it was stopped.");
    running.why = "not-genuine";
    // Starting the same program again cannot help.
    this.#gaveUp = true;
    this.#end(running, "not-genuine");
    channel.close("out-of-protocol");
    running.child?.kill("SIGKILL");
    return false;
  }

  /**
   * Tells the events in order; an open the copy received only after the peer check again. Bounded:
   * opens past MOST_WAITING_OPENS are dropped, and events past MOST_WAITING_EVENTS end the channel
   * (thrown into it, which closes it as out of protocol).
   */
  #queue(running: Running, event: Event): void {
    const open = OPEN_EVENTS.has(event.ev);
    const attached = running.attached;
    if (running.waiting >= MOST_WAITING_EVENTS) throw new Error("Too many events waiting.");
    if (open && running.waitingOpens >= MOST_WAITING_OPENS) {
      this.#droppedOpen(running.channel, event);
      return;
    }
    running.waiting++;
    if (open) running.waitingOpens++;
    running.telling = running.telling
      .then(async () => {
        // Quit is the user's own, said while the copy was attached and found genuine: told even
        // when the copy has ended since, so it is not started again.
        if (event.ev === "quit-asked") {
          this.#quitsWaiting = Math.max(0, this.#quitsWaiting - 1);
          if (running.why === "not-genuine") return;
          // The user opened Pompom after this Quit was said: the open is their last word.
          if ((this.#quitHeard.get(event) ?? 0) < this.#reopenedAt) return;
          // Unless stop or uninstall asked first: theirs is not the user's (6.1).
          if (!this.#quitAsked) {
            this.#byPerson = true;
            void this.#o.personQuit?.record();
          }
          this.#quitAsked = true;
          this.#o.onEvent(event, running.generation);
          return;
        }
        // A final state queued before the pipe closed still counts, like the final Quit.
        if (attached && !UNTRUSTED.has(running.why ?? "closed")) {
          if (event.ev === "window-state") {
            this.#state.update(event.fields);
            return;
          }
          if (event.ev === "window-closed") {
            const slot = event.fields.slot;
            if (slot === 0 || slot === 1 || slot === 2) this.#state.flush(slot);
          }
        }
        if (!running.attached) return;
        if (open && !(await this.#genuine(running))) return;
        if (!running.attached) return;
        // Its own code's hash, said at each attach: one from before an update goes (6.2). Not
        // waited for here, since the app's rebuild may take minutes.
        if (event.ev === "ready") void this.#checkCode(running, event.fields.code);
        this.#o.onEvent(event, running.generation);
      })
      .catch(() => {})
      .finally(() => {
        running.waiting--;
        if (open) running.waitingOpens--;
        if (!running.attached && running.waiting === 0) this.#state.flush();
      });
  }

  /**
   * An open dropped for the bound, said in the log. A file dropped on the tile is answered busy at
   * once, so the copy tells the user rather than waiting out its answer's time (Codex, 4.2); the
   * answer names only the copy's own ask or id and carries nothing else.
   */
  #droppedOpen(channel: WindowChannel, event: Event): void {
    this.#o.log(
      "The Dock app's window copy sent opens faster than they could be checked; one was dropped.",
    );
    const f = event.fields;
    if (event.ev === "stage-ask" && typeof f.ask === "number")
      void channel.request("stage-id", { ask: f.ask, refused: "busy" }).catch(() => {});
    if (event.ev === "staged" && typeof f.id === "string")
      void channel.request("stage-done", { id: f.id, refused: "busy" }).catch(() => {});
  }

  /** A start that failed outright: tried again later, and given up as a copy failing start after start is. */
  #failedStart(): void {
    this.#o.log("The Dock app's window copy could not be started.");
    this.#unsettled++;
    if (this.#unsettled >= MOST_UNSETTLED) {
      this.#gaveUp = true;
      return;
    }
    this.#later(FAILED_START_RETRY_MS);
  }

  /** After a copy ended: started again unless that would not help, within the limits. */
  #afterEnd(running: Running): void {
    if (this.#stopped || this.#quitAsked || this.#gaveUp) return;
    const now = (this.#o.now ?? Date.now)();
    const settled = running.attachedAt !== undefined && now - running.attachedAt >= 60_000;
    this.#unsettled = settled ? 0 : this.#unsettled + 1;
    if (this.#unsettled >= MOST_UNSETTLED) {
      this.#gaveUp = true;
      this.#o.log(
        "The Dock app's window copy kept ending as it started; Pompom stopped starting it. Restart Pompom to try again.",
      );
      return;
    }
    this.start();
  }

  #ended = new Set<number>();
  #end(running: Running, why: EndReason): void {
    running.attached = false;
    this.#state.flush();
    if (this.#ended.has(running.generation)) return;
    this.#ended.add(running.generation);
    // A server stopping lets the channel go and the copy lives on: its generation has not ended, so
    // its window session and token stay for the next server to adopt it with (2.6). Unless it broke
    // the protocol, when it is ended even then.
    const reason = running.why ?? why;
    if (this.#stopped && !UNTRUSTED.has(reason)) return;
    // Ended (quit, a lost or broken channel, retired): no copy may come back with its token.
    this.#clearTokens(running.generation);
    this.#o.onEnd?.(running.generation, reason);
  }

  /** The hashes cleared, a failure said in the log (the copy's sessions end all the same). */
  #clearTokens(generation?: number): void {
    if (this.#o.tokens && !this.#o.tokens.clear(generation))
      this.#o.log("The Dock app's window copy's token could not be cleared from the cache.");
  }

  #later(ms: number): void {
    if (this.#retry) return;
    this.#retry = setTimeout(() => {
      this.#retry = undefined;
      this.start();
    }, ms);
    this.#retry.unref();
  }
}

/** Whether process `pid` is there (it may be another's, so never signalled on this alone). */
function processAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}
