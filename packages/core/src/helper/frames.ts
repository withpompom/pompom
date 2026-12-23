// The native helper's protocol (docs/capture-plan.md, section 8): versioned, length-prefixed frames
// on a process's input and output. Each frame is a four-byte big-endian length, then that many bytes
// of UTF-8 JSON: a version, a request id, one operation from a fixed list, and checked fields. Bytes
// of files are never sent, but for a picture to the walled reader on Linux and Windows
// (`read-bytes`, docs/picture-reader-plan.md), which may open nothing itself; a frame holds at most
// 64 KB.

import { z } from "zod";
import { WINDOW_STATE_EVENT } from "./window-state.ts";

/** The most windows a copy numbers, and the longest path a page may name (3.3). */
export const MOST_WINDOW_ID = 1_000_000;
export const TITLE_FOR_EVENT = z
  .object({
    window: z.number().int().min(1).max(MOST_WINDOW_ID),
    path: z.string().max(1024),
  })
  .strict();
/**
 * An outside address a window's page asked to open from a click in its note's text (3.2, option b):
 * the server answers `open-link-ok` only when the note that window names holds a link to it.
 */
export const LINK_ASKED_EVENT = z
  .object({
    window: z.number().int().min(1).max(MOST_WINDOW_ID),
    url: z.string().min(1).max(4096),
    /** The copy's number for this ask, echoed by `open-link-ok` so an answer fits only its ask. */
    ask: z.number().int().min(1).max(Number.MAX_SAFE_INTEGER),
  })
  .strict();

/**
 * A file dropped on the Dock tile, handed over through the server's staging folder
 * (docs/dock-steps4-6-plan.md, 4.2): the copy asks for room (`stage-ask`, its own number for the
 * ask, the size and the file's name for the card), the server answers `stage-id` with an id or a
 * refusal, the copy tells `staged` (the length and SHA-256 of what it wrote) or `stage-dropped`, and
 * the server answers `staged` with `stage-done` (taken, or refused with its reason).
 * With its ask the copy sends where the file lies (`path`, as dropped; `held`, the descriptor's own,
 * links resolved; and the `dev` and `ino` of the descriptor it opened), for core alone to judge whether the place is private (`privateSource`);
 * the server never opens it. Left out (a path too long), core counts the capture private.
 * STAGE_LIMIT is capture's CONTENT_LIMIT (a test holds them equal).
 */
export const STAGE_LIMIT = 25 * 1024 * 1024;
/** The bytes of a dropped path, at most (STAGE_PATH_BYTES in apps/open/main.swift). */
export const STAGE_PATH_BYTES = 4096;
const STAGE_ID = z.string().regex(/^[0-9a-f]{32}$/);
/** A path the copy says a dropped file lies at: absolute, no NUL, at most STAGE_PATH_BYTES. */
const STAGE_PATH = z
  .string()
  .refine(
    (p) =>
      p.startsWith("/") && !p.includes("\0") && Buffer.byteLength(p, "utf8") <= STAGE_PATH_BYTES,
  );
export const STAGE_ASK_EVENT = z
  .object({
    ask: z.number().int().min(1).max(Number.MAX_SAFE_INTEGER),
    size: z.number().int().min(0).max(STAGE_LIMIT),
    name: z
      .string()
      .min(1)
      .refine((n) => Buffer.byteLength(n, "utf8") <= 255),
    path: STAGE_PATH.optional(),
    held: STAGE_PATH.optional(),
    dev: z
      .number()
      .int()
      .min(-(2 ** 31))
      .max(Number.MAX_SAFE_INTEGER)
      .optional(),
    ino: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER).optional(),
  })
  .strict()
  // Where it lies comes whole or not at all.
  .refine((f) => [f.held, f.dev, f.ino].every((x) => (x === undefined) === (f.path === undefined)));
/**
 * `ready`: the copy's own code directory hash, 20 bytes in hex (docs/dock-steps4-6-plan.md, 6.2).
 * Not strict: a field a later copy adds is ignored, never refused (4.6, Claude review).
 */
export const READY_EVENT = z.object({
  code: z
    .string()
    .regex(/^[0-9a-f]{40}$/)
    .optional(),
});

export const STAGED_EVENT = z
  .object({
    id: STAGE_ID,
    length: z.number().int().min(0).max(STAGE_LIMIT),
    sha256: z.string().regex(/^[0-9a-f]{64}$/),
  })
  .strict();
/** Why the copy gave up a file it had room for (its words, a fixed list). */
export const STAGE_DROPPED_EVENT = z
  .object({
    id: STAGE_ID,
    reason: z.enum([
      "grew",
      "changed",
      "in-icloud",
      "unreadable",
      "write-failed",
      "staging-folder",
    ]),
  })
  .strict();

/**
 * One drop on the tile told once every capture in it is answered (docs/dock-steps4-6-plan.md, 4.4):
 * how many became captures, the first refusal's word (the copy's or the server's, a plain word the
 * server turns into one of the page's fixed reasons), whether the same drop opened Markdown files or
 * folders, and whether a Pompom window was open when it came. Only for the user's own drop.
 * Its number is on its opens too, so the server waits for their shows and no others (Codex).
 */
export const DROPPED_EVENT = z
  .object({
    /** The copy's number for the drop, also on each of its opens (`received`), so they are matched. */
    drop: z.number().int().min(1).max(Number.MAX_SAFE_INTEGER).optional(),
    captured: z.number().int().min(0).max(50),
    refused: z
      .string()
      .regex(/^[a-z0-9-]{1,32}$/)
      .optional(),
    opened: z.boolean(),
    windowOpen: z.boolean(),
  })
  .strict();

/**
 * The Dock menu (docs/dock-steps4-6-plan.md, 5.2): `menu-list` carries at most MENU_MOST entries,
 * New note and Today first, then places, each under an id the server made for this list alone (a
 * short random string, never a path) and a title of at most MENU_TITLE_MOST characters with no
 * control characters. A choice comes back as `menu-chosen` naming the list and the entry's id; the
 * server resolves it against the list it sent, never anything the copy names (5.3).
 */
export const MENU_MOST = 10;
export const MENU_TITLE_MOST = 120;
export const MENU_ID = z.string().regex(/^[a-z0-9]{10}$/);
// "capture-screen": Capture the screen, while Pompom Capture runs (docs/capture-step5-plan.md, C.2).
export const MENU_KINDS = ["new-note", "today", "capture-screen", "note", "outside"] as const;
export const MENU_ITEM = z
  .object({
    id: MENU_ID,
    kind: z.enum(MENU_KINDS),
    title: z
      .string()
      .min(1)
      .refine((t) => [...t].length <= MENU_TITLE_MOST && !/[\p{Cc}\u2028\u2029]/u.test(t)),
  })
  .strict();
export const MENU_LIST_FIELDS = z
  .object({
    list: z.number().int().min(1).max(Number.MAX_SAFE_INTEGER),
    items: z.array(MENU_ITEM).max(MENU_MOST),
  })
  .strict();
export const MENU_CHOSEN_EVENT = z
  .object({
    list: z.number().int().min(1).max(Number.MAX_SAFE_INTEGER),
    id: MENU_ID,
  })
  .strict();

export const FRAME_VERSION = 1;
/**
 * The window channel's version, said in its hello alone (docs/dock-steps4-6-plan.md, 4.6): 2 from
 * step 4, whose new frames (`stage-ask`, `staged` and their answers, and steps 5 and 6's) a version-1
 * copy does not speak. A hello of any other version is answered `retire`. FRAME_VERSION, every
 * frame's `v`, stays 1: Pompom Read and the paddle reader share it, and their frames did not change
 * (decided 21 November 2026).
 */
export const WINDOW_VERSION = 2;
export const MAX_FRAME = 64 * 1024;

/** The operations the helper's processes take, and nothing else. */
export const OPERATIONS = [
  "read-picture",
  // Pompom Read (docs/capture-step5-plan.md, A.1): its version, and a job in hand stopped.
  "read-status",
  "read-cancel",
  "read-pdf-page",
  // The walled reader on Linux and Windows: a picture's bytes, in pieces, after its read-picture.
  "read-bytes",
  "capture-scroll",
  // Pompom Capture (docs/capture-step5-plan.md, C.2): its state, its key, the crosshair now, and
  // a capture it took put on the clipboard (item 17).
  "capture-status",
  "capture-key",
  "capture-screen",
  "capture-copy",
  "read-clipboard",
  "notify",
  // Open (docs/markdown-reader-step3-plan.md): the panel and the default app.
  "choose-path",
  "set-default-app",
  "restore-default-app",
  "default-app-status",
  // The window copy (docs/dock-step2-plan.md, 2.1): asked of the one long-lived copy over its
  // channel (helper/channel.ts), never of a job's copy.
  "show",
  "menu-list",
  "window-state",
  "sign-in",
  "quit",
  "retire",
  "attach-token",
  "cancel",
  // The server runs without HTTPS: Pompom shows in the browser only (docs/dock-step3-plan.md, 3.1).
  "browser-only",
  // A window's title, the server's answer to `title-for` or a privacy change's "Pompom" (3.3).
  "title",
  // Automatic sign-ins used up: the window's signed-out pages show a line with Sign in (3.9).
  "signed-out-line",
  // The note a window shows holds a link to the address its page asked to open (3.2, option b).
  "open-link-ok",
  // Room in the staging folder for a file dropped on the tile, or its refusal; the file taken (4.2).
  "stage-id",
  "stage-done",
] as const;
export type Operation = (typeof OPERATIONS)[number];

/** A request: what is asked, under an id its answer carries back. */
export interface Request {
  v: typeof FRAME_VERSION;
  id: number;
  op: Operation;
  fields: Record<string, unknown>;
}

/** An answer to the request with the same id: done, with fields, or failed in fixed words. */
export interface Answer {
  v: typeof FRAME_VERSION;
  id: number;
  ok: boolean;
  fields: Record<string, unknown>;
}

/**
 * What the window copy tells the server unasked (docs/dock-step2-plan.md, 2.1), and nothing else:
 * it is ready, a window closed, it received an open, the user asked to quit, the page's answer
 * about unsaved words. (A token is acknowledged by the answer to `attach-token`, 2.6.)
 */
export const EVENTS = [
  "ready",
  "window-closed",
  "window-state",
  "received",
  "quit-asked",
  "unsaved-answer",
  // A window's page names the note it shows; the server answers with `title` (3.3).
  "title-for",
  // A window's page found itself signed out; the user pressed the window's Sign in (3.9).
  "signed-out",
  "sign-in-asked",
  // An outside address clicked in a window's note text, to be checked against that note (3.2).
  "link-asked",
  // A file dropped on the tile: room asked for, the file written, or given up (4.2).
  "stage-ask",
  "staged",
  "stage-dropped",
  // One drop's captures all answered: what the window shows and says (4.4).
  "dropped",
  // An entry chosen from the Dock menu, by the list's number and the entry's id (5.3).
  "menu-chosen",
] as const;
export type EventName = (typeof EVENTS)[number];

/** An event from the window copy: no id, since nothing answers it. */
export interface Event {
  v: typeof FRAME_VERSION;
  ev: EventName;
  fields: Record<string, unknown>;
}

/**
 * The first frame each side of a channel sends, read under any version so a copy and a server of
 * different versions still understand each other well enough to part: the server's hello says
 * `retire` to a copy of another version, which then quits once its windows close. FROZEN FOR GOOD:
 * these four fields, these types, at most HELLO_MAX bytes. Never add, rename or retype a field.
 */
export interface Hello {
  pompom: "hello";
  v: number;
  side: "server" | "window";
  retire: boolean;
}
export const HELLO_MAX = 256;
const HELLO_KEYS = ["pompom", "retire", "side", "v"];

export class FrameError extends Error {}

/** One frame's bytes. */
export function encodeFrame(message: Request | Answer | Event | Hello): Buffer {
  const body = Buffer.from(JSON.stringify(message), "utf8");
  if (body.length > MAX_FRAME) throw new FrameError("A frame is larger than 64 KB.");
  const head = Buffer.alloc(4);
  head.writeUInt32BE(body.length);
  return Buffer.concat([head, body]);
}

const isObject = (x: unknown): x is Record<string, unknown> =>
  typeof x === "object" && x !== null && !Array.isArray(x);

/** An answer as the helper sent it, checked; a FrameError if it is not one. */
export function checkAnswer(x: unknown): Answer {
  if (
    !isObject(x) ||
    x.v !== FRAME_VERSION ||
    !Number.isSafeInteger(x.id) ||
    typeof x.ok !== "boolean" ||
    !isObject(x.fields)
  )
    throw new FrameError("Not an answer in this protocol's version.");
  return x as unknown as Answer;
}

/** A hello as the other side sent it, of `bytes` bytes, checked; a FrameError if not exactly one. */
export function checkHello(x: unknown, bytes: number): Hello {
  if (
    bytes > HELLO_MAX ||
    !isObject(x) ||
    Object.keys(x).sort().join() !== HELLO_KEYS.join() ||
    x.pompom !== "hello" ||
    !Number.isSafeInteger(x.v) ||
    (x.v as number) < 1 ||
    (x.side !== "server" && x.side !== "window") ||
    typeof x.retire !== "boolean"
  )
    throw new FrameError("Not a hello.");
  return x as unknown as Hello;
}

/** Whether a frame calls itself a hello, whatever else it holds. */
export const looksLikeHello = (x: unknown): boolean => isObject(x) && "pompom" in x;

/** An event as the window copy sent it, checked; a FrameError if it is not one. */
export function checkEvent(x: unknown): Event {
  if (
    !isObject(x) ||
    x.v !== FRAME_VERSION ||
    "id" in x ||
    "op" in x ||
    "ok" in x ||
    typeof x.ev !== "string" ||
    !(EVENTS as readonly string[]).includes(x.ev) ||
    !isObject(x.fields)
  )
    throw new FrameError("Not an event in this protocol's version.");
  if (x.ev === "ready" && !READY_EVENT.safeParse(x.fields).success)
    throw new FrameError("Not a copy's ready.");
  if (x.ev === "window-state" && !WINDOW_STATE_EVENT.safeParse(x.fields).success)
    throw new FrameError("Not a window state.");
  if (x.ev === "title-for" && !TITLE_FOR_EVENT.safeParse(x.fields).success)
    throw new FrameError("Not a window's note.");
  if (x.ev === "link-asked" && !LINK_ASKED_EVENT.safeParse(x.fields).success)
    throw new FrameError("Not a window's link.");
  if (x.ev === "stage-ask" && !STAGE_ASK_EVENT.safeParse(x.fields).success)
    throw new FrameError("Not a request for room.");
  if (x.ev === "staged" && !STAGED_EVENT.safeParse(x.fields).success)
    throw new FrameError("Not a staged file.");
  if (x.ev === "stage-dropped" && !STAGE_DROPPED_EVENT.safeParse(x.fields).success)
    throw new FrameError("Not a dropped file.");
  if (x.ev === "dropped" && !DROPPED_EVENT.safeParse(x.fields).success)
    throw new FrameError("Not a drop.");
  if (x.ev === "menu-chosen" && !MENU_CHOSEN_EVENT.safeParse(x.fields).success)
    throw new FrameError("Not a menu choice.");
  return x as unknown as Event;
}

/**
 * Frames out of a stream of chunks, as they complete. A frame past 64 KB, or one that is not JSON,
 * is an error: the channel is then not trusted any more.
 */
const UTF8 = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

export class FrameReader {
  #held = Buffer.alloc(0);

  push(chunk: Buffer): unknown[] {
    return this.pushSized(chunk).map((f) => f.frame);
  }

  /** As `push`, with each frame's size in bytes (the hello has a limit of its own). */
  pushSized(chunk: Buffer): { frame: unknown; bytes: number }[] {
    this.#held = Buffer.concat([this.#held, chunk]);
    const out: { frame: unknown; bytes: number }[] = [];
    for (;;) {
      if (this.#held.length < 4) return out;
      const size = this.#held.readUInt32BE(0);
      if (size > MAX_FRAME) throw new FrameError("A frame is larger than 64 KB.");
      if (this.#held.length < 4 + size) return out;
      const bytes = this.#held.subarray(4, 4 + size);
      this.#held = this.#held.subarray(4 + size);
      try {
        // Strict UTF-8: a malformed byte is refused, never turned into a replacement character.
        out.push({ frame: JSON.parse(UTF8.decode(bytes)), bytes: size });
      } catch {
        throw new FrameError("A frame is not JSON.");
      }
    }
  }
}
