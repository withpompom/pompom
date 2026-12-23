// Completion's phrases (docs/completion-plan.md, sections 2 and 3): the notes around the note in
// front of you, counted and held. Each note's phrases are counted once per version of the file, by
// a counter the server runs in a worker of its own (counted here in a terminal with no server), and
// kept while memory allows, the least recently used going first. A context sums its notes' counts
// and is kept current note by note: when a note changes, only its own counts are taken away and
// added again, so a daily note saved every second costs one note's counting per save.

import {
  addNote,
  type ContextCounts,
  emptyCounts,
  lessTaken,
  type ParagraphPhrases,
  type PhraseView,
  removeNote,
  viewOf,
  yourPhrases,
} from "./phrases.ts";

/** Counts one note's phrases from its text: in a worker on the server, here otherwise. */
export type PhraseCounter = (path: string, text: string) => Promise<ParagraphPhrases[]>;

/** Counting on this thread, for a terminal with no server and for tests. */
export const countHere: PhraseCounter = async (path, text) => yourPhrases(path, text);

/** A note of a context as the index knows it: a stamp that changes with the file, and its size. */
export interface PhraseMember {
  path: string;
  stamp: string;
  size: number;
}

/** A note's text, and whether its own bytes say it is public; none when it cannot be read. */
export type PhraseReader = (path: string) => { text: string; public: boolean } | undefined;

/** At most this many words read for one context (section 3). */
export const CONTEXT_WORDS = 60_000;
/** At most this much Markdown read for one context. */
export const CONTEXT_BYTES = 2 * 1024 * 1024;
/** At most this much memory for everything held, notes and contexts (section 3). */
export const PHRASE_MEMORY = 32 * 1024 * 1024;

interface HeldNote {
  stamp: string;
  paragraphs: ParagraphPhrases[];
  /** What its bytes said when read: a public audience uses it only when true. */
  public: boolean;
  /** About how much memory its counts take. */
  bytes: number;
  words: number;
}

interface HeldContext {
  counts: ContextCounts;
  members: Map<string, HeldNote>;
  bytes: number;
}

/** About how much memory a note's counts take: each row's key as UTF-16, and a map entry's cost. */
function sizeOf(paragraphs: readonly ParagraphPhrases[]): number {
  let bytes = 64;
  for (const p of paragraphs) {
    bytes += 96;
    for (const key of p.counts.keys()) bytes += key.length * 2 + 56;
  }
  return bytes;
}

/** What one answer asks: the notes around, the note in front of you, and how to read them. */
export interface PhraseAsk {
  /** The note in front of you. */
  path: string;
  /** Its stamp as the index knows it, or none when it is not counted (unsaved changes, or new). */
  own?: { stamp: string; size: number; leaveOutLine?: number };
  /** The notes around it, nearest first (the note itself not among them). */
  members: readonly PhraseMember[];
  read: PhraseReader;
  /** Only notes whose own bytes say they are public (and the note in front of you). */
  publicOnly: boolean;
  /**
   * The phrases Tab wrote in a note in the last 30 days: for a note holding any, how many times Tab
   * wrote each of a phrase's counts (`context` then `\u0001` then the word), so they are left out.
   */
  taken?: (path: string) => ((key: string) => number) | undefined;
}

export class SupersededError extends Error {
  constructor() {
    super("A newer save of the note arrived");
  }
}

export class PhraseHolder {
  #count: PhraseCounter;
  readonly #memory: number;
  /** How long an answer waits for a context being counted, in ms; none waits for it whole. */
  readonly deadline: number | undefined;
  /** Each note's counts, least recently used first. */
  readonly #notes = new Map<string, HeldNote>();
  #notesBytes = 0;
  /** Each context, by note and audience, least recently used first. */
  readonly #contexts = new Map<string, HeldContext>();
  /** Counting under way, by path and stamp, so two contexts never count one note twice. */
  readonly #counting = new Map<string, Promise<HeldNote | undefined>>();
  /** One change to a context at a time. */
  readonly #turns = new Map<string, Promise<unknown>>();

  constructor(o: { count?: PhraseCounter; memory?: number; deadline?: number } = {}) {
    this.#count = o.count ?? countHere;
    this.#memory = o.memory ?? PHRASE_MEMORY;
    this.deadline = o.deadline;
  }

  /** What is held, for tests and the bench. */
  held(): { notes: number; contexts: number; bytes: number } {
    let bytes = this.#notesBytes;
    for (const c of this.#contexts.values()) bytes += c.bytes;
    return { notes: this.#notes.size, contexts: this.#contexts.size, bytes };
  }

  /**
   * The counts the rules read for one note: its context, brought up to date note by note, with the
   * note itself laid over it (counting double for ranking), less the paragraph at the caret.
   * Paragraphs the context already holds are not counted again from the note.
   */
  async view(ask: PhraseAsk): Promise<PhraseView> {
    const key = `${ask.publicOnly ? "public" : "all"}\u0000${ask.path}`;
    const held = await this.#turn(key, () => this.#sync(key, ask));
    let own: ContextCounts | undefined;
    let ownParagraphs: ParagraphPhrases[] = [];
    let atCaret: ParagraphPhrases[] = [];
    if (ask.own) {
      const note = await this.#note(
        { path: ask.path, stamp: ask.own.stamp, size: ask.own.size },
        ask.read,
        false,
      );
      if (note) {
        own = emptyCounts();
        const line = ask.own.leaveOutLine;
        const caret = (p: ParagraphPhrases) => line !== undefined && line >= p.from && line <= p.to;
        ownParagraphs = note.paragraphs.filter(
          (p) => !held.counts.paragraphs.has(p.hash) && !caret(p),
        );
        atCaret = note.paragraphs.filter(caret);
        addNote(own, ownParagraphs);
      }
    }
    const view = viewOf(held.counts, own);
    if (!ask.taken) return view;
    // What Tab wrote, as far as the paragraphs counted hold it. A phrase taken in the paragraph at
    // the caret, which is not counted, takes nothing: neither from the note's other paragraphs nor
    // from the notes around.
    const less = new Map<string, { uses: number; weight: number }>();
    // A paragraph several of the notes around hold was counted once, and is left out once.
    const aroundSeen = new Set<string>();
    const counted = (paragraphs: readonly ParagraphPhrases[], seen = new Set<string>()) => {
      const here = new Map<string, number>();
      for (const p of paragraphs) {
        if (seen.has(p.hash)) continue;
        seen.add(p.hash);
        for (const [k, n] of p.counts) here.set(k, (here.get(k) ?? 0) + n);
      }
      return here;
    };
    const leaveOut = (
      path: string,
      paragraphs: readonly ParagraphPhrases[],
      weight: number,
      seen: Set<string>,
      notCounted?: ReadonlyMap<string, number>,
    ) => {
      const times = ask.taken?.(path);
      if (!times) return;
      for (const [k, n] of counted(paragraphs, seen)) {
        const t = Math.min(Math.max(0, times(k) - (notCounted?.get(k) ?? 0)), n);
        if (!t) continue;
        const l = less.get(k) ?? { uses: 0, weight: 0 };
        l.uses += t;
        l.weight += t * weight;
        less.set(k, l);
      }
    };
    for (const [path, note] of held.members) leaveOut(path, note.paragraphs, 1, aroundSeen);
    if (own) leaveOut(ask.path, ownParagraphs, 2, new Set(), counted(atCaret));
    return less.size ? lessTaken(view, (ctx, next) => less.get(`${ctx}\u0001${next}`)) : view;
  }

  /** Runs `fn` after the context's last change has finished. */
  #turn<T>(key: string, fn: () => Promise<T>): Promise<T> {
    const before = this.#turns.get(key) ?? Promise.resolve();
    const run = before.then(fn, fn);
    const settled = run.catch(() => undefined);
    this.#turns.set(key, settled);
    void settled.then(() => {
      if (this.#turns.get(key) === settled) this.#turns.delete(key);
    });
    return run;
  }

  /** The context brought up to date: notes gone or changed taken away, new ones added. */
  async #sync(key: string, ask: PhraseAsk): Promise<HeldContext> {
    let held = this.#contexts.get(key);
    if (held) this.#contexts.delete(key);
    held ??= { counts: emptyCounts(), members: new Map(), bytes: 0 };
    // Kept most recent, before any await, so it is never the one let go below.
    this.#contexts.set(key, held);
    const wanted = new Map<string, HeldNote>();
    let words = 0;
    let bytes = 0;
    for (const m of ask.members) {
      if (words >= CONTEXT_WORDS || bytes + m.size > CONTEXT_BYTES) break;
      bytes += m.size;
      const note = await this.#note(m, ask.read, ask.publicOnly);
      if (!note) continue;
      wanted.set(m.path, note);
      words += note.words;
    }
    for (const [path, note] of held.members)
      if (wanted.get(path) !== note) {
        removeNote(held.counts, note.paragraphs);
        held.members.delete(path);
        held.bytes -= note.bytes * 2;
      }
    for (const [path, note] of wanted)
      if (!held.members.has(path)) {
        addNote(held.counts, note.paragraphs);
        held.members.set(path, note);
        // The summed maps cost about as much again as the notes' own.
        held.bytes += note.bytes * 2;
      }
    this.#fit();
    return held;
  }

  /** A note's counts at this stamp: held, being counted, or read and counted now. */
  async #note(
    m: PhraseMember,
    read: PhraseReader,
    publicOnly: boolean,
  ): Promise<HeldNote | undefined> {
    const kept = this.#notes.get(m.path);
    if (kept && kept.stamp === m.stamp) {
      this.#notes.delete(m.path);
      this.#notes.set(m.path, kept);
      return publicOnly && !kept.public ? undefined : kept;
    }
    const at = `${m.stamp}\u0000${m.path}`;
    let counting = this.#counting.get(at);
    if (!counting) {
      counting = this.#read(m, read).finally(() => this.#counting.delete(at));
      this.#counting.set(at, counting);
    }
    const note = await counting;
    return note && (!publicOnly || note.public) ? note : undefined;
  }

  async #read(m: PhraseMember, read: PhraseReader): Promise<HeldNote | undefined> {
    const got = read(m.path);
    if (!got) return undefined;
    const paragraphs = await this.#count(m.path, got.text);
    const note: HeldNote = {
      stamp: m.stamp,
      paragraphs,
      public: got.public,
      bytes: sizeOf(paragraphs),
      words: paragraphs.reduce((n, p) => n + p.words, 0),
    };
    const old = this.#notes.get(m.path);
    if (old) {
      this.#notes.delete(m.path);
      this.#notesBytes -= old.bytes;
    }
    this.#notes.set(m.path, note);
    this.#notesBytes += note.bytes;
    this.#fit();
    return note;
  }

  /**
   * Within memory: the least recently used contexts go first (the newest always stays), then the
   * least recently used notes' counts. A note a held context still uses is let go from the list
   * here, but lives on in that context until it changes.
   */
  #fit() {
    const total = () => {
      let b = this.#notesBytes;
      for (const c of this.#contexts.values()) b += c.bytes;
      return b;
    };
    for (const k of this.#contexts.keys()) {
      if (this.#contexts.size <= 1 || total() <= this.#memory) break;
      this.#contexts.delete(k);
    }
    for (const [k, n] of this.#notes) {
      if (total() <= this.#memory) break;
      this.#notes.delete(k);
      this.#notesBytes -= n.bytes;
    }
  }
}
