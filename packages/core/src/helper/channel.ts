// The server's end of a long-lived channel to the window copy (docs/dock-step2-plan.md, 2.1): the
// helper's frames (frames.ts) both ways over any pair of streams, the copy's pipe here and the
// control socket when a copy re-attaches (2.6). The copy speaks first with a hello; the server
// answers with its own, and with `retire` in it when the versions differ, then parts. After that the
// server asks by id, each request with its own timeout, and the copy answers or tells events. A frame
// out of protocol, a second hello, a frame over 64 KB or a failed read or write closes the channel:
// it is not trusted any more, and every request still waiting fails.
import { randomInt } from "node:crypto";
import type { Readable, Writable } from "node:stream";
import {
  checkAnswer,
  checkEvent,
  checkHello,
  type Event,
  encodeFrame,
  FRAME_VERSION,
  FrameError,
  FrameReader,
  type Hello,
  looksLikeHello,
  type Operation,
  WINDOW_VERSION,
} from "./frames.ts";

/** How the copy's hello went: attached, or told to retire because its version is not ours. */
export type HelloResult = { kind: "attached" | "retired"; version: number };

/** Why a channel closed, in fixed words. */
export type CloseReason =
  | "closed" // this side closed it
  | "ended" // the other side's stream ended
  | "retired" // a copy of another version was told to retire
  | "no-hello" // nothing within the hello's time
  | "bad-hello"
  | "second-hello"
  | "out-of-protocol"
  | "broken"; // a read or write failed

export class ChannelClosed extends Error {
  readonly reason: CloseReason;
  constructor(reason: CloseReason) {
    super(`The window copy's channel closed (${reason}).`);
    this.reason = reason;
  }
}

/** A request the copy answered with ok false; its fields, as it sent them, for the caller. */
export class RequestFailed extends Error {
  readonly fields: Record<string, unknown>;
  constructor(fields: Record<string, unknown>) {
    super("The window copy could not do it.");
    this.fields = fields;
  }
}

/** A request the copy did not answer in its time; `cancel` has been sent for it. */
export class RequestTimedOut extends Error {
  constructor() {
    super("The window copy did not answer in time.");
  }
}

/** A request too large for one frame: refused here, never sent, and the channel stays open. */
export class RequestTooLarge extends Error {
  constructor() {
    super("A request is larger than 64 KB.");
  }
}

/** A request given up by its caller; `cancel` has been sent for it. */
export class RequestAborted extends Error {
  constructor() {
    super("The request was given up.");
  }
}

export interface ChannelOptions {
  input: Readable;
  output: Writable;
  /**
   * Told each event, in order, with frames already checked. Called as the frame is read, so the
   * copy's first events can arrive before anything awaiting `ready` has run: whatever handles them
   * is given here, at construction. A handler that throws closes the channel ("out-of-protocol"),
   * since the copy's frames are no longer being followed; it never reaches the stream.
   */
  onEvent?: (event: Event) => void;
  /** How long the copy has to say hello. */
  helloTimeoutMs?: number;
  /** A request's time unless the request says otherwise. */
  requestTimeoutMs?: number;
  /** This side's version, for tests of a mismatch; WINDOW_VERSION otherwise. */
  version?: number;
  /**
   * Told a copy of another version is being retired, before it is told (4.6): what must be kept
   * of it is kept first, so a crash between the two never forgets it. Whatever it throws is
   * caught; the copy is retired all the same.
   */
  onRetiring?: (version: number) => void;
  /** How long the copy may leave written frames unread before the channel is given up. */
  stallMs?: number;
}

/** Bytes written and not yet taken by the copy, at most; past it the channel closes. */
export const MOST_UNSENT = 1024 * 1024;

interface Pending {
  resolve: (fields: Record<string, unknown>) => void;
  reject: (error: Error) => void;
  timer: NodeJS.Timeout;
}

export class WindowChannel {
  /** Settles once the copy's hello is read and answered; rejects if the channel closes first. */
  readonly ready: Promise<HelloResult>;
  /** Settles with the reason once the channel has closed, whichever side closed it. */
  readonly closed: Promise<CloseReason>;

  #o: ChannelOptions;
  #reader = new FrameReader();
  #pending = new Map<number, Pending>();
  /**
   * Ids start at a random point for each channel, so an answer the copy still owes on an earlier
   * channel (2.6's re-attach) cannot meet a new request of the same id; unknown ids are ignored.
   */
  #nextId = randomInt(1, 2 ** 31);
  #state: "hello" | "attached" | "closed" = "hello";
  /** The state, read afresh (a write or a handler may have closed the channel meanwhile). */
  #now(): "hello" | "attached" | "closed" {
    return this.#state;
  }
  #helloTimer: NodeJS.Timeout;
  #stallTimer: NodeJS.Timeout | undefined;
  #resolveReady!: (r: HelloResult) => void;
  #rejectReady!: (e: Error) => void;
  #resolveClosed!: (r: CloseReason) => void;

  constructor(o: ChannelOptions) {
    this.#o = o;
    this.ready = new Promise((resolve, reject) => {
      this.#resolveReady = resolve;
      this.#rejectReady = reject;
    });
    // Nobody may be waiting on `ready` when it fails; that is not an unhandled rejection.
    this.ready.catch(() => {});
    this.closed = new Promise((resolve) => {
      this.#resolveClosed = resolve;
    });
    this.#helloTimer = setTimeout(() => this.close("no-hello"), o.helloTimeoutMs ?? 10_000);
    o.input.on("data", this.#onData);
    o.input.on("end", this.#onEnd);
    o.input.on("close", this.#onEnd);
    o.input.on("error", this.#onBroken);
    o.output.on("error", this.#onBroken);
    // The output going on its own, error or not, ends the channel too.
    o.output.on("close", this.#onBroken);
    o.output.on("finish", this.#onBroken);
    o.output.on("drain", this.#onDrain);
  }

  get open(): boolean {
    return this.#state !== "closed";
  }

  /**
   * Asks the copy `op`, settling with its answer's fields, or failing: the copy could not do it
   * (RequestFailed), too large to send (RequestTooLarge, the channel stays open), out of time
   * (RequestTimedOut) or given up through `signal` (RequestAborted), both of which send `cancel`
   * with the request's id, or the channel closed (ChannelClosed).
   */
  request(
    op: Operation,
    fields: Record<string, unknown> = {},
    o: { timeoutMs?: number; signal?: AbortSignal } = {},
  ): Promise<Record<string, unknown>> {
    if (this.#state !== "attached")
      return Promise.reject(
        this.#state === "closed" ? new ChannelClosed("closed") : new Error("Not attached yet."),
      );
    if (o.signal?.aborted) return Promise.reject(new RequestAborted());
    const id = this.#takeId();
    let frame: Buffer;
    try {
      frame = encodeFrame({ v: FRAME_VERSION, id, op, fields });
    } catch {
      return Promise.reject(new RequestTooLarge());
    }
    return new Promise((resolve, reject) => {
      const giveUp = (error: Error) => {
        // Only this request: an answer that comes later is ignored (2.3), and the copy is told.
        if (!this.#pending.delete(id)) return;
        clearTimeout(timer);
        o.signal?.removeEventListener("abort", onAbort);
        reject(error);
        this.#cancel(id);
      };
      const onAbort = () => giveUp(new RequestAborted());
      const timer = setTimeout(
        () => giveUp(new RequestTimedOut()),
        o.timeoutMs ?? this.#o.requestTimeoutMs ?? 60_000,
      );
      o.signal?.addEventListener("abort", onAbort, { once: true });
      this.#pending.set(id, {
        resolve: (f) => {
          o.signal?.removeEventListener("abort", onAbort);
          resolve(f);
        },
        reject: (e) => {
          o.signal?.removeEventListener("abort", onAbort);
          reject(e);
        },
        timer,
      });
      this.#send(frame);
    });
  }

  #takeId(): number {
    const id = this.#nextId;
    this.#nextId = id >= 2 ** 31 ? 1 : id + 1;
    return id;
  }

  /** Tells the copy to stop request `id`; its own answer, under an id never waited on, is ignored. */
  #cancel(id: number): void {
    if (this.#state !== "attached") return;
    this.#write({ v: FRAME_VERSION, id: this.#takeId(), op: "cancel", fields: { id } });
  }

  /** Closes the channel: every request still waiting fails, and both streams are let go. */
  close(reason: CloseReason = "closed"): void {
    if (this.#state === "closed") return;
    const wasHello = this.#state === "hello";
    this.#state = "closed";
    clearTimeout(this.#helloTimer);
    const { input, output } = this.#o;
    input.off("data", this.#onData);
    input.off("end", this.#onEnd);
    input.off("close", this.#onEnd);
    // Errors after this are of no interest, but must not go unhandled.
    input.off("error", this.#onBroken);
    output.off("error", this.#onBroken);
    output.off("close", this.#onBroken);
    output.off("finish", this.#onBroken);
    output.off("drain", this.#onDrain);
    clearTimeout(this.#stallTimer);
    input.on("error", () => {});
    output.on("error", () => {});
    for (const [id, p] of this.#pending) {
      clearTimeout(p.timer);
      this.#pending.delete(id);
      p.reject(new ChannelClosed(reason));
    }
    if (wasHello) this.#rejectReady(new ChannelClosed(reason));
    if (reason === "retired") {
      // The retiring hello is written; let it reach the copy before the stream goes, and let the
      // stream go after a moment whether or not the copy closes its side.
      // A copy over two pipes may still be writing what it queued before it read the retire (its
      // "ready"): its side is read and dropped meanwhile, not cut, so the write does not fail and
      // the copy retires rather than parting as broken (a race the cloud Mac caught, 19 November).
      output.end();
      if ((input as unknown) !== output) {
        input.on("data", () => {});
        input.resume();
      }
      setTimeout(() => {
        output.destroy();
        if ((input as unknown) !== output) input.destroy();
      }, 2_000).unref();
    } else {
      input.destroy();
      output.destroy();
    }
    this.#resolveClosed(reason);
  }

  /** Writes a frame of this side's own, small and fixed (a hello, a cancel). */
  #write(frame: Parameters<typeof encodeFrame>[0]): void {
    this.#send(encodeFrame(frame));
  }

  /**
   * Writes, keeping what the copy has not taken bounded: past MOST_UNSENT, or with frames left
   * unread for `stallMs` (10 seconds), the copy is not reading and the channel is given up.
   */
  #send(bytes: Buffer): void {
    const { output } = this.#o;
    if (
      output.destroyed ||
      output.writableEnded ||
      output.writableLength + bytes.length > MOST_UNSENT
    ) {
      this.close("broken");
      return;
    }
    let flowing: boolean;
    try {
      flowing = output.write(bytes, (error) => {
        if (error) this.close("broken");
      });
    } catch {
      this.close("broken");
      return;
    }
    if (!flowing && this.#stallTimer === undefined)
      this.#stallTimer = setTimeout(() => this.close("broken"), this.#o.stallMs ?? 10_000);
  }

  #onDrain = () => {
    clearTimeout(this.#stallTimer);
    this.#stallTimer = undefined;
  };

  #onBroken = () => this.close("broken");
  #onEnd = () => this.close("ended");

  #onData = (chunk: Buffer) => {
    if (this.#state === "closed") return;
    let frames: { frame: unknown; bytes: number }[];
    try {
      frames = this.#reader.pushSized(chunk);
    } catch {
      return this.close("out-of-protocol");
    }
    for (const { frame, bytes } of frames) {
      if (this.#now() === "closed") return;
      try {
        this.#take(frame, bytes);
      } catch (error) {
        // A frame out of protocol, or a handler that failed on it: either way the channel's frames
        // are no longer being followed, and nothing is thrown out of a stream's listener.
        return this.close(error instanceof FrameError ? this.#closeFor(frame) : "out-of-protocol");
      }
    }
  };

  #closeFor(frame: unknown): CloseReason {
    if (!looksLikeHello(frame)) return "out-of-protocol";
    return this.#state === "hello" ? "bad-hello" : "second-hello";
  }

  #take(frame: unknown, bytes: number): void {
    if (this.#state === "hello") {
      const hello = checkHello(frame, bytes);
      if (hello.side !== "window") throw new FrameError("A hello from the wrong side.");
      clearTimeout(this.#helloTimer);
      const ours = this.#o.version ?? WINDOW_VERSION;
      const retire = hello.v !== ours;
      if (retire) {
        try {
          this.#o.onRetiring?.(hello.v);
        } catch {
          // Kept or not, the copy is of another version and is retired.
        }
      }
      const answer: Hello = { pompom: "hello", v: ours, side: "server", retire };
      this.#write(answer);
      if (this.#now() === "closed") return;
      if (retire) {
        // Settled before the close so `ready` says retired rather than failing.
        this.#state = "attached";
        this.#resolveReady({ kind: "retired", version: hello.v });
        this.close("retired");
        return;
      }
      this.#state = "attached";
      this.#resolveReady({ kind: "attached", version: hello.v });
      return;
    }
    if (looksLikeHello(frame)) throw new FrameError("A second hello.");
    if (typeof frame === "object" && frame !== null && "ev" in frame) {
      const event = checkEvent(frame);
      this.#o.onEvent?.(event);
      return;
    }
    const answer = checkAnswer(frame);
    if ("op" in (frame as object)) throw new FrameError("A request from the copy.");
    const p = this.#pending.get(answer.id);
    // An id never asked on this channel, or one whose time ran out: ignored, never another's.
    if (!p) return;
    this.#pending.delete(answer.id);
    clearTimeout(p.timer);
    if (answer.ok) p.resolve(answer.fields);
    else p.reject(new RequestFailed(answer.fields));
  }
}
