// The letters typed while a note just made is on its way to the screen (New note's page, the command
// bar's New note): the page or the bar they were typed in has gone and the note's editor is not there
// yet, so they went nowhere. They go into the field Today uses (typed-ahead.ts), under the note's
// path, and the note's editor takes them over as it opens. If the note is left before it opened, they
// are added at its end; if that fails they are kept, counted as unsaved, for when it next opens. Sent
// with no answer, they are looked for in the note first, so they do not go in twice. A note renamed or
// moved meanwhile takes them with it.

import { CommandFailed, call } from "./api.ts";
import { MOVE_ANSWERED, noteHref, parseRoute } from "./route.ts";
import { type TypedBefore, typedAhead } from "./typed-ahead.ts";

/** The note the field is open for, until its editor takes the words. */
let waiting: string | undefined;
/** The note whose field was left by Escape: it opens at rest. */
let escaped: string | undefined;
/** Words on their way into a note that was left: offered to no editor, or they would go in twice. */
const going = new Map<string, Promise<void>>();

/** Files sent with the words added whose answer never came: they may be in the note, or not. */
const unsure = new Map<string, { file: string; words: string }>();
/** Those found in the note since: not its editor's to add again. */
const inIt = new Map<string, string>();
/** The notes moved, in order: an editor made for a note before its move asks for it where it is now. */
const moves: { from: string; to: string }[] = [];

/** A request whose answer never came, or was cut short: it may have been done, or not. */
export const unanswered = (e: unknown) => e instanceof CommandFailed && e.code === "unavailable";

/** The note at exactly this path as it is now; none when there is none there. */
export async function readNote(path: string): Promise<{ text: string; hash: string } | undefined> {
  try {
    const r = await call<{ path: string; source?: { text: string; hash: string } }>("render", {
      note: path,
      target: "app",
      parts: "text",
    });
    // Another note that answers to the name is not it.
    return r.path === path ? r.source : undefined;
  } catch (e) {
    if (e instanceof CommandFailed && e.code === "not_found") return undefined;
    throw e;
  }
}

/** The words without those already in the note. */
const without = (text: string, there: string | undefined) =>
  there !== undefined && text.startsWith(there) ? text.slice(there.length) : text;

/** Finds out whether words sent without an answer are in the note, before its editor adds them. */
async function findOut(path: string): Promise<void> {
  for (let n = 0; n < 10; n++) {
    const sent = unsure.get(path);
    if (!sent) return;
    try {
      const there = await readNote(path);
      if (there?.text === sent.file) inIt.set(path, sent.words);
      unsure.delete(path);
      return;
    } catch (e) {
      if (!unanswered(e)) return;
      await new Promise((r) => setTimeout(r, 500));
    }
  }
}

const routed = (hash: string) => {
  const r = parseRoute(hash);
  return r.screen === "note" ? r.path : undefined;
};

/** The address went to another place before the note opened, or a leave was refused. */
const moved = () => {
  if (waiting !== undefined && routed(location.hash) !== waiting) leave(waiting);
};

function over() {
  waiting = undefined;
  window.removeEventListener("hashchange", moved);
}

/**
 * The keys from now on are for the note at `path`, about to open. Called after the last wait and
 * before the address changes. `from` is what was typed in until now, whose focus is given up; a
 * focus anywhere else is not taken. `at` is where the note's words start, if that is known.
 */
export function typeInto(path: string, from: Element | null | undefined, at?: DOMRect): void {
  // A daily note opens on its day's page, which has a field of its own.
  if (routed(noteHref(path)) !== path) return;
  if (waiting !== undefined && waiting !== path) leave(waiting);
  const on = document.activeElement as HTMLElement | null;
  if (on && from?.contains(on)) on.blur();
  escaped = undefined;
  typedAhead.start(path, {
    onLeft: () => {
      escaped = waiting;
    },
  });
  const el = document.activeElement as HTMLElement | null;
  if (!el?.matches("textarea.typed-ahead")) return;
  el.setAttribute("aria-label", "Note");
  if (at) {
    el.style.left = `${at.left}px`;
    el.style.top = `${at.top}px`;
    el.style.width = `${at.width}px`;
  }
  waiting = path;
  window.addEventListener("hashchange", moved);
  // Kept from here on: words may outlast the field.
  window.addEventListener(MOVE_ANSWERED, onMoved);
}

function leave(path: string) {
  over();
  if (escaped === path) escaped = undefined;
  typedAhead.stop(path);
  const text = typedAhead.words(path);
  if (!text.trim()) {
    typedAhead.take(path);
    return;
  }
  const job = (async () => {
    const there = await readNote(path);
    if (!there) return;
    const sent = unsure.get(path);
    // Added by an earlier try whose answer was lost: only what was typed since is left to add.
    if (sent?.file === there.text) inIt.set(path, sent.words);
    unsure.delete(path);
    const more = without(text, inIt.get(path));
    if (more) {
      const file = there.text + more;
      try {
        await call("note write", { note: path, text: file, expected: there.hash });
      } catch (e) {
        if (!unanswered(e)) throw e;
        unsure.set(path, { file, words: text });
        // Looked for at once, before anything else changes the note and hides that they are in it.
        await findOut(path);
        if (inIt.get(path) !== text) throw e;
      }
    }
    inIt.delete(path);
    typedAhead.take(path);
  })()
    .catch(() => {})
    .finally(() => going.delete(path));
  going.set(path, job);
}

/**
 * The note at `from` was moved or renamed to `to`: the field, and every word typed for the note, go
 * with it. Called before the page follows, so the address leaving `from` is no leave.
 */
export function typedFollow(from: string, to: string): void {
  if (from === to) return;
  moves.push({ from, to });
  const job = going.get(from);
  if (job) {
    // On their way into the note where it was: what could not go in is the note's, where it is now.
    const then = job.then(() => {
      if (going.get(to) === then) going.delete(to);
      follow(from, to);
    });
    going.set(to, then);
  }
  follow(from, to, !!job);
}

function follow(from: string, to: string, busy = false) {
  if (waiting === from) waiting = to;
  if (escaped === from) escaped = to;
  if (busy) return;
  typedAhead.follow(from, to);
  for (const m of [unsure, inIt] as Map<string, unknown>[]) {
    if (!m.has(from)) continue;
    m.set(to, m.get(from));
    m.delete(from);
  }
}

/** Every move Pompom answers is told before the page follows it (Move.tsx). */
const onMoved = (e: Event) => {
  const { from, to } = (e as CustomEvent<{ from: string; to: string }>).detail;
  typedFollow(from, to);
};

/** What the note at `path` gives its editor: nothing, unless words were typed for it (above). */
export function typedInto(path: string): TypedBefore {
  let left = false;
  let live = false;
  let at = path;
  let seen = moves.length;
  /** The note's path now: the page may follow a move while its editor is still opening. */
  const now = () => {
    for (; seen < moves.length; seen++) if (moves[seen]?.from === at) at = moves[seen]?.to ?? at;
    return at;
  };
  return {
    today: false,
    // Words kept from a leave that failed are not typed at this cursor.
    atCursor: () => live,
    settled: () => {
      const path = now();
      const wait = going.get(path) ?? (waiting === path ? typedAhead.settled() : undefined);
      if (!wait && !unsure.has(path)) return undefined;
      return Promise.resolve(wait).then(() => findOut(now()));
    },
    typing: () => {
      const path = now();
      const at = typedAhead.typing(path);
      // Counted in the words `take` gives, without those already in the note.
      const words = typedAhead.words(path);
      const cut = words.length - without(words, inIt.get(path)).length;
      return at && { anchor: Math.max(0, at.anchor - cut), head: Math.max(0, at.head - cut) };
    },
    writing: () => typedAhead.atField(now()),
    // The note could not be read: a field with no words goes, a half-typed word finished first.
    unread: () => {
      const empty = () => {
        const path = now();
        if (waiting !== path || typedAhead.words(path).trim()) return;
        typedAhead.stop(path);
        over();
      };
      const composing = typedAhead.settled();
      if (composing) void composing.then(empty);
      else empty();
    },
    // As it was when the words were taken: the next opening of the note is not this one.
    left: () => left,
    take: () => {
      const path = now();
      left = escaped === path;
      if (left) escaped = undefined;
      live = false;
      if (going.has(path)) return "";
      live = waiting === path;
      if (waiting === path) over();
      else if (typedAhead.words(path) === "") return "";
      const there = inIt.get(path);
      inIt.delete(path);
      unsure.delete(path);
      return without(typedAhead.take(path), there);
    },
  };
}
