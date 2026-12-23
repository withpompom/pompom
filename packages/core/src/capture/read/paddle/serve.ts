// Pompom Read for Linux and Windows, the process (docs/picture-reader-plan.md, section 3, step 2):
// the same frames, operations and answers as the Mac's Pompom Read (apps/read/main.swift), so
// `Reader` in ../reader.ts drives either, but for how a picture arrives. Started with `--models
// <folder>`, it reads requests on its input until the input closes:
//   read-picture { job, size }  the picture's bytes follow, in order, in read-bytes frames, and it
//                               opens no file of the user's: one the wall does not let it read
//                               is one a takeover cannot read (Codex review). Answered by frames
//                               of { part, lines, codes } (each within 64 KB), then
//                               { done, width, height, parts, frames, complete }, or ok false with
//                               a reason (and `format` for a picture kind it does not read).
//   read-bytes { job, at, data }  the next piece, base64; `at` is its first byte's place.
//   read-status { warm? }       its version and languages; with warm, the models are loaded.
//   read-cancel { job }         the job in hand stops at its next step; it answers ok false,
//                               "cancelled". The caller ends a process that does not within 2 s.
// One job at a time; `Reader` sends the next when the last is answered. A frame out of protocol ends
// it (exit 2); its input closing ends it at once (exit 0). It never opens a web address in a code,
// and never writes a file. Its wall (step 3) is built around it by its launcher, not by this code.
import type { Readable, Writable } from "node:stream";
import {
  type Answer,
  encodeFrame,
  FRAME_VERSION,
  FrameError,
  FrameReader,
} from "../../../helper/frames.ts";
import { type BytesRead, type Stop, Stopped } from "./pipeline.ts";

/** This reader's version: step 4 stores it beside the reader's name, `paddle`. */
export const PADDLE_VERSION = 1;
/** What PP-OCRv5's recogniser reads, named as the Mac's reader names its languages. */
export const PADDLE_LANGUAGES = ["zh-Hans", "zh-Hant", "en-US"];
/** A file larger than this is not read at all. */
export const MOST_BYTES = 200 * 1024 * 1024;
/** A part's fields are sent once they reach this, so a frame stays under 64 KB. */
export const PART_BYTES = 48 * 1024;
/** One line's text, at most, in characters (a line longer than a frame is cut). */
export const MOST_LINE = 8 * 1024;
/** Cancels remembered for jobs not yet begun, at most. */
const MOST_CANCELLED = 64;

/** What reads: the pipeline with its models (main.ts), or a stand-in in tests. */
/** The models would not load: the reader is unwell, and the picture is no worse for it. */
export class ModelsNotLoaded extends Error {}

export interface Engine {
  read(bytes: Buffer, stop: Stop): Promise<BytesRead>;
  /** Loads the models, so the next picture does not pay for it. */
  warm(): Promise<void>;
}

export interface ServeOptions {
  input: Readable;
  output: Writable;
  engine: Engine;
  /** Ends the process: 0 when the input closed, 2 for a frame out of protocol. */
  exit: (code: number) => void;
}

const isObject = (x: unknown): x is Record<string, unknown> =>
  typeof x === "object" && x !== null && !Array.isArray(x);

const OPS = ["read-picture", "read-bytes", "read-status", "read-cancel"] as const;
type Op = (typeof OPS)[number];
type Req = { id: number; op: Op; fields: Record<string, unknown>; bytes?: Buffer };

/** A request in this protocol's version for one of the operations, or null. */
function request(x: unknown): Req | null {
  if (
    !isObject(x) ||
    x.v !== FRAME_VERSION ||
    !Number.isSafeInteger(x.id) ||
    typeof x.op !== "string" ||
    !(OPS as readonly string[]).includes(x.op) ||
    !isObject(x.fields)
  )
    return null;
  return { id: x.id as number, op: x.op as Op, fields: x.fields };
}

/** A job's name: lower-case letters, digits and dashes, then an optional extension. */
export const validName = (s: unknown): s is string =>
  typeof s === "string" && /^[a-z0-9-]{8,80}(\.[a-z0-9]{1,8})?$/.test(s);

const unit = (x: number): number => (Number.isFinite(x) ? Math.min(1, Math.max(0, x)) : 0);

/** A pixel extent as the protocol's box: fractions of the picture, origin at the top left. */
export function toBox(
  e: { left: number; top: number; right: number; bottom: number },
  width: number,
  height: number,
): [number, number, number, number] {
  const x = unit(e.left / width);
  const y = unit(e.top / height);
  return [x, y, unit(e.right / width - x), unit(e.bottom / height - y)];
}

/** The text sent for one line or code: cut at MOST_LINE characters, never inside a pair. */
const cut = (s: string): { text: string; cut: boolean } => {
  const chars = Array.from(s);
  return chars.length > MOST_LINE
    ? { text: chars.slice(0, MOST_LINE).join(""), cut: true }
    : { text: s, cut: false };
};

/** A frame's worst-case size for a text: every byte escaped, plus the line's own keys. */
const cost = (...texts: string[]): number =>
  texts.reduce((n, t) => n + Buffer.byteLength(t, "utf8") * 6, 0) + 120;

/** Serves requests until the input closes. Resolves when it has ended. */
export function serve(o: ServeOptions): Promise<void> {
  const frames = new FrameReader();
  const cancelled = new Set<string>();
  const queue: Req[] = [];
  /** The picture whose bytes are arriving: one at a time, and only then is it queued. */
  let receiving: { r: Req; job: string; size: number; chunks: Buffer[]; got: number } | null = null;
  /** The job being read now, so a cancel for any other job but one waiting is not remembered. */
  let inHand: string | null = null;
  let working = false;
  let ended = false;
  let done: () => void = () => {};
  const finished = new Promise<void>((resolve) => {
    done = resolve;
  });

  const end = (code: number) => {
    if (ended) return;
    ended = true;
    o.input.removeAllListeners("data");
    o.exit(code);
    done();
  };

  /** Sends an answer; false when it did not fit a frame and "too-large" went instead. */
  const send = (a: Omit<Answer, "v">): boolean => {
    if (ended) return false;
    let frame: Buffer;
    let fitted = true;
    try {
      frame = encodeFrame({ v: FRAME_VERSION, ...a });
    } catch {
      fitted = false;
      frame = encodeFrame({
        v: FRAME_VERSION,
        id: a.id,
        ok: false,
        fields: { reason: "too-large" },
      });
    }
    o.output.write(frame);
    return fitted;
  };
  const fail = (id: number, reason: string, more: Record<string, unknown> = {}): void => {
    send({ id, ok: false, fields: { reason, ...more } });
  };

  const readPicture = async (r: Req) => {
    const job = r.fields.job as string;
    const bytes0 = r.bytes as Buffer;
    delete r.bytes;
    if (cancelled.delete(job)) return fail(r.id, "cancelled");
    let read: BytesRead;
    inHand = job;
    try {
      read = await o.engine.read(bytes0, () => cancelled.has(job));
    } catch (e) {
      const stopped = cancelled.delete(job) || e instanceof Stopped;
      return fail(r.id, stopped ? "cancelled" : e instanceof ModelsNotLoaded ? "models" : "reader");
    } finally {
      inHand = null;
    }
    if (cancelled.delete(job)) return fail(r.id, "cancelled");
    if (!read.ok) return fail(r.id, read.reason, "format" in read ? { format: read.format } : {});
    // Lines in reading order, then the codes, sent in parts within a frame's size.
    let part = 0;
    let lines: Record<string, unknown>[] = [];
    let codes: Record<string, unknown>[] = [];
    let bytes = 0;
    // A line or code cut short means the reading is not whole: never reported whole (review).
    let whole = read.complete;
    /** False when the part did not fit a frame: "too-large" was sent and the job ends there. */
    const flush = (): boolean => {
      if (!lines.length && !codes.length) return true;
      if (!send({ id: r.id, ok: true, fields: { part, lines, codes } })) return false;
      part++;
      lines = [];
      codes = [];
      bytes = 0;
      return true;
    };
    for (const l of read.lines) {
      const t = cut(l.text);
      const text = t.text;
      if (!text) continue;
      const r2 = l.raw === undefined ? undefined : cut(l.raw);
      const raw = r2?.text;
      if (t.cut || r2?.cut) whole = false;
      const size = cost(text, raw ?? "");
      if (bytes + size > PART_BYTES && !flush()) return;
      lines.push({
        text,
        ...(raw !== undefined ? { raw } : {}),
        box: toBox(l, read.width, read.height),
        confidence: unit(l.confidence),
      });
      bytes += size;
    }
    for (const c of read.codes) {
      const t = cut(c.text);
      const text = t.text;
      if (!text) continue;
      if (t.cut) whole = false;
      const size = cost(text);
      if (bytes + size > PART_BYTES && !flush()) return;
      codes.push({ kind: "qr", text, box: toBox(c, read.width, read.height) });
      bytes += size;
    }
    if (!flush()) return;
    send({
      id: r.id,
      ok: true,
      fields: {
        done: true,
        width: read.width,
        height: read.height,
        parts: part,
        frames: read.frames,
        complete: whole,
      },
    });
  };

  const status = async (r: Req) => {
    if (r.fields.warm === true) {
      try {
        await o.engine.warm();
      } catch {
        return fail(r.id, "reader");
      }
    }
    send({
      id: r.id,
      ok: true,
      fields: { version: PADDLE_VERSION, languages: PADDLE_LANGUAGES },
    });
  };

  /** One job at a time, in the order asked; a status waits its turn as on a Mac. */
  const work = async () => {
    if (working) return;
    working = true;
    for (let r = queue.shift(); r && !ended; r = queue.shift()) {
      try {
        await (r.op === "read-status" ? status(r) : readPicture(r));
      } catch {
        fail(r.id, "reader");
      }
    }
    working = false;
  };

  const take = (r: Req) => {
    if (r.op === "read-cancel") {
      const job = r.fields.job;
      if (!validName(job)) return end(2);
      if (receiving && job === receiving.job) {
        // Its bytes stop here (`Reader` sends none after a cancel), and so does the job.
        const r2 = receiving.r;
        receiving = null;
        fail(r2.id, "cancelled");
        send({ id: r.id, ok: true, fields: {} });
        return;
      }
      // A cancel for the job in hand reaches it at its next step; one for a job waiting stops it
      // before it starts. One for a job already done (it crossed the answer) is not remembered,
      // so stale names never fill the set and push out a live one (review).
      const waiting = queue.some((q) => q.op === "read-picture" && q.fields.job === job);
      if (job === inHand || waiting) {
        if (cancelled.size >= MOST_CANCELLED) cancelled.clear();
        cancelled.add(job);
      }
      send({ id: r.id, ok: true, fields: {} });
      return;
    }
    if (r.op === "read-picture") {
      const { job, size } = r.fields;
      if (!validName(job) || receiving) return end(2);
      if (!Number.isSafeInteger(size) || (size as number) < 1 || (size as number) > MOST_BYTES)
        return end(2);
      receiving = { r, job, size: size as number, chunks: [], got: 0 };
      return;
    }
    if (r.op === "read-bytes") {
      const { job, at, data } = r.fields;
      if (!receiving || job !== receiving.job || at !== receiving.got || typeof data !== "string")
        return end(2);
      const piece = Buffer.from(data, "base64");
      if (piece.length === 0 || receiving.got + piece.length > receiving.size) return end(2);
      receiving.chunks.push(piece);
      receiving.got += piece.length;
      if (receiving.got < receiving.size) return;
      const whole = receiving.r;
      whole.bytes = Buffer.concat(receiving.chunks);
      receiving = null;
      queue.push(whole);
      void work();
      return;
    }
    queue.push(r);
    void work();
  };

  o.input.on("data", (chunk: Buffer) => {
    if (ended) return;
    let got: unknown[];
    try {
      got = frames.push(chunk);
    } catch (e) {
      if (e instanceof FrameError) return end(2);
      throw e;
    }
    for (const x of got) {
      const r = request(x);
      if (!r) return end(2);
      take(r);
      if (ended) return;
    }
  });
  // Whoever started it has gone, so it goes too, without finishing.
  o.input.on("end", () => end(0));
  o.input.on("close", () => end(0));
  o.input.on("error", () => end(0));
  return finished;
}
