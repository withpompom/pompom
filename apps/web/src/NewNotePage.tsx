// `#/new`, the Dock menu's New note (docs/dock-steps4-6-plan.md, 5.3; card 9): a new, empty note
// that is made only when the user types, never by loading the address, so closing it untouched
// leaves nothing behind. The page is the Note screen's own card: a title waiting, and the body
// below it. Enter or Tab in the title (never while an input method composes), Start writing, or the
// first word in the body makes the note by `note new`; the words typed go on being taken here
// meanwhile, never dropped (Codex's review of step 5), and are saved into the note by `note write`
// with the hash it was made with. Once all of it is saved and the hands rest, the note opens in
// place of this address, to be written in, so Back does not come here again. Words not yet saved
// are held as unsaved, and leaving saves them first (rule 15).

import { plainLines, propertiesAt, yamlIn } from "@pompom/core/properties-at";
import { useEffect, useRef, useState } from "react";
import { CommandFailed, call, holdUnsaved } from "./api.ts";
import { typedName } from "./CommandBar.tsx";
import { markUnkept } from "./live/drafts.ts";
import { guardLeaving, moveInPlace, noteHref } from "./route.ts";
import { writeIn } from "./writeNext.ts";

/** The name a note given none takes. */
export const UNTITLED = "Untitled";
/** Names tried, as " 2", " 3" and on, before a taken one is said. */
const MOST_TRIES = 50;
/** How long the hands rest before the note opens in the editor. */
const REST_MS = 1000;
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

/** The id `note new` gave the file; "" when it gave none, its properties not being ones it could add to. */
export function idOf(file: string): string {
  const at = propertiesAt(file);
  if (at.kind !== "block") return "";
  return /^id:[ \t]*(\S+)[ \t]*$/m.exec(yamlIn(file, at))?.[1] ?? "";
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
  const lastKey = useRef(0);
  useEffect(() => title.current?.focus(), []);

  /** Makes the note if it is not made, and saves the body as it is now: whether all of it is saved. */
  const save = (): Promise<boolean> => {
    const before = working.current;
    if (before) return before.then(() => save());
    const job = (async () => {
      try {
        let m = now.current.made;
        if (!m) {
          const base = newNoteName(now.current.name);
          for (let n = 1; !m && n <= MOST_TRIES; n++) {
            const text = now.current.draft;
            try {
              const r = await call<{ path: string }>("note new", {
                name: n === 1 ? base : `${base} ${n}`,
                text,
              });
              // The file as made, its id included, so a later save keeps it (Codex's recheck).
              const src = (
                await call<{ source: { text: string; hash: string } }>("render", {
                  note: r.path,
                  target: "app",
                })
              ).source;
              m = { path: r.path, hash: src.hash, id: idOf(src.text), saved: text };
            } catch (e) {
              if (
                !(e instanceof CommandFailed) ||
                !(e.code === "conflict" || /already a note/.test(e.message))
              )
                throw e;
            }
          }
          if (!m) throw new Error(`There are already ${MOST_TRIES} notes called ${base}.`);
          now.current.made = m;
          setMade(m);
        }
        const text = now.current.draft;
        if (text !== m.saved) {
          const r = await call<{ hash: string }>("note write", {
            note: m.path,
            text: withId(m.id, text),
            expected: m.hash,
          });
          m = { ...m, hash: r.hash, saved: text };
          now.current.made = m;
          setMade(m);
        }
        setProblem(undefined);
        return now.current.draft === m.saved;
      } catch (e) {
        setProblem((e as Error).message);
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

  const typed = name !== "" || draft !== "";
  const unsaved = typed && (!made || draft !== made.saved);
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
        if (n.made && n.draft === n.made.saved && !composing.current) return true;
        // A word being composed is finished before it is saved and the page goes.
        return composed().then(save);
      }),
    [],
  );

  // Made, and the hands at rest: the rest saved, then the note opens in the editor. Not yet at rest
  // when the timer comes (a word being composed, or a timer a millisecond early), it waits again
  // rather than give up: nothing else would wake it, and the page would stay here.
  // biome-ignore lint/correctness/useExhaustiveDependencies: save reads the words through `now`
  useEffect(() => {
    if (!made) return;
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
      if (!n.made || n.draft !== n.made.saved) return;
      if (composing.current || performance.now() - lastKey.current < REST_MS) {
        return again(REST_MS - (performance.now() - lastKey.current));
      }
      // Gone meanwhile, or the page moved on: it is not pulled back (Codex's recheck).
      if (!here.current || location.hash !== "#/new") return;
      writeIn(n.made.path);
      // The note just made, opened by Pompom: in place (docs/stale-page-plan.md, 3).
      moveInPlace(noteHref(n.made.path));
      location.replace(noteHref(n.made.path));
    };
    again(REST_MS);
    return () => {
      gone = true;
      clearTimeout(t);
    };
  }, [made, draft]);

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
          readOnly={made !== undefined}
          onCompositionStart={() => {
            composing.current = true;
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
        }}
        onCompositionEnd={() => {
          composing.current = false;
          lastKey.current = performance.now();
        }}
        onChange={(e) => {
          lastKey.current = performance.now();
          now.current.draft = e.target.value;
          setDraft(e.target.value);
          if (!now.current.made) void save();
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
