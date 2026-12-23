// Ask's follow-ups (docs/ask-followups-plan.md, step 4): a question asked in a thread. Before any
// model call of a turn, the chain check classifies everything every earlier turn depended on, keeps
// any new private mark for good, and chooses the route; a thread that is not wholly public goes to
// no model at all. Earlier turns travel only through the boundary's history input, each item with
// the notes it came from, and the turn is written only at the revision it began from.
import {
  type AskPassage,
  type Dep,
  type History,
  type MeaningFinder,
  type Receipt,
  rowAsked,
  type SourcedReads,
  withSources,
} from "../privacy/boundary.ts";
import type { SearchIndex } from "../search/store.ts";
import type { Vault } from "../vault/vault.ts";
import type { AskThreads, Thread, ThreadOwner, ThreadTurn } from "../write/ask-threads.ts";
import type { Records } from "../write/records.ts";
import {
  type AskAnswer,
  type AskMade,
  type AskProgress,
  type AskSpeed,
  ask,
  bindThread,
  type Segment,
} from "./ask.ts";
import { checkChain, depsOf, routeFor, type TurnStatus, uniqueDeps } from "./ask-chain.ts";
import {
  type CarryAt,
  contextFor,
  FRAME_CHARS,
  MAX_PASSAGES,
  PASSAGE_FRAME,
  type PackTurn,
  REQUEST_CHARS,
  shortParts,
  sizeOf,
} from "./ask-pack.ts";
import { AskCancelled, type KeyReader, type ModelTransport } from "./call.ts";

/** Said when a thread used private notes: no model in 0.1 may continue it (decision 1). */
export const THREAD_PRIVATE =
  "This thread used private notes, so it can't be continued yet. Ask again without private notes to carry on.";
/**
 * Said when a thread's question copied a private note and was sent anyway, before card 1 of
 * docs/private-strictness-plan.md took the check away: such a conversation stays closed, as it was.
 */
export const THREAD_COPIED =
  "This question copied a private note, so this conversation cannot go on with Claude.";
/** Said when something a thread used changed or cannot be told now: not marked, but not sent. */
export const THREAD_CHANGED =
  "A note this thread used has changed or can't be checked now, so it can't go on with Claude. Ask again without private notes to carry on.";

/** The thread is not this owner's, is gone, or has expired: never told apart. */
export class ThreadNotFound extends Error {
  constructor() {
    super("That conversation is not here any more. Ask again to start a new one.");
    this.name = "ThreadNotFound";
  }
}

/** A turn is under way in this thread already. */
export class ThreadBusy extends Error {
  constructor() {
    super("Wait for the answer first.");
    this.name = "ThreadBusy";
  }
}

/** The thread may not go to any model now: its message says why, naming no note. */
export class ThreadClosed extends Error {
  readonly why: "private" | "changed" | "copied";
  constructor(why: "private" | "changed" | "copied") {
    super(why === "private" ? THREAD_PRIVATE : why === "copied" ? THREAD_COPIED : THREAD_CHANGED);
    this.name = "ThreadClosed";
    this.why = why;
  }
}

/** A turn changed meanwhile (forgotten, marked or kept): the answer is not added. */
export class ThreadMoved extends Error {
  constructor() {
    super("This conversation changed while the answer was written. Ask again.");
    this.name = "ThreadMoved";
  }
}

/** A turn's answer as plain text, its citations renumbered for a request or taken out. */
function answerText(
  segments: unknown,
  map: Map<number, CarryAt>,
  numberOf: (at: CarryAt) => number | undefined,
): string {
  if (!Array.isArray(segments)) return "";
  return (segments as Segment[])
    .map((s) => {
      if (typeof s !== "object" || s === null) return "";
      if ("text" in s && typeof s.text === "string") return s.text;
      if ("cite" in s && typeof s.cite === "number") {
        const at = map.get(s.cite);
        const n = at ? numberOf(at) : undefined;
        // An old [1] is never a fresh [1]: it is this request's number for the same passage, or
        // nothing at all.
        return n === undefined ? "" : `[${n}]`;
      }
      return "";
    })
    .join("")
    .replace(/[ \t]+([.,;:!?])/g, "$1")
    .trim();
}

/** Each passage a turn was sent, by its number then, as its receipt has it. */
function citationMapOf(receipt: Receipt): ({ n: number } & CarryAt)[] {
  return receipt.items.flatMap((i) => {
    const s = i.sources[0];
    if (i.field !== "passages" || !i.locator || !s) return [];
    // A file of another kind (a picture's words) is never carried as a note's passage.
    if (s.kind !== undefined && s.kind !== "pdf") return [];
    // A PDF's page keeps its kind and page, so a follow-up reads it again as a PDF.
    return [
      {
        n: i.n,
        path: s.path,
        hash: s.hash,
        para: i.locator.hash,
        ...(s.kind === "pdf" ? { kind: "pdf" as const, page: i.locator.pos } : {}),
        // A table's row stays one: a follow-up cites the same row, not its table.
        ...(s.kind === undefined && i.locator.row ? { row: { ...i.locator.row } } : {}),
      },
    ];
  });
}

const mapOf = (t: ThreadTurn): Map<number, CarryAt> => {
  const out = new Map<number, CarryAt>();
  if (!Array.isArray(t.citationMap)) return out;
  for (const c of t.citationMap as unknown[]) {
    const x = c as {
      n?: unknown;
      path?: unknown;
      hash?: unknown;
      para?: unknown;
      kind?: unknown;
      page?: unknown;
      row?: unknown;
    };
    if (
      typeof x.n === "number" &&
      typeof x.path === "string" &&
      typeof x.hash === "string" &&
      typeof x.para === "string"
    ) {
      // An entry with no kind is a note's, as every turn stored before PDFs were is.
      // A row kept in another shape is not carried as its table: the entry is left out.
      if (x.kind === undefined) {
        const row = x.row === undefined ? undefined : rowAsked(x.row);
        if (x.row !== undefined && !row) continue;
        out.set(x.n, { path: x.path, hash: x.hash, para: x.para, ...(row ? { row } : {}) });
      } else if (
        x.kind === "pdf" &&
        typeof x.page === "number" &&
        Number.isSafeInteger(x.page) &&
        x.page > 0
      )
        out.set(x.n, { path: x.path, hash: x.hash, para: x.para, kind: "pdf", page: x.page });
    }
  }
  return out;
};

const citedOf = (t: ThreadTurn): number[] =>
  Array.isArray(t.answer)
    ? [
        ...new Set(
          (t.answer as Segment[]).flatMap((s) =>
            typeof s === "object" && s !== null && "cite" in s && typeof s.cite === "number"
              ? [s.cite]
              : [],
          ),
        ),
      ]
    : [];

/** A turn's cited sources as stored: where each was read, and its title then. */
const sourcesOf = (t: ThreadTurn): { path: string; title: string }[] =>
  Array.isArray(t.sources)
    ? (t.sources as { path?: unknown; title?: unknown }[]).flatMap((s) =>
        typeof s?.path === "string" && typeof s?.title === "string"
          ? [{ path: s.path, title: s.title }]
          : [],
      )
    : [];

const titlesOf = (t: ThreadTurn): string[] =>
  Array.isArray(t.sources)
    ? (t.sources as { title?: unknown }[]).flatMap((s) =>
        typeof s?.title === "string" ? [s.title] : [],
      )
    : [];

/** The question as the turn asked it, with its quoted words. */
const askedOf = (t: ThreadTurn) =>
  t.about ? `About "${t.about.replace(/"/g, "'")}": ${t.question}` : t.question;

/**
 * Every note a turn's answer was given: what its history items carry. The note the user sent words from
 * with "Ask about this" is not one: those words are the user's, and go again as they went (card 3 of
 * docs/private-strictness-plan.md); Keep still knows it from the turn's origin.
 */
const turnDeps = (t: ThreadTurn): Dep[] | null => {
  const deps = depsOf(t.sent);
  return deps === null ? null : uniqueDeps(deps);
};

/** The follow-up's earlier turns, through the boundary's history input. */
function followUpOf(turns: ThreadTurn[]) {
  const deps = turns.map(turnDeps);
  // An unreadable receipt was already caught by the chain check; this is the same rule again.
  if (deps.some((d) => d === null)) throw new ThreadClosed("changed");
  const depOf = (i: number) => deps[i] as Dep[];
  // Each short form in its two parts: the words, checked against private passages, and the titles
  // of its sources, which the boundary reads again from the notes themselves.
  const shorts = turns.map((t) =>
    shortParts(
      askedOf(t),
      answerText(t.answer, mapOf(t), () => undefined),
      titlesOf(t),
    ),
  );
  // The paths its sources were read at: the boundary writes their titles as the notes read now.
  const shortItem = (i: number) => {
    const s = shorts[i] as { text: string; titles: string[] };
    const cited = [...new Set(sourcesOf(turns[i] as ThreadTurn).map((x) => x.path))];
    return { text: s.text, ...(cited.length ? { cited } : {}) };
  };
  const packTurns: PackTurn[] = turns.map((t, i) => {
    const map = mapOf(t);
    const s = shorts[i] as { text: string; titles: string[] };
    return {
      n: i + 1,
      question: askedOf(t),
      answer: (numberOf) => answerText(t.answer, map, numberOf),
      short: withSources(s.text, s.titles),
      cited: citedOf(t).flatMap((n) => {
        const at = map.get(n);
        return at ? [at] : [];
      }),
    };
  });
  /** The mark of a turn answered from screenshot text, for the boundary to judge. */
  const shot = (i: number): { screenshot?: true } =>
    turns[i]?.screenshotDerived ? { screenshot: true } : {};
  return {
    searches: (reads: SourcedReads): History[] => {
      // The phrases need only what the question refers to: the last turn's question and the
      // short form of its answer.
      const i = turns.length - 1;
      const last = turns[i];
      const p = packTurns[i];
      if (!last || !p) return [];
      return reads.history([
        { turn: i + 1, part: "question", text: p.question, deps: [] },
        { turn: i + 1, part: "short", ...shortItem(i), deps: depOf(i), ...shot(i) },
      ]);
    },
    answer: (
      reads: SourcedReads,
      fresh: { size: number; path: string; pos: number; kind?: "pdf"; row?: { line: number } }[],
      questionChars: number,
    ) => {
      const used = questionChars + fresh.reduce((sum, f) => sum + f.size + PASSAGE_FRAME, 0);
      const room = REQUEST_CHARS - FRAME_CHARS - used;
      // Each passage read, by the place it was asked for: only those packing keeps are sent (Codex,
      // Ask part B0: packing may read more than it keeps).
      const read = new Map<CarryAt, AskPassage>();
      const packed = contextFor(
        packTurns,
        room,
        MAX_PASSAGES - fresh.length,
        (at, maxChars) => {
          const got = reads.askPassagesAt(at, { maxChars });
          return at.flatMap((a, i) => {
            const p = got[i];
            if (!p) return [];
            // Found afresh by this question too: cited by its fresh number, not sent twice.
            const same = fresh.findIndex(
              (f) =>
                f.path === p.path &&
                f.pos === p.pos &&
                f.kind === p.kind &&
                f.row?.line === p.row?.line,
            );
            if (same >= 0) return [{ at: a, size: 0, n: same + 1 }];
            read.set(a, p);
            return [{ at: a, size: p.size + PASSAGE_FRAME }];
          });
        },
        fresh.length + 1,
      );
      const carried = packed.carried.flatMap((c) => {
        const p = c.n === undefined ? read.get(c.at) : undefined;
        return p ? [p] : [];
      });
      const history = reads.history(
        packed.history.map((h) => {
          const i = h.turn - 1;
          return {
            turn: h.turn,
            part: h.part,
            ...(h.part === "short" ? shortItem(i) : { text: h.text }),
            // A question is the user's own words and depends on no note; an answer or a short form on
            // everything its turn was given.
            deps: h.part === "question" ? [] : depOf(i),
            // An answer or short form restating screenshot text carries the turn's mark; the
            // question is the user's own words.
            ...(h.part === "question" ? {} : shot(i)),
          };
        }),
      );
      return { history, carried };
    },
  };
}

/** Ask a question in a thread: a new one when `thread` is not given. */
export async function askInThread(o: {
  threads: AskThreads;
  owner: ThreadOwner;
  thread?: string;
  question: string;
  about?: string;
  from?: string;
  withModelKnowledge?: boolean;
  vault: Vault;
  index: SearchIndex;
  keychain: KeyReader;
  transport: ModelTransport;
  records: Records;
  now?: number;
  signal?: AbortSignal | undefined;
  /** Part D2: notes close in meaning to the question, public only. */
  meaning?: MeaningFinder;
  /** Ask's speed, measured and tried behind flags: all off unless a bench turns one on. */
  speed?: AskSpeed;
  /** What is found and the answer as it grows, for Pompom's own screen (part L). */
  progress?: (p: AskProgress) => void;
}): Promise<AskAnswer> {
  const now = () => o.now ?? Date.now();
  let thread: Thread | null = null;
  if (o.signal?.aborted) throw new AskCancelled();
  if (o.thread !== undefined) {
    thread = o.threads.get(o.thread, o.owner, now());
    if (!thread) throw new ThreadNotFound();
  }
  const lock = thread?.id;
  if (lock !== undefined && !o.threads.beginTurn(lock)) throw new ThreadBusy();
  try {
    // Read again now the turn is ours: a turn that ended just before must be in what is carried.
    if (lock !== undefined) {
      thread = o.threads.get(lock, o.owner, now());
      if (!thread) throw new ThreadNotFound();
    }
    let followUp: Parameters<typeof ask>[0]["followUp"];
    let from = 0;
    if (thread) {
      // The route, chosen before any model call: a new private mark is kept for good first.
      const statuses = checkChain(o.vault, o.index, thread.turns, "setting");
      const marks = statuses.flatMap((s, i) =>
        s === "private" && !thread?.turns[i]?.private ? [i] : [],
      );
      if (marks.length) {
        // Forgotten meanwhile: nothing of it goes anywhere.
        thread = o.threads.markPrivate(thread.id, o.owner, marks, now());
        if (!thread) throw new ThreadNotFound();
      }
      if (routeFor(statuses) === "none")
        throw new ThreadClosed(thread.turns.some((t) => t.copied) ? "copied" : closedBy(statuses));
      from = thread.revision;
      const f = followUpOf(thread.turns);
      followUp = {
        searches: f.searches,
        answer: (reads, fresh) =>
          f.answer(reads, fresh, sizeOf(o.question) + sizeOf(o.about ?? "")),
      };
    }
    let made: AskMade | undefined;
    const answer = await ask({
      question: o.question,
      ...(o.about !== undefined ? { about: o.about } : {}),
      ...(o.from !== undefined ? { from: o.from } : {}),
      vault: o.vault,
      index: o.index,
      keychain: o.keychain,
      transport: o.transport,
      records: o.records,
      signal: o.signal,
      ...(o.now !== undefined ? { now: o.now } : {}),
      ...(followUp ? { followUp } : {}),
      ...(o.withModelKnowledge ? { withModelKnowledge: true } : {}),
      ...(o.meaning ? { meaning: o.meaning } : {}),
      ...(o.speed ? { speed: o.speed } : {}),
      ...(o.progress ? { progress: o.progress } : {}),
      made: (m) => {
        made = m;
      },
    });
    const m = made as AskMade | undefined;
    if (!m) return answer;
    const turn: ThreadTurn = {
      question: answer.question,
      ...(answer.about ? { about: answer.about } : {}),
      ...(answer.about && m.origin ? { origin: m.origin } : {}),
      answer: answer.segments,
      sources: answer.sources,
      sent: m.receipt,
      citationMap: citationMapOf(m.receipt),
      private: false,
      // Also when an earlier turn was, since its words reach this answer through the history.
      screenshotDerived:
        m.screenshotDerived || (thread?.turns.some((t) => t.screenshotDerived) ?? false),
      at: now(),
    };
    // A new thread is made only now, with its first turn; a follow-up's turn is written only at
    // the revision it began from, so a thread forgotten or marked meanwhile is not changed.
    const target = thread ?? o.threads.create(o.owner, now());
    const after = o.threads.addTurn(target.id, o.owner, thread ? from : 0, turn, now());
    if (!after) throw new ThreadMoved();
    bindThread(answer.id, after.id, o.owner);
    return { ...answer, thread: after.id, turn: after.turns.length };
  } finally {
    if (lock !== undefined) o.threads.endTurn(lock);
  }
}

const closedBy = (s: TurnStatus[]): "private" | "changed" =>
  s.includes("private") ? "private" : "changed";
