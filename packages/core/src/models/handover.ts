// Copy for another AI (docs/chatbot-bridge-plan.md, 4.1 and 5): what the next chatbot needs, put
// together for the user to see exactly and paste. What the user chose (a note, a selection or
// an Ask thread) comes first, as Copy copies it; then what Pompom adds by itself (passages from the
// note's links and backlinks, or about a topic), asked of the boundary as the `handover` audience,
// public only whoever asks. Every part sits in a block marked by a random marker no part contains,
// labelled with whose words it is, so no passage can pass as the user's words.
//
// Nothing is copied here. The browser gets a receipt: core keeps, for ten minutes, a digest of the
// exact text and each part as it was shown; `handover check` holds the text to it at the moment of
// copying, and refuses if any part would now be made differently. The terminal checks in the same
// step it prints.
import { createHash, randomBytes } from "node:crypto";
import { PlainError } from "../commands/registry.ts";
import { parseNote } from "../markdown/parse.ts";
import {
  aboutOf,
  addedPassageNow,
  handoverJudge,
  type Locator,
  privacyNow,
  type Source,
  send,
  stillSendable,
} from "../privacy/boundary.ts";
import {
  type HandoverFrom,
  handoverHeader,
  newMarker,
  type PassageAbout,
  passageBlock,
} from "../privacy/bundle-format.ts";
import type { Privacy } from "../privacy/classify.ts";
import { named, redactRange, unnamed, writtenLinks } from "../privacy/handover-links.ts";
import { search } from "../search/search.ts";
import type { SearchIndex } from "../search/store.ts";
import type { Vault } from "../vault/vault.ts";
import { keywordsOf } from "./ask.ts";
import { type KeepDeps, threadParts } from "./ask-keep.ts";

/** The three sizes Shorter · Longer steps through, in characters; the middle one to start. */
export const HANDOVER_SIZES = [4_000, 12_000, 40_000] as const;

/**
 * Who it is for. The browser, Pompom's own screen; the terminal holding the Private grant; the
 * terminal without it, which sees only public notes and is told nothing about private ones.
 */
export type HandoverMode = "browser" | "granted" | "terminal";

export interface HandoverRequest {
  /** A note, by its path (the browser) or its name or path (the terminal). */
  note?: string;
  /** A passage of a note: offsets into its text, line endings as `\n`, end not included. */
  selection?: { path: string; from: number; to: number; selected?: string };
  topic?: string;
  /** An Ask thread, by its id: Pompom's own screen only. */
  ask?: string;
  size: number;
  goal: string;
}

export interface Handover {
  text: string;
  chars: number;
  size: number;
  /** What was chosen is a private note: the warning goes with it, every time. */
  private: boolean;
  /** What the file is named after: the note's or the topic's name. */
  name: string;
  leftOut: {
    /** Private passages left out: never for the terminal without the grant. */
    private?: number;
    /** Passages that did not fit the size. */
    cut: number;
    /** What was chosen is larger than the size by itself: its size, with nothing added. */
    alone?: number;
    /** An Ask thread's turns left out, by number. */
    turns?: number[];
  };
  /** The browser's receipt, for `handover check`. */
  receipt?: string;
}

interface Block {
  about: PassageAbout;
  text: string;
}

/** Each part as it was shown, for the check at the moment of copying. */
type Part =
  | {
      role: "chosen";
      path: string;
      hash: string;
      privacy: Privacy;
      range?: [number, number];
      block: Block;
    }
  | { role: "embedded"; path: string; hash: string; anchor?: string; block: Block }
  | { role: "added"; source: Source; locator?: Locator; block: Block }
  | { role: "thread"; id: string; revision: number; left: number[]; blocks: Block[] };

interface Shown {
  vault: string;
  mode: HandoverMode;
  digest: string;
  parts: Part[];
  expires: number;
}

/** At most this many passages are added. */
const MAX_ADDED = 20;

/** How long a receipt is good for. */
const RECEIPT_MS = 10 * 60_000;
/** At most this many receipts are kept; the oldest goes first. */
const MAX_RECEIPTS = 64;
const RECEIPTS = new Map<string, Shown>();

const CHANGED = "Something changed since this was shown. Look again.";

/** Something a handover drew on changed between showing and copying. */
export class HandoverChanged extends PlainError {
  constructor() {
    super("conflict", CHANGED);
  }
}

const sha256 = (b: Buffer | string) => createHash("sha256").update(b).digest("hex");
const lf = (text: string) => text.replace(/\r\n?/g, "\n");
/** The text as the parser reads it, so its places are the tree's (parse.ts). */
const asParsed = (raw: string) => raw.normalize("NFC").replace(/\r\n?/g, "\n");
/** Where a note's words start: after its properties. */
const bodyStart = (tree: ReturnType<typeof parseNote>["tree"]) => {
  const first = tree.children[0];
  return first?.type === "yaml" ? (first.position?.end.offset ?? 0) : 0;
};
const titleOf = (path: string) => {
  const name = path.slice(path.lastIndexOf("/") + 1);
  return /\.md$/i.test(name) ? name.slice(0, -3) : name;
};

/** The day as the user reads it: "7 November 2026", on this computer's clock. */
const dayOf = (now: number) =>
  new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "long", year: "numeric" }).format(
    new Date(now),
  );

/**
 * What the user chose, as one block: the note's Markdown (after its properties) or the passage
 * selected. On Pompom's own screen and for the terminal holding the grant, every link and embed to
 * a note or file not public now goes as its name; for the terminal without the grant, links are
 * resolved among public notes alone and every one reaching none goes as "(a note left out)". A
 * link only part selected goes whole, so a selection inside its brackets never shows its target.
 * Made the same way when shown and when checked, so a change of any link's target shows as a
 * different block.
 */
function chosenBlock(
  vault: Vault,
  index: SearchIndex,
  mode: HandoverMode,
  path: string,
  bytes: Buffer,
  range?: [number, number],
): {
  block: Block;
  privacy: Privacy;
  embeds: { path: string; anchor?: string }[];
  lines?: [number, number];
} {
  const raw = bytes.toString("utf8");
  const privacy = privacyNow(vault, path, raw, index);
  const parsed = parseNote(path, raw);
  const text = asParsed(raw);
  // The selection's offsets are into the text with `\n` line endings; the tree's, composed too.
  const written = lf(raw);
  const at = (n: number) => written.slice(0, n).normalize("NFC").length;
  const [from, to] = range ? [at(range[0]), at(range[1])] : [bodyStart(parsed.tree), text.length];
  // A selection that starts or ends inside a character (a letter and its accent written apart)
  // has no place in the composed text: refused, never a passage other than the one selected.
  if (range && text.slice(from, to) !== written.slice(range[0], range[1]).normalize("NFC"))
    throw new PlainError("usage", "The selection starts or ends inside a character. Select again.");
  const links = writtenLinks(parsed.tree);
  const judge = handoverJudge(vault, index, path, mode === "terminal" ? "public" : "all");
  const embeds: { path: string; anchor?: string }[] = [];
  for (const l of links) {
    if (!l.embed || l.target === "" || l.start < from || l.end > to) continue;
    const j = judge(l);
    if (j?.privacy === "public" && /\.md$/i.test(j.path) && j.path !== path)
      embeds.push({ path: j.path, ...(l.anchor ? { anchor: l.anchor } : {}) });
  }
  const first = range ? written.slice(0, range[0]).split("\n").length : 0;
  return {
    block: {
      about: { ...aboutOf(path, parsed.title, [], parsed.properties), link: "", chosen: true },
      text: redactRange(text, from, to, links, judge, mode === "terminal" ? unnamed : named).trim(),
    },
    privacy,
    embeds,
    ...(range
      ? { lines: [first, first + written.slice(range[0], range[1]).split("\n").length - 1] }
      : {}),
  };
}

/** Where the part of a note an embed shows is: a heading's section, a block's line, or all. */
function sectionOf(text: string, start: number, anchor: string | undefined): [number, number] {
  if (!anchor) return [start, text.length];
  const lines: { at: number; line: string }[] = [];
  let at = start;
  for (const line of text.slice(start).split("\n")) {
    lines.push({ at, line });
    at += line.length + 1;
  }
  if (anchor.startsWith("^")) {
    const id = anchor.slice(1);
    const l = lines.find((x) => x.line.trimEnd().endsWith(` ^${id}`));
    return l ? [l.at, l.at + l.line.trimEnd().length - (id.length + 2)] : [start, text.length];
  }
  const want = (anchor.split("#").pop() ?? "").trim().toLowerCase();
  const i = lines.findIndex((x) => {
    const m = /^(#{1,6})\s+(.*?)\s*#*\s*$/.exec(x.line);
    return m?.[2]?.trim().toLowerCase() === want;
  });
  if (i === -1) return [start, text.length];
  const level = /^(#{1,6})/.exec(lines[i]?.line ?? "")?.[1]?.length ?? 1;
  for (let j = i + 1; j < lines.length; j++) {
    const m = /^(#{1,6})\s/.exec(lines[j]?.line ?? "");
    if (m && (m[1]?.length ?? 7) <= level) return [lines[i]?.at ?? start, (lines[j]?.at ?? 1) - 1];
  }
  return [lines[i]?.at ?? start, text.length];
}

/**
 * A public note embedded in what was chosen, in its own block with its own label: its words, or the
 * part the embed names, with every link reaching no public note now as "(a note left out)" (text
 * pulled in second-hand), and its own embeds left as written. Null when it is not public now.
 */
function embeddedBlock(
  vault: Vault,
  index: SearchIndex,
  path: string,
  bytes: Buffer,
  anchor?: string,
): Block | null {
  const raw = bytes.toString("utf8");
  if (privacyNow(vault, path, raw, index) !== "public") return null;
  const parsed = parseNote(path, raw);
  const text = asParsed(raw);
  const [from, to] = sectionOf(text, bodyStart(parsed.tree), anchor);
  const judge = handoverJudge(vault, index, path, "public");
  return {
    about: { ...aboutOf(path, parsed.title, [], parsed.properties), link: "" },
    text: redactRange(text, from, to, writtenLinks(parsed.tree), judge, unnamed).trim(),
  };
}

const NO_NOTE = {
  from: "yours" as const,
  untrusted: false,
  inferred: false,
  note: "",
  title: "",
  heading: "",
  link: "",
};

/**
 * An Ask thread's turns public now, each part in its own block: the question as the user's
 * words; the words it was asked about, labelled by the note they came from as it is now (from
 * outside when that cannot be told); the answer as Ask's, inferred, with its sources' titles.
 */
function threadBlocks(
  vault: Vault,
  index: SearchIndex,
  parts: ReturnType<typeof threadParts>,
): Block[] {
  const out: Block[] = [];
  for (const t of parts.turns) {
    out.push({ about: { ...NO_NOTE, turn: t.n, part: "question" }, text: t.question });
    if (t.about) {
      let about: PassageAbout = {
        ...NO_NOTE,
        from: "outside",
        untrusted: true,
        turn: t.n,
        part: "asked-about",
      };
      const origin = t.about.origin?.path;
      if (origin) {
        try {
          const raw = vault.readExact(origin).toString("utf8");
          if (privacyNow(vault, origin, raw, index) === "public") {
            const parsed = parseNote(origin, raw);
            about = {
              ...aboutOf(origin, parsed.title, [], parsed.properties),
              link: "",
              turn: t.n,
              part: "asked-about",
            };
          }
        } catch {
          // Gone: from outside, as words that cannot be told are.
        }
      }
      out.push({ about, text: t.about.text });
    }
    out.push({
      about: {
        ...NO_NOTE,
        from: "agent",
        agent: "Ask",
        inferred: true,
        turn: t.n,
        part: "answer",
      },
      text: t.answer,
    });
  }
  return out;
}

const blockHolds = (b: Block, marker: string) =>
  b.text.includes(marker) ||
  `${b.about.agent ?? ""}${b.about.note}${b.about.heading}${b.about.title}`.includes(marker);

const same = (a: Block, b: Block) => JSON.stringify(a) === JSON.stringify(b);

/** Read a note's bytes exactly, or null. */
function bytesOf(vault: Vault, path: string): Buffer | null {
  try {
    return vault.readExact(path);
  } catch {
    return null;
  }
}

/**
 * How many private notes would have given passages, for Pompom's own screen and the terminal
 * holding the grant: a note's neighbours not public, or a topic's matches not public.
 */
function privateCount(
  index: SearchIndex,
  o: { path?: string; lines?: [number, number]; topic?: string },
): number {
  const notPublic = (p: string) => /\.md$/i.test(p) && index.privacyOf(p) !== "public";
  if (o.topic !== undefined) {
    const hits = search(index, o.topic, { limit: 20 });
    return new Set(hits.map((h) => h.path).filter(notPublic)).size;
  }
  if (!o.path) return 0;
  const db = index.db;
  const row = db.prepare("select id from notes where path = ?").get(o.path) as
    | { id: number }
    | undefined;
  if (!row) return 0;
  const [from, to] = o.lines ?? [0, Number.MAX_SAFE_INTEGER];
  const out = db
    .prepare(
      "select dest p from links where src = ? and status = 'ok' and dest is not null and source != 'property' and line >= ? and line <= ?",
    )
    .all(row.id, from, to) as { p: string }[];
  const back = db
    .prepare(
      "select distinct n.path p from links l join notes n on n.id = l.src where l.dest = ? and l.status = 'ok'",
    )
    .all(o.path) as { p: string }[];
  return new Set([...out, ...back].map((r) => r.p).filter((p) => p !== o.path && notPublic(p)))
    .size;
}

export interface HandoverDeps {
  vault: Vault;
  index: SearchIndex;
  mode: HandoverMode;
  now: number;
  /** The terminal's way to find a note by name; the browser gives a path. */
  findNote?: (name: string) => string;
  /** For an Ask thread: its records, and whose it is. */
  threads?: KeepDeps;
  /** Randomness for the marker: tests give their own. */
  random?: (n: number) => Uint8Array;
}

/** Build a handover, and the check to run at the moment it is copied or printed. */
export async function buildHandover(
  d: HandoverDeps,
  r: HandoverRequest,
): Promise<Handover & { check: () => void }> {
  const starts = [r.note, r.selection, r.topic, r.ask].filter((x) => x !== undefined).length;
  if (starts !== 1)
    throw new PlainError(
      "usage",
      "Say what to copy: one of a note, a selection, a topic or a conversation with Claude.",
    );
  if (!(HANDOVER_SIZES as readonly number[]).includes(r.size))
    throw new PlainError("usage", `The size is one of ${HANDOVER_SIZES.join(", ")} characters.`);
  if (r.ask !== undefined && d.mode !== "browser")
    throw new PlainError(
      "refused",
      "A conversation with Claude is copied from Pompom's own screen only, with Continue in another AI.",
    );
  const { vault, index } = d;
  const goal = r.goal.trim();
  const from: HandoverFrom =
    r.ask !== undefined
      ? "ask"
      : r.topic !== undefined
        ? "topic"
        : r.selection
          ? "selection"
          : "note";

  // What was chosen, made once: it does not depend on the marker.
  const fixed: Part[] = [];
  let chosenPath: string | undefined;
  let lines: [number, number] | undefined;
  let isPrivate = false;
  let name = r.topic?.trim() ?? "Conversation with Claude";
  let embedsCut = 0;
  if (r.note !== undefined || r.selection) {
    const asked = r.selection?.path ?? (r.note as string);
    const notFound = () => new PlainError("not_found", `No note called "${asked}".`);
    const path = r.selection || !d.findNote ? asked : d.findNote(asked);
    const bytes = /\.md$/i.test(path) ? bytesOf(vault, path) : null;
    if (!bytes) throw notFound();
    // The terminal without the grant: a note not public now is as if it were not there, before
    // anything else is said of it (its length, or whether a passage matches).
    if (
      d.mode === "terminal" &&
      privacyNow(vault, path, bytes.toString("utf8"), index) !== "public"
    )
      throw notFound();
    let range: [number, number] | undefined;
    if (r.selection) {
      const text = lf(bytes.toString("utf8"));
      const { from: a, to: b, selected } = r.selection;
      if (
        !(Number.isSafeInteger(a) && Number.isSafeInteger(b) && a >= 0 && a < b && b <= text.length)
      )
        throw new HandoverChanged();
      if (selected !== undefined && text.slice(a, b) !== lf(selected)) throw new HandoverChanged();
      range = [a, b];
    }
    const made = chosenBlock(vault, index, d.mode, path, bytes, range);
    // The terminal without the grant: a note not public now is as if it were not there.
    if (d.mode === "terminal" && made.privacy !== "public") throw notFound();
    isPrivate = made.privacy !== "public";
    chosenPath = path;
    lines = made.lines;
    name = made.block.about.title || titleOf(path);
    fixed.push({
      role: "chosen",
      path,
      hash: sha256(bytes),
      privacy: made.privacy,
      ...(range ? { range } : {}),
      block: made.block,
    });
    const seen = new Set<string>();
    // Embeds are part of what was chosen, but come only while they fit the size: a note of many
    // embeds is never hundreds of times the size asked for. Those left out are counted. Sized as
    // printed, after the header (the goal in it) and the note itself, with a marker of the same
    // length as the one drawn later.
    const ph = newMarker((n) => new Uint8Array(n));
    const headRoom = Math.max(
      ...[true, false].map(
        (added) =>
          handoverHeader({
            from,
            goal,
            ...(r.topic !== undefined ? { topic: r.topic.trim() } : {}),
            added,
            day: dayOf(d.now),
            marker: ph,
          }).length,
      ),
    );
    let room = r.size - headRoom - passageBlock(ph, 1, made.block.about, made.block.text).length;
    for (const e of made.embeds) {
      const key = `${e.path}#${e.anchor ?? ""}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const eb = bytesOf(vault, e.path);
      const block = eb && embeddedBlock(vault, index, e.path, eb, e.anchor);
      if (!eb || !block || !block.text) continue;
      const cost = passageBlock(ph, fixed.length + 1, block.about, block.text).length;
      if (cost > room) {
        embedsCut += 1;
        continue;
      }
      room -= cost;
      fixed.push({
        role: "embedded",
        path: e.path,
        hash: sha256(eb),
        ...(e.anchor ? { anchor: e.anchor } : {}),
        block,
      });
    }
  }
  if (r.ask !== undefined) {
    if (!d.threads)
      throw new PlainError("refused", "Conversations with Claude are not available here.");
    const parts = threadParts(d.threads, r.ask);
    fixed.push({
      role: "thread",
      id: r.ask,
      revision: parts.revision,
      left: parts.left,
      blocks: threadBlocks(vault, index, parts),
    });
  }
  const fixedBlocks = fixed.flatMap((p) => (p.role === "thread" ? p.blocks : [p.block]));
  const queries = (() => {
    const about = r.topic?.trim() ?? (chosenPath ? titleOf(chosenPath) : "");
    return [...new Set([about, ...keywordsOf(about)])].filter(Boolean);
  })();

  for (let tries = 0; tries < 5; tries++) {
    const marker = newMarker(d.random ?? randomBytes);
    if (goal.includes(marker) || (r.topic ?? "").includes(marker)) continue;
    if (fixedBlocks.some((b) => blockHolds(b, marker))) continue;
    const head = (added: boolean) =>
      handoverHeader({
        from,
        goal,
        ...(r.topic !== undefined ? { topic: r.topic.trim() } : {}),
        added,
        day: dayOf(d.now),
        marker,
      });
    const fixedText = fixedBlocks
      .map((b, i) => passageBlock(marker, i + 1, b.about, b.text))
      .join("");
    // Added blocks are sized as numbered from 1; numbered after what was chosen, each can be a few
    // characters longer, so room is kept for that.
    const budget = r.size - head(true).length - fixedText.length - 3 * MAX_ADDED;
    const skipped = { n: 0 };
    let collided = false;
    let added: Part[] = [];
    if (from !== "ask" && budget > 0) {
      added = await send({
        audience: { kind: "handover" },
        vault,
        index,
        request: "handover",
        build: (reads) => {
          skipped.n = 0;
          const opts = { max: MAX_ADDED, maxChars: budget, marker, skipped };
          const got =
            from === "topic"
              ? reads.contextPassages(queries, { ...opts, perNote: 3, handover: true })
              : reads.neighbourPassages(chosenPath as string, {
                  ...opts,
                  perNote: 2,
                  queries,
                  ...(lines ? { lines } : {}),
                });
          collided = got === null;
          return { passages: got ?? [] };
        },
        sink: (bytes, receipt) => {
          const list = (
            JSON.parse(bytes.toString("utf8")) as { passages: (PassageAbout & { text: string })[] }
          ).passages;
          return list.map((p, i): Part => {
            const { text, ...about } = p;
            const item = receipt.items[i];
            const source = item?.sources[0];
            if (!item || !source) throw new HandoverChanged();
            return {
              role: "added",
              source,
              ...(item.locator ? { locator: item.locator } : {}),
              block: { about: { ...about, link: "" }, text },
            };
          });
        },
      });
      if (collided) continue;
    }
    const blocks = [...fixedBlocks, ...added.flatMap((p) => (p.role === "added" ? [p.block] : []))];
    if (blocks.some((b) => blockHolds(b, marker))) continue;
    const text = (
      head(added.length > 0) +
      blocks.map((b, i) => passageBlock(marker, i + 1, b.about, b.text)).join("")
    ).trimEnd();
    const parts = [...fixed, ...added];
    const leftOut: Handover["leftOut"] = { cut: skipped.n + embedsCut };
    if (d.mode !== "terminal" && from !== "ask") {
      const n = privateCount(index, {
        ...(chosenPath ? { path: chosenPath } : {}),
        ...(lines ? { lines } : {}),
        ...(r.topic !== undefined ? { topic: r.topic.trim() } : {}),
      });
      if (n) leftOut.private = n;
    }
    // Said only when what was chosen is larger than the size by itself: the note, the selection or
    // the thread, never its embeds, which come only while they fit.
    const own = fixed.flatMap((p) =>
      p.role === "thread" ? p.blocks : p.role === "chosen" ? [p.block] : [],
    );
    const alone = (
      head(false) + own.map((b, i) => passageBlock(marker, i + 1, b.about, b.text)).join("")
    ).trimEnd().length;
    if (from !== "topic" && alone > r.size) leftOut.alone = alone;
    const thread = fixed.find((p) => p.role === "thread");
    if (thread?.role === "thread" && thread.left.length) leftOut.turns = thread.left;
    const shown: Shown = {
      vault: vault.root,
      mode: d.mode,
      digest: sha256(text),
      parts,
      expires: Date.now() + RECEIPT_MS,
    };
    const result: Handover = {
      text,
      chars: text.length,
      size: r.size,
      private: isPrivate,
      name,
      leftOut,
    };
    if (d.mode === "browser") result.receipt = keep(shown);
    return { ...result, check: () => checkShown(d, shown, text) };
  }
  throw new PlainError("conflict", "The text could not be marked safely. Try again.");
}

/** Keep a receipt; the oldest and the expired go first. */
function keep(shown: Shown): string {
  const now = Date.now();
  for (const [id, s] of RECEIPTS) if (s.expires <= now) RECEIPTS.delete(id);
  while (RECEIPTS.size >= MAX_RECEIPTS) {
    const oldest = RECEIPTS.keys().next().value;
    if (oldest === undefined) break;
    RECEIPTS.delete(oldest);
  }
  const id = randomBytes(18).toString("base64url");
  RECEIPTS.set(id, shown);
  return id;
}

/** For tests: forget every receipt. */
export function forgetReceipts(): void {
  RECEIPTS.clear();
}

/**
 * The check at the moment of copying, for the browser: the receipt is this vault's, still good,
 * for exactly this text, and every part would be made the same way now. Throws when not.
 */
export function checkReceipt(
  d: Pick<HandoverDeps, "vault" | "index" | "threads">,
  receipt: string,
  text: string,
): void {
  const shown = RECEIPTS.get(receipt);
  if (!shown || shown.expires <= Date.now() || shown.vault !== d.vault.root)
    throw new PlainError("conflict", "This was shown too long ago. Look again.");
  checkShown(d, shown, text);
}

/**
 * Every part as it would be made now, compared with the part shown: the same bytes, as private or
 * public as it was (a tag can change that without changing the bytes), and the same block, so a
 * link whose target turned private, or a note that went private, refuses. An added passage, and
 * every link in it, is checked as public only, whoever asks.
 */
function checkShown(
  d: Pick<HandoverDeps, "vault" | "index" | "threads">,
  shown: Shown,
  text: string,
): void {
  const { vault, index } = d;
  if (sha256(text) !== shown.digest) throw new HandoverChanged();
  for (const p of shown.parts) {
    if (p.role === "chosen") {
      const bytes = bytesOf(vault, p.path);
      if (!bytes || sha256(bytes) !== p.hash) throw new HandoverChanged();
      const now = chosenBlock(vault, index, shown.mode, p.path, bytes, p.range);
      if (now.privacy !== p.privacy || !same(now.block, p.block)) throw new HandoverChanged();
    } else if (p.role === "embedded") {
      const bytes = bytesOf(vault, p.path);
      if (!bytes || sha256(bytes) !== p.hash) throw new HandoverChanged();
      const now = embeddedBlock(vault, index, p.path, bytes, p.anchor);
      if (!now || !same(now, p.block)) throw new HandoverChanged();
    } else if (p.role === "added") {
      if (p.source.kind === "pdf") {
        if (!stillSendable(vault, { kind: "handover" }, [p.source], index))
          throw new HandoverChanged();
        continue;
      }
      if (!p.locator) throw new HandoverChanged();
      const now = addedPassageNow(vault, index, {
        path: p.source.path,
        hash: p.source.hash,
        pos: p.locator.pos,
        para: p.locator.hash,
      });
      if (!now || now.text !== p.block.text || now.heading !== p.block.about.heading)
        throw new HandoverChanged();
    } else {
      if (!d.threads) throw new HandoverChanged();
      const parts = threadParts(d.threads, p.id);
      if (parts.revision !== p.revision || parts.left.join() !== p.left.join())
        throw new HandoverChanged();
      const blocks = threadBlocks(vault, index, parts);
      if (
        blocks.length !== p.blocks.length ||
        blocks.some((b, i) => !same(b, p.blocks[i] as Block))
      )
        throw new HandoverChanged();
    }
  }
}
