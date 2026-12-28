// `#/new`, the Dock menu's New note (docs/dock-steps4-6-plan.md, 5.3; card 9): a new, empty note
// that is made only when the user types, never by loading the address, so closing it untouched
// leaves nothing behind. The page is the Note screen's own card: a title waiting, and the body
// below it. Enter or Tab in the title (never while an input method composes), Start writing, or the
// first word in the body makes the note by `note new`; the words typed go on being taken here
// meanwhile, never dropped (Codex's review of step 5), and are saved into the note by `note write`
// with the hash it was made with. Once all of it is saved and the hands rest, the note opens in
// place of this address, to be written in, so Back does not come here again. Words not yet saved
// are held as unsaved, and leaving saves them first (rule 15).
//
// An answer lost (Pompom stopping as it made or saved the note) does not say whether the note was
// made or saved. The texts sent are remembered, each new note's with an id of its own made here; a
// note that then holds exactly one of them is this page's, and saving goes on from it. No other note
// is ever taken for it. Until that is known the name asked for stays, and it is tried again.

import { plainLines, propertiesAt, yamlIn } from "@pompom/core/properties-at";
import { useEffect, useRef, useState } from "react";
import { CommandFailed, call, holdUnsaved } from "./api.ts";
import { typedName } from "./CommandBar.tsx";
import { COMPOSE_WAIT_MS as HELD_MS } from "./live/composeWait.ts";
import { markUnkept } from "./live/drafts.ts";
import { keepCursor, textHash } from "./resume.ts";
import { guardLeaving, moveInPlace, noteHref } from "./route.ts";
import { readNote, typeInto, unanswered } from "./typed-into.ts";
import { writeIn } from "./writeNext.ts";

/** The name a note given none takes. */
export const UNTITLED = "Untitled";
/** Names tried, as " 2", " 3" and on, before a taken one is said. */
const MOST_TRIES = 50;
/** How long the hands rest before the note opens in the editor. */
const REST_MS = 1000;
/** The longest between two tries while Pompom is not answering. */
const MOST_WAIT_MS = 30_000;
/** The longest a leave waits for an input method to finish its word. */
const COMPOSE_WAIT_MS = 3000;
const HOLDER = "new-note";

/** The name typed, as a file can have it, or Untitled. */
export function newNoteName(typed: string): string {
  return typedName(typed) || UNTITLED;
}

interface Made {
  path: string;
  hash: string;
  /** The id `note new` put in the note's properties, kept on each save. */
  id: string;
  /** The body as saved last. */
  saved: string;
}

/**
 * An id as core makes a note's (`noteId`, vault/settings.ts): ten of its 32 letters and digits. A
 * letter first, so no id reads as a number, which core would not count as one.
 */
function newId(): string {
  const letters = "0123456789abcdefghjkmnpqrstvwxyz";
  return Array.from(crypto.getRandomValues(new Uint8Array(10)), (b, i) =>
    i === 0 ? letters[10 + (b % 22)] : letters[b % 32],
  ).join("");
}

/**
 * The whole file for the words as they are now, its id kept: inside the properties the words start
 * with, or in a block of its own above them, after a byte order mark. A second block is never made,
 * since the one under it, a private tag among its lines, would read as words (rule 8).
 */
export function withId(id: string, words: string): string {
  const at = propertiesAt(words);
  if (!id || at.kind === "open") return words;
  if (at.kind === "none")
    return `${words.slice(0, at.start)}---\nid: ${id}\n---\n\n${words.slice(at.start)}`;
  const yaml = yamlIn(words, at);
  if (/^["']?id["']?[ \t]*:/m.test(yaml) || !plainLines(yaml)) return words;
  return `${words.slice(0, at.from)}id: ${id}${at.eol}${words.slice(at.from)}`;
}

/** The cursor at `at` in the words, kept for the note's editor as if the note had been left there. */
function keepPlace(made: Made, at: number) {
  const file = withId(made.id, made.saved);
  const head = file.length - made.saved.length + at;
  const before = file.slice(0, head).split("\n");
  const line = file.split("\n")[before.length - 1] as string;
  keepCursor(made.path, {
    anchor: head,
    head,
    line: before.length,
    column: before.at(-1)?.length ?? 0,
    lineHash: textHash(line),
    textHash: textHash(file),
    place: null,
  });
}

export function NewNotePage() {
  const [name, setName] = useState("");
  const [draft, setDraft] = useState("");
  const [made, setMade] = useState<Made>();
  const [problem, setProblem] = useState<string>();
  const title = useRef<HTMLTextAreaElement>(null);
  const body = useRef<HTMLTextAreaElement>(null);
  // Read by the async work, which must see the words as they are now, not as they were.
  const now = useRef({ name: "", draft: "", made: undefined as Made | undefined });
  now.current = { name, draft, made: now.current.made ?? made };
  const composing = useRef(false);
  /** Whether the page is still here: work finishing after it has gone moves nothing. */
  const here = useRef(true);
  useEffect(
    () => () => {
      here.current = false;
    },
    [],
  );
  const working = useRef<Promise<boolean> | undefined>(undefined);
  const queued = useRef<Promise<boolean> | undefined>(undefined);
  const lastKey = useRef(0);
  /** How many misses there had been when these words were typed: the waits grow from there. */
  const tries = useRef({ draft: "", from: 0 });
  useEffect(() => title.current?.focus(), []);

  /**
   * The files sent whose answer was lost, each with the id and the words in it. Emptied by an
   * answer that says what the note holds.
   */
  const lost = useRef(new Map<string, { id: string; words: string }>());
  /** The name being asked for, kept while it is not known whether the note was made. */
  const asked = useRef<{ base: string; n: number } | undefined>(undefined);
  /** The title stays as it is from when the note is asked for, unless that is refused. */
  const [asking, setAsking] = useState(false);
  /** How many times in a row Pompom did not answer. */
  const [missed, setMissed] = useState(0);

  /** The note at `path`, if it holds exactly what a request without an answer sent. */
  const landed = async (path: string | undefined): Promise<Made | undefined> => {
    if (!path || lost.current.size === 0) return undefined;
    const there = await readNote(path);
    const sent = there && lost.current.get(there.text);
    return sent && { path, hash: there.hash, id: sent.id, saved: sent.words };
  };
  const settled = (m: Made) => {
    lost.current.clear();
    asked.current = undefined;
    now.current.made = m;
    setMade(m);
  };

  /** Makes the note, under the first free name, or finds the one an earlier request made. */
  const make = async (): Promise<Made> => {
    const { base, n: first } = asked.current ?? { base: newNoteName(now.current.name), n: 1 };
    setAsking(true);
    for (let n = first; n <= MOST_TRIES; n++) {
      asked.current = { base, n };
      const words = now.current.draft;
      const id = newId();
      const text = withId(id, words);
      try {
        const r = await call<{ path: string; hash: string; id: string }>("note new", {
          name: n === 1 ? base : `${base} ${n}`,
          text,
        });
        return { path: r.path, hash: r.hash, id: r.id, saved: words };
      } catch (e) {
        // Words that cannot be given this page's id could be anyone's: never remembered.
        if (unanswered(e) && text !== words) lost.current.set(text, { id, words });
        // The name itself is refused, so no earlier try under it made a note either.
        if (e instanceof CommandFailed && e.code === "usage") lost.current.clear();
        if (
          !(e instanceof CommandFailed) ||
          !(e.code === "conflict" || /already a note/.test(e.message))
        )
          throw e;
        const mine = await landed(e.data.path);
        if (mine) return mine;
      }
    }
    // Every one of them looked at, and none is this page's.
    lost.current.clear();
    throw new Error(`There are already ${MOST_TRIES} notes called ${base}.`);
  };

  /** Saves the words as they are now over the note as it was last known. */
  const write = async (m: Made): Promise<Made> => {
    const words = now.current.draft;
    const text = withId(m.id, words);
    try {
      const r = await call<{ hash: string }>("note write", {
        note: m.path,
        text,
        expected: m.hash,
      });
      return { ...m, hash: r.hash, saved: words };
    } catch (e) {
      if (unanswered(e)) lost.current.set(text, { id: m.id, words });
      const mine =
        e instanceof CommandFailed && e.code === "conflict" ? await landed(m.path) : undefined;
      if (!mine) throw e;
      return mine;
    }
  };

  /** Whether the note holds the words as they are now, as far as is known. */
  const allSaved = () => now.current.draft === now.current.made?.saved && lost.current.size === 0;

  /** Makes the note if it is not made, and saves the body as it is now: whether all of it is saved. */
  const save = (): Promise<boolean> => {
    const before = working.current;
    // One save waits for the one under way, however many keys ask: it reads the words when it starts.
    if (before) {
      queued.current ??= before.then(() => {
        queued.current = undefined;
        return save();
      });
      return queued.current;
    }
    const job = (async () => {
      try {
        if (!now.current.made) settled(await make());
        // Never a word half typed: what is written waits until the input method is done with it.
        await wordDone();
        if (!allSaved()) settled(await write(now.current.made as Made));
        // The note was found as an earlier save left it: the words since then go over it.
        await wordDone();
        if (!allSaved()) settled(await write(now.current.made as Made));
        setProblem(undefined);
        setMissed(0);
        return allSaved();
      } catch (e) {
        const passing = unanswered(e);
        // Refused, so nothing was made: the name may be changed.
        if (!passing && lost.current.size === 0) {
          asked.current = undefined;
          setAsking(false);
        }
        setProblem(
          passing
            ? "Not saved yet: Pompom is not answering just now. Your text is kept here, and saving is tried again."
            : (e as Error).message,
        );
        if (passing) setMissed((n) => n + 1);
        return false;
      }
    })();
    // Cleared once this job is done, never before it is set: a save with nothing to send finishes
    // without waiting, and clearing it inside the job then left a finished job here for good, so the
    // next save chained onto it, and onto it again, until the page ran out of memory (22 November
    // 2026: "Target crashed" in the browser tests).
    working.current = job;
    void job.then(() => {
      if (working.current === job) working.current = undefined;
    });
    return job;
  };

  /** Leaving has waited for the word already: no save waits for it again. */
  const leaving = useRef(false);
  /** For what is saved by itself: the word done, as long as in an open note (composeWait.ts). */
  const wordDone = async () => {
    for (let t = 0; composing.current && !leaving.current && t < HELD_MS; t += 50)
      await new Promise((r) => setTimeout(r, 50));
  };
  /** Makes the note from the first words typed, once the input method is done with them. */
  const making = useRef(false);
  const makeWhenDone = async () => {
    if (making.current) return;
    making.current = true;
    await wordDone();
    making.current = false;
    // A word cancelled leaves nothing to make; gone meanwhile, the leaving saved it.
    const n = now.current;
    if (here.current && !n.made && n.draft !== "") await save();
  };

  const typed = name !== "" || draft !== "";
  const unsaved = typed && (!made || draft !== made.saved || lost.current.size > 0);
  useEffect(() => {
    holdUnsaved(HOLDER, unsaved);
  }, [unsaved]);
  // Words here are not kept in the browser to be offered back: the window's quit says so, never
  // that they are kept (Codex's recheck).
  useEffect(() => {
    markUnkept(HOLDER, unsaved ? `${name}\n${draft}` : undefined);
  }, [unsaved, name, draft]);
  useEffect(
    () => () => {
      holdUnsaved(HOLDER, false);
      markUnkept(HOLDER, undefined);
    },
    [],
  );
  /** Resolved once no input method is composing, or after COMPOSE_WAIT_MS. */
  const composed = async () => {
    for (let t = 0; composing.current && t < COMPOSE_WAIT_MS; t += 50)
      await new Promise((r) => setTimeout(r, 50));
  };
  // Leaving with words typed saves them first; with nothing typed, nothing is made.
  // biome-ignore lint/correctness/useExhaustiveDependencies: save reads the words through `now`
  useEffect(
    () =>
      guardLeaving(() => {
        const n = now.current;
        if (n.name === "" && n.draft === "") return true;
        if (allSaved() && !composing.current) return true;
        // A word being composed is finished before it is saved and the page goes.
        return composed()
          .then(() => {
            leaving.current = true;
            return save();
          })
          .finally(() => {
            leaving.current = false;
          });
      }),
    [],
  );

  // Made, and the hands at rest: the rest saved, then the note opens in the editor. Not yet at rest
  // when the timer comes (a word being composed, or a timer a millisecond early), it waits again
  // rather than give up: nothing else would wake it, and the page would stay here. While Pompom is
  // not answering it is tried again too, made or not, less often each time until the next key.
  // biome-ignore lint/correctness/useExhaustiveDependencies: save reads the words through `now`
  useEffect(() => {
    if (tries.current.draft !== draft) tries.current = { draft, from: missed };
    if (!made && missed === 0) return;
    let gone = false;
    let t: ReturnType<typeof setTimeout>;
    const again = (ms: number) => {
      t = setTimeout(tryOpen, Math.max(ms, 50));
    };
    const tryOpen = async () => {
      const rest = REST_MS - (performance.now() - lastKey.current);
      if (composing.current || rest > 0) return again(rest);
      if (!(await save()) || gone) return;
      const n = now.current;
      // New words mean a new draft, and this effect starts over for them.
      if (!n.made || !allSaved()) return;
      if (composing.current || performance.now() - lastKey.current < REST_MS) {
        return again(REST_MS - (performance.now() - lastKey.current));
      }
      // Gone meanwhile, or the page moved on: it is not pulled back (Codex's recheck).
      if (!here.current || location.hash !== "#/new") return;
      // The cursor goes on where it was, after a space or a new line at the end too, and the letters
      // typed while the note opens go in there.
      const field = body.current;
      if (field && n.draft) keepPlace(n.made, field.selectionEnd);
      typeInto(n.made.path, field?.closest(".new-note-card"), field?.getBoundingClientRect());
      writeIn(n.made.path);
      // The note just made, opened by Pompom: in place (docs/stale-page-plan.md, 3).
      moveInPlace(noteHref(n.made.path));
      location.replace(noteHref(n.made.path));
    };
    const times = Math.max(0, missed - tries.current.from - 1);
    again(Math.min(REST_MS * 2 ** times, MOST_WAIT_MS));
    return () => {
      gone = true;
      clearTimeout(t);
    };
  }, [made, draft, missed]);

  /** Enter, Tab or Start writing: to the body, and the note made if a name was typed. */
  const start = () => {
    body.current?.focus();
    if (now.current.name !== "") void save();
  };

  return (
    <article className="note-card new-note-card">
      <h1 className="note-title">
        <textarea
          ref={title}
          className="note-title-field"
          aria-label="Title"
          placeholder="New note"
          rows={1}
          spellCheck={false}
          value={name}
          readOnly={made !== undefined || asking}
          onCompositionStart={() => {
            composing.current = true;
            leaving.current = false;
          }}
          onCompositionEnd={() => {
            composing.current = false;
          }}
          onChange={(e) => {
            // A title is one line: a line break typed or pasted becomes a space.
            const v = e.target.value.replace(/[\r\n]+/g, " ");
            now.current.name = v;
            setName(v);
            setProblem(undefined);
          }}
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing || e.keyCode === 229) return;
            if ((e.key === "Enter" || (e.key === "Tab" && !e.shiftKey)) && !e.metaKey) {
              e.preventDefault();
              // The body takes the next key at once, while the note is made.
              start();
            }
          }}
        />
      </h1>
      <textarea
        ref={body}
        className="new-note-body"
        aria-label="Note"
        placeholder="Name it, then press Enter to start writing. Nothing is made until you type."
        value={draft}
        onCompositionStart={() => {
          composing.current = true;
          // A word begun as the page is being left has a wait of its own.
          leaving.current = false;
        }}
        onCompositionEnd={() => {
          composing.current = false;
          lastKey.current = performance.now();
        }}
        onChange={(e) => {
          lastKey.current = performance.now();
          now.current.draft = e.target.value;
          setDraft(e.target.value);
          if (!now.current.made) void makeWhenDone();
        }}
      />
      {made ? null : (
        <button type="button" className="text-button" onClick={start}>
          Start writing
        </button>
      )}
      {problem ? (
        <p className="new-note-problem" role="alert">
          {problem}
        </p>
      ) : null}
    </article>
  );
}
