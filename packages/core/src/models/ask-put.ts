// Put in a note (docs/ask-followups-plan.md, 4.5): one turn's answer, with its sources, added at the
// end of a note the user chose. A preview first, showing the exact words, the note, the place and the
// note's hash; the accept is bound to all four and to the thread's revision, checks the thread's
// privacy again, waits while a tab has unsaved typing in the note, and writes by a safe write that
// one undo takes back. A thread that is not wholly public goes only into a private note. The
// accept names the preview by an id only, so it can only be what was shown, where it was shown.
import { randomBytes } from "node:crypto";
import { classifyNote, readPolicy } from "../privacy/classify.ts";
import type { SearchIndex } from "../search/store.ts";
import type { Vault } from "../vault/vault.ts";
import type { AskThreads, ThreadOwner } from "../write/ask-threads.ts";
import type { VaultWriter } from "../write/writer.ts";
import { type AskSource, answerMarkdown, type Segment } from "./ask.ts";
import { checkChain } from "./ask-chain.ts";
import { ThreadNotFound } from "./ask-thread.ts";

/** What the preview showed, and what the accept is bound to. */
export interface PutShown {
  /** The preview's own id: the accept names it, and nothing else. */
  id: string;
  thread: string;
  /** From 1. */
  turn: number;
  into: string;
  /** Where in the note: at its end, after a blank line. */
  at: "end";
  text: string;
  /** The note's hash when shown. */
  hash: string;
  /** The thread's revision when shown. */
  revision: number;
}

/** Why a put was refused: its message names no note. */
export class PutRefused extends Error {
  readonly code: "refused" | "conflict";
  constructor(code: "refused" | "conflict", message: string) {
    super(message);
    this.name = "PutRefused";
    this.code = code;
  }
}

const NOT_A_NOTE = "Choose a note to put it in.";
const PRIVATE_ONLY =
  "This answer used private notes, or notes that can't be checked now, so it can only go into a private note.";
const CHANGED = "The note or the conversation changed since it was shown. Look again.";

interface PutDeps {
  threads: AskThreads;
  owner: ThreadOwner;
  vault: Vault;
  index: SearchIndex;
  writer: VaultWriter;
  now: number;
}

/** Previews shown, by id, for their owner, 30 minutes, at most 20. */
const shownPreviews = new Map<string, { owner: ThreadOwner; at: number; shown: PutShown }>();
const KEEP_MS = 30 * 60 * 1000;

/** The words and the place, checked now: what a preview shows and an accept must find again. */
function computePut(d: PutDeps, o: { thread: string; turn: number; into: string }): PutShown {
  let thread = d.threads.get(o.thread, d.owner, d.now);
  if (!thread) throw new ThreadNotFound();
  const turn = thread.turns[o.turn - 1];
  if (!turn || !Number.isInteger(o.turn)) throw new ThreadNotFound();
  if (!/\.md$/i.test(o.into)) throw new PutRefused("refused", NOT_A_NOTE);
  const hash = d.writer.hashOf(o.into);
  let noteText: string;
  try {
    noteText = d.vault.readExact(o.into).toString("utf8");
  } catch {
    throw new PutRefused("refused", NOT_A_NOTE);
  }
  if (hash === null) throw new PutRefused("refused", NOT_A_NOTE);
  // The turn and every turn before it, which it was given: a new private mark is kept for good.
  // The whole thread: one private turn makes it a private thread, whichever turn is put.
  const statuses = checkChain(d.vault, d.index, thread.turns);
  const marks = statuses.flatMap((s, i) =>
    s === "private" && !thread?.turns[i]?.private ? [i] : [],
  );
  if (marks.length) thread = d.threads.markPrivate(thread.id, d.owner, marks, d.now) ?? thread;
  if (statuses.some((x) => x !== "public")) {
    // Only a note private by its own file.
    if (classifyNote(o.into, noteText, readPolicy(d.vault)) !== "private")
      throw new PutRefused("refused", PRIVATE_ONLY);
  }
  const { body, list } = answerMarkdown(
    Array.isArray(turn.answer) ? (turn.answer as Segment[]) : [],
    Array.isArray(turn.sources) ? (turn.sources as AskSource[]) : [],
  );
  const text = list ? `${body.trim()}\n\n${list}` : body.trim();
  return {
    id: "",
    thread: thread.id,
    turn: o.turn,
    into: o.into,
    at: "end",
    text,
    hash,
    revision: thread.revision,
  };
}

/** Show how a turn would be put into a note, and keep what was shown for its accept. */
export function putPreview(
  d: PutDeps,
  o: { thread: string; turn: number; into: string },
): PutShown {
  const shown = { ...computePut(d, o), id: randomBytes(12).toString("base64url") };
  for (const [k, v] of shownPreviews) if (d.now - v.at > KEEP_MS) shownPreviews.delete(k);
  shownPreviews.set(shown.id, { owner: d.owner, at: d.now, shown });
  while (shownPreviews.size > 20) shownPreviews.delete(shownPreviews.keys().next().value as string);
  return shown;
}

/** The note a preview of this caller's named, if it is still kept. */
export function putInto(d: Pick<PutDeps, "owner">, id: string): string | undefined {
  const kept = shownPreviews.get(id);
  return kept?.owner.vault === d.owner.vault && kept.owner.client === d.owner.client
    ? kept.shown.into
    : undefined;
}

/** Accept a preview by its id: exactly what it showed, into the note it named. */
export function putAcceptId(
  d: PutDeps & { typingIn?: (paths: string[]) => string[] },
  id: string,
): { path: string; waiting: boolean; hash?: string } {
  const kept = shownPreviews.get(id);
  if (
    !kept ||
    kept.owner.vault !== d.owner.vault ||
    kept.owner.client !== d.owner.client ||
    d.now - kept.at > KEEP_MS
  )
    throw new PutRefused("conflict", CHANGED);
  const r = putAccept(d, kept.shown);
  if (!r.waiting) shownPreviews.delete(id);
  return r;
}

/**
 * Put what was shown into the note, if nothing changed: the same words, note, place, hash and
 * thread revision, and the privacy rule still met. While a tab has unsaved typing in the note,
 * nothing is written and it waits.
 */
function putAccept(
  d: PutDeps & { typingIn?: (paths: string[]) => string[] },
  shown: PutShown,
): { path: string; waiting: boolean; hash?: string } {
  const now = computePut(d, shown);
  if (
    now.text !== shown.text ||
    now.hash !== shown.hash ||
    now.revision !== shown.revision ||
    now.at !== shown.at
  )
    throw new PutRefused("conflict", CHANGED);
  if (d.typingIn?.([shown.into]).length) return { path: shown.into, waiting: true };
  const before = d.vault.readExact(shown.into).toString("utf8");
  const content = `${before.replace(/\s+$/, "")}\n\n${shown.text}\n`;
  // Last of all, just before the file is in place, as Keep does: the same thread, and, unless the
  // note is private by its own file, every turn still public. A source made private while the
  // write was being prepared stops it with nothing changed (Codex, 17 November 2026).
  const lastCheck = () => {
    const thread = d.threads.get(shown.thread, d.owner, d.now);
    if (!thread || thread.revision !== shown.revision) throw new PutRefused("conflict", CHANGED);
    if (classifyNote(shown.into, before, readPolicy(d.vault)) === "private") return;
    if (checkChain(d.vault, d.index, thread.turns).some((s) => s !== "public"))
      throw new PutRefused("refused", PRIVATE_ONLY);
  };
  const written = d.writer.write({
    path: shown.into,
    content,
    expected: shown.hash,
    author: "Ask",
    reason: "Put an answer in a note",
    lastCheck,
  });
  // The version written, so the open note's editor takes exactly that one as its own undo step.
  return { path: shown.into, waiting: false, hash: written.hash };
}
