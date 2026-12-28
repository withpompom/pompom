// The strong boundary (step 13B, part 3): the only way note text leaves the Mac or reaches another
// program. Pompom's own cloud model calls, notifications, Apple Reminders, outside clients and
// context bundles all send through `send`, never by building strings themselves.
//
// Text can enter a request only as a sourced value: its text and the notes it came from live in a
// store private to this module, not in properties, and only the trusted reads below make one. Slicing
// and joining are functions here that compute the result's text and sources from that store. A
// request has a fixed shape. At send, every source is read again and classified by the current files
// and settings, the client's grant is checked, and the bytes are made and handed over in one step: if
// anything moved since the request was built, it is built again. Outside editors are seen within the
// file read at send; a change in the instant after it is the limit written down in the plan.

import { closeSync, fstatSync } from "node:fs";
import { posix } from "node:path";
import { privateTrashNames } from "../files/trash.ts";
import { asParsed, type KeptNote, parseNote, parseNoteKept, titleOf } from "../markdown/parse.ts";
import type { ParagraphTable, TableRow } from "../markdown/table-rows.ts";
import { pieceLines } from "../meaning/pieces.ts";
import { staysHere } from "../search/file-type.ts";
import { type SearchResult, search } from "../search/search.ts";
import { searchOffThread } from "../search/search-thread.ts";
import type { SearchIndex } from "../search/store.ts";
import { isGuidelines } from "../vault/guidelines.ts";
import { inPrivateFolder } from "../vault/private.ts";
import type { Vault } from "../vault/vault.ts";
import { sha256 } from "../write/records.ts";
import { answerOf } from "./answers.ts";
import { type Audience, mayReceive, seesEverything } from "./audience.ts";
import { type PassageAbout, passageBlock } from "./bundle-format.ts";
import { quoted, quotedPieces, withEdgeSigns } from "./cited-words.ts";
import {
  classifyNote,
  noteFacts,
  noteMarkedAsScreenshot,
  type Privacy,
  type PrivacyPolicy,
  readPolicy,
  screenshotNote,
  stricter,
} from "./classify.ts";
import { clientRights, rightsUnchanged } from "./clients.ts";
import { type GrantClient, type GrantState, readGrant, withGrantLock } from "./grants.ts";
import {
  guessedPath,
  type LinkJudge,
  redactRange,
  redactWords,
  unnamed,
  unnamedInPlace,
  type WrittenLink,
  writtenLinks,
} from "./handover-links.ts";
import { netNames, targetNamed, targetNames } from "./names-not-public.ts";
import { publicOnly } from "./shadow.ts";
import { tokens } from "./words.ts";

/**
 * A note a value came from, as it was read: its path and the hash of the bytes read. Or a PDF in the
 * vault (`kind: "pdf"`, docs/capture-step4-1b-plan.md, section 4): its path and the hash of its bytes
 * as the index read them, whose text the store holds; checked again as an attachment, never as a
 * note. Or a picture in the vault whose words Pompom Read found (`kind: "picture"`,
 * docs/capture-step5-plan.md, part B item 3), sourced and checked as a PDF is; only a guest or the
 * terminal ever receives one (`picturesFor`).
 */
export interface Source {
  path: string;
  hash: string;
  /** The note's `id` property, when it has a plain one: follows the note through moves. */
  id?: string;
  kind?: "pdf" | "picture";
}

/** A source as kept and handed out: only its own fields. */
const copySource = (s: Source): Source => ({
  path: s.path,
  hash: s.hash,
  ...(s.id ? { id: s.id } : {}),
  ...(s.kind === "pdf" || s.kind === "picture" ? { kind: s.kind } : {}),
});

/** Where a passage is: its note, and the paragraph's position and hash there when it was read. */
export interface Locator {
  path: string;
  pos: number;
  hash: string;
  /** A table's row sent as a record (docs/ask-tables-plan.md, step 3): `pos` and `hash` are its table's. */
  row?: RowLocator;
}

/**
 * A table's row: its line when it was read, the hash of its table's column names in order, and the
 * hash of its values as a list. Found again only in a table with the same columns.
 */
export interface RowLocator {
  line: number;
  table: string;
  hash: string;
  /**
   * When read, another row of a table with the same columns had the same values: this row's place
   * among them, from 0. It is found again only at its own line and in the same place among them,
   * never by its values alone, which could be the other's.
   */
  twin?: number;
}

/** A row asked for by a caller, read field by field; undefined when it is not one. */
export function rowAsked(x: unknown): RowLocator | undefined {
  if (typeof x !== "object" || x === null) return undefined;
  const { line, table, hash, twin } = x as {
    line?: unknown;
    table?: unknown;
    hash?: unknown;
    twin?: unknown;
  };
  if (
    typeof line !== "number" ||
    !Number.isSafeInteger(line) ||
    line < 1 ||
    typeof table !== "string" ||
    !table ||
    typeof hash !== "string" ||
    !hash ||
    (twin !== undefined && (typeof twin !== "number" || !Number.isSafeInteger(twin) || twin < 0))
  )
    return undefined;
  return { line, table, hash, ...(typeof twin === "number" ? { twin } : {}) };
}

/** The rows with these values in the tables with these columns, in the note's order. */
export const twinsOf = (
  tables: readonly ParagraphTable[],
  table: string,
  hash: string,
): TableRow[] =>
  tables
    .filter((t) => t.table === table)
    .flatMap((t) => t.rows)
    .filter((r) => r.hash === hash);

/** A row as kept and handed out: only its own fields. */
const rowOf = (r: RowLocator): RowLocator => ({
  line: r.line,
  table: r.table,
  hash: r.hash,
  ...(r.twin !== undefined ? { twin: r.twin } : {}),
});

/** A locator as kept and handed out: only its own fields, its row copied too. */
const copyLocator = (l: Locator): Locator => ({
  path: l.path,
  pos: l.pos,
  hash: l.hash,
  ...(l.row ? { row: Object.freeze(rowOf(l.row)) } : {}),
});

/**
 * A note an earlier turn of an Ask thread depended on: by path, and by id when it has one, so a
 * note moved since is still found and one that took its path is not mistaken for it.
 */
export interface Dep {
  path: string;
  id?: string;
  /** The hash of the note's bytes when it was read: who it was, for a note with no id. */
  hash?: string;
  /** The hash of the paragraph it gave: a note with no id is the same note while it still has it. */
  para?: string;
  /**
   * A PDF in the vault: checked as an attachment, by its path and its bytes' hash. Or a link whose
   * words went: `path` is the note it stood in and `to` its target as written, judged again as it
   * was then, so a linked note may be edited, but not made private.
   */
  kind?: "pdf" | "link";
  to?: string;
  /** For a link: a Markdown one, whose address is a path. */
  markdown?: true;
  /** For a link: the words it left, and the path it led to then, whose `id` and `hash` these are. */
  words?: string;
  at?: string;
}

/** One dependency, as one pass tells it from the others. */
export const depKey = (d: Dep): string =>
  JSON.stringify([
    d.path,
    d.id ?? "",
    d.hash ?? "",
    d.para ?? "",
    d.kind ?? "",
    d.to ?? "",
    d.markdown ?? false,
    d.words ?? "",
    d.at ?? "",
  ]);

/** The most notes one item of history may name; more is refused, never cut short. */
const MAX_DEPS = 10_000;

/** A dependency as kept: only its own fields, as strings. */
const depOf = (d: unknown): Dep => {
  const x = (typeof d === "object" && d !== null ? d : {}) as Record<string, unknown>;
  if (typeof x.path !== "string")
    throw new BoundaryError("refused", "A note it came from has no path.");
  // A kind it does not know (a picture's words never reach Ask's history until merge 2d) is
  // refused, never taken as a note: read as a note, a picture's bytes would judge it by a note's
  // rule, not an attachment's (Claude review of merge 2c, piece 2).
  if (x.kind === "link") {
    if (typeof x.to !== "string") throw new BoundaryError("refused", HISTORY_CHANGED);
    return {
      path: x.path,
      kind: "link",
      to: x.to,
      ...(x.markdown === true ? { markdown: true as const } : {}),
      ...(typeof x.words === "string" ? { words: x.words } : {}),
      ...(typeof x.at === "string" && x.at ? { at: x.at } : {}),
      ...(typeof x.id === "string" && x.id ? { id: x.id } : {}),
      ...(typeof x.hash === "string" && x.hash ? { hash: x.hash } : {}),
    };
  }
  if (x.kind !== undefined && x.kind !== "pdf") throw new BoundaryError("refused", HISTORY_CHANGED);
  return {
    path: x.path,
    ...(typeof x.id === "string" && x.id ? { id: x.id } : {}),
    ...(typeof x.hash === "string" && x.hash ? { hash: x.hash } : {}),
    ...(typeof x.para === "string" && x.para ? { para: x.para } : {}),
    ...(x.kind === "pdf" ? { kind: "pdf" as const } : {}),
  };
};

/** Why something was not sent. The message never holds note text. */
export class BoundaryError extends Error {
  readonly reason: "refused" | "held";
  constructor(reason: "refused" | "held", message: string) {
    super(message);
    this.name = "BoundaryError";
    this.reason = reason;
  }
}

type Payload =
  | {
      kind: "sourced";
      text: string;
      sources: Source[];
      locator?: Locator;
      /** For a bundle's passage: whose words, and where it is, made here. */
      about?: PassageAbout;
      /**
       * A table's row sent as a record: how many rows its table has (an empty row is none), counted
       * from the same read, so the request can say when only some of them are given.
       */
      tableRows?: number;
      /** A notice's title, made by `comingUp` from a day and a time only. */
      comingUp?: true;
    }
  | { kind: "constant"; id: string; text: string }
  | {
      kind: "input";
      field: string;
      text: string;
    }
  | {
      kind: "history";
      /** Which earlier turn, from 1, and what this item of it is. */
      turn: number;
      part: HistoryPart;
      text: string;
      /** The notes it came from, checked again at handoff. */
      deps: Dep[];
      /**
       * A short form's "Sources:" line: titles of notes among its deps, each written here. Not put
       * through the quotation check, as a passage's title is not: a private note linking a public
       * note by its title does not make that title private.
       */
      titles: string[];
      /** Where each title was read, exactly: checked again at handoff at that path, by its bytes. */
      titleSources: Source[];
    }
  | { kind: "date"; text: string };

/** The only place a value's text lives. A value not in it was not made here, and is refused. */
const PAYLOAD = new WeakMap<object, Payload>();
/** Held only by this module, so nothing else can construct a value. */
const TOKEN = Object.freeze({});

function make<T extends object>(cls: new (t: object) => T, payload: Payload): T {
  const v = new cls(TOKEN);
  // Kept as frozen copies, so nothing handed out can change what a value says it came from.
  const kept =
    payload.kind === "sourced"
      ? {
          ...payload,
          sources: Object.freeze(
            payload.sources.map((s) => Object.freeze(copySource(s))),
          ) as Source[],
        }
      : { ...payload };
  if (kept.kind === "history")
    kept.deps = Object.freeze(kept.deps.map((d) => Object.freeze(depOf(d)))) as Dep[];
  if (kept.kind === "sourced" && kept.locator)
    kept.locator = Object.freeze(copyLocator(kept.locator));
  if (kept.kind === "sourced" && kept.about) kept.about = Object.freeze({ ...kept.about });
  PAYLOAD.set(v, Object.freeze(kept) as Payload);
  return v;
}

/** The items of an array, read by index: never through a method or iterator the caller supplied. */
function itemsOf(list: unknown): unknown[] {
  if (!Array.isArray(list)) throw new BoundaryError("refused", "Expected a list.");
  const n = Number(Object.getOwnPropertyDescriptor(list, "length")?.value ?? 0);
  const out: unknown[] = [];
  for (let i = 0; i < n && i < 10_000; i++)
    out.push(Object.getOwnPropertyDescriptor(list, i)?.value);
  return out;
}

abstract class Value {
  constructor(token: object) {
    if (token !== TOKEN) throw new BoundaryError("refused", "Only Pompom's own reads make these.");
    Object.freeze(this);
  }
  /** Never serialised by accident: only `send` turns a value into bytes. */
  toJSON(): never {
    throw new BoundaryError("refused", "A sourced value can only be sent through the boundary.");
  }
  toString(): string {
    return "[text held by the boundary]";
  }
}

/** Note text, with the notes it came from. */
export class Sourced extends Value {}
/** Fixed text from the registry below, for one field. */
export class Constant extends Value {}
/** What you typed, captured where it entered Pompom, for one field. */
export class Input extends Value {}
/**
 * Part of an Ask thread's earlier turn, carried into a follow-up: its question, its answer, or its
 * short form. Made only by `SourcedReads.history`, which checks every note it came from.
 */
export class History extends Value {}

/** What an item of history is. */
export type HistoryPart = "question" | "answer" | "short";

/** An earlier turn's text to carry, with the notes it came from, as Ask keeps it. */
export interface HistoryItem {
  turn: number;
  part: HistoryPart;
  text: string;
  deps: Dep[];
  /**
   * For a short form: the paths its sources were read at, each the path of one of `deps`. The
   * boundary writes their titles as the notes read now (a note renamed since keeps its thread).
   */
  cited?: string[];
  /**
   * Its turn was answered from screenshot text (a marked note or a PDF page read from a picture):
   * it goes to a cloud model only while the screenshots setting is on, judged here against the
   * policy this request is built under, and never in a handover.
   */
  screenshot?: true;
}

/** The most titles a short form names. */
export const MAX_TITLES = 8;

/** A short form's text with its "Sources:" line, as the request carries it: made only here. */
export const withSources = (text: string, titles: readonly string[]): string =>
  titles.length ? `${text}\nSources: ${titles.join("; ")}` : text;

/** Said when history depends on a note that is now private, unknown, a screenshot or gone. */
export const HISTORY_CHANGED =
  "A note an earlier answer used is private now or gone, so this thread cannot go on with Claude. Ask again without private notes to carry on.";

/** The fixed texts a request may carry, each for named fields only. */
const CONSTANTS: Record<string, { text: string; fields: string[] }> = {
  "notification.private": { text: "Reminder from Pompom", fields: ["title", "body"] },
  "notification.title": { text: "Pompom", fields: ["title"] },
  "notification.missed": {
    text: "Reminders were missed while the computer was asleep or off. They are in Today.",
    fields: ["body"],
  },
  "notification.test": { text: "Notifications from Pompom are working.", fields: ["body"] },
  "notification.morning": {
    text: "Tasks for today are in Pompom.",
    fields: ["body"],
  },
  "notification.held": {
    text: "Reminders came in while you focused. They are in Pompom.",
    fields: ["body"],
  },
  "join.paragraph": { text: "\n\n", fields: ["separator"] },
  "join.line": { text: "\n", fields: ["separator"] },
  "check.prompt": { text: "Reply with OK.", fields: ["prompt"] },
};

export function constant(id: string): Constant {
  const c = CONSTANTS[id];
  if (!c) throw new BoundaryError("refused", `No constant called "${id}".`);
  return make(Constant, { kind: "constant", id, text: c.text });
}

/**
 * Your own words for one field, such as a question typed in Ask: they go as written (24
 * November 2026), and only Ask's requests take them.
 */
/** Today's date on this Mac, for a question that depends on it: "Thursday 8 October 2026 (Europe/London)". */
export class Today extends Value {}

/**
 * Today, made only from a time and a time zone: a weekday, a date and the zone's name, checked to be
 * nothing else, so no other text can travel in its place.
 */
export function today(now: number, timeZone: string): Today {
  const zone = /^[A-Za-z_]+(?:\/[A-Za-z0-9_+-]+){0,2}$/.test(timeZone) ? timeZone : "UTC";
  const text = `${new Intl.DateTimeFormat("en-GB", {
    weekday: "long",
    day: "numeric",
    month: "long",
    year: "numeric",
    timeZone: zone,
  }).format(new Date(now))} (${zone})`;
  if (!/^[A-Za-z]+,? \d{1,2} [A-Za-z]+ \d{4} \([A-Za-z0-9_/+-]+\)$/.test(text))
    throw new BoundaryError("refused", "Today's date could not be written.");
  return make(Today, { kind: "date", text });
}

export function captureInput(field: string, text: string): Input {
  return make(Input, { kind: "input", field: String(field), text: String(text) });
}

const payloadOf = (v: unknown): Payload | undefined =>
  typeof v === "object" && v !== null ? PAYLOAD.get(v) : undefined;

/**
 * The words of a passage Pompom sent that a model's quotation names, in the passage's own
 * characters, or null when they are not in it (docs/ask-signature-plan.md, part B): the screen lights
 * these, never the model's text. Only for a passage from Pompom's own reads.
 */
export function quotedIn(v: Sourced, quote: string): string | null {
  const p = payloadOf(v);
  return p?.kind === "sourced" ? quoted(p.text, String(quote)) : null;
}

/**
 * As `quotedIn`, for a table's row sent as a record (docs/ask-tables-plan.md, step 4): the words, and
 * the cells they cover, each by its column's place and the range within its value. A quotation of
 * column names only covers no cell. Null when the words are not in the passage.
 */
export function quotedCells(
  v: Sourced,
  quote: string,
  cells: readonly { column: number; from: number; to: number }[],
): {
  words: string;
  cells: { column: number; from: number; to: number; text: string }[];
} | null {
  const p = payloadOf(v);
  if (p?.kind !== "sourced") return null;
  // Looked for in the record first: a value also in the title or heading above it ("Renewals ›
  // Insurance") is the cell's (Claude review).
  const start = cells.length ? Math.min(...cells.map((c) => c.from)) : 0;
  const inRecord = quotedPieces(p.text.slice(start), String(quote));
  const found = inRecord
    ? {
        words: inRecord.words,
        pieces: inRecord.pieces.map((x) => ({ from: x.from + start, to: x.to + start })),
      }
    : quotedPieces(p.text, String(quote));
  if (!found) return null;
  const out: { column: number; from: number; to: number; text: string }[] = [];
  for (const piece of found.pieces)
    for (const c of cells) {
      const from = Math.max(piece.from, c.from);
      const to = Math.min(piece.to, c.to);
      // The cited words of the cell too: the screen finds them in the cell as drawn, whose text
      // need not be the shown value character for character (a <br>, a footnote, maths).
      if (from < to)
        out.push({
          column: c.column,
          from: from - c.from,
          to: to - c.from,
          text: p.text.slice(from, to),
        });
    }
  // The words with their edge signs, as `quoted` gives them; the cells keep what was found.
  const edges = withEdgeSigns(
    p.text,
    (found.pieces[0] as { from: number }).from,
    (found.pieces[found.pieces.length - 1] as { to: number }).to,
    String(quote),
  );
  return { words: p.text.slice(edges.from, edges.to), cells: out };
}

function sourcedOf(v: unknown): { text: string; sources: Source[] } {
  const p = payloadOf(v);
  if (p?.kind !== "sourced")
    throw new BoundaryError("refused", "Expected note text from Pompom's own reads.");
  return p;
}

const mergeSources = (lists: Source[][]): Source[] => {
  const seen = new Map<string, Source>();
  for (const list of lists)
    for (const s of list) seen.set(`${s.kind ?? "note"}\0${s.path}\0${s.hash}`, s);
  return [...seen.values()];
};

/**
 * A notice's title, "Coming up on Wed 21 Oct at 15:00" (docs/task-reminder-offer-plan.md, part B):
 * made only from a day and a time, checked to be nothing else, and bound to the note they were read
 * from as its text is, so the boundary checks that note again before it goes, and a note made private
 * since sends none of it.
 */
export function comingUp(note: Sourced, day: string, time?: string): Sourced {
  const p = sourcedOf(note);
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(day);
  if (!m || (time !== undefined && !/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(time)))
    throw new BoundaryError("refused", "A notice's day could not be written.");
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const at = new Date(Date.UTC(y, mo - 1, d));
  if (at.getUTCMonth() !== mo - 1) throw new BoundaryError("refused", "Not a day.");
  const days = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
  const months = [
    "Jan",
    "Feb",
    "Mar",
    "Apr",
    "May",
    "Jun",
    "Jul",
    "Aug",
    "Sep",
    "Oct",
    "Nov",
    "Dec",
  ];
  const text = `Coming up on ${days[at.getUTCDay()]} ${d} ${months[mo - 1]}${time ? ` at ${time}` : ""}`;
  if (!/^Coming up on [A-Z][a-z]{2} \d{1,2} [A-Z][a-z]{2}(?: at \d{2}:\d{2})?$/.test(text))
    throw new BoundaryError("refused", "A notice's day could not be written.");
  return make(Sourced, { kind: "sourced", text, sources: p.sources, comingUp: true });
}

/**
 * The morning notice's body, "4 tasks today: Call the bank, Order the force sensor, and 2 more"
 * (docs/reminders-review-plan.md, B4): a count, and the words of at most two tasks, each a slice of
 * the note it was read from and bound to it, so the boundary checks those notes again before it
 * goes. A private task is only counted: its words are never given here, since Pompom's reads give
 * none for a note a notification may not carry. Open tasks with no time from earlier days are only
 * counted after them, never named, in the To do card's own word, "· 2 overdue" (19 November
 * 2026; "overdue", 22 November 2026); with none due
 * today the notice is their count alone.
 */
export function morningTasks(total: number, titles: Sourced[], earlier = 0): Sourced {
  // Read as a plain list, never through its own methods, so nothing can stand in for a note's slice
  // (Codex's review, 6 November 2026).
  const list = itemsOf(titles);
  const counts = (n: number, most: number) => Number.isInteger(n) && n >= 0 && n <= most;
  if (
    !counts(total, 9999) ||
    !counts(earlier, 1e9) ||
    total + earlier < 1 ||
    list.length > Math.min(2, total)
  )
    throw new BoundaryError("refused", "The morning notice could not be written.");
  const named = list.map((t) => sourcedOf(t));
  const words = named.map((p) => p.text.replace(/\s+/g, " ").trim());
  if (words.some((w) => !w))
    throw new BoundaryError("refused", "The morning notice could not be written.");
  const more = total - words.length;
  const count = `${total} ${total === 1 ? "task" : "tasks"} today`;
  const today = words.length
    ? `${count}: ${words.join(", ")}${more ? `, and ${more} more` : ""}`
    : count;
  // Past 9,999 it says so, "9999+" (Codex's recheck): never a count that looks exact and is not.
  const n = earlier > 9999 ? "9999+" : String(earlier);
  const before = earlier === 1 ? "1 overdue task" : `${n} overdue tasks`;
  const text = !earlier ? today : total ? `${today} · ${n} overdue` : before;
  return make(Sourced, {
    kind: "sourced",
    text,
    sources: mergeSources(named.map((p) => p.sources)),
  });
}

/** What a notice's title may say, and nothing else (checked again where it is sent). */
const COMING_UP = /^Coming up on [A-Z][a-z]{2} \d{1,2} [A-Z][a-z]{2}(?: at \d{2}:\d{2})?$/;

/** Part of a value, by character positions. It keeps every source. */
export function slice(v: Sourced, start: number, end?: number): Sourced {
  const p = sourcedOf(v);
  return make(Sourced, { kind: "sourced", text: p.text.slice(start, end), sources: p.sources });
}

/** Values joined by a fixed separator, with all their sources. */
export function join(parts: Sourced[], separator: Constant = constant("join.paragraph")): Sourced {
  const sep = payloadOf(separator);
  if (sep?.kind !== "constant" || !CONSTANTS[sep.id]?.fields.includes("separator"))
    throw new BoundaryError("refused", "A join takes a separator constant.");
  const ps = itemsOf(parts).map((x) => sourcedOf(x));
  return make(Sourced, {
    kind: "sourced",
    text: ps.map((p) => p.text).join(sep.text),
    sources: mergeSources(ps.map((p) => p.sources)),
  });
}

/** Which notes a value came from: paths only, for citations. */
export const sourcesOf = (v: Sourced): Source[] =>
  sourcedOf(v).sources.map((s) => ({
    path: s.path,
    hash: s.hash,
    ...(s.kind === "pdf" || s.kind === "picture" ? { kind: s.kind } : {}),
  }));

/**
 * The trusted reads: the only makers of sourced values. Each leaves out what the audience may not
 * receive before choosing, ranking or counting, and a note it may not receive reads as missing.
 */
/** How many results each of Ask's searches takes (askPassages). */
const ASK_PER_QUERY = 8;
/**
 * The paragraphs a hit brings with it (docs/ask-signature-plan.md, part B0): one before and two
 * after within its own section; a short note whole, nearest first, at most four a hit; a long
 * neighbour left out, never cut.
 */
const ASK_NEIGHBOURS = { before: 1, after: 2, perHit: 4, paraChars: 1_200, wholeNote: 2_000 };
/**
 * The rows a table hit sends (docs/ask-tables-plan.md, step 1): its best three, or all of them when
 * it has no more. They count once against the note's limit, as the table did: counted one by one,
 * a table's rows took every place a note had, and the paragraph after it holding the answer was
 * left out; sent as its best rows only, a three-row table lost the row with none of the words
 * (the standing questions, 16 November 2026: three answers right before went wrong).
 */
const ASK_TABLE_ROWS = 3;

/** What Ask's searches warmed ahead of a request hold: readable only inside this file. */
interface Warmed {
  index: SearchIndex;
  revision: number;
  names: number;
  /** The time every search of the request is made at, so all of them read dates alike. */
  now: number;
  publicOnly: boolean;
  /** Whether the searches asked for PDFs' pages too: taken only by a pass that asks the same. */
  pdfs: boolean;
  lists: ReadonlyMap<string, readonly SearchResult[]>;
  /** Notes close in meaning to the question (part D2): hints only, each read again in the build. */
  meaning: readonly MeaningHint[];
  /**
   * Part D2 is on for this request (Ask's and search by meaning's switches, and a finder): only
   * then do links from the best notes add passages too (Codex review of D2).
   */
  d2: boolean;
  /**
   * What PDF search reads that the change counter does not always mark (`pdfSearchState`), as it
   * was before the searches: a PDF read again meanwhile leaves them unused (Codex, 15 November 2026).
   */
  pdfState: string | undefined;
  /** The search by meaning asked, finder and words, so its hints are reused only for the same. */
  asked: { find: MeaningFinder; query: string } | undefined;
}

/**
 * A note close in meaning to Ask's question (docs/ask-signature-plan.md, part D2): its path and the
 * words of the piece that matched. Never text to send: the build reads the note again, as it is
 * now and for its audience, and sends its own paragraphs, as for any hit.
 */
export interface MeaningHint {
  path: string;
  words: string;
}
/** Finds notes close in meaning to a question, public notes only, best first. */
export type MeaningFinder = (query: string, signal: AbortSignal) => Promise<readonly MeaningHint[]>;
/** The longest Ask waits for the meaning half: a cold or slow model leaves it text only. */
const MEANING_WAIT_MS = 1_500;
/** At most this many notes close in meaning are taken, ranked as one more search. */
const ASK_MEANING = 8;
/** One hop of links (part D2): from this many best notes, this many links each, this many passages. */
const ASK_LINKS = { from: 3, perNote: 5, passages: 3 };

/** The finder's answer within the wait, or none: Ask never fails or waits longer for it. */
async function meaningHints(
  find: MeaningFinder | undefined,
  query: string,
): Promise<readonly MeaningHint[]> {
  if (!find || query.trim() === "") return [];
  const stop = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const late = new Promise<readonly MeaningHint[]>((done) => {
      timer = setTimeout(() => {
        stop.abort();
        done([]);
      }, MEANING_WAIT_MS);
    });
    const asked = Promise.resolve()
      .then(() => find(query, stop.signal))
      .catch(() => []);
    const found: unknown = await Promise.race([asked, late]);
    if (!Array.isArray(found)) return [];
    return found
      .filter((h): h is MeaningHint => typeof h?.path === "string" && typeof h?.words === "string")
      .slice(0, ASK_MEANING);
  } finally {
    clearTimeout(timer);
  }
}
/** How long warmed searches stay good: a request uses them within seconds. */
const WARM_MS = 60_000;
let takeWarm: (w: WarmSearches | undefined) => Warmed | undefined;

/**
 * Ask's searches run ahead of one request, in a worker thread so a search typed meanwhile is
 * answered at once (docs/ask-plan.md, section 8; docs/ask-followups-plan.md, section 6). Made only here and taken
 * by one send only. What it holds is readable only by the boundary (a private field, checked by
 * brand, so no look-alike passes), and is only a list of candidates: every hit is still read,
 * classified and checked inside the request's synchronous build and commit. Searches warmed at
 * another index revision or resolver generation, for another size or audience, or more than a
 * minute ago, are not used.
 */
export class WarmSearches {
  #data: Warmed | undefined;

  constructor(token: object, data: Warmed) {
    if (token !== TOKEN) throw new BoundaryError("refused", "Only the boundary warms searches.");
    this.#data = data;
  }

  static {
    takeWarm = (w) => {
      if (typeof w !== "object" || w === null || !(#data in w)) return undefined;
      const data = w.#data;
      // One request only: a second send searches as usual.
      w.#data = undefined;
      return data;
    };
  }
}

/** What PDF search reads, as `pdfSearchState`; one that cannot be read matches nothing. */
const pdfStateOf = (index: SearchIndex): string | undefined => {
  try {
    return index.pdfSearchState();
  } catch {
    return undefined;
  }
};

/**
 * Whether warmed searches still match the index and the clock now: on the same day too, as words
 * such as "today" read the day of the searches' clock (Codex, 15 November 2026).
 */
const warmGood = (w: Warmed, index: SearchIndex) =>
  w.index === index &&
  w.revision === index.changeCounter() &&
  w.names === index.namesGeneration() &&
  w.pdfState !== undefined &&
  w.pdfState === pdfStateOf(index) &&
  Date.now() - w.now >= 0 &&
  Date.now() - w.now < WARM_MS &&
  new Date(w.now).toDateString() === new Date().toDateString();

/**
 * Run Ask's searches for an audience ahead of its request (askPassages takes them).
 *
 * `more.early`: searches already begun for this same request with the question's own words, while
 * the model wrote its search phrases (docs/ask-signature-plan.md, "L first, and Ask's speed", (b)).
 * They are taken (so no other send can use them) and kept only as they would be made now: at the
 * same state of the index and for the same audience. Then only the queries they lack are searched,
 * at their time, so every list of the request is made at one state and one time, exactly as when
 * all are searched together; otherwise all are searched again, as without them. Their notes close
 * in meaning are kept as they are: hints only, asked with the same words either way.
 */
export async function warmAskSearches(
  index: SearchIndex,
  queries: string[],
  audience: Audience,
  /** Part D2: notes close in meaning to the question, beside the text searches. */
  meaning?: { find: MeaningFinder; query: string },
  more?: {
    early?: WarmSearches;
    /** A bench's clock: how long the text searches and the meaning half each took, ms. */
    timed?: (what: "text" | "meaning", ms: number) => void;
  },
): Promise<WarmSearches> {
  const publicOnly = !seesEverything(audience);
  const had = takeWarm(more?.early);
  // Kept only as `warmGood` keeps them: the same index, PDFs and day as now.
  const early =
    had && had.publicOnly === publicOnly && had.pdfs && had.lists.size > 0 && warmGood(had, index)
      ? had
      : undefined;
  const now = early?.now ?? Date.now();
  const revision = index.changeCounter();
  const names = index.namesGeneration();
  const pdfState = pdfStateOf(index);
  // PDFs' pages too, as Ask's pass asks (docs/capture-step4-1b-plan.md, section 8): candidates
  // only, every hit read and checked again in the build.
  const options = { limit: ASK_PER_QUERY, now, pdfs: true, ...(publicOnly ? { publicOnly } : {}) };
  const wanted = [...new Set(queries)];
  const lacking = early ? wanted.filter((q) => !early.lists.has(q)) : wanted;
  const clock = async <T>(what: "text" | "meaning", run: () => Promise<T>): Promise<T> => {
    if (!more?.timed) return run();
    const t0 = performance.now();
    try {
      return await run();
    } finally {
      more.timed(what, performance.now() - t0);
    }
  };
  // In a worker thread, all at one state of the index, so typing is not held while they run
  // (docs/ask-followups-plan.md, section 6). Taken only when that state is the one asked at and
  // nothing moved meanwhile; otherwise nothing is warmed and the build searches as usual.
  const [off, hints] = await Promise.all([
    early && lacking.length === 0
      ? { revision, lists: new Map<string, SearchResult[]>() }
      : clock("text", () => searchOffThread(index, lacking, options)),
    // The hints are reused only from searches kept, and asked of the same finder with the same
    // words; otherwise asked again now (Codex, 15 November 2026).
    early &&
    early.d2 === (meaning !== undefined) &&
    early.asked?.find === meaning?.find &&
    early.asked?.query === meaning?.query
      ? early.meaning
      : clock("meaning", () => meaningHints(meaning?.find, meaning?.query ?? "")),
  ]);
  const good =
    off !== undefined &&
    off.revision === revision &&
    index.changeCounter() === revision &&
    index.namesGeneration() === names &&
    pdfState !== undefined &&
    pdfStateOf(index) === pdfState;
  const lists: ReadonlyMap<string, readonly SearchResult[]> = good
    ? new Map<string, readonly SearchResult[]>([...(early?.lists ?? []), ...off.lists])
    : new Map();
  return new WarmSearches(TOKEN, {
    index,
    revision,
    names,
    now,
    publicOnly,
    pdfs: true,
    lists,
    meaning: hints,
    d2: meaning !== undefined,
    pdfState,
    asked: meaning,
  });
}

export class SourcedReads {
  readonly #vault: Vault;
  readonly #index: SearchIndex | undefined;
  readonly #audience: Audience;
  readonly #policy: PrivacyPolicy;
  /** History's notes found good in this build (one pass): each is read and checked once. */
  readonly #depsChecked = new Set<string>();
  /** The title of each dependency read in this pass, by the same key as `#depsChecked`. */
  readonly #depTitles = new Map<string, string | null>();
  readonly #warm: Warmed | undefined;
  /** Each PDF as it is now, read once in this build (one pass); the handoff reads it again. */
  readonly #pdfsNow = new Map<string, ReturnType<typeof pdfNow>>();
  /**
   * Passages of screenshot text left out of a cloud model's request because the screenshots
   * setting is off (docs/capture-step5-plan.md, part B item 5), so Ask's answer can say so.
   */
  screenshotsLeftOut = 0;
  /** Each note's links, judged for what goes to a cloud model (`#outgoing`): one judge per note. */
  readonly #judges = new Map<string, LinkJudge>();
  /** Each note as last read with its links to private notes hidden, and which those were (`#outgoing`). */
  readonly #shown = new Map<
    string,
    { parsed: KeptNote; hidden: ReadonlySet<string>; shown: KeptNote | null }
  >();
  /** The paragraph `#outgoing` was last asked about, and its answer: a table is asked once a row. */
  #lastShown:
    | {
        parsed: KeptNote;
        pos: number;
        shown: KeptNote | null;
      }
    | undefined;
  /** The names of what is not public (privacy/names-not-public.ts): read once, when first needed. */
  /** Null when nobody can say: asked once in a build, however many links there are. */
  #names: ReadonlySet<string> | null | undefined;
  /** How private each link's target is now, read once in this build whichever note links it. */
  readonly #targets = new Map<string, Privacy>();
  /** Each note's links whose words may have gone into this build: judged again as it is sent. */
  readonly #admitted = new Map<string, Map<string, { link: WrittenLink; at?: string }>>();
  /** Each picture as it is now, read once in this build (one pass), as `#pdfsNow`. */
  readonly #picturesNow = new Map<string, ReturnType<typeof pdfNow>>();

  /** Made only by `send`, for the audience it sends to. */
  constructor(
    token: object,
    vault: Vault,
    audience: Audience,
    policy: PrivacyPolicy,
    index?: SearchIndex,
    warm?: Warmed,
  ) {
    if (token !== TOKEN) throw new BoundaryError("refused", "Only send makes these reads.");
    this.#vault = vault;
    this.#audience = audience;
    this.#policy = policy;
    this.#index = index;
    this.#warm = warm;
  }

  /** The bytes of a note, if this audience may receive them now. */
  #read(path: string, screenshots = false): { text: string; source: Source } | null {
    let bytes: Buffer;
    try {
      // Reached through a link to a folder elsewhere: not this path's own file, so it reads as
      // missing, whatever the link points at. Checked on the file opened, in the same read.
      bytes = this.#vault.readExact(path);
    } catch {
      return null;
    }
    const text = bytes.toString("utf8");
    if (!mayReceive(this.#audience, effective(path, text, this.#policy, this.#index, this.#vault)))
      return null;
    // A screenshot's words go to no cloud model while the screenshots setting does not exist.
    // (Ranking reads them, so a screenshot is skipped where passages are chosen, not taken for a
    // note the index has not caught up with.)
    if (
      !screenshots &&
      ((this.#audience.kind === "cloud-model" && !this.#policy.screenshots) ||
        this.#audience.kind === "handover") &&
      screenshotText(path, text)
    )
      return null;
    // The note's own id, when it has a plain one, so the call log can follow it through moves.
    const id = /\.md$/i.test(path) ? noteFacts(path, text).id : undefined;
    return { text, source: { path, hash: sha256(bytes), ...(id ? { id } : {}) } };
  }

  /**
   * A note as one paragraph of it may go to a cloud model: the words of every link in it, or in the
   * headings above it, that reaches a private note hidden (security card S2). The note is read again
   * with those links written as "(a note left out)", so each paragraph, row and cell keeps its
   * place; the rest of the note is not for sending. Only links that stand in what is sent are judged,
   * since judging reads the note linked to, and a long note may link to hundreds. The
   * reading is kept for the note's next paragraphs, with every link into the Private folder hidden
   * from the start, which its path alone tells. Null when the two readings do not match place for
   * place: then no paragraph of the note with a link to hide goes. Only what the parser reads as a
   * link is judged: a name typed inside HTML, code or a half-written link goes as written
   * (CHANGELOG, Known risks).
   */
  #outgoing(path: string, parsed: KeptNote, source: string, pos: number): KeptNote | null {
    let last = this.#lastShown;
    if (last?.parsed !== parsed || last.pos !== pos) {
      last = { parsed, pos, shown: this.#hidden(path, parsed, source, pos) };
      this.#lastShown = last;
    }
    return last.shown;
  }

  /** `#outgoing`'s work: the note with the links of the paragraph at `pos` judged and hidden. */
  #hidden(path: string, parsed: KeptNote, source: string, pos: number): KeptNote | null {
    const places = parsed.places[pos] ?? [];
    const links = parsed.written;
    const judge = this.#judge(path);
    const hide = new Set(
      links.filter(
        (l) =>
          places.some(([from, to]) => l.start < to && l.end > from) &&
          (judge(l)?.privacy ?? "public") !== "public",
      ),
    );
    if (hide.size === 0) return parsed;
    const key = (l: WrittenLink) => `${l.start}:${l.end}`;
    const had = this.#shown.get(path);
    const same = had?.parsed === parsed ? had : undefined;
    if (same && [...hide].every((l) => same.hidden.has(key(l)))) return same.shown;
    const resolver = this.#index?.resolver();
    const all = links.filter(
      (l) =>
        hide.has(l) ||
        same?.hidden.has(key(l)) ||
        inPrivateFolder(resolver?.resolveTarget(l.target, path, l.markdown).to ?? ""),
    );
    const text = asParsed(source);
    const again = parseNoteKept(
      path,
      redactRange(text, 0, text.length, all, judge, unnamedInPlace),
    );
    const shown = samePlaces(parsed, again) ? again : null;
    this.#shown.set(path, { parsed, hidden: new Set(all.map(key)), shown });
    return shown;
  }

  /**
   * Whether every link whose words may have gone into this build would be judged the same now: asked
   * at the moment of sending, since nothing else notices a linked note made private meanwhile, or a
   * name that now leads to another note. Each is worked out afresh, as are the names not public, and
   * by names as the index has them committed, whether or not the server has been told yet.
   */
  linksStillPublic(): boolean {
    this.#names = undefined;
    const links = [...this.#admitted.values()].flatMap((m) => [...m.values()]);
    if (links.length === 0) return true;
    this.#index?.catchUpNames();
    const read = new Map<string, Privacy>();
    for (const [from, links] of this.#admitted) {
      const judge = this.#judgeOf(from, read);
      for (const { link } of links.values())
        if ((judge(link)?.privacy ?? "public") !== "public") return false;
    }
    return true;
  }

  /** The links judged public in these notes: their words may have gone with them. */
  linksIn(sources: Source[]): LinkSent[] {
    const sent = new Set(sources.map((s) => s.path));
    return [...this.#admitted].flatMap(([from, links]) =>
      sent.has(from)
        ? [...links.values()]
            // A link to a heading of its own note names no other.
            .filter(({ link }) => link.target.trim() !== "")
            .map(({ link, at }) => {
              const note = at === undefined ? undefined : noteAt(this.#index, at);
              return {
                from,
                to: link.target,
                ...(link.markdown ? { markdown: true as const } : {}),
                words: link.words,
                ...(at === undefined ? {} : { at }),
                ...(note?.id ? { id: note.id } : {}),
                ...(note?.hash ? { hash: note.hash } : {}),
              };
            })
        : [],
    );
  }

  /**
   * The names and aliases of everything not public. Null while nobody can say: not every note is
   * read yet, or the index judged them by other private tags than these.
   */
  #notPublic(): ReadonlySet<string> | undefined {
    if (this.#names === undefined)
      this.#names = namesNotPublic(this.#vault, this.#index, this.#policy) ?? null;
    return this.#names ?? undefined;
  }

  /** The judge of one note's links for what leaves here, each target read once in this build. */
  #judge(path: string): LinkJudge {
    const had = this.#judges.get(path);
    if (had) return had;
    const judge = this.#judgeOf(path, this.#targets);
    const admitted = new Map<string, { link: WrittenLink; at?: string }>();
    this.#admitted.set(path, admitted);
    const noting: LinkJudge = (l) => {
      const to = judge(l);
      if ((to?.privacy ?? "public") === "public")
        // By its words too: one note may be linked under several names, each gone with the text.
        admitted.set(`${l.markdown ? "m" : "w"}\0${l.target}\0${l.words}`, {
          link: l,
          ...(to ? { at: to.path } : {}),
        });
      return to;
    };
    this.#judges.set(path, noting);
    return noting;
  }

  #judgeOf(path: string, read: Map<string, Privacy>): LinkJudge {
    const privacyOf = (to: string) => {
      let p = read.get(to);
      if (p === undefined) {
        p = leavingPrivacy(this.#vault, this.#policy, to, this.#index);
        read.set(to, p);
      }
      return p;
    };
    const names = () => this.#notPublic();
    return outgoingJudge(this.#vault, this.#index, path, privacyOf, names);
  }

  /**
   * Part of a note as a notification shows it, by character positions in its text as written: every
   * link or embed that reaches a private note goes as "(a note left out)" (security card S2). Null
   * when the note may not go, or is no longer the text with this hash.
   */
  notificationWords(path: string, hash: string, start: number, end: number): Sourced | null {
    const read = this.#read(path);
    if (!read || read.source.hash !== hash) return null;
    const [from, to] = [start, end].map((n) => asParsed(read.text.slice(0, n)).length) as [
      number,
      number,
    ];
    const judge = this.#judge(path);
    // One with no words of its own too: a notification shows its address or its picture's words.
    const { tree } = parseNote(path, read.text);
    const hide = writtenLinks(tree).filter(
      (l) =>
        l.start < to &&
        l.end > from &&
        l.target !== "" &&
        (judge(l)?.privacy ?? "public") !== "public",
    );
    return make(Sourced, {
      kind: "sourced",
      // With nothing to hide, the words exactly as they are in the note.
      text: hide.length
        ? redactRange(asParsed(read.text), from, to, hide, judge, unnamed)
        : read.text.slice(start, end),
      sources: [read.source],
    });
  }

  /**
   * A PDF's page for a search hit, if this audience may receive it now: the PDF checked as an
   * attachment against the vault (pdfNow), its bytes still the ones the hit was found in, and the
   * page's text from the store by that hash. "stale" when the index and the disk disagree, or when
   * the PDF is there but may not be received or its page is not in the store: the index named it,
   * so a restricted pass holds rather than ranking around it (docs/capture-step4-1b-plan.md,
   * section 8). Null only when the PDF is gone.
   */
  #readPdf(hit: SearchResult): { text: string; source: Source; page: number } | "stale" | null {
    if (hit.kind !== "pdf" || hit.page === undefined || !hit.hash) return null;
    return this.#pdfAt(hit.path, hit.hash, hit.page);
  }

  /** A PDF's page by its path, the hash of the bytes it was found in, and its number. */
  #pdfAt(
    path: string,
    hash: string,
    page: number,
  ): { text: string; source: Source; page: number } | "stale" | null {
    if (!this.#pdfsNow.has(path))
      this.#pdfsNow.set(
        path,
        pdfNow(this.#vault, path, this.#policy, this.#index, "pdf", restrictedOf(this.#audience)),
      );
    const now = this.#pdfsNow.get(path) ?? null;
    if (now === null || now === "stale") return now;
    if (now.hash !== hash) return "stale";
    if (!mayReceive(this.#audience, now.privacy)) return "stale";
    const store = this.#index?.pdfText();
    const text = store?.page(now.hash, page);
    if (text === undefined) return "stale";
    // A page read from a picture of it (a scanned page, capture step 5) is screenshot text: to no
    // cloud model while the screenshots setting does not exist. Skipped, as a gone PDF's hit is.
    // Nor pasted into another chatbot in a handover (docs/chatbot-bridge-plan.md, section 5).
    if (
      ((this.#audience.kind === "cloud-model" && !this.#policy.screenshots) ||
        this.#audience.kind === "handover") &&
      store?.pictureAt(now.hash, page) !== false
    ) {
      if (this.#audience.kind === "cloud-model") this.screenshotsLeftOut += 1;
      return null;
    }
    return { text, page, source: { path, hash: now.hash, kind: "pdf" } };
  }

  /** A PDF hit's passage, labelled and sourced; null when it cannot be sent as found. */
  #pdfPassage(
    hit: SearchResult,
    read: { text: string; source: Source; page: number },
  ): Sourced | null {
    const text = pdfPassage(read.text, hit.passage);
    if (text === null) return null;
    return make(Sourced, {
      kind: "sourced",
      text,
      sources: [read.source],
      about: pdfAbout(hit.path, read.page),
    });
  }

  /**
   * A picture's words for a search hit (docs/capture-step5-plan.md, part B item 3), checked as a
   * PDF's page is (`#readPdf`): the picture as an attachment against the vault, its bytes still the
   * ones the hit was found in, its words from the store by that hash. Only for an audience that may
   * have pictures' words at all (`picturesFor`); null otherwise, and when the picture is gone.
   */
  #readPicture(hit: SearchResult): { text: string; source: Source } | "stale" | null {
    if (hit.kind !== "picture" || !hit.hash || !picturesFor(this.#audience)) return null;
    const path = hit.path;
    if (!this.#picturesNow.has(path))
      this.#picturesNow.set(
        path,
        pdfNow(
          this.#vault,
          path,
          this.#policy,
          this.#index,
          "picture",
          restrictedOf(this.#audience),
        ),
      );
    const now = this.#picturesNow.get(path) ?? null;
    if (now === null || now === "stale") return now;
    if (now.hash !== hit.hash) return "stale";
    if (!mayReceive(this.#audience, now.privacy)) return "stale";
    const text = this.#index?.pdfText()?.picture(now.hash)?.text;
    if (text === undefined || text === "") return "stale";
    return { text, source: { path, hash: now.hash, kind: "picture" } };
  }

  /** A picture hit's passage, labelled and sourced; null when it cannot be sent as found. */
  #picturePassage(hit: SearchResult, read: { text: string; source: Source }): Sourced | null {
    const text = pdfPassage(read.text, hit.passage);
    if (text === null) return null;
    return make(Sourced, {
      kind: "sourced",
      text,
      sources: [read.source],
      about: pictureAbout(hit.path),
    });
  }

  /**
   * A PDF page's passage as Ask sends it (docs/capture-step4-1b-plan.md, section 8): its name and
   * page as a heading line, then the passage, sourced by the PDF, with its locator (the page, and the
   * hash of the passage) so it can be found again before showing and in a follow-up.
   */
  #askPdf(path: string, page: number, passage: string, source: Source): AskPassage {
    const about = pdfAbout(path, page);
    const text = `${about.title} › ${about.heading}\n\n${passage}`;
    return {
      passage: make(Sourced, {
        kind: "sourced",
        text,
        sources: [source],
        locator: { path, pos: page, hash: pdfPassageHash(passage) },
        about,
      }),
      path,
      title: about.title,
      headingPath: [],
      pos: page,
      properties: {},
      size: JSON.stringify(text).length + 16,
      kind: "pdf",
      page,
      // A page read from a picture of it reached here only with the screenshots setting on.
      ...(this.#index?.pdfText()?.pictureAt(source.hash, page) !== false
        ? { screenshot: true as const }
        : {}),
    };
  }

  /** A whole note's text, or null when it is missing or may not be received. */
  note(path: string): Sourced | null {
    const r = this.#read(path);
    if (!r) return null;
    const parsed = /\.md$/i.test(path) ? parseNote(path, r.text) : null;
    return make(Sourced, {
      kind: "sourced",
      text: r.text,
      sources: [r.source],
      ...(parsed ? { about: aboutOf(path, parsed.title, [], parsed.properties) } : {}),
    });
  }

  /**
   * The best passages for a query, one per note, from notes this audience may receive. For an
   * audience that does not see everything, ranking uses public notes only, so a hidden note cannot
   * change what is chosen.
   */
  passages(
    query: string,
    limit: number,
    o: { holdWhenBehind?: boolean } = {},
  ): { passage: Sourced; path: string; title: string }[] {
    if (!this.#index) throw new BoundaryError("refused", "Passages need the search index.");
    // PDFs' pages too (docs/capture-step4-1b-plan.md, choice 19): each checked as an attachment.
    // And pictures' words, for an audience that may have them (docs/capture-step5-plan.md, part B
    // item 3), checked the same way.
    const results = search(this.#index, query, {
      limit,
      pdfs: true,
      ...(picturesFor(this.#audience) ? { pictures: true } : {}),
      ...(seesEverything(this.#audience) ? {} : { publicOnly: true }),
    });
    const out: { passage: Sourced; path: string; title: string }[] = [];
    for (const r of results) {
      if (r.kind === "pdf" || r.kind === "picture") {
        const pdf = r.kind === "pdf" ? this.#readPdf(r) : null;
        const picture = r.kind === "picture" ? this.#readPicture(r) : null;
        const read = pdf ?? picture;
        // The index has not caught up with the PDF or a note that refers to it: where the list is
        // what is sent, nothing is, as for a note (above).
        if (read === "stale") {
          if (o.holdWhenBehind)
            throw new BoundaryError(
              "held",
              "Pompom is still taking in a change. Try again in a moment.",
            );
          continue;
        }
        const passage =
          pdf && pdf !== "stale"
            ? this.#pdfPassage(r, pdf)
            : picture && picture !== "stale"
              ? this.#picturePassage(r, picture)
              : null;
        if (passage) out.push({ passage, path: r.path, title: r.title });
        continue;
      }
      // Classified again from the file itself: the index is a hint, the file is the authority. The
      // passage must be one of the file's paragraphs as it is now, so text from an older version the
      // index still holds is never sent under the current file's name.
      const read = this.#read(r.path);
      if (!read) {
        // Chosen by the index but not to be sent: its file now says private, and the index has not
        // caught up. Where the list itself is what is sent (search for a client), nothing is sent
        // until it has, so such a note never takes a place another note would have had (Codex).
        // Otherwise, and for a note that is simply gone, it is passed over.
        if (o.holdWhenBehind && this.#exists(r.path))
          throw new BoundaryError(
            "held",
            "Pompom is still taking in a change. Try again in a moment.",
          );
        continue;
      }
      // Search shortens a long paragraph around the match, marking cuts with "…": the paragraph
      // sent is the whole one, as it is now, that holds that excerpt.
      const core = r.passage.text.replace(/^…/, "").replace(/…$/, "");
      const parsed = parseNoteKept(r.path, read.text);
      const para = parsed.paragraphs.find((p) => p.text.includes(core));
      if (!para || core === "") continue;
      out.push({
        passage: make(Sourced, {
          kind: "sourced",
          text: para.text,
          sources: [read.source],
          about: aboutOf(r.path, parsed.title, para.headingPath, parsed.properties),
        }),
        path: r.path,
        title: r.title,
      });
    }
    return out;
  }

  /** Whether a note's own file is there to read, whoever may receive it. */
  #exists(path: string): boolean {
    try {
      this.#vault.readExact(path);
      return true;
    } catch {
      return false;
    }
  }

  /**
   * One whole note with its label, as `contextPassages` labels a passage: null when it is missing or
   * may not be received, exactly as for a note that is not there.
   */
  labelledNote(path: string): Sourced | null {
    if (!/\.md$/i.test(path)) return null;
    const r = this.#read(path);
    if (!r) return null;
    const parsed = parseNote(path, r.text);
    return make(Sourced, {
      kind: "sourced",
      text: r.text,
      sources: [r.source],
      about: aboutOf(path, parsed.title, [], parsed.properties),
    });
  }

  /**
   * The passages for Ask (step 16), from several searches at once. Candidates from every search are
   * merged before anything is chosen, by reciprocal rank, each paragraph counted once; at most
   * `perNote` paragraphs from one note and `max` in all, within `maxChars` of text, a paragraph that
   * would not fit is skipped, never cut. Each passage is the note's title, its heading path and the
   * whole paragraph as the note is now, made here, with its locator.
   */
  /**
   * An Ask thread's earlier turns, to carry into a follow-up (docs/ask-followups-plan.md, 4.9(1)).
   * Every note each item came from must be one this audience may receive now, and not a
   * screenshot; otherwise nothing is made and the follow-up is refused. They are checked again
   * at handoff, with the bytes.
   */
  history(items: HistoryItem[]): History[] {
    const out: History[] = [];
    for (const raw of itemsOf(items)) {
      const item = raw as HistoryItem;
      // Every note it came from, all of them: a list too long is refused, never cut short.
      if (!Array.isArray(item.deps) || item.deps.length > MAX_DEPS)
        throw new BoundaryError("refused", HISTORY_CHANGED);
      // Copied element by element into a plain list: no method of the caller's list is used.
      const deps = itemsOf(item.deps).map(depOf);
      if (
        !depsGood(this.#vault, this.#audience, this.#policy, deps, this.#index, this.#depsChecked)
      )
        throw new BoundaryError("refused", HISTORY_CHANGED);
      const part = item.part;
      if (part !== "question" && part !== "answer" && part !== "short")
        throw new BoundaryError("refused", "Not a part of a turn.");
      // A turn answered from screenshot text, after the setting was turned off (a PDF page read
      // from a picture is not caught by its dependency's check, so the turn's own mark is).
      if (
        item.screenshot === true &&
        (this.#audience.kind === "handover" ||
          (this.#audience.kind === "cloud-model" && !this.#policy.screenshots))
      )
        throw new BoundaryError("refused", HISTORY_CHANGED);
      const cited = item.cited === undefined ? [] : itemsOf(item.cited);
      if (cited.length && part !== "short")
        throw new BoundaryError("refused", "Only a short form names its sources.");
      // Each cited path is one of its notes (all found good just above). Its title is the file
      // name of that path, written here, and only while the note is still there with the same
      // bytes: that is exactly what the handoff checks again, so the title is never more than a
      // public file's name. A note moved or renamed since is named by no title (the thread goes
      // on); and since the title is then the one the turn stored, the request is the size packed.
      // Only the first eight paths are named, as the turn's short form was budgeted: a title left
      // out is never replaced by a later one.
      if (cited.length > MAX_TITLES) cited.length = MAX_TITLES;
      const titles: string[] = [];
      const titleSources: Source[] = [];
      for (const path of cited) {
        if (typeof path !== "string") throw new BoundaryError("refused", "A source is a path.");
        let dep: Dep | undefined;
        for (const d of deps) if (d.path === path && d.kind !== "link") dep = d;
        if (!dep) throw new BoundaryError("refused", HISTORY_CHANGED);
        const title = this.#titleOf(dep);
        if (title === null || dep.hash === undefined) continue;
        titleSources.push({ path: dep.path, hash: dep.hash });
        if (!titles.includes(title)) titles.push(title);
      }
      out.push(
        make(History, {
          kind: "history",
          turn: Number(item.turn),
          part,
          text: String(item.text),
          deps,
          titles,
          titleSources,
        }),
      );
    }
    return out;
  }

  /**
   * A dependency's title, its path's file name, when the note is still at that path as the same
   * note; null when it moved, changed or is not a note. Once per pass. From the path alone, never
   * from a parse a caller could have shared.
   */
  #titleOf(d: Dep): string | null {
    const key = JSON.stringify([d.path, d.id ?? "", d.hash ?? "", d.para ?? ""]);
    if (this.#depTitles.has(key)) return this.#depTitles.get(key) ?? null;
    const found = resolveDep(this.#vault, d, this.#index);
    const title =
      found?.same && found.path === d.path && /\.md$/i.test(d.path) ? titleOf(d.path) : null;
    this.#depTitles.set(key, title);
    return title;
  }

  askPassages(
    queries: string[],
    o: { max: number; perNote: number; maxChars: number; neighbours?: number },
  ): AskPassage[] {
    const { chosen, noteOf, linked } = this.#candidates(queries, ASK_PER_QUERY, true, false, true);
    const perNote = new Map<string, number>();
    const out: AskPassage[] = [];
    let chars = 0;
    type Note = NonNullable<ReturnType<typeof noteOf>>;
    type Para = Note["parsed"]["paragraphs"][number];
    // A table is read row by row (docs/ask-tables-plan.md, step 1): its rows chosen by the words
    // searched for found in their values, never in the column names, which every row shares.
    const asked = new Set(
      queries.flatMap((q) => tokens(q).filter((t) => t.length > 1 || /\p{Script=Han}/u.test(t))),
    );
    const tableOf = (note: Note, para: Para) => note.parsed.tables.find((t) => t.pos === para.pos);
    const rowsBy = new Map<ParagraphTable, TableRow[]>();
    /** A table's rows whose values hold a word searched for, the most first; none when no row does. */
    const bestRows = (table: ParagraphTable): TableRow[] => {
      const had = rowsBy.get(table);
      if (had) return had;
      const best = table.rows
        .map((row) => {
          const words = new Set(tokens(row.values.join("\n")));
          let n = 0;
          for (const w of asked) if (words.has(w)) n += 1;
          return { row, n };
        })
        .filter((x) => x.n > 0)
        .sort((a, b) => b.n - a.n || a.row.index - b.row.index)
        .map((x) => x.row);
      rowsBy.set(table, best);
      return best;
    };
    /** Text from a screenshot goes only with the screenshots setting on; counted when left out. */
    const shotLeftOut = (note: Note) => {
      if (!isScreenshot(note.parsed) || this.#policy.screenshots) return false;
      this.screenshotsLeftOut += 1;
      return true;
    };
    /** A note's paragraph, or a table's row, as a passage, if the screenshots rule lets it go and it fits. */
    const notePassage = (
      path: string,
      note: Note,
      para: Para,
      row?: { table: ParagraphTable; row: TableRow },
    ): AskPassage | null => {
      // Text from a screenshot goes only with the screenshots setting on (docs/capture-step5-plan.md,
      // part B item 5); left out otherwise, and counted, so the answer can say so.
      if (shotLeftOut(note)) return null;
      const shown = this.#outgoing(path, note.parsed, note.read.text, para.pos);
      const ask = shown && askPassageOf(path, note.parsed, shown, note.read.source, para, row);
      if (!ask) return null;
      // Budgeted as it will be sent: escaped inside the request's JSON, so a paragraph full of
      // backslashes or quotes cannot push the request past the transport's limit.
      if (chars + ask.size > o.maxChars) return null;
      chars += ask.size;
      return ask;
    };
    /** One passage's identity: its note, its paragraph, and its row when it is one. */
    const keyOf = (path: string, pos: number, line?: number) => `${path}\0${pos}\0${line ?? ""}`;
    // PDFs' pages take at most half the passages, so they never crowd out the notes.
    let pdfPages = 0;
    for (const c of chosen) {
      if (out.length >= o.max) break;
      const used = perNote.get(c.path) ?? 0;
      if (used >= o.perNote) continue;
      // A PDF's page (docs/capture-step4-1b-plan.md, section 8): checked as an attachment when it
      // was chosen, and again at the handoff.
      if (c.pdf) {
        if (pdfPages >= Math.floor(o.max / 2)) continue;
        const p = payloadOf(c.pdf);
        const source = p?.kind === "sourced" ? p.sources[0] : undefined;
        if (p?.kind !== "sourced" || source?.kind !== "pdf") continue;
        const ask = this.#askPdf(c.path, c.pos, p.text, source);
        if (chars + ask.size > o.maxChars) continue;
        chars += ask.size;
        pdfPages += 1;
        perNote.set(c.path, used + 1);
        out.push(ask);
        continue;
      }
      const note = noteOf(c.path);
      const para = note?.parsed.paragraphs.find((p) => p.pos === c.pos);
      if (!note || !para) continue;
      // A table whose rows hold the words: its best rows (all of them when they are no more), counted
      // once against the note's limit; a note reached by a link gives its one best row. With no row
      // holding them (a hit on the column names, a piece by meaning), it goes whole, as a table
      // always did.
      const table = tableOf(note, para);
      const best = table ? bestRows(table) : [];
      if (table && best.length) {
        if (shotLeftOut(note)) continue;
        const allow = linked.has(c.path) ? 1 : ASK_TABLE_ROWS;
        const rows = table.rows.length <= allow ? table.rows : best;
        let took = 0;
        for (const row of rows) {
          if (took >= allow || out.length >= o.max) break;
          const ask = notePassage(c.path, note, para, { table, row });
          if (!ask) continue;
          took += 1;
          out.push(ask);
        }
        if (took) perNote.set(c.path, used + 1);
        continue;
      }
      const ask = notePassage(c.path, note, para);
      if (!ask) continue;
      perNote.set(c.path, used + 1);
      out.push(ask);
    }
    const room = o.neighbours ?? 0;
    if (room <= 0) return out;
    // Part B0: each hit brings the paragraphs beside it in its own section, or its whole note
    // when the note is short, from the same read of the same note. `perNote` limits only hits.
    const taken = new Set(
      out.filter((a) => a.kind !== "pdf").map((a) => keyOf(a.path, a.pos, a.row?.line)),
    );
    // A table goes whole or as rows, never both.
    const tablesTaken = new Set(
      out.filter((a) => a.row !== undefined).map((a) => keyOf(a.path, a.pos)),
    );
    type Near = { p: Para; row?: { table: ParagraphTable; row: TableRow } };
    // Each hit's candidates, nearest first; at the same distance, the one after it first.
    const lists: { hit: AskPassage; note: Note; near: Near[] }[] = [];
    for (const hit of out) {
      if (hit.kind === "pdf") continue;
      // A note reached by a link brings only its one passage: links give at most three in all
      // (part D2; Codex review: B0 had made each of them up to five).
      if (linked.has(hit.path)) continue;
      const note = noteOf(hit.path);
      if (!note) continue;
      const paras = note.parsed.paragraphs;
      const at = paras.findIndex((p) => p.pos === hit.pos);
      if (at < 0) continue;
      // The hit's section runs from its own heading to the next heading at that level or above
      // (subheadings inside it included), by the headings' places, never their names, so two
      // sections that share a name stay apart (Codex). Before any heading: the whole note.
      const line = (paras[at] as Para).line;
      const own = note.parsed.headings.filter((h) => h.line < line).at(-1);
      const level = own?.level ?? 0;
      const inSection = (p: Para) => {
        const lo = Math.min(p.line, line);
        const hi = Math.max(p.line, line);
        return !note.parsed.headings.some((h) => h.level <= level && h.line > lo && h.line < hi);
      };
      const beside: Para[] = [];
      const whole = paras.reduce((sum, p) => sum + p.text.length, 0) <= ASK_NEIGHBOURS.wholeNote;
      if (whole) beside.push(...paras.filter((p) => p.pos !== hit.pos));
      else {
        // Outward from the hit, stopping at the section's edge: one before, two after.
        for (let i = at - 1; i >= 0 && at - i <= ASK_NEIGHBOURS.before; i--) {
          const p = paras[i] as Para;
          if (!inSection(p)) break;
          beside.push(p);
        }
        for (let i = at + 1; i < paras.length && i - at <= ASK_NEIGHBOURS.after; i++) {
          const p = paras[i] as Para;
          if (!inSection(p)) break;
          beside.push(p);
        }
      }
      const distance = (p: Para) => Math.abs(p.pos - hit.pos) * 2 - (p.pos > hit.pos ? 1 : 0);
      beside.sort((x, y) => distance(x) - distance(y));
      const near: Near[] = [];
      // A row first brings its neighbouring row, the one after it, else the one before.
      const hitTable = hit.row ? tableOf(note, paras[at] as Para) : undefined;
      if (hit.row && hitTable) {
        const i = hitTable.rows.findIndex((r) => r.line === hit.row?.line);
        for (const r of [hitTable.rows[i + 1], hitTable.rows[i - 1]])
          if (i >= 0 && r) near.push({ p: paras[at] as Para, row: { table: hitTable, row: r } });
      }
      // A table beside it gives its rows as a hit does (its best three, or all of a short one),
      // together one neighbour; with none holding the words, it is a paragraph as before (the
      // standing questions, 16 November 2026: given its one best row, a poem table beside the hit
      // lost the second of two poems by the poet asked about).
      for (const p of beside) {
        const table = tableOf(note, p);
        const best = table ? bestRows(table) : [];
        if (table && best.length) {
          const rows = (table.rows.length <= ASK_TABLE_ROWS ? table.rows : best)
            .filter((r) => !taken.has(keyOf(hit.path, p.pos, r.line)))
            .slice(0, ASK_TABLE_ROWS);
          for (const row of rows) near.push({ p, row: { table, row } });
        } else near.push({ p });
      }
      lists.push({ hit, note, near });
    }
    // In the order of the hits, the best first, each taking at most a few of its nearest, so no
    // one note (a short note of many lines) takes every place. Not in turns: with twelve hits,
    // turns gave each hit one neighbour and the best hit lost the paragraph that held the answer
    // (the standing questions, 13 November 2026).
    const extra: AskPassage[] = [];
    for (const { hit, note, near } of lists) {
      let took = 0;
      let sibling = false;
      // The table beside this hit whose rows are being taken: they count as one neighbour.
      let rowsOf: string | undefined;
      for (const { p, row } of near) {
        const key = keyOf(hit.path, p.pos, row?.row.line);
        const whole = keyOf(hit.path, p.pos);
        const more = row !== undefined && rowsOf === whole;
        if (extra.length >= room || (took >= ASK_NEIGHBOURS.perHit && !more)) break;
        if (taken.has(key)) continue;
        if (row ? taken.has(whole) : tablesTaken.has(whole)) continue;
        // One neighbouring row a row, and a table beside it once, as its rows.
        const isSibling = row !== undefined && p.pos === hit.pos;
        if (isSibling && sibling) continue;
        if (row && !isSibling && !more && tablesTaken.has(whole)) continue;
        if ((row ? row.row.record.length : p.text.length) > ASK_NEIGHBOURS.paraChars) continue;
        const ask = notePassage(hit.path, note, p, row);
        if (!ask) continue;
        taken.add(key);
        if (row) tablesTaken.add(whole);
        if (isSibling) sibling = true;
        if (!more) took += 1;
        if (row && !isSibling) rowsOf = whole;
        extra.push(ask);
      }
      if (extra.length >= room) break;
    }
    // A note's passages go together, in the note's own order, where its first hit stood.
    const notes = new Map<string, AskPassage[]>();
    for (const a of [...out, ...extra]) {
      if (a.kind === "pdf") continue;
      const list = notes.get(a.path) ?? [];
      list.push(a);
      notes.set(a.path, list);
    }
    const sent: AskPassage[] = [];
    for (const a of out) {
      if (a.kind === "pdf") {
        sent.push(a);
        continue;
      }
      const list = notes.get(a.path);
      if (!list) continue;
      notes.delete(a.path);
      sent.push(...list.sort((x, y) => x.pos - y.pos || (x.row?.line ?? 0) - (y.row?.line ?? 0)));
    }
    return sent;
  }

  /**
   * An Ask thread's earlier passages, carried into a follow-up (docs/ask-followups-plan.md, 4.4):
   * each paragraph read again from its note, through the same read as any passage (this audience,
   * the private tags in force, never a screenshot), only while the note's bytes are exactly those
   * it gave and it still has that paragraph. One that is gone, private, changed or would not fit
   * in `maxChars` is skipped, never guessed or cut, and is null in the list, which is in the order
   * asked. Made as `askPassages` makes them.
   */
  askPassagesAt(
    at: {
      path: string;
      hash: string;
      para: string;
      kind?: "pdf";
      page?: number;
      row?: RowLocator;
    }[],
    o: { maxChars: number },
  ): (AskPassage | null)[] {
    const out: (AskPassage | null)[] = [];
    let chars = 0;
    for (const raw of itemsOf(at)) {
      const want = raw as {
        path?: unknown;
        hash?: unknown;
        para?: unknown;
        kind?: unknown;
        page?: unknown;
        row?: unknown;
      };
      // A PDF's page, read again as an attachment: the same bytes, receivable now, its page in the
      // store still giving the passage sent (docs/capture-step4-1b-plan.md, section 8).
      if (want.kind === "pdf") {
        const page = want.page;
        const got =
          typeof want.path === "string" &&
          typeof want.hash === "string" &&
          typeof want.para === "string" &&
          typeof page === "number" &&
          Number.isSafeInteger(page) &&
          page > 0
            ? this.#pdfAt(want.path, want.hash, page)
            : null;
        const passage =
          typeof got === "object" && got !== null
            ? pdfUnits(got.text).find((u) => pdfPassageHash(u) === want.para)
            : undefined;
        if (typeof got !== "object" || got === null || passage === undefined) {
          out.push(null);
          continue;
        }
        const ask = this.#askPdf(got.source.path, got.page, passage, got.source);
        if (chars + ask.size > o.maxChars) {
          out.push(null);
          continue;
        }
        chars += ask.size;
        out.push(ask);
        continue;
      }
      if (
        typeof want.path !== "string" ||
        typeof want.hash !== "string" ||
        typeof want.para !== "string" ||
        !/\.md$/i.test(want.path)
      ) {
        out.push(null);
        continue;
      }
      const read = this.#read(want.path);
      const parsed =
        read && read.source.hash === want.hash ? parseNoteKept(want.path, read.text) : null;
      const paras =
        parsed && (this.#policy.screenshots || !isScreenshot(parsed))
          ? parsed.paragraphs.filter((p) => p.hash === want.para)
          : [];
      // A table's row (docs/ask-tables-plan.md, step 3): the same row of the same table, which the
      // same bytes keep at the same line; one asked for in any other shape is not carried. Two
      // identical tables share a paragraph hash, so the one holding the row's line is the one
      // (Codex review: the second's rows were looked for in the first).
      const row = rowAsked(want.row);
      let para = row ? undefined : paras[0];
      let table: NonNullable<typeof parsed>["tables"][number] | undefined;
      let tableRow: NonNullable<typeof table>["rows"][number] | undefined;
      if (row && parsed)
        for (const p of paras) {
          const t = parsed.tables.find((x) => x.pos === p.pos && x.table === row.table);
          const r = t?.rows.find((x) => x.line === row.line && x.hash === row.hash);
          if (t && r) {
            para = p;
            table = t;
            tableRow = r;
            break;
          }
        }
      if (!read || !parsed || !para || (want.row !== undefined && (!table || !tableRow))) {
        out.push(null);
        continue;
      }
      const shown = this.#outgoing(want.path, parsed, read.text, para.pos);
      const ask =
        shown &&
        askPassageOf(
          want.path,
          parsed,
          shown,
          read.source,
          para,
          table && tableRow ? { table, row: tableRow } : undefined,
        );
      // Budgeted as it will be sent, as `askPassages` budgets.
      if (!ask || chars + ask.size > o.maxChars) {
        out.push(null);
        continue;
      }
      chars += ask.size;
      out.push(ask);
    }
    return out;
  }

  /**
   * The passages for a context bundle (step 17), chosen as Ask chooses them, each with whose words
   * it is and a link back, made here from the note's properties and path. Sized as printed, with
   * the bundle's marker, within `maxChars`; a paragraph that would not fit is skipped, never cut.
   * Null when a passage would contain the marker, so the caller draws another.
   */
  contextPassages(
    queries: string[],
    o: {
      max: number;
      perNote: number;
      maxChars: number;
      marker: string;
      /**
       * For a handover: links not reaching a public note now written as "(a note left out)" in the text
       * and the heading, and no link back, since a chatbot cannot open one.
       */
      handover?: boolean;
      /** Counts the passages that did not fit. */
      skipped?: { n: number };
    },
  ): Sourced[] | null {
    // Pictures' words too, for a bundle (docs/capture-step5-plan.md, part B item 3); never in a
    // handover, which pastes into another chatbot (`picturesFor`).
    const { chosen, noteOf } = this.#candidates(
      queries,
      Math.max(8, o.max),
      true,
      !o.handover && picturesFor(this.#audience),
    );
    const perNote = new Map<string, number>();
    const out: Sourced[] = [];
    let chars = 0;
    for (const c of chosen) {
      if (out.length >= o.max) break;
      if ((perNote.get(c.path) ?? 0) >= o.perNote) continue;
      if (c.pdf) {
        const p = payloadOf(c.pdf);
        if (p?.kind !== "sourced" || !p.about) continue;
        const block = passageBlock(o.marker, out.length + 1, p.about, p.text);
        if (block.slice(0, -2).split("\n").slice(1, -1).join("\n").includes(o.marker)) return null;
        if (`${p.about.note}${p.about.heading}${p.about.link}`.includes(o.marker)) return null;
        if (chars + block.length > o.maxChars) {
          if (o.skipped) o.skipped.n += 1;
          continue;
        }
        chars += block.length;
        perNote.set(c.path, (perNote.get(c.path) ?? 0) + 1);
        out.push(c.pdf);
        continue;
      }
      const note = noteOf(c.path);
      const para = note?.parsed.paragraphs.find((p) => p.pos === c.pos);
      if (!note || !para) continue;
      let about = aboutOf(c.path, note.parsed.title, para.headingPath, note.parsed.properties);
      let text = para.text;
      if (o.handover) {
        // A screenshot's words go nowhere outside while the screenshots setting does not exist.
        if (isScreenshot(note.parsed)) continue;
        const added = addedText(this.#vault, this.#index, this.#policy, c.path, note.read.text, {
          text: para.text,
          heading: about.heading,
        });
        text = added.text;
        about = { ...about, heading: added.heading, link: "" };
      }
      const block = passageBlock(o.marker, out.length + 1, about, text);
      if (block.slice(0, -2).split("\n").slice(1, -1).join("\n").includes(o.marker)) return null;
      if (`${about.agent ?? ""}${about.note}${about.heading}${about.link}`.includes(o.marker))
        return null;
      if (chars + block.length > o.maxChars) {
        if (o.skipped) o.skipped.n += 1;
        continue;
      }
      chars += block.length;
      perNote.set(c.path, (perNote.get(c.path) ?? 0) + 1);
      out.push(
        make(Sourced, {
          kind: "sourced",
          text,
          sources: [note.read.source],
          locator: { path: c.path, pos: para.pos, hash: para.hash },
          about,
        }),
      );
    }
    return out;
  }

  /**
   * What a handover adds from a note's neighbours (docs/chatbot-bridge-plan.md, 4.1): passages from
   * the notes it links to (only those written between `lines`, for a selection) and the notes that
   * link to it, each read through this audience's own read, so a note it may not receive is as if
   * it were not there. Neighbours are found in the index's links, never by reading the chosen note,
   * which may be private. From a note that links to it, the paragraphs that hold the link; from a
   * note it links to, its opening paragraphs; then ranked, as `contextPassages` ranks, by the
   * searches given, so a neighbour that is about the same things comes first. Sized and marked as
   * `contextPassages`; null when a passage would contain the marker.
   */
  neighbourPassages(
    chosen: string,
    o: {
      queries: string[];
      lines?: [number, number];
      max: number;
      perNote: number;
      maxChars: number;
      marker: string;
      skipped?: { n: number };
    },
  ): Sourced[] | null {
    if (!this.#index) throw new BoundaryError("refused", "Passages need the search index.");
    const db = this.#index.db;
    const row = db.prepare("select id from notes where path = ?").get(chosen) as
      | { id: number }
      | undefined;
    if (!row) return [];
    const [from, to] = o.lines ?? [0, Number.MAX_SAFE_INTEGER];
    const outgoing = (
      db
        .prepare(
          "select dest from links where src = ? and status = 'ok' and dest is not null and source != 'property' and line >= ? and line <= ? order by line, rowid",
        )
        .all(row.id, from, to) as { dest: string }[]
    ).map((r) => r.dest);
    const incoming = (
      db
        .prepare(
          "select distinct n.path path from links l join notes n on n.id = l.src where l.dest = ? and l.status = 'ok' order by n.path",
        )
        .all(chosen) as { path: string }[]
    ).map((r) => r.path);
    const score = new Map<string, { path: string; pos: number; s: number }>();
    const add = (path: string, pos: number, s: number) => {
      const key = `${path}\0${pos}`;
      const had = score.get(key);
      score.set(key, { path, pos, s: (had?.s ?? 0) + s });
    };
    const notes = new Map<
      string,
      { read: { text: string; source: Source }; parsed: ReturnType<typeof parseNoteKept> } | null
    >();
    const noteOf = (path: string) => {
      if (!notes.has(path)) {
        const read = /\.md$/i.test(path) ? this.#read(path) : null;
        const parsed = read ? parseNoteKept(path, read.text) : null;
        notes.set(path, read && parsed && !isScreenshot(parsed) ? { read, parsed } : null);
      }
      return notes.get(path) ?? null;
    };
    const near = new Set<string>();
    // Ranked among the neighbours this audience may receive alone: a private one never moves a
    // public one up or down.
    const mine = (path: string) => path !== chosen && noteOf(path) !== null;
    [...new Set(outgoing)].filter(mine).forEach((path, i) => {
      const note = noteOf(path);
      if (!note) return;
      near.add(path);
      // Its opening: the first two paragraphs.
      for (const p of note.parsed.paragraphs.slice(0, 2)) add(path, p.pos, 1 / (62 + i + p.pos));
    });
    const resolver = this.#index.resolver();
    incoming.filter(mine).forEach((path, i) => {
      const note = noteOf(path);
      if (!note) return;
      near.add(path);
      // The paragraphs where it links to the chosen note, found by the words each link leaves.
      const words = writtenLinks(parseNote(path, note.read.text).tree)
        .filter((l) => resolver.resolveTarget(l.target, path, l.markdown).to === chosen)
        .map((l) => l.words);
      for (const p of note.parsed.paragraphs)
        if (words.some((w) => w && p.text.includes(w))) add(path, p.pos, 1 / (60 + i));
    });
    // Ranked by what the chosen note is about, among its neighbours only.
    if (near.size && o.queries.length) {
      const { chosen: ranked } = this.#candidates(o.queries, Math.max(8, o.max));
      for (const c of ranked) if (near.has(c.path) && !c.pdf) add(c.path, c.pos, c.s);
    }
    const order = [...score.values()].sort(
      (a, b) => b.s - a.s || (a.path < b.path ? -1 : a.path > b.path ? 1 : a.pos - b.pos),
    );
    const perNote = new Map<string, number>();
    const out: Sourced[] = [];
    let chars = 0;
    for (const c of order) {
      if (out.length >= o.max) break;
      if ((perNote.get(c.path) ?? 0) >= o.perNote) continue;
      const note = noteOf(c.path);
      const para = note?.parsed.paragraphs.find((p) => p.pos === c.pos);
      if (!note || !para) continue;
      const own = aboutOf(c.path, note.parsed.title, para.headingPath, note.parsed.properties);
      const added = addedText(this.#vault, this.#index, this.#policy, c.path, note.read.text, {
        text: para.text,
        heading: own.heading,
      });
      const about = { ...own, heading: added.heading, link: "" };
      const block = passageBlock(o.marker, out.length + 1, about, added.text);
      if (block.slice(0, -2).split("\n").slice(1, -1).join("\n").includes(o.marker)) return null;
      if (`${about.agent ?? ""}${about.note}${about.heading}`.includes(o.marker)) return null;
      if (chars + block.length > o.maxChars) {
        if (o.skipped) o.skipped.n += 1;
        continue;
      }
      chars += block.length;
      perNote.set(c.path, (perNote.get(c.path) ?? 0) + 1);
      out.push(
        make(Sourced, {
          kind: "sourced",
          text: added.text,
          sources: [note.read.source],
          locator: { path: c.path, pos: para.pos, hash: para.hash },
          about,
        }),
      );
    }
    return out;
  }

  /**
   * Candidate paragraphs from several searches, merged by reciprocal rank, each counted once. For an
   * audience that does not see everything, only notes the index holds as public are ranked; if one
   * of those now reads otherwise from its file, or the index was classified under other private
   * tags, the index is catching up and nothing is chosen, rather than ranking around a note that is
   * then skipped.
   */
  #candidates(queries: string[], perQuery: number, pdfs = false, pictures = false, ask = false) {
    if (!this.#index) throw new BoundaryError("refused", "Passages need the search index.");
    const index = this.#index;
    const restricted = !seesEverything(this.#audience);
    const opts = restricted ? { publicOnly: true } : {};
    if (restricted && index.policyRevision() !== this.#policy.revision)
      throw new BoundaryError(
        "held",
        "Pompom is catching up with a change. Try again in a moment.",
      );
    const notes = new Map<
      string,
      { read: { text: string; source: Source }; parsed: ReturnType<typeof parseNoteKept> } | null
    >();
    /** `hint`: a note named by meaning or a link, not ranked by the index: unreadable gives none. */
    const noteOf = (path: string, hint = false) => {
      if (!notes.has(path)) {
        const read = this.#read(path, true);
        // Ranked as public by the index but not readable as such now: moved, deleted, or made
        // private since the index last saw it.
        if (!read && restricted && !hint)
          throw new BoundaryError(
            "held",
            "Pompom is catching up with a change. Try again in a moment.",
          );
        // A hint not readable now gives nothing, and is not kept: a hit ranked by the index for
        // the same note later still finds the index catching up (Claude review).
        if (!read && hint) return null;
        notes.set(path, read ? { read, parsed: parseNoteKept(path, read.text) } : null);
      }
      return notes.get(path) ?? null;
    };
    // `pdf`: a file's passage (a PDF's page or a picture's words), made and checked here.
    const score = new Map<string, { path: string; pos: number; s: number; pdf?: Sourced }>();
    const add = (path: string, pos: number, s: number, pdf?: Sourced, file = "pdf") => {
      const key = `${pdf ? file : "note"}\0${path}\0${pos}`;
      const had = score.get(key);
      score.set(key, { path, pos, s: (had?.s ?? 0) + s, ...(pdf ? { pdf } : {}) });
    };
    // Searches warmed ahead of this request are taken only as they would be made now; then every
    // search of this pass is made at the warming's time, so all read dates alike.
    // Warmed searches are taken only by a pass that asks for PDFs as they did.
    const warm =
      this.#warm &&
      this.#warm.pdfs === pdfs &&
      !pictures &&
      perQuery === ASK_PER_QUERY &&
      this.#warm.publicOnly === restricted &&
      warmGood(this.#warm, index)
        ? this.#warm
        : undefined;
    for (const q of queries) {
      const words = new Set(tokens(q).filter((t) => t.length > 1 || /\p{Script=Han}/u.test(t)));
      const list =
        warm?.lists.get(q) ??
        search(index, q, {
          limit: perQuery,
          ...opts,
          ...(pdfs ? { pdfs: true } : {}),
          ...(pictures && picturesFor(this.#audience) ? { pictures: true } : {}),
          ...(warm ? { now: warm.now } : {}),
        });
      list.forEach((r, rank) => {
        if (r.kind === "picture") {
          if (!pictures) return;
          const read = this.#readPicture(r);
          // As for a PDF's page: the index is catching up, so nothing is chosen.
          if (read === "stale" && restricted)
            throw new BoundaryError(
              "held",
              "Pompom is catching up with a change. Try again in a moment.",
            );
          if (read === null || read === "stale") return;
          // A picture is one page: its one passage for this hit, the same picture found by
          // several searches counted once each.
          const unit = pdfPassage(read.text, r.passage);
          if (unit === null) return;
          const pos = pdfUnits(read.text).indexOf(unit);
          const key = `picture\0${r.path}\0${pos}`;
          const had = score.get(key)?.pdf;
          const passage = had ?? this.#picturePassage(r, read);
          if (passage) add(r.path, pos, 1 / (60 + rank), passage, "picture");
          return;
        }
        if (r.kind === "pdf") {
          if (!pdfs) return;
          const read = this.#readPdf(r);
          // Ranked by the index as public, but the vault says something has changed since: the
          // index is catching up, so nothing is chosen, as for a note.
          if (read === "stale" && restricted)
            throw new BoundaryError(
              "held",
              "Pompom is catching up with a change. Try again in a moment.",
            );
          if (read === null || read === "stale") return;
          // One passage per page; the same page found by several searches counts once each.
          const key = `pdf\0${r.path}\0${read.page}`;
          const had = score.get(key)?.pdf;
          const passage = had ?? this.#pdfPassage(r, read);
          if (passage) add(r.path, read.page, 1 / (60 + rank), passage);
          return;
        }
        const note = noteOf(r.path);
        if (!note) return;
        const core = r.passage.text.replace(/^…/, "").replace(/…$/, "");
        const best = note.parsed.paragraphs.find((p) => core !== "" && p.text.includes(core));
        if (best) add(r.path, best.pos, 1 / (60 + rank));
        // Other paragraphs of a note found, by how many of the search's words they share.
        const others = note.parsed.paragraphs
          .filter((p) => p !== best)
          .map((p) => ({ p, hits: tokens(p.text).filter((t) => words.has(t)).length }))
          .filter((x) => x.hits >= 2)
          .sort((a, b) => b.hits - a.hits)
          .slice(0, 2);
        for (const x of others) add(r.path, x.p.pos, 1 / (65 + rank));
      });
    }
    /** Notes reached only by a link: their one passage each, and no neighbours (part D2). */
    const linked = new Set<string>();
    if (ask) this.#meaningAndLinks(queries, noteOf, add, score, linked);
    const chosen = [...score.values()].sort(
      (a, b) => b.s - a.s || (a.path < b.path ? -1 : a.path > b.path ? 1 : a.pos - b.pos),
    );
    return { chosen, noteOf, linked };
  }

  /**
   * Part D2 (docs/ask-signature-plan.md): notes close in meaning to the question, ranked as one
   * more search, then one hop of links from the best notes. Both only name notes: each is read
   * here, as it is now and for this audience, and only its own paragraphs are taken, so a note
   * gone private, changed or unreadable gives nothing and is never sent.
   */
  #meaningAndLinks(
    queries: string[],
    noteOf: (
      path: string,
      hint?: boolean,
    ) => { read: { text: string }; parsed: ReturnType<typeof parseNoteKept> } | null,
    add: (path: string, pos: number, s: number) => void,
    score: ReadonlyMap<string, { path: string; pos: number; s: number; pdf?: Sourced }>,
    linked: Set<string>,
  ) {
    const meaningful = (t: string) => t.length > 1 || /\p{Script=Han}/u.test(t);
    const hints = this.#warm?.meaning ?? [];
    hints.forEach((h, rank) => {
      if (!/\.md$/i.test(h.path)) return;
      const note = noteOf(h.path, true);
      if (!note) return;
      // The paragraphs the piece's words are in now, found exactly as the reader cut them; a
      // piece whose words are gone gives nothing. At most two, the first ones.
      // Only the paragraphs the words are in, never a code block or formula between them, which
      // the reader leaves out of its pieces (Codex review of D2).
      const lines = pieceLines(parseNote(h.path, note.read.text), h.words);
      if (!lines) return;
      const hits = note.parsed.paragraphs.filter((p) => lines.lines.includes(p.line)).slice(0, 2);
      // Just under a text hit at the same rank: a word the user asked for leads on a tie.
      for (const p of hits) add(h.path, p.pos, 1 / (61 + rank));
    });
    // One hop of links from the best notes found so far, by text or by meaning: part D2's, so only
    // with its switches on (Codex review of D2).
    const index = this.#index;
    if (!index || !this.#warm?.d2) return;
    const best: string[] = [];
    for (const c of [...score.values()].sort((a, b) => b.s - a.s)) {
      if (c.pdf || best.includes(c.path)) continue;
      best.push(c.path);
      if (best.length >= ASK_LINKS.from) break;
    }
    const asked = new Set(queries.flatMap((q) => tokens(q).filter(meaningful)));
    const found = new Set([...score.values()].map((c) => c.path));
    let taken = 0;
    let order = 0;
    for (const from of best)
      for (const to of index.linkedNotes(from, ASK_LINKS.perNote)) {
        if (taken >= ASK_LINKS.passages) return;
        if (found.has(to)) continue;
        found.add(to);
        const note = noteOf(to, true);
        if (!note) continue;
        // Its paragraph sharing the most of the question's words (two at least), else its first:
        // a note linked in another language shares none, and its opening says what it is.
        const paras = note.parsed.paragraphs;
        const pick =
          paras
            .map((p) => ({
              p,
              shared: [...new Set(tokens(p.text))].filter((t) => asked.has(t)).length,
            }))
            .filter((x) => x.shared >= 2)
            .sort((a, b) => b.shared - a.shared || a.p.pos - b.p.pos)[0]?.p ?? paras[0];
        if (!pick) continue;
        add(to, pick.pos, 1 / (80 + order++));
        linked.add(to);
        taken += 1;
      }
  }
}

/**
 * A link's marks, a tag or an address, where a name alone should stand. A file address's `?k=` in
 * percent signs too, and those written over again (`%6b` in an address encoded whole is `%256b`).
 */
const HOLDS_LINK =
  /\[\[|\]\(|\]\[|<[a-z/!]|:\/\/|#\/|(?:[?&;]|%(?:25)*(?:3f|26|3b))(?:k|%(?:25)*6b)(?:=|%(?:25)*3d)/i;

/** A wikilink target that cannot break out of `[[…]]`. */
const safeTarget = (t: string) => t !== "" && !/[[\]|#^\n\r]/.test(t);

/**
 * Whose words a note is, from its properties and folder only, never its text. Outside always wins:
 * a `source` or `url` property, or a note in `Inbox/`. Then a saved answer (`kind: answer`), then
 * any `created_by` (apart from the Guidelines note, `AGENTS.md`, which is yours), then yours.
 */
export function aboutOf(
  path: string,
  title: string,
  headingPath: string[],
  properties: Record<string, unknown>,
): PassageAbout {
  const maker = typeof properties.created_by === "string" ? properties.created_by.trim() : "";
  // A link where a name belongs could name a private note, and this label goes out: never as written,
  // judged whole, before it is cut. A name with a bracket of its own ("Research [EU]") stays.
  const by = HOLDS_LINK.test(maker) ? "an agent" : maker.slice(0, 60);
  // Present at all, whatever its value or shape: a property's form cannot weaken where text is from.
  const outside =
    Object.hasOwn(properties, "source") ||
    Object.hasOwn(properties, "url") ||
    /^inbox\//i.test(path);
  const inferred = !outside && properties.kind === "answer";
  // The Guidelines note is yours, though Pompom wrote its first lines.
  const guidelines = isGuidelines(path);
  const from: PassageAbout["from"] = outside
    ? "outside"
    : inferred || (by && !guidelines)
      ? "agent"
      : "yours";
  const target = path.replace(/\.md$/i, "");
  const last = headingPath[headingPath.length - 1];
  const link = safeTarget(target)
    ? `[[${target}${last && last !== title && safeTarget(last) ? `#${last}` : ""}]]`
    : "";
  return {
    from,
    ...(from === "agent" ? { agent: by || "pompom" } : {}),
    untrusted: outside,
    inferred,
    note: path,
    title,
    // A note's first heading is usually its title: not repeated.
    heading: (headingPath[0] === title ? headingPath.slice(1) : headingPath).join(" › "),
    link,
  };
}

/** How private a link's target is now: a note by its own file and the index, a file by its notes. */
function targetPrivacy(
  vault: Vault,
  policy: PrivacyPolicy,
  to: string,
  index?: SearchIndex,
): Privacy {
  if (/\.md$/i.test(to)) {
    try {
      return effective(to, vault.readExact(to).toString("utf8"), policy, index, vault);
    } catch {
      return "unknown";
    }
  }
  // A link's words are the note's own, so a link to a PDF or picture is judged by the notes that show
  // it, as any file's is; what the file holds never goes this way (`staysHere`, search/file-type.ts).
  return index ? index.attachmentPrivacy(to) : "unknown";
}

/**
 * The same for what leaves: a file is public only while every note linking it is the one the index
 * read, since one of them may have become private on disk (Gemini's review, 12 December 2026).
 */
function leavingPrivacy(
  vault: Vault,
  policy: PrivacyPolicy,
  to: string,
  index?: SearchIndex,
): Privacy {
  const privacy = targetPrivacy(vault, policy, to, index);
  if (privacy !== "public" || /\.md$/i.test(to)) return privacy;
  // Judged by other private tags than these: a note linking it may be private now.
  if (index?.policyRevision() !== policy.revision) return "unknown";
  return index?.referrersCurrent(to).state === "current" ? "public" : "unknown";
}

/**
 * Judges the links written in a note for a handover (docs/chatbot-bridge-plan.md, section 5): where
 * each leads now, and how private that is. Each target once per judge.
 *
 * `all`, for what the user chose on Pompom's own screen or a terminal holding the grant: resolved
 * as Pompom's own screens resolve it; a link to nowhere is left as written, and one the resolver
 * will not follow (outside the vault, a stray backslash) is written as a private one.
 *
 * `public`, for everything else: resolved among public notes and files alone, as if no private
 * note existed, and every link that reaches no public note or file now (private, missing, not
 * followed) judged the same, by its written target alone, so the words that replace it never tell
 * a private note from one that is not there (Codex review, 7 November 2026).
 */
export function handoverJudge(
  vault: Vault,
  index: SearchIndex,
  from: string,
  view: "all" | "public",
  policy: PrivacyPolicy = readPolicy(vault),
): LinkJudge {
  const resolver = index.resolver();
  const visible = view === "public" ? publicOnly(index, { words: true }) : undefined;
  const names = view === "public" ? index.publicNames() : undefined;
  const seen = new Map<string, { path: string; privacy: Privacy } | null>();
  return (l) => {
    const key = `${l.markdown ? "m" : "w"}\0${l.target}`;
    if (!seen.has(key)) {
      const r = resolver.resolveTarget(l.target, from, l.markdown, visible, names);
      const to =
        r.status === "ok" && r.to
          ? { path: r.to, privacy: targetPrivacy(vault, policy, r.to, index) }
          : null;
      seen.set(
        key,
        view === "public"
          ? to?.privacy === "public"
            ? to
            : { path: guessedPath(l.target), privacy: "unknown" }
          : (to ??
              (r.status === "blocked"
                ? { path: guessedPath(l.target), privacy: "unknown" }
                : null)),
      );
    }
    return seen.get(key) ?? null;
  };
}

/**
 * Judges the links in text that goes to a cloud model or a notification (security card S2, 27 November 2026; the detail, 12 December 2026): each resolved as Pompom's own screens resolve it.
 * One that reaches a note or file not public now, private or not known, is hidden, as is one the
 * resolver will not follow. One that reaches nothing is left as written (a note not written yet is
 * the user's own words), unless its path names the Private folder, which gives it away by itself,
 * or it ends in the name of something not public (a note moved there since, its links left behind,
 * or a private note now in Pompom's trash),
 * or holds a whole address, or nobody can say yet that it reaches nothing: the index has not read
 * everything, or a file is at that very path that the index has not met. Without an index every link
 * is hidden.
 */
export function outgoingJudge(
  vault: Vault,
  index: SearchIndex | undefined,
  from: string,
  /** How private a target is now: the caller's own reading, when it reads each once for many notes. */
  privacyOf: (to: string) => Privacy,
  /** The names of what is not public (`netNames`); none while nobody can say. */
  names: () => ReadonlySet<string> | undefined,
): LinkJudge {
  const seen = new Map<string, { path: string; privacy: Privacy } | null>();
  const unwritten = (target: string) => {
    const known = names();
    return (
      known !== undefined &&
      !HOLDS_LINK.test(target) &&
      !targetNamed(target, known) &&
      placesNamed(target, from).every(
        (p) => !inPrivateFolder(p) && !vault.stat(p) && !vault.stat(`${p}.md`),
      )
    );
  };
  return (l) => {
    const key = `${l.markdown ? "m" : "w"}\0${l.target}`;
    const had = seen.get(key);
    if (had !== undefined) return had;
    const unknown = { path: guessedPath(l.target), privacy: "unknown" as Privacy };
    // Asked for only at a link: the first time it is built from every note's names.
    const r = index?.resolver().resolveTarget(l.target, from, l.markdown);
    const to =
      r === undefined || r.status === "blocked"
        ? unknown
        : r.to
          ? { path: r.to, privacy: privacyOf(r.to) }
          : unwritten(l.target)
            ? null
            : unknown;
    seen.set(key, to);
    return to;
  };
}

/** The paths a link's target names, as written and decoded, from the vault's top and from its note. */
function placesNamed(target: string, from: string): string[] {
  let t = target;
  try {
    t = decodeURIComponent(target);
  } catch {
    // Not an encoded address: read as written.
  }
  return [...new Set([target, t])].flatMap((x) => [
    posix.normalize(x.trim()),
    posix.normalize(posix.join(posix.dirname(from), x.trim())),
  ]);
}

/**
 * A paragraph and its heading as a handover adds them: the words every link in its note leaves,
 * when the link reaches no public note or file now, written as "(a note left out)" (or file)
 * wherever they appear, never its name. The links are the parser's, so reference links, labels
 * with entities and labels across lines are all found, by the same words the paragraph's text
 * has. An embed leaves no words in a paragraph, so none of an embedded note goes.
 */
export function addedText(
  vault: Vault,
  index: SearchIndex | undefined,
  policy: PrivacyPolicy,
  path: string,
  source: string,
  shown: { text: string; heading: string },
): { text: string; heading: string } {
  if (!index) throw new BoundaryError("refused", "Passages need the search index.");
  const judge = handoverJudge(vault, index, path, "public", policy);
  const needles: { words: string; instead: string }[] = [];
  for (const l of writtenLinks(parseNote(path, source).tree)) {
    // Trimmed, as a paragraph's and a heading's words are: `[ Diary ](…)` leaves "Diary".
    const words = l.words.trim();
    if (!words || l.target === "") continue;
    const to = judge(l);
    if (!to || to.privacy === "public") continue;
    needles.push({ words, instead: unnamed(to.path) });
  }
  return { text: redactWords(shown.text, needles), heading: redactWords(shown.heading, needles) };
}

/**
 * An added passage as it would be added now, for the check at the moment of copying: its note at
 * the same bytes, public now (as the `handover` audience reads it), not a screenshot, still holding
 * the paragraph at the same place with the same words, written as `addedText` writes it. Null
 * when any of that fails.
 */
export function addedPassageNow(
  vault: Vault,
  index: SearchIndex,
  at: { path: string; hash: string; pos: number; para: string },
): { text: string; heading: string } | null {
  const policy = readPolicy(vault);
  let bytes: Buffer;
  try {
    bytes = vault.readExact(at.path);
  } catch {
    return null;
  }
  if (sha256(bytes) !== at.hash) return null;
  const text = bytes.toString("utf8");
  if (!mayReceive({ kind: "handover" }, effective(at.path, text, policy, index, vault)))
    return null;
  const parsed = parseNoteKept(at.path, text);
  if (isScreenshot(parsed)) return null;
  // By its place and its words both: the same paragraph twice in a note is two passages.
  const para = parsed.paragraphs.find((p) => p.pos === at.pos && p.hash === at.para);
  if (!para) return null;
  const about = aboutOf(at.path, parsed.title, para.headingPath, parsed.properties);
  return addedText(vault, index, policy, at.path, text, {
    text: para.text,
    heading: about.heading,
  });
}

/** A passage chosen for Ask: the sourced value, and what may be said about it on screen. */
export interface AskPassage {
  passage: Sourced;
  path: string;
  title: string;
  headingPath: string[];
  pos: number;
  /** The note's properties, to tell your notes from clips and saved answers. */
  properties: Record<string, unknown>;
  /** Its size as it will be sent, in characters of the request. */
  size: number;
  /** A PDF's page (docs/capture-step4-1b-plan.md, section 8): `pos` is the page, and so is this. */
  kind?: "pdf";
  page?: number;
  /**
   * Screenshot text (a marked note, or a PDF's page read from a picture of it), sent because the
   * screenshots setting is on: the turn is marked, so a later send checks the setting again.
   */
  screenshot?: true;
  /**
   * A table's row sent as a record (docs/ask-tables-plan.md): which row, and where each cell's
   * value is in the text sent, so a quotation lights the cells it names.
   */
  row?: RowLocator & { cells: readonly { column: number; from: number; to: number }[] };
}

/**
 * Whether two readings of a note have the same paragraphs, headings and table rows, place for place.
 * The second may have a row more: one that held only a picture, hidden in it, has words there.
 */
function samePlaces(a: KeptNote, b: KeptNote): boolean {
  return (
    a.paragraphs.length === b.paragraphs.length &&
    a.paragraphs.every((p, i) => {
      const q = b.paragraphs[i];
      return (
        q !== undefined &&
        q.pos === p.pos &&
        q.line === p.line &&
        q.headingPath.length === p.headingPath.length
      );
    }) &&
    a.tables.length === b.tables.length &&
    a.tables.every((t, i) => {
      const u = b.tables[i];
      const lines = new Set(u?.rows.map((r) => r.line));
      return (
        u?.pos === t.pos && u.firstLine === t.firstLine && t.rows.every((r) => lines.has(r.line))
      );
    })
  );
}

/**
 * A note's paragraph as Ask sends it, or one row of a table paragraph as a record: the note's title,
 * its heading path, then the paragraph or the record, sourced by the note's read and with its
 * locator. Sized as it will be sent; the caller budgets it. Its words are from `shown`, the note with its links to private notes hidden;
 * where it is, its hashes and its title on the user's own screen are from `parsed`, the note as
 * written, so a citation is found again in the note. Null when `shown` does not hold its place.
 */
function askPassageOf(
  path: string,
  parsed: KeptNote,
  shown: KeptNote,
  source: Source,
  para: KeptNote["paragraphs"][number],
  row?: { table: ParagraphTable; row: TableRow },
): AskPassage | null {
  const words = shown.paragraphs.find((p) => p.pos === para.pos);
  const record = row
    ? shown.tables.find((t) => t.pos === row.table.pos)?.rows.find((r) => r.line === row.row.line)
    : undefined;
  if (!words || (row && !record)) return null;
  const heading = words.headingPath.length ? ` › ${words.headingPath.join(" › ")}` : "";
  // Whose words, as a bundle labels them: kept beside the text in the payload, never in it, so
  // no note can write a label of its own.
  const about = aboutOf(path, parsed.title, para.headingPath, parsed.properties);
  const head = `${shown.title}${heading}\n\n`;
  const text = `${head}${record ? record.record : words.text}`;
  const twins = row ? twinsOf(parsed.tables, row.table.table, row.row.hash) : [];
  const at: RowLocator | undefined = row
    ? {
        line: row.row.line,
        table: row.table.table,
        hash: row.row.hash,
        ...(twins.length > 1 ? { twin: twins.indexOf(row.row) } : {}),
      }
    : undefined;
  return {
    passage: make(Sourced, {
      kind: "sourced",
      text,
      sources: [source],
      locator: { path, pos: para.pos, hash: para.hash, ...(at ? { row: at } : {}) },
      about,
      ...(row ? { tableRows: row.table.rows.length } : {}),
    }),
    path,
    title: parsed.title,
    headingPath: [...para.headingPath],
    pos: para.pos,
    properties: { ...parsed.properties },
    // A row's size leaves room for the words that say how many of its table's rows are given; a
    // table of one row is always all there.
    size: JSON.stringify(text).length + 16 + (row && row.table.rows.length > 1 ? 100 : 0),
    ...(isScreenshot(parsed) ? { screenshot: true as const } : {}),
    ...(row && at
      ? {
          row: {
            ...at,
            cells: (record ?? row.row).cells.map((c) => ({
              column: c.column,
              from: c.from + head.length,
              to: c.to + head.length,
            })),
          },
        }
      : {}),
  };
}

/** What each field of a request may hold. */
export type FieldKind =
  | "sourced"
  | "sourced-list"
  | "labelled-list"
  | "passages"
  | "input"
  | "constant"
  | "date"
  /** A fixed title, or a notice's "Coming up on …" bound to its note: nothing else. */
  | "title"
  /** An Ask thread's earlier turns, from `SourcedReads.history`. */
  | "history";

/**
 * Every request that may be sent, with its fields, fixed here in core. A caller names one; it cannot
 * add a field, so nothing reaches a sink as a field name or a number it made up.
 */
const SHAPES = {
  /** A check that the model can be reached: fixed text only, no note text and no input. */
  check: { prompt: "constant" },
  /** Ask (step 16), first call: your question, for the model to write searches from. */
  "ask.searches": { question: "input", today: "date", history: "history" },
  /** Ask (step 16), second call: your question and the passages found, numbered. */
  "ask.answer": {
    question: "input",
    passages: "labelled-list",
    today: "date",
    history: "history",
  },
  /**
   * Ask with "Also what the model knows" on (docs/ask-followups-plan.md, 4.1a and 4.6): the same
   * fields; the passages may be none, and the model may add what it knows, which the screen labels.
   */
  "ask.open": {
    question: "input",
    passages: "labelled-list",
    today: "date",
    history: "history",
  },
  /**
   * A notification or reminder: a fixed title, or a notice's "Coming up on …" bound to its note
   * (`comingUp`); and the task's text or a fixed stand-in.
   */
  notification: { title: "title", body: "sourced" },
  /** A context bundle (step 17): passages, each with whose words it is and where it is from. */
  bundle: { passages: "passages" },
  /** One note for an outside client (step 14): its whole text, with whose words it is. */
  note: { note: "passages" },
  /**
   * What a handover adds by itself (docs/chatbot-bridge-plan.md, 4.1): passages from a note's
   * links and backlinks, or about a topic, each with whose words it is. Sent only to the
   * `handover` audience, public only whoever asks.
   */
  handover: { passages: "passages" },
  /**
   * Search for an outside client (26 October 2026): the best paragraph of each matching note it
   * may receive, ranked over those notes only, with whose words it is.
   */
  search: { results: "passages" },
} as const satisfies Record<string, Record<string, FieldKind>>;
export type RequestName = keyof typeof SHAPES;

/**
 * What was in the request that was sent, made by the boundary from the attempt it sent: each item
 * of a list field in order, numbered from 1, with the notes it came from. Citations by number and
 * the call log use it.
 */
export interface Receipt {
  items: {
    field: string;
    n: number;
    sources: Source[];
    locator?: Locator;
    /** For an item of history: the notes it came from, checked at handoff. */
    deps?: Dep[];
  }[];
  /** Every note the request included. */
  sources: Source[];
  /** The links whose words may have gone with them, for a follow-up to judge again. */
  links?: LinkSent[];
}

/** A link in a note that was sent: the note's path then, and the link's target as written. */
export interface LinkSent {
  from: string;
  to: string;
  markdown?: true;
  /** The words it leaves in the text. */
  words: string;
  /** The note or file it led to then, with that note's id and hash; none when it led nowhere. */
  at?: string;
  id?: string;
  hash?: string;
}

/** A link an earlier turn carried, as a receipt lists it. */
const linkOf = (d: Dep): LinkSent[] =>
  d.kind === "link" && d.to !== undefined
    ? [
        {
          from: d.path,
          to: d.to,
          ...(d.markdown ? { markdown: true as const } : {}),
          words: d.words ?? "",
          ...(d.at ? { at: d.at } : {}),
          ...(d.id ? { id: d.id } : {}),
          ...(d.hash ? { hash: d.hash } : {}),
        },
      ]
    : [];

/** Text as names are looked for in it: no emphasis or brackets, one case, single spaces. */
const bare = (text: string) =>
  text
    .normalize("NFC")
    .replace(/[*_`~\\[\]]/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();

/** The same with letters and numbers only: a citation taken out may take a space with it. */
const plainest = (text: string) =>
  text
    .normalize("NFC")
    .replace(/[^\p{L}\p{M}\p{N}]+/gu, " ")
    .trim()
    .toLowerCase();

/**
 * A receipt with only the links its answer names, by their words or by the name they lead to. What
 * goes again in a follow-up is the answer, not the notes it was made from, so a link it does not
 * name closes nothing later. One with no name to look for stays. `answers` is the answer in each
 * form it may go in: with its citations and without, since one may stand in the middle of a name.
 */
export function withLinksSaid(receipt: Receipt, ...answers: string[]): Receipt {
  const { links, ...rest } = receipt;
  if (!links) return receipt;
  const said = answers.map(bare).join("\n");
  const plain = answers.map(plainest).join("\n");
  const kept = links.filter((l) => {
    const names = [l.words, l.to, ...targetNames(l.to)].filter((n) => bare(n) !== "");
    return (
      names.length === 0 ||
      names.some((n) => said.includes(bare(n)) || (plainest(n) && plain.includes(plainest(n))))
    );
  });
  return kept.length ? { ...rest, links: kept } : rest;
}
export type Fields = Record<string, unknown>;

export interface SendOptions<T> {
  audience: Audience;
  vault: Vault;
  /** Which request, from the fixed list. */
  request: RequestName;
  /** Builds the request from the trusted reads; called again if anything moved. */
  build: (reads: SourcedReads, attempt: number) => Fields;
  /**
   * Receives the exact bytes. It is called while the final check still holds, and must take the
   * bytes at once: they are committed when it is called.
   */
  sink: (bytes: Buffer, receipt: Receipt) => Promise<T> | T;
  index?: SearchIndex;
  /** Ask's searches, run ahead of this request (warmAskSearches). */
  warm?: WarmSearches;
  /** The vault's id, for an audience that holds a grant. */
  vaultId?: string;
  /** How many times to rebuild when something moved (default 3). */
  attempts?: number;
}

const grantClientOf = (a: Audience): GrantClient | null => (a.kind === "cli" ? "cli" : null);

/** Check a built request against its shape; return its sources and its bytes. */
/**
 * The key in an address of Pompom's for a file (`?k=…`, auth.ts `fileKey`, always 43 characters)
 * written over in note text as it goes, whatever holds the address: it opens the file. With as many
 * letters, so a cell's place in the text stays right. A website's own `k=` of another length stays.
 */
const FILE_KEY =
  /((?:[?&;]|%(?:25)*(?:3f|26|3b))(?:k|%(?:25)*6b)(?:=|%(?:25)*3d))[A-Za-z0-9_-]{43}(?![A-Za-z0-9_-])/gi;
const withoutKeys = (text: string) => text.replace(FILE_KEY, `$1${"x".repeat(43)}`);

/** The same of what is said about a passage: its headings are note text too. */
const aboutWithoutKeys = (about: PassageAbout): PassageAbout =>
  Object.fromEntries(
    Object.entries(about).map(([k, v]) => [k, typeof v === "string" ? withoutKeys(v) : v]),
  ) as unknown as PassageAbout;

function prepare(
  request: RequestName,
  fields: Fields,
): {
  sources: Source[];
  deps: Dep[];
  /** Read exactly at their paths, as sources are, though nothing of them but a name is sent. */
  exact: Source[];
  bytes: Buffer;
  items: Receipt["items"];
} {
  const shape: Record<string, FieldKind> = SHAPES[request];
  const deps: Dep[] = [];
  const exact: Source[] = [];
  const items: Receipt["items"] = [];
  if (typeof fields !== "object" || fields === null)
    throw new BoundaryError("refused", "A request is a set of fields.");
  for (const n of Object.keys(fields))
    if (!Object.hasOwn(shape, n))
      throw new BoundaryError("refused", `"${request}" has no field "${n}".`);
  const sources: Source[][] = [];
  const out: Record<string, unknown> = {};
  for (const [name, kind] of Object.entries(shape)) {
    const v = Object.getOwnPropertyDescriptor(fields, name)?.value;
    if (v === undefined) continue;
    if (kind === "passages") {
      // Each passage with what the trusted builder said about it, read from its payload only.
      const list: unknown[] = [];
      for (const item of itemsOf(v)) {
        const p = payloadOf(item);
        if (p?.kind !== "sourced" || !p.about)
          throw new BoundaryError("refused", `"${name}" takes passages from Pompom's own reads.`);
        sources.push(p.sources);
        list.push({ ...aboutWithoutKeys(p.about), text: withoutKeys(p.text) });
        items.push({
          field: name,
          n: list.length,
          sources: p.sources.map(copySource),
          ...(p.locator ? { locator: copyLocator(p.locator) } : {}),
        });
      }
      out[name] = list;
    } else if (kind === "labelled-list") {
      // Each item's text, with whose words it is beside it, from the payload the trusted builder
      // made: a note's own text can never write or change that label.
      const list: unknown[] = [];
      // How many of each table's rows go in this request, a thread's carried ones among them: a
      // total or a count made from some of the rows is wrong, and the model cannot know it has
      // only some unless it is told (14 December 2026).
      const tableOf = (p: Payload | undefined) =>
        p?.kind === "sourced" && p.tableRows !== undefined && p.locator?.row
          ? { key: `${p.locator.path}\0${p.locator.pos}`, line: p.locator.row.line }
          : undefined;
      // Read once: what is counted is exactly what is sent and checked.
      const all = itemsOf(v);
      const given = new Map<string, Set<number>>();
      // A table sent whole beside its rows (an earlier turn's, or the other way round) is all there.
      const whole = new Set<string>();
      for (const item of all) {
        const p = payloadOf(item);
        const t = tableOf(p);
        if (t) given.set(t.key, (given.get(t.key) ?? new Set()).add(t.line));
        else if (p?.kind === "sourced" && p.locator && !p.locator.row)
          whole.add(`${p.locator.path}\0${p.locator.pos}`);
      }
      for (const item of all) {
        const p = payloadOf(item);
        // Only a passage the trusted builder labelled: nothing goes without saying whose words.
        if (p?.kind !== "sourced" || !p.about)
          throw new BoundaryError(
            "refused",
            `"${name}" takes labelled passages from Pompom's own reads, not a plain value.`,
          );
        sources.push(p.sources);
        const a = p.about;
        const t = tableOf(p);
        const rows = t ? (given.get(t.key)?.size ?? 0) : 0;
        list.push(
          a
            ? {
                text: withoutKeys(p.text),
                // Beside the text, never in it, where the model quoted it as the note's own words.
                ...(t && !whole.has(t.key) && p.tableRows !== undefined && rows < p.tableRows
                  ? { rows: { given: rows, of: p.tableRows } }
                  : {}),
                from: a.from,
                ...(a.agent ? { agent: a.agent } : {}),
                ...(a.untrusted ? { untrusted: true } : {}),
                ...(a.inferred ? { inferred: true } : {}),
              }
            : { text: withoutKeys(p.text) },
        );
        items.push({
          field: name,
          n: list.length,
          sources: p.sources.map(copySource),
          ...(p.locator ? { locator: copyLocator(p.locator) } : {}),
        });
      }
      out[name] = list;
    } else if (kind === "sourced" || kind === "sourced-list") {
      const list = kind === "sourced" ? [v] : itemsOf(v);
      const texts: string[] = [];
      for (const item of list) {
        const p = payloadOf(item);
        if (p?.kind === "sourced") {
          sources.push(p.sources);
          texts.push(withoutKeys(p.text));
          items.push({
            field: name,
            n: texts.length,
            sources: p.sources.map(copySource),
            ...(p.locator ? { locator: copyLocator(p.locator) } : {}),
          });
        } else if (p?.kind === "constant" && CONSTANTS[p.id]?.fields.includes(name)) {
          texts.push(p.text);
          items.push({ field: name, n: texts.length, sources: [] });
        } else
          throw new BoundaryError(
            "refused",
            `"${name}" takes note text from Pompom's own reads, not a plain value.`,
          );
      }
      out[name] = kind === "sourced" ? texts[0] : texts;
    } else if (kind === "title") {
      const p = payloadOf(v);
      if (p?.kind === "constant" && CONSTANTS[p.id]?.fields.includes(name)) {
        out[name] = p.text;
        items.push({ field: name, n: 1, sources: [] });
      } else if (p?.kind === "sourced" && p.comingUp && COMING_UP.test(p.text)) {
        // Its day and time are the note's: checked with it, so a note made private since sends
        // none of it.
        sources.push(p.sources);
        out[name] = p.text;
        items.push({
          field: name,
          n: 1,
          sources: p.sources.map(copySource),
        });
      } else throw new BoundaryError("refused", `"${name}" takes a fixed text or a notice's day.`);
    } else if (kind === "history") {
      const list: unknown[] = [];
      for (const item of itemsOf(v)) {
        const p = payloadOf(item);
        if (p?.kind !== "history")
          throw new BoundaryError(
            "refused",
            `"${name}" takes earlier turns from Pompom's own reads.`,
          );
        // Earlier turns are the user's own words and the answers to them, already sent: they go again
        // as they were, and the notes they used are checked at handoff (24 November 2026).
        deps.push(...p.deps);
        exact.push(...p.titleSources);
        list.push({ turn: p.turn, part: p.part, text: withSources(p.text, p.titles) });
        items.push({
          field: name,
          n: list.length,
          sources: [],
          // Not the links: the receipt lists them once, for the whole request.
          deps: p.deps.filter((d) => d.kind !== "link").map((d) => ({ ...d })),
        });
      }
      out[name] = list;
    } else if (kind === "date") {
      const p = payloadOf(v);
      if (p?.kind !== "date") throw new BoundaryError("refused", `"${name}" takes today's date.`);
      out[name] = p.text;
    } else if (kind === "constant") {
      const p = payloadOf(v);
      if (p?.kind !== "constant" || !CONSTANTS[p.id]?.fields.includes(name))
        throw new BoundaryError("refused", `"${name}" takes a fixed text made for it.`);
      out[name] = p.text;
    } else {
      const p = payloadOf(v);
      if (p?.kind !== "input" || p.field !== name)
        throw new BoundaryError("refused", `"${name}" takes what you typed for it.`);
      // What the user typed goes as written, unchecked: the words the user sends are the user's (24 November
      // 2026, docs/private-strictness-plan.md, card 1).
      out[name] = p.text;
    }
  }
  return {
    sources: mergeSources(sources),
    deps,
    exact,
    bytes: Buffer.from(JSON.stringify(out), "utf8"),
    items,
  };
}

/**
 * Whether what was sent may still be handed over: every source reads exactly as it did and may
 * still go to this audience under the private tags in force now. For the moment output is written.
 */
export function stillSendable(
  vault: Vault,
  audience: Audience,
  sources: Source[],
  index?: SearchIndex,
): boolean {
  return stillGood(vault, audience, readPolicy(vault), sources, index);
}

/**
 * Whether a note is a saved answer that may not go to a restricted reader now: one whose sources
 * are not all public, or for which the index is not current (docs/answer-privacy-plan.md, section
 * 4). False for a note that is not an answer, so a route that judges other notes by their file
 * alone (the scoped terminal reads the bytes, not the index) keeps doing so.
 */
export function answerHeld(vault: Vault, path: string, text: string, index: SearchIndex): boolean {
  const facts = index.answerFacts(path);
  const indexed = facts !== undefined && facts.hash === sha256(Buffer.from(text, "utf8"));
  const isAnswer = indexed ? facts.answer : answerOf(parseNote(path, text)) !== null;
  return isAnswer && privacyNow(vault, path, text, index) !== "public";
}

/**
 * The notes a saved answer cites whose words on disk are not the ones the index judged, so a page
 * that holds the answer back can have them read again. Empty for a note that is not an answer.
 */
export function answerStaleSources(vault: Vault, path: string, index: SearchIndex): string[] {
  const facts = index.answerFacts(path);
  if (!facts?.answer) return [];
  const out: string[] = [];
  for (const c of facts.cites) {
    if (!c?.note) continue;
    try {
      // Hashed as the index hashes a note: its text decoded as UTF-8, so a source with a byte that
      // is not UTF-8 is not stale for ever (Codex recheck of design (a'), round 3, finding 3).
      const now = sha256(Buffer.from(vault.readExact(c.path).toString("utf8")));
      if (index.answerFacts(c.path)?.hash !== now) out.push(c.path);
    } catch {
      out.push(c.path);
    }
  }
  return out;
}

/** How private a note is now, as the boundary judges it (`effective`), for a check outside it. */
export const privacyNow = (vault: Vault, path: string, text: string, index?: SearchIndex) =>
  effective(path, text, readPolicy(vault), index, vault);

/**
 * How private a note is now: its file, judged by the private tags in force, made stricter by what
 * the index knows that a file alone cannot show, such as two notes whose names clash, which the
 * index counts as unknown, or a saved answer's sources (docs/answer-privacy-plan.md). A note the
 * index has not seen yet is judged by its file. Given the vault, a saved answer counts as unknown
 * while the index is not current for everything that decided it (`answerCurrent`).
 */
function effective(
  path: string,
  text: string,
  policy: PrivacyPolicy,
  index?: SearchIndex,
  vault?: Vault,
): Privacy {
  const own = classifyNote(path, text, policy);
  // The index's count of changes, so a verdict read before another connection commits a change
  // is never vouched for by facts read after it (Codex review of c-answer-sources).
  const rev = vault && index ? index.changeCounter() : 0;
  const known = index?.privacyByKey(path);
  const p = known === undefined ? own : stricter(own, known);
  if (!vault || p === "private") return p;
  if (!answerCurrent(vault, path, text, policy, index)) return "unknown";
  // An answer by the index's facts or by its words as checked, so one gone or moved meanwhile,
  // its facts no longer there, is never vouched for across a change (Codex recheck #6).
  if (
    index &&
    index.changeCounter() !== rev &&
    (index.answerFacts(path)?.answer || answerOf(parseNote(path, text)) !== null)
  )
    return "unknown";
  return p;
}

/**
 * Whether the index is current for everything that decided a saved answer's privacy (section 4 of
 * docs/answer-privacy-plan.md): the answer's own words as the index read them, the private tags
 * it classified under, each note its cites reach (through any answer they cite in turn) unchanged
 * on disk, and each cited attachment as `pdfNow` finds it. True for a note that is not an answer.
 * A note whose words differ from the index's is read as the parser reads it, so a note that has
 * just become an answer is caught however its properties are written.
 */
function answerCurrent(
  vault: Vault,
  path: string,
  text: string,
  policy: PrivacyPolicy,
  index: SearchIndex | undefined,
  seen = new Set<string>(),
  /** A note an answer cites: its words must be the ones the index judged. */
  cited = false,
): boolean {
  if (!/\.md$/i.test(path)) return true;
  seen.add(path);
  const facts = index?.answerFacts(path);
  if (!facts || facts.hash !== sha256(Buffer.from(text, "utf8"))) {
    // Not indexed as it is now: a source, or an answer in these words, cannot be judged yet.
    return !cited && answerOf(parseNote(path, text)) === null;
  }
  if (!facts.answer || !index) return true;
  if (index.policyRevision() !== policy.revision) return false;
  for (const c of facts.cites) {
    if (!c) return false;
    if (!c.note) {
      const at = pdfNow(vault, c.path, policy, index, /\.pdf$/i.test(c.path) ? "pdf" : "picture");
      // Read as it is now, and public as it is now: a cited file gone private holds the answer.
      if (!at || at === "stale" || at.privacy !== "public") return false;
      continue;
    }
    if (seen.has(c.path)) continue;
    let words: string;
    try {
      words = vault.readExact(c.path).toString("utf8");
    } catch {
      return false;
    }
    if (!answerCurrent(vault, c.path, words, policy, index, seen, true)) return false;
  }
  return true;
}

/**
 * A PDF in the vault as it is now (docs/capture-step4-1b-plan.md, section 4, "re-checked from the
 * vault"): the hash of its bytes as the index read them, and its privacy as an attachment, by
 * `attachmentPrivacy`'s rule. Only while the index agrees with the disk: the file's size and time
 * as its row holds them, every note that refers to it unchanged since it was indexed (a private tag
 * added, a link removed), and the private tags in force the ones the index classified under.
 * "stale" when they disagree, so the caller holds or builds again rather than judging from an older
 * picture; null when the PDF is gone, not a PDF the index knows, or there is no index.
 *
 * Its limit, as for notes: a note linking the PDF that the watcher has not yet reported is not seen
 * here. The terminal and outside clients run only once the index has taken in every change seen so
 * far (the server's settle), so that gap is the moment before FSEvents delivers a change.
 */
function pdfNow(
  vault: Vault,
  path: string,
  policy: PrivacyPolicy,
  index?: SearchIndex,
  /** A picture in the vault (docs/capture-step5-plan.md, part B item 3), checked the same way. */
  ftype: "pdf" | "picture" = "pdf",
  /**
   * For an audience that may receive public things only: every note linking the file is read
   * against the index, any changed one read into it again, and the index's own judgement asked
   * after (`referrersCurrent`; docs/decisions.md, 6 December 2026, which replaced merge 2c's
   * reading of only the notes that make it public).
   */
  restricted = false,
): { hash: string; privacy: Privacy } | "stale" | null {
  if (!index) return null;
  const row = index.db
    .prepare("select size, mtime, hash from files where path = ? and kind = 'file' and ftype = ?")
    .get(path, ftype) as { size: number; mtime: number; hash: string | null } | undefined;
  // The file at this very path, opened without following a link or a linked folder: a link left
  // where the file was (moved into Private, say) reads as gone, never as the file it points at
  // (Codex review of merge 2c, piece 2). A file replaced with the same size and time is not seen,
  // as the index itself does not see it.
  const now = exactStat(vault, path);
  if (!now) return null;
  if (!row || !row.hash) return "stale";
  if (now.size !== row.size || now.mtimeMs !== row.mtime) return "stale";
  if (index.policyRevision() !== policy.revision) return "stale";
  if (restricted && staysHere(path))
    return { hash: row.hash, privacy: index.attachmentLeaving(path) };
  if (restricted) {
    // Every note linking it as the index read it (any changed one read again), then the index's own
    // judgement asked afresh (docs/decisions.md, 6 December 2026). More notes link it than are
    // read: not given to this reader.
    const { state } = index.referrersCurrent(path);
    // A linking note not as the index read it: withheld (the caller holds or passes it over) until
    // the index has caught up, never judged on the older picture.
    if (state === "stale") return "stale";
    // Never given to this reader, however public: not public to it.
    if (state === "over") return { hash: row.hash, privacy: "unknown" };
  } else {
    const referrers = index.db
      .prepare(
        "select distinct n.path, n.hash from links l join notes n on n.id = l.src where l.dest = ? and n.answer is null",
      )
      .all(path) as { path: string; hash: string | null }[];
    for (const r of referrers) {
      let bytes: Buffer;
      try {
        bytes = vault.readExact(r.path);
      } catch {
        return "stale";
      }
      // Hashed as the index hashes a note: its text decoded as UTF-8, so a note with a byte that is
      // not UTF-8 is not stale for ever (Claude review of 1b, finding 3).
      if (!r.hash || r.hash !== sha256(Buffer.from(bytes.toString("utf8")))) return "stale";
    }
  }
  // Restricted: whether it is public by a check that stops at the first public referrer, as search's
  // own public set does, rather than going through every referrer (Codex review of merge 2c, piece
  // 2).
  // A file not public is not received either way; how private it is is asked only then. For a
  // restricted reader, as whatever leaves is judged: none in 0.1 (`staysHere`, search/file-type.ts).
  if (restricted) {
    return { hash: row.hash, privacy: index.attachmentLeaving(path) };
  }
  return { hash: row.hash, privacy: index.attachmentPrivacy(path) };
}

/** A file's size and time, at this very path, through no link; undefined when it is not there so. */
function exactStat(vault: Vault, path: string): { size: number; mtimeMs: number } | undefined {
  let fd: number;
  try {
    fd = vault.open(path, { exact: true }).fd;
  } catch {
    return undefined;
  }
  try {
    const st = fstatSync(fd);
    return { size: st.size, mtimeMs: st.mtimeMs };
  } finally {
    closeSync(fd);
  }
}

/**
 * Whether a PDF passage Ask sent may still be shown (docs/capture-step4-1b-plan.md, section 8): the
 * PDF at its path with the bytes sent, public now as an attachment, and its page in the store still
 * giving the passage with the hash sent. A PDF is not followed through a move.
 */
export function pdfPassageShown(
  vault: Vault,
  index: SearchIndex,
  at: { path: string; hash: string; page: number; para: string },
): boolean {
  // Shown only when public: only the notes that make it so are read again.
  const now = pdfNow(vault, at.path, readPolicy(vault), index, "pdf", true);
  if (typeof now !== "object" || now === null) return false;
  if (now.hash !== at.hash || now.privacy !== "public") return false;
  const text = index.pdfText()?.page(at.hash, at.page);
  if (text === undefined) return false;
  return pdfUnits(text).some((u) => pdfPassageHash(u) === at.para);
}

/** Whether a PDF named by a source or a dependency is still those bytes, and may go to this audience. */
function pdfGood(
  vault: Vault,
  audience: Audience,
  policy: PrivacyPolicy,
  path: string,
  hash: string | undefined,
  index?: SearchIndex,
  ftype: "pdf" | "picture" = "pdf",
): boolean {
  // A picture's words go only to an audience that may have them, whatever else holds.
  if (ftype === "picture" && !picturesFor(audience)) return false;
  const now = pdfNow(vault, path, policy, index, ftype, restrictedOf(audience));
  return (
    typeof now === "object" &&
    now !== null &&
    hash !== undefined &&
    now.hash === hash &&
    mayReceive(audience, now.privacy)
  );
}

/**
 * Which audiences may have words read from pictures (docs/capture-step5-plan.md, part B item 3):
 * a guest and the terminal, by their own grant, as they reach a screenshot's note. Closed to every
 * other route (a cloud model until the screenshots setting, merge 2d; a handover; notifications),
 * since a route not listed is closed (CLAUDE.md rule 8).
 */
export const picturesFor = (audience: Audience): boolean =>
  audience.kind === "client" || audience.kind === "cli";

/** Whether an audience receives public things only (`mayReceive` of "private" fails). */
const restrictedOf = (audience: Audience): boolean => !mayReceive(audience, "private");

/** The label of a picture's passage: from outside (its words are data, rule 9), named by file. */
function pictureAbout(path: string): PassageAbout {
  const name = path.slice(path.lastIndexOf("/") + 1);
  return {
    from: "outside",
    untrusted: true,
    inferred: false,
    note: path,
    title: name.replace(/\.[^.]+$/, ""),
    heading: "in the picture",
    link: safeTarget(path) ? `[[${path}]]` : "",
    kind: "picture",
  };
}

/** The label of a PDF's passage: from outside (its words are data, rule 9), named by file and page. */
function pdfAbout(path: string, page: number): PassageAbout {
  const name = path.slice(path.lastIndexOf("/") + 1);
  return {
    from: "outside",
    untrusted: true,
    inferred: false,
    note: path,
    title: name.replace(/\.pdf$/i, ""),
    heading: `in the PDF, page ${page}`,
    link: safeTarget(path) ? `[[${path}]]` : "",
    kind: "pdf",
    page,
  };
}

/** The longest part of a PDF page sent as one passage. */
const PDF_PARAGRAPH = 1500;

/**
 * A PDF page's passages, the same every time it is read, each with where it starts on the page:
 * each paragraph, and a paragraph longer than PDF_PARAGRAPH cut at its sentence ends (a full stop,
 * question or exclamation mark followed by a space, or a Chinese one) into parts no longer than that
 * (a sentence longer still, cut at that length). Each part is the page's own text, so a passage sent
 * can be found again by its hash, before an answer is shown and in a follow-up
 * (docs/capture-step4-1b-plan.md, section 8).
 */
function pdfUnitsAt(page: string): { text: string; start: number }[] {
  const out: { text: string; start: number }[] = [];
  const push = (from: number, to: number) => {
    let a = from;
    let b = to;
    while (a < b && /\s/.test(page[a] ?? "")) a++;
    while (b > a && /\s/.test(page[b - 1] ?? "")) b--;
    if (b > a) out.push({ text: page.slice(a, b), start: a });
  };
  const breaks = /\n\s*\n/g;
  let from = 0;
  const paragraphs: [number, number][] = [];
  for (const m of page.matchAll(breaks)) {
    paragraphs.push([from, m.index ?? 0]);
    from = (m.index ?? 0) + m[0].length;
  }
  paragraphs.push([from, page.length]);
  for (const [pa, pb] of paragraphs) {
    if (page.slice(pa, pb).trim().length <= PDF_PARAGRAPH) {
      push(pa, pb);
      continue;
    }
    // Sentence ends inside the paragraph, as search's sentences end ("3.14" and "e.g." are not one).
    const ends: number[] = [];
    for (const m of page.slice(pa, pb).matchAll(/[.!?]["'”’)]?(?=\s)|[。！？]["'”’)」』]?/gu))
      ends.push(pa + (m.index ?? 0) + m[0].length);
    ends.push(pb);
    let partStart = pa;
    let last = pa;
    for (const end of ends) {
      if (end - partStart <= PDF_PARAGRAPH) {
        last = end;
        continue;
      }
      if (last > partStart) {
        push(partStart, last);
        partStart = last;
      }
      // One sentence longer than a part: cut at the length.
      while (end - partStart > PDF_PARAGRAPH) {
        push(partStart, partStart + PDF_PARAGRAPH);
        partStart += PDF_PARAGRAPH;
      }
      last = end;
    }
    if (pb > partStart) push(partStart, pb);
  }
  return out;
}

/** A PDF page's passages (pdfUnitsAt), their text only. */
export const pdfUnits = (page: string): string[] => pdfUnitsAt(page).map((u) => u.text);

/** The hash a PDF passage is found again by. */
export const pdfPassageHash = (text: string) => sha256(Buffer.from(text, "utf8"));

/**
 * The part of a PDF page to send for a hit: the passage of the page (pdfUnitsAt) that holds the
 * hit's first match, found by where search's sentence is on the page and where the match is in it,
 * so a sentence that crosses a paragraph or a part still gives the passage with the words searched
 * for (Claude review of 1b, finding 4). Null when the page no longer holds the sentence.
 */
export function pdfPassage(page: string, passage: SearchResult["passage"]): string | null {
  const lead = passage.text.startsWith("…") ? 1 : 0;
  const core = passage.text.slice(lead).replace(/…$/, "");
  if (core === "") return null;
  const at = page.indexOf(core);
  if (at < 0) return null;
  const h = passage.highlights?.[0];
  const match = at + Math.max(0, Math.min(core.length - 1, h ? h[0] - lead : 0));
  const units = pdfUnitsAt(page);
  return (
    units.find((u) => u.start <= match && match < u.start + u.text.length)?.text ??
    units.find((u) => u.start >= match)?.text ??
    null
  );
}

/** Whether every source still reads exactly as it did, and may still go to this audience. */
function stillGood(
  vault: Vault,
  audience: Audience,
  policy: PrivacyPolicy,
  sources: Source[],
  index?: SearchIndex,
) {
  for (const s of sources) {
    // A PDF: checked as an attachment, never read as a note's text.
    if (s.kind === "pdf") {
      if (!pdfGood(vault, audience, policy, s.path, s.hash, index)) return false;
      continue;
    }
    // A picture's words: checked as a PDF is, for an audience that may have them.
    if (s.kind === "picture") {
      if (!pdfGood(vault, audience, policy, s.path, s.hash, index, "picture")) return false;
      continue;
    }
    let bytes: Buffer;
    try {
      bytes = vault.readExact(s.path);
    } catch {
      return false;
    }
    if (sha256(bytes) !== s.hash) return false;
    const text = bytes.toString("utf8");
    if (!mayReceive(audience, effective(s.path, text, policy, index, vault))) return false;
    if (audience.kind === "cloud-model" && !policy.screenshots && screenshotText(s.path, text))
      return false;
  }
  return true;
}

/**
 * Whether a note's properties say its text came from a screenshot: `screenshot: true` (read
 * failing closed) or the old `captured: screenshot` (classify.ts, step 5's card 2).
 */
const isScreenshot = noteMarkedAsScreenshot;

/** Whether a file is a note whose text came from a screenshot; one that cannot be read counts. */
export function screenshotText(path: string, text: string): boolean {
  if (!/\.md$/i.test(path)) return false;
  // Kept with the note's privacy facts, by its path and text (classify.ts): one parse per note.
  return screenshotNote(path, text);
}

/**
 * The note a dependency names, as it is now: at its path, or, moved, at the one place the index
 * knows its id. `same` only while its bytes are exactly those it gave. An edited note is not taken
 * for the one that was read: nothing can tell an edit from a copy that kept the id while the note
 * itself went into Private, before the index has seen both (Codex, fourth recheck). Read exactly,
 * never through a link. Null when nothing is found.
 */
/**
 * Where the note a dependency names is now, as the chain check finds it (followed by its id when
 * it moved), or null when it cannot be told: Keep cites this path (docs/answer-privacy-plan.md).
 */
export function depPathNow(vault: Vault, dep: Dep, index?: SearchIndex): string | null {
  if (dep.kind === "pdf") return dep.path;
  if (dep.kind === "link") return null;
  const found = resolveDep(vault, dep, index);
  return found?.same ? found.path : null;
}

function resolveDep(
  vault: Vault,
  dep: Dep,
  index?: SearchIndex,
): { path: string; text: string; same: boolean } | null {
  const read = (path: string) => {
    try {
      const bytes = vault.readExact(path);
      const text = bytes.toString("utf8");
      return { path, text, same: dep.hash !== undefined && sha256(bytes) === dep.hash };
    } catch {
      return null;
    }
  };
  const here = read(dep.path);
  const rows =
    dep.id && index
      ? (index.db.prepare("select path from notes where note_id = ?").all(dep.id) as {
          path: string;
        }[])
      : [];
  // Two notes the index knows with its id: even a copy with the same bytes cannot be told from the
  // note that was read, which may be the other one, in Private.
  if (rows.length > 1) return here ? { ...here, same: false } : null;
  if (here?.same) return here;
  // Moved: found by its id only if exactly one note the index knows has it.
  const there = rows.length === 1 && rows[0] ? read(rows[0].path) : null;
  if (there && dep.id && (there.same || noteFacts(there.path, there.text).id === dep.id))
    return there;
  return here;
}

/** What one synchronous pass over many links reads once: each note's judge, and each target. */
export interface LinkPass {
  judges?: Map<string, LinkJudge>;
  targets?: Map<string, Privacy>;
  /** Null when nobody can say. */
  names?: ReadonlySet<string> | null;
}

/**
 * Whether a link whose words went in an earlier turn would be judged the same now: its target may
 * have been made private since, or its name become a private note's. Judged from where its note
 * was then, since it is that link's words that went.
 */
function linkStillPublic(
  vault: Vault,
  dep: Dep,
  policy: PrivacyPolicy,
  index: SearchIndex | undefined,
  pass: LinkPass,
): boolean {
  if (dep.to === undefined) return false;
  if (!pass.judges) index?.catchUpNames();
  pass.judges ??= new Map();
  pass.targets ??= new Map();
  const targets = pass.targets;
  let judge = pass.judges.get(dep.path);
  if (!judge) {
    const privacyOf = (to: string) => {
      const p = targets.get(to) ?? leavingPrivacy(vault, policy, to, index);
      targets.set(to, p);
      return p;
    };
    const names = () => {
      if (pass.names === undefined) pass.names = namesNotPublic(vault, index, policy) ?? null;
      return pass.names ?? undefined;
    };
    judge = outgoingJudge(vault, index, dep.path, privacyOf, names);
    pass.judges.set(dep.path, judge);
  }
  const link: WrittenLink = {
    start: 0,
    end: 0,
    target: dep.to,
    embed: false,
    markdown: dep.markdown === true,
    words: "",
  };
  const to = judge(link);
  if ((to?.privacy ?? "public") !== "public") return false;
  // It led nowhere then, or leads to the same note now.
  if (dep.at === undefined) return true;
  // With no id, another note may have taken the path: the same only while its words are.
  const now = to ? noteAt(index, to.path) : undefined;
  if (to?.path === dep.at && (dep.id ? now?.id === dep.id : !dep.hash || now?.hash === dep.hash))
    return true;
  // Another note, or none, answers to it now: the words that went belong to the first one, so that
  // one must be public wherever it is, and no name of it one of something that is not.
  for (const path of dep.id ? pathsOfId(index, dep.id) : [])
    if ((targets.get(path) ?? leavingPrivacy(vault, policy, path, index)) !== "public")
      return false;
  if (pass.names === undefined) pass.names = namesNotPublic(vault, index, policy) ?? null;
  const known = pass.names;
  return known !== null && ![dep.to, dep.at, dep.words ?? ""].some((n) => targetNamed(n, known));
}

/** The id and hash of the note at a path, as the index has them. */
const noteAt = (index: SearchIndex | undefined, path: string) =>
  index?.db.prepare("select note_id as id, hash from notes where path = ?").get(path) as
    | { id: string | null; hash: string | null }
    | undefined;

/** Where the notes with an id are, as the index has them. */
const pathsOfId = (index: SearchIndex | undefined, id: string): string[] =>
  (
    (index?.db.prepare("select path from notes where note_id = ?").all(id) ?? []) as {
      path: string;
    }[]
  ).map((r) => r.path);

/**
 * The note a link an earlier turn carried led to, where it is now, for an answer kept as a note to
 * cite: null when that cannot be told, undefined when it is gone, led nowhere, or is no note.
 */
export function linkPathNow(
  vault: Vault,
  dep: Dep,
  index: SearchIndex | undefined,
): string | null | undefined {
  if (!index || dep.to === undefined) return null;
  let to = dep.at;
  if (dep.id) {
    const paths = pathsOfId(index, dep.id);
    if (paths.length > 1) return null;
    to = paths[0];
  } else if (to === undefined) {
    const r = index.resolver().resolveTarget(dep.to, dep.path, dep.markdown === true);
    if (r.status === "blocked") return null;
    to = r.to || undefined;
  } else if (/\.md$/i.test(to) && !vault.stat(to)) return null;
  // A file that is no note is judged by the notes that show it, not by one that cites it.
  return to !== undefined && /\.md$/i.test(to) ? to : undefined;
}

/**
 * The names and aliases of everything not public, the private notes in Pompom's trash among them:
 * their links in public notes still name them. Undefined while nobody can say.
 */
function namesNotPublic(
  vault: Vault,
  index: SearchIndex | undefined,
  policy: PrivacyPolicy,
): ReadonlySet<string> | undefined {
  if (!index?.complete() || index.policyRevision() !== policy.revision) return undefined;
  const trash = privateTrashNames(vault.root, policy);
  if (!trash) return undefined;
  const { paths, aliases } = index.notPublic();
  return netNames([...paths.map(titleOf), ...aliases, ...trash]);
}

/**
 * How private a dependency is now, for Ask's chain check: "unknown" when it is gone, cannot be
 * told, or is a screenshot (never sent while the screenshots setting does not exist).
 */
export function depPrivacy(
  vault: Vault,
  dep: Dep,
  index?: SearchIndex,
  /** The settings one synchronous pass read once for all it checks; read here otherwise. */
  policy?: PrivacyPolicy,
  /** What one synchronous pass has read of where links lead. */
  links: LinkPass = {},
): Privacy {
  const settings = policy ?? readPolicy(vault);
  // Closed while it leads to something not public, and open again when it does not: no mark, since
  // the turn's own notes are not private.
  if (dep.kind === "link")
    return linkStillPublic(vault, dep, settings, index, links) ? "public" : "unknown";
  if (dep.kind === "pdf") {
    // Asked for a cloud model's turn, which may have public things only: only the notes that make
    // it public are read again (Codex review of merge 2c, piece 2).
    const now = pdfNow(vault, dep.path, settings, index, "pdf", true);
    if (typeof now !== "object" || now === null || now.hash !== dep.hash) return "unknown";
    return now.privacy;
  }
  const found = resolveDep(vault, dep, index);
  if (!found) return "unknown";
  // Private by its own file: a mark, whether or not it is still the same note, since marking more
  // private is never wrong. What only the index says (it may be catching up) closes this turn
  // without a mark.
  const own = classifyNote(found.path, found.text, settings);
  if (own !== "public") return own;
  // Not confirmed as the same note: unknown, never judged public by whatever is there now.
  if (!found.same) return "unknown";
  if (effective(found.path, found.text, settings, index, vault) !== "public") return "unknown";
  // A screenshot's words: public only while the screenshots setting is on.
  return !settings.screenshots && screenshotText(found.path, found.text) ? "unknown" : "public";
}

/** Whether every note history came from is still there and may go to this audience now. */
function depsGood(
  vault: Vault,
  audience: Audience,
  policy: PrivacyPolicy,
  deps: Dep[],
  index?: SearchIndex,
  /** Keys found good earlier in the same pass; never shared between building and the handoff. */
  checked = new Set<string>(),
): boolean {
  // Each dependency once in this pass: history items of one turn share their notes. Each is read
  // from disk in this pass, whatever an earlier pass found.
  const links: LinkPass = {};
  for (const d of deps) {
    const key = depKey(d);
    if (checked.has(key)) continue;
    if (d.kind === "link") {
      // An audience that may have private notes may have their names.
      if (!mayReceive(audience, "private") && !linkStillPublic(vault, d, policy, index, links))
        return false;
      checked.add(key);
      continue;
    }
    if (d.kind === "pdf") {
      if (!pdfGood(vault, audience, policy, d.path, d.hash, index)) return false;
      checked.add(key);
      continue;
    }
    const found = resolveDep(vault, d, index);
    if (!found?.same) return false;
    if (!mayReceive(audience, effective(found.path, found.text, policy, index, vault)))
      return false;
    if (
      audience.kind === "cloud-model" &&
      !policy.screenshots &&
      screenshotText(found.path, found.text)
    )
      return false;
    checked.add(key);
  }
  return true;
}

/**
 * Build a request from the trusted reads and send its bytes. The final check and handing over the
 * bytes happen in one synchronous step, under the grant lock when the audience holds a grant, so
 * neither Pompom nor another process can change a grant in between.
 */
export async function send<T>(o: SendOptions<T>): Promise<T> {
  if (!Object.hasOwn(SHAPES, o.request))
    throw new BoundaryError("refused", `No request called "${String(o.request)}".`);
  // A closed audience receives nothing at all, not even a request's shape.
  if (!mayReceive(o.audience, "public"))
    throw new BoundaryError("refused", "Nothing may be sent there.");
  // Pompom's own screens get notes through their commands, never through this boundary: reads
  // that could see private text exist here only for a terminal holding the grant.
  if (o.audience.kind === "browser" || o.audience.kind === "backup")
    throw new BoundaryError("refused", "That audience does not send through the boundary.");
  const attempts = o.attempts ?? 3;
  const client = grantClientOf(o.audience);
  // Searches warmed for this request: taken once, whatever was passed (a look-alike gives none).
  const warm = takeWarm(o.warm);
  for (let attempt = 1; attempt <= attempts; attempt++) {
    const policy = readPolicy(o.vault);
    let grant: GrantState | undefined;
    let rights: ReturnType<typeof clientRights> = null;
    let audience = o.audience;
    if (client) {
      // Who holds a grant comes from the grant records, never from the caller.
      grant = readGrant(o.vaultId, client);
      // The caller's audience can only narrow what the grant allows, never widen it.
      audience = {
        kind: "cli",
        granted: grant.granted && o.audience.kind === "cli" && o.audience.granted,
      };
    } else if (o.audience.kind === "client") {
      // An outside client: approved, and whether it may see Private, from its own record only.
      rights = o.vaultId ? clientRights(o.vaultId, o.audience.id) : null;
      if (!rights) throw new BoundaryError("refused", "This client is not approved.");
      audience = {
        kind: "client",
        id: o.audience.id,
        granted: rights.private && o.audience.granted,
      };
    }
    const reads = new SourcedReads(TOKEN, o.vault, audience, policy, o.index, warm);
    const { sources, deps, exact, bytes, items } = prepare(o.request, o.build(reads, attempt));
    const commit = (): { sent: Promise<T> | T } | null => {
      const policyNow = readPolicy(o.vault);
      if (policyNow.revision !== policy.revision) return null;
      // The screenshots setting turned off since this was built: built again, without them.
      if (policy.screenshots && !policyNow.screenshots) return null;
      if (client) {
        const now = readGrant(o.vaultId, client);
        if (now.granted !== grant?.granted || now.revision !== grant?.revision) return null;
      }
      if (rights && o.audience.kind === "client") {
        // Revoked, lowered or given Private since this was built: not handed over.
        if (!rightsUnchanged(o.vaultId as string, o.audience.id, rights))
          throw new BoundaryError("refused", "This client's access changed. Try again.");
      }
      if (!stillGood(o.vault, audience, policy, sources, o.index)) return null;
      // A note linked from what goes made private since: built again, its link's words left out.
      if (!reads.linksStillPublic()) return null;
      // Each title named must still be its path's file name, that note there unchanged and
      // receivable: otherwise built again, when a moved note is named by no title.
      if (!stillGood(o.vault, audience, policy, exact, o.index)) return null;
      // History's notes may have been edited since (no hash binds them), but each must still be
      // there and receivable; if not, rebuilding cannot help.
      if (!depsGood(o.vault, audience, policy, deps, o.index))
        throw new BoundaryError("refused", HISTORY_CHANGED);
      // The receipt is of this attempt, the one sent: never of one built and thrown away.
      const receipt: Receipt = {
        items,
        sources: sources.map(copySource),
      };
      // An earlier turn's links too: this answer may repeat a name it read there.
      const links = new Map<string, LinkSent>();
      for (const l of [...reads.linksIn(sources), ...deps.flatMap(linkOf)])
        links.set(JSON.stringify([l.from, l.to, l.markdown, l.words, l.at, l.id, l.hash]), l);
      if (links.size) receipt.links = [...links.values()];
      return { sent: o.sink(bytes, receipt) };
    };
    const done = (client || rights) && o.vaultId ? withGrantLock(o.vaultId, commit) : commit();
    if (done) return await done.sent;
  }
  throw new BoundaryError("held", "Notes kept changing while this was prepared. Try again.");
}
