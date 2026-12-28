// Remove the examples on Today and in Settings (docs/examples-day0-plan.md, step 4). Both run the
// registry's `examples remove` (rule 3): first with --preview, to say what goes and what stays, then
// for real, then the result with Undo, which is `change undo` of the one change it made. Today's card
// sits in the rail, quiet, only while some example is still as Pompom wrote it: never in the note,
// never taking the focus from it, never moving the place (rules 15 and 16). Before it asks, every
// open editor's typing is saved, so a link just typed keeps what it links (review nit 3).

import { type ReactNode, useCallback, useEffect, useRef, useState } from "react";
import { CommandFailed, call } from "./api.ts";
import {
  anyLeft,
  beforeWords,
  keptLines,
  leftWords,
  noneLeftWords,
  type Removal,
  touchesExamples,
  undoneWords,
} from "./examplesWords.ts";
import { focusPage } from "./focusEditor.ts";
import { saveAllFirst } from "./handover.ts";
import { usePiece } from "./usePiece.ts";

type Phase =
  | { at: "idle" }
  | { at: "asking" }
  | { at: "confirm"; p: Removal }
  | { at: "removing"; p: Removal }
  | { at: "removed"; r: Removal }
  | { at: "undoing"; r: Removal }
  | { at: "undone"; n: number };

const problemOf = (e: unknown) =>
  e instanceof CommandFailed ? e.message : "That did not work just now. Try again.";

const NOT_SAVED = "Your latest words are not saved yet, so nothing was removed. Try again.";
const CLASH = "A note open here has a clash to settle first, so nothing was removed.";
/** Said only when saving first takes a moment, so a quick save never flashes a word. */
const SAVING = "Saving your latest words first…";
const SAVING_AFTER_MS = 400;

/** The flow both places share: what is left, the phase, and its steps. `again` asks anew. */
function useRemoval(on: boolean, again: number) {
  const [left, setLeft] = useState<Removal>();
  const [phase, setPhase] = useState<Phase>({ at: "idle" });
  const [problem, setProblem] = useState<string>();
  const [saving, setSaving] = useState(false);
  const live = useRef(true);
  useEffect(() => {
    live.current = true;
    return () => {
      live.current = false;
    };
  }, []);

  const look = useCallback(async () => {
    try {
      const p = await call<Removal>("examples remove", { preview: true });
      if (live.current) setLeft(p);
      return p;
    } catch {
      return undefined;
    }
  }, []);

  // biome-ignore lint/correctness/useExhaustiveDependencies: again is the signal to look again
  useEffect(() => {
    if (on) void look();
  }, [on, again, look]);

  /** Every open editor's typing saved first; the problem to say when it could not be. */
  const savedFirst = async (): Promise<string | undefined> => {
    const slow = setTimeout(() => live.current && setSaving(true), SAVING_AFTER_MS);
    try {
      const o = await saveAllFirst();
      return o === "saved" ? undefined : o === "conflict" ? CLASH : NOT_SAVED;
    } finally {
      clearTimeout(slow);
      if (live.current) setSaving(false);
    }
  };

  const ask = async () => {
    setProblem(undefined);
    setPhase({ at: "asking" });
    const unsaved = await savedFirst();
    if (unsaved) {
      setProblem(unsaved);
      setPhase({ at: "idle" });
      return;
    }
    try {
      const p = await call<Removal>("examples remove", { preview: true });
      if (!live.current) return;
      setLeft(p);
      setPhase(anyLeft(p) ? { at: "confirm", p } : { at: "idle" });
    } catch (e) {
      setProblem(problemOf(e));
      setPhase({ at: "idle" });
    }
  };

  const remove = async (p: Removal) => {
    setProblem(undefined);
    setPhase({ at: "removing", p });
    // Saved again: words typed while the question was open count too.
    const unsaved = await savedFirst();
    if (unsaved) {
      setProblem(unsaved);
      setPhase({ at: "confirm", p });
      return;
    }
    try {
      const r = await call<Removal>("examples remove", {});
      if (!live.current) return;
      setPhase({ at: "removed", r });
      void look();
    } catch (e) {
      setProblem(problemOf(e));
      setPhase({ at: "confirm", p });
    }
  };

  const undo = async (r: Removal) => {
    if (r.change === null) return;
    setProblem(undefined);
    setPhase({ at: "undoing", r });
    try {
      await call("change undo", { id: r.change });
      // What is left is known before the words show, so the card never blinks away between.
      await look();
      if (!live.current) return;
      setPhase({ at: "undone", n: r.removed.length });
    } catch (e) {
      setProblem(problemOf(e));
      setPhase({ at: "removed", r });
    }
  };

  const close = () => {
    setProblem(undefined);
    setPhase({ at: "idle" });
  };

  return { left, phase, problem, saving, ask, remove, undo, close };
}

/** What goes and what stays, before it acts. */
function Before({ p, className }: { p: Removal; className: string }) {
  const { lines, more } = keptLines(p.kept);
  return (
    <>
      <p className={className}>{beforeWords(p)}</p>
      {lines.length ? (
        <ul className="examples-kept" aria-label="Examples kept">
          {lines.map((l) => (
            <li key={l}>{l}</li>
          ))}
          {more ? <li className="examples-kept-more">{more}</li> : null}
        </ul>
      ) : null}
    </>
  );
}

/**
 * After a press here, the focus goes to the next step's first button, so the keyboard carries on
 * where it was; never when the focus is elsewhere (the note being written in).
 */
function useFocusNext<T extends HTMLElement>(phase: Phase) {
  const box = useRef<T>(null);
  const pressed = useRef(false);
  // biome-ignore lint/correctness/useExhaustiveDependencies: phase is the signal to move it
  useEffect(() => {
    if (!pressed.current) return;
    const el = box.current;
    const active = document.activeElement;
    if (!el || (active && active !== document.body && !el.contains(active))) {
      pressed.current = false;
      return;
    }
    const next = el.querySelector<HTMLButtonElement>("button[data-step]:not(:disabled)");
    if (next) {
      next.focus({ preventScroll: true });
      pressed.current = false;
    }
  }, [phase]);
  return { box, press: () => (pressed.current = true) };
}

/** Today's quiet card in the rail, while some example is still as Pompom wrote it. */
export function ExamplesCard({
  changes,
}: {
  changes: { version: number; last?: { all?: boolean; paths?: string[] } };
}) {
  const on = usePiece("examples-remove");
  // Looked at again only when a change touched the examples, not on every save of the day's note.
  const [again, setAgain] = useState(0);
  const seen = useRef(changes.version);
  useEffect(() => {
    if (seen.current === changes.version) return;
    seen.current = changes.version;
    if (touchesExamples(changes.last)) setAgain((n) => n + 1);
  }, [changes]);
  const { left, phase, problem, saving, ask, remove, undo, close } = useRemoval(on, again);
  const { box, press } = useFocusNext<HTMLElement>(phase);
  if (!on) return null;
  // Shown while some example is left, and through its own steps until they are done with.
  if (phase.at === "idle" && !anyLeft(left)) return null;
  if (phase.at === "undone" && !anyLeft(left) && !problem) return null;

  let body: ReactNode;
  if (phase.at === "confirm" || phase.at === "removing")
    body = (
      <>
        <Before p={phase.p} className="examples-card-text" />
        <div className="needs-card-actions">
          <button
            data-step=""
            type="button"
            className="filing-button"
            disabled={phase.at === "removing"}
            onClick={() => {
              press();
              void remove(phase.p);
            }}
          >
            Remove
          </button>
          <button
            data-step=""
            type="button"
            className="needs-card-not-now"
            disabled={phase.at === "removing"}
            onClick={() => {
              press();
              close();
            }}
          >
            Cancel
          </button>
        </div>
      </>
    );
  else if (phase.at === "removed" || phase.at === "undoing")
    body = (
      <>
        <p className="examples-card-text" role="status">
          {phase.r.said}
        </p>
        <div className="needs-card-actions">
          {phase.r.change !== null ? (
            <button
              data-step=""
              type="button"
              className="filing-secondary"
              disabled={phase.at === "undoing"}
              onClick={() => {
                press();
                void undo(phase.r);
              }}
            >
              Undo
            </button>
          ) : (
            <span />
          )}
          <button
            data-step=""
            type="button"
            className="needs-card-not-now"
            disabled={phase.at === "undoing"}
            onClick={() => {
              // The card stays while some example is left: the keyboard goes on to its button.
              // Otherwise it goes, and the focus goes back to the note, as after other cards.
              if (anyLeft(left)) press();
              else focusPage();
              close();
            }}
          >
            Done
          </button>
        </div>
      </>
    );
  else
    body = (
      <>
        {phase.at === "undone" ? (
          <p className="examples-card-text" role="status">
            {undoneWords(phase.n)}
          </p>
        ) : (
          <p className="examples-card-text">
            The notes in Examples show what Pompom can do. When you have seen enough, remove them in
            one step; any you changed or linked stay.
          </p>
        )}
        <div className="needs-card-actions">
          <button
            data-step=""
            type="button"
            className="filing-secondary"
            disabled={phase.at === "asking"}
            onClick={() => {
              press();
              void ask();
            }}
          >
            Remove the examples
          </button>
        </div>
      </>
    );
  return (
    <section
      ref={box}
      className="filing-card examples-card"
      aria-labelledby="examples-card-heading"
    >
      <h2 id="examples-card-heading" className="rail-title">
        Example notes
      </h2>
      {body}
      {saving ? (
        <p className="examples-card-text" role="status">
          {SAVING}
        </p>
      ) : null}
      {problem ? (
        <p className="examples-card-text examples-problem" role="alert">
          {problem}
        </p>
      ) : null}
    </section>
  );
}

/**
 * Settings' row's body: the same steps, in Settings' own buttons. When none is left it says so
 * plainly, and offers nothing.
 */
export function ExamplesSettings({
  version,
  row,
}: {
  version: number;
  row: (parts: { state: ReactNode; control: ReactNode; more: ReactNode }) => ReactNode;
}) {
  const { left, phase, problem, saving, ask, remove, undo, close } = useRemoval(true, version);
  const { box, press } = useFocusNext<HTMLDivElement>(phase);
  let state: ReactNode = left ? (anyLeft(left) ? leftWords(left) : noneLeftWords(left)) : null;
  let control: ReactNode = null;
  let more: ReactNode = null;
  if (phase.at === "confirm" || phase.at === "removing")
    more = (
      <div className="examples-settings">
        <Before p={phase.p} className="settings-help" />
        <div className="settings-row">
          <button
            data-step=""
            type="button"
            className="settings-button primary"
            disabled={phase.at === "removing"}
            onClick={() => {
              press();
              void remove(phase.p);
            }}
          >
            Remove
          </button>
          <button
            data-step=""
            type="button"
            className="settings-button"
            disabled={phase.at === "removing"}
            onClick={() => {
              press();
              close();
            }}
          >
            Cancel
          </button>
        </div>
      </div>
    );
  else if (phase.at === "removed" || phase.at === "undoing") {
    state = <span role="status">{phase.r.said}</span>;
    more =
      phase.r.change !== null ? (
        <div className="examples-settings">
          <div className="settings-row">
            <button
              data-step=""
              type="button"
              className="settings-button"
              disabled={phase.at === "undoing"}
              onClick={() => {
                press();
                void undo(phase.r);
              }}
            >
              Undo
            </button>
          </div>
        </div>
      ) : null;
  } else {
    if (phase.at === "undone") state = <span role="status">{undoneWords(phase.n)}</span>;
    if (anyLeft(left))
      control = (
        <button
          data-step=""
          type="button"
          className="settings-button"
          disabled={phase.at === "asking"}
          onClick={() => {
            press();
            void ask();
          }}
        >
          Remove the examples
        </button>
      );
  }
  if (saving || problem)
    more = (
      <>
        {more}
        {saving ? (
          <p className="settings-note" role="status">
            {SAVING}
          </p>
        ) : null}
        {problem ? (
          <p className="settings-note" role="alert">
            {problem}
          </p>
        ) : null}
      </>
    );
  // One box round the row, laid out as if it were not there, so the next step's button is found.
  return (
    <div ref={box} className="examples-settings-row">
      {row({ state, control, more })}
    </div>
  );
}
