// Moving a block to another note (docs/block-move-plan.md, item 5): pick the note as the folder
// picker picks folders, then where in it and what to leave behind. All through `pompom block move`
// and `pompom note headings`; the question it may ask about privacy is answered here.
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { CommandFailed, call, type SearchResult } from "./api.ts";
import type { MoveHold } from "./Move.tsx";
import { dayName } from "./route.ts";

/** The block to move: its lines, from 1, and what it is. */
export interface BlockToMove {
  first: number;
  last: number;
  label: string;
  /** A section's heading level. */
  level?: number;
}

export interface BlockMoved {
  to: string;
  change: number;
  links: number;
  /** Where its lines are in the other note now. */
  at: [number, number];
  /** Moved into a private note: nothing was asked (23 November 2026). */
  madePrivate?: boolean;
}

interface Row {
  path: string;
  title: string;
  folder: string;
  /** A note not made yet: the name typed, made when the move is made. */
  isNew?: true;
  /** A day said in words ("tomorrow"): its date, and the words, when the row stands for that day. */
  day?: { date: string; words: string };
  /** A daily note search found on a day the words name ("Oct", "Fri"). */
  why?: "day";
}

const titleOf = (path: string) => path.slice(path.lastIndexOf("/") + 1).replace(/\.md$/i, "");
/** A note as the list names it: a daily note as its day, "Mon 26 Oct", as everywhere else. */
const nameOf = (r: Row) => dayName(r.path) ?? (r.title || titleOf(r.path));
const cap = (w: string) => w.charAt(0).toUpperCase() + w.slice(1);
const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

export function MoveBlockPanel({
  path,
  block,
  hold,
  savedHash,
  top,
  left,
  onMoved,
  onClose,
}: {
  path: string;
  block: BlockToMove;
  hold: MoveHold;
  /** The note's hash once what is typed is saved. */
  savedHash: () => string | undefined;
  /** Where the panel opens, in page coordinates: under the block's handle. */
  top: number;
  left: number;
  onMoved: (m: BlockMoved) => void;
  onClose: () => void;
}) {
  const [typed, setTyped] = useState("");
  const [recent, setRecent] = useState<Row[]>();
  const [found, setFound] = useState<Row[]>();
  const [active, setActive] = useState(0);
  const [target, setTarget] = useState<Row>();
  const [heads, setHeads] = useState<{
    hash: string;
    headings: { level: number; text: string; line: number }[];
  }>();
  const [where, setWhere] = useState<number | "end">("end");
  const [leave, setLeave] = useState<"nothing" | "link">("nothing");
  const [question, setQuestion] = useState<{ message: string; answer: string; token: string }>();
  const [problem, setProblem] = useState<string>();
  const [busy, setBusy] = useState(false);
  /** Saved and held still: the hash the move is checked against, once held. */
  const expected = useRef<string | undefined>(undefined);
  const [ready, setReady] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const field = useRef<HTMLInputElement>(null);
  const firstChoice = useRef<HTMLInputElement>(null);
  const answer = useRef<HTMLButtonElement>(null);
  // The focus goes where the work is: the box once it can be typed in, the first choice once a note
  // is picked, the answer once a question is asked.
  useEffect(() => {
    if (ready && !target) field.current?.focus();
  }, [ready, target]);
  useEffect(() => {
    if (target) firstChoice.current?.focus();
  }, [target]);
  useEffect(() => {
    if (question) answer.current?.focus();
  }, [question]);
  /** Lets the note go: this panel's own hold, once taken, and never one a newer change took. */
  const letGo = useRef<() => void>(() => {});

  // What is typed is saved, and the note held still, while the panel is open.
  // biome-ignore lint/correctness/useExhaustiveDependencies: once, when it opens
  useEffect(() => {
    let live = true;
    void (async () => {
      const release = hold.begin
        ? await hold.begin()
        : (!hold.beforeChange || (await hold.beforeChange())) && (() => hold.afterChange?.());
      // Closed while the note was still saving: it is held only now, so it is let go now. Without
      // this it stayed held, and saved nothing more until the page was loaded again.
      if (!live) return release ? release() : undefined;
      if (!release) {
        setProblem("Your latest edits could not be saved, so nothing can be moved yet.");
        return;
      }
      letGo.current = release;
      expected.current = savedHash();
      setReady(true);
    })();
    call<{ notes: Row[] }>("notes", { limit: 8 }).then(
      (r) => live && setRecent(r.notes.filter((n) => n.path !== path)),
      () => live && setRecent([]),
    );
    return () => {
      live = false;
      letGo.current();
    };
  }, []);

  useEffect(() => {
    const q = typed.trim();
    if (!q) return setFound(undefined);
    let live = true;
    setFound(undefined);
    call<{ results: SearchResult[] }>("search", { query: q, limit: 12 }).then(
      (r) => {
        if (!live) return;
        const seen = new Set<string>();
        setFound(
          r.results
            .filter(
              (x) =>
                x.path !== path && /\.md$/i.test(x.path) && !seen.has(x.path) && seen.add(x.path),
            )
            .map((x) => ({
              path: x.path,
              title: x.title,
              folder: x.folder,
              ...(x.why === "day" ? { why: "day" as const } : {}),
            })),
        );
        setActive(0);
      },
      () => live && setFound([]),
    );
    return () => {
      live = false;
    };
  }, [typed, path]);

  useEffect(() => {
    if (!target) return;
    // A note to be made has no headings to read, and no hash until it is made.
    if (target.isNew) return setHeads({ hash: "", headings: [] });
    let live = true;
    call<{ hash: string; headings: { level: number; text: string; line: number }[] }>(
      "note headings",
      { note: target.path },
    ).then(
      (r) => live && setHeads(r),
      (e) => live && setProblem(message(e)),
    );
    return () => {
      live = false;
    };
  }, [target]);

  const close = () => {
    onClose();
  };

  // On the page, not inside the note card: a short note's frame clips what spills past its edge,
  // and the list of notes was cut off (27 October 2026). Near the foot of the window the panel
  // slides up until it is in view, but not under the top bar.
  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    el.style.top = `${top}px`;
    const r = el.getBoundingClientRect();
    if (r.bottom > window.innerHeight - 8) {
      const bar = document.querySelector(".topbar")?.getBoundingClientRect().bottom ?? 0;
      const slide = Math.min(r.bottom - (window.innerHeight - 8), r.top - bar - 8);
      if (slide > 0) el.style.top = `${top - slide}px`;
    }
  }, [top]);

  const name = typed.trim();
  // Words that are a day and nothing else (28 October 2026): that day's note is offered first,
  // made under its own name when it is not there yet, as the command bar does.
  const [days, setDays] = useState<{ for: string; rows: Row[] }>();
  useEffect(() => {
    const q = typed.trim();
    if (!q) return setDays(undefined);
    let live = true;
    const t = setTimeout(() => {
      call<{ found: boolean; choices: { date: string; matched: string }[] }>("when read", {
        text: q.slice(0, 200),
      }).then(
        async (r) => {
          const only = r.choices.filter(
            (c) =>
              c.matched.trim().toLowerCase() === q.toLowerCase() && `Daily/${c.date}.md` !== path,
          );
          const rows = await Promise.all(
            only.map(async (c): Promise<Row> => {
              const dayPath = `Daily/${c.date}.md`;
              // Asked of the Daily folder's list, which answers for a day that is not there too.
              const exists = await call<{ days: string[] }>("daily list", {
                month: c.date.slice(0, 7),
              }).then(
                (m) => m.days.includes(c.date),
                () => false,
              );
              return {
                path: dayPath,
                title: c.date,
                folder: "Daily",
                day: { date: c.date, words: c.matched },
                ...(exists ? {} : { isNew: true as const }),
              };
            }),
          );
          if (live) setDays({ for: q, rows });
        },
        () => live && setDays(undefined),
      );
    }, 150);
    return () => {
      live = false;
      clearTimeout(t);
    };
  }, [typed, path]);
  // The day the words name ahead stays first (28 October 2026); daily notes search found on
  // the days they name follow, newest first.
  const dayRows = days && days.for === name ? days.rows : [];
  // A name no note has yet can be made on the way (28 October 2026): the last row.
  const taken = (found ?? []).some(
    (r) => (r.title || titleOf(r.path)).toLowerCase() === name.toLowerCase(),
  );
  const rows: Row[] = name
    ? found
      ? [
          ...dayRows,
          ...found.filter((r) => !dayRows.some((d) => d.path === r.path)),
          ...(taken || dayRows.length
            ? []
            : [{ path: "", title: name, folder: "", isNew: true as const }]),
        ]
      : []
    : (recent ?? []);
  const move = async (accept?: string) => {
    if (!target || !heads) return;
    setBusy(true);
    setProblem(undefined);
    try {
      let to = target.path;
      let targetHash = heads.hash;
      if (target.isNew) {
        // Made now, so cancelling leaves nothing behind. If the move then fails, the new note stays.
        const made = await call<{ path: string; hash: string }>(
          "note new",
          target.day ? { name: target.day.date, folder: "Daily" } : { name: target.title },
        );
        to = made.path;
        targetHash = made.hash;
        setTarget({ path: to, title: target.title, folder: target.folder });
      }
      const r = await call<{
        to: string;
        change: number;
        at: [number, number];
        updated: { links: number }[];
        madePrivate?: true;
      }>("block move", {
        note: path,
        line: block.first,
        to,
        span: `${block.first}-${block.last}`,
        leave,
        ...(expected.current ? { expected: expected.current } : {}),
        targetExpected: targetHash,
        ...(where === "end" ? {} : { underLine: where }),
        ...(accept ? { privacy: "accept", confirm: accept } : {}),
      });
      letGo.current();
      onMoved({
        to: r.to,
        change: r.change,
        at: r.at,
        links: r.updated.reduce((n, u) => n + u.links, 0),
        ...(r.madePrivate ? { madePrivate: true } : {}),
      });
    } catch (e) {
      setBusy(false);
      if (e instanceof CommandFailed && e.code === "privacy_change")
        return setQuestion({
          message: e.message,
          answer: e.data.answer ?? "Move anyway",
          token: e.data.token ?? "",
        });
      setProblem(message(e));
    }
  };

  const pick = (row: Row | undefined) => {
    if (!row) return;
    setTarget(row);
    setWhere("end");
    setQuestion(undefined);
  };

  return createPortal(
    // biome-ignore lint/a11y/noStaticElementInteractions: Escape closes the panel, from anywhere in it
    <div
      ref={box}
      className="trash-confirm folder-confirm block-move-panel"
      style={{ top, left }}
      onKeyDown={(e) => {
        if (e.key === "Escape" && !e.nativeEvent.isComposing) {
          e.preventDefault();
          close();
        }
      }}
    >
      {!target ? (
        <>
          <label className="trash-confirm-text" htmlFor="move-block-to">
            Move to a note. Links to this {block.label.toLowerCase()} follow it.
          </label>
          <input
            id="move-block-to"
            ref={field}
            className="folder-input"
            role="combobox"
            aria-expanded="true"
            aria-controls="move-block-notes"
            aria-autocomplete="list"
            aria-activedescendant={rows[active] ? `move-block-row-${active}` : undefined}
            value={typed}
            placeholder="Type to find a note"
            autoComplete="off"
            spellCheck={false}
            disabled={!ready}
            // biome-ignore lint/a11y/noAutofocus: the panel opened to be typed in
            autoFocus
            onChange={(e) => setTyped(e.target.value)}
            onKeyDown={(e) => {
              if (e.nativeEvent.isComposing) return;
              if (e.key === "ArrowDown" || e.key === "ArrowUp") {
                e.preventDefault();
                const by = e.key === "ArrowDown" ? 1 : -1;
                setActive((a) => Math.max(0, Math.min(rows.length - 1, a + by)));
              }
              if (e.key === "Enter") {
                e.preventDefault();
                pick(rows[active]);
              }
            }}
          />
          <div className="folder-list" role="listbox" id="move-block-notes" aria-label="Notes">
            {!typed.trim() && rows.length ? <p className="folder-section">Recent</p> : null}
            {(typed.trim() ? found : recent) === undefined ? (
              <p className="folder-section">Looking…</p>
            ) : rows.length === 0 ? (
              <p className="folder-section">No notes found.</p>
            ) : null}
            {rows.map((r, i) => (
              <div
                key={r.path}
                id={`move-block-row-${i}`}
                role="option"
                aria-selected={i === active}
                tabIndex={-1}
                className={`folder-row${i === active ? " active" : ""}${r.isNew ? " new" : ""}`}
                onMouseDown={(e) => e.preventDefault()}
                onMouseMove={() => setActive(i)}
                onClick={() => pick(r)}
                onKeyDown={() => {}}
              >
                <span className="folder-row-name">
                  {r.day
                    ? `${cap(r.day.words)} \u00b7 ${dayName(r.path) ?? r.day.date}${r.isNew ? " (not made yet)" : ""}`
                    : r.isNew
                      ? `Make a new note called \u201c${r.title}\u201d`
                      : nameOf(r)}
                </span>
                {r.folder && !dayName(r.path) ? (
                  <span className="folder-row-count">{r.folder}</span>
                ) : null}
              </div>
            ))}
          </div>
          {problem ? <p className="edit-notice">{problem}</p> : null}
          <div className="trash-confirm-actions">
            <button type="button" onClick={close}>
              Cancel
            </button>
          </div>
        </>
      ) : (
        <form
          aria-label={`Move to ${nameOf(target)}`}
          onSubmit={(e) => {
            e.preventDefault();
            if (!question) void move();
          }}
        >
          <p className="trash-confirm-text">
            Move this {block.label.toLowerCase()} to
            {target.isNew && !target.day ? " a new note called" : ""}{" "}
            <strong>{nameOf(target)}</strong>.
          </p>
          <fieldset className="block-move-choice">
            <legend>Where</legend>
            <label>
              <input
                type="radio"
                name="where"
                ref={firstChoice}
                checked={where === "end"}
                onChange={() => setWhere("end")}
              />{" "}
              At the end
            </label>
            {heads?.headings.length ? (
              <label>
                <input
                  type="radio"
                  name="where"
                  checked={where !== "end"}
                  onChange={() => setWhere(heads.headings[0]?.line ?? "end")}
                />{" "}
                Under a heading…
              </label>
            ) : null}
            {where !== "end" && heads ? (
              <select
                className="folder-input"
                aria-label="Under the heading"
                value={where}
                onChange={(e) => {
                  setWhere(Number(e.target.value));
                  setQuestion(undefined);
                }}
              >
                {heads.headings.map((h) => (
                  <option key={h.line} value={h.line}>
                    {`${"  ".repeat(h.level - 1)}${h.text}`}
                    {block.level !== undefined && block.level <= h.level
                      ? " (ends this section)"
                      : ""}
                  </option>
                ))}
              </select>
            ) : null}
          </fieldset>
          <fieldset className="block-move-choice">
            <legend>Leave behind</legend>
            <label>
              <input
                type="radio"
                name="leave"
                checked={leave === "nothing"}
                onChange={() => setLeave("nothing")}
              />{" "}
              Nothing
            </label>
            <label>
              <input
                type="radio"
                name="leave"
                checked={leave === "link"}
                onChange={() => setLeave("link")}
              />{" "}
              A link
            </label>
          </fieldset>
          {question ? (
            <div className="move-question" role="alert">
              <p className="move-question-text">{question.message}</p>
              <div className="trash-confirm-actions">
                <button
                  type="button"
                  ref={answer}
                  className="rename-yes"
                  disabled={busy}
                  onClick={() => void move(question.token)}
                >
                  {question.answer}
                </button>
                <button type="button" onClick={close}>
                  Cancel
                </button>
              </div>
            </div>
          ) : (
            <div className="trash-confirm-actions">
              <button type="submit" className="rename-yes" disabled={busy || !heads || !ready}>
                Move
              </button>
              <button type="button" onClick={close}>
                Cancel
              </button>
            </div>
          )}
          {problem ? <p className="edit-notice">{problem}</p> : null}
        </form>
      )}
    </div>,
    document.body,
  );
}
