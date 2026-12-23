// "File my days" on request (docs/night-filing-plan.md, sections 13 and 14, as 0.1 takes them): a
// card on Today's rail. Asked for, Pompom looks through the last 30 days for passages that belong
// in another note, by links, tags and names, and offers them: Echo in N notes, Choose one by one,
// Not now (words, 19 November 2026).
// Each passage stays in its day; the note shows it. Filing is one change, undone as one.

import {
  Fragment,
  type KeyboardEvent,
  type ReactNode,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { CommandFailed, call, type SearchResult } from "./api.ts";
import {
  dayWords,
  type LeftIn,
  leftWords,
  type OutOf,
  passageParts,
  titleOf,
} from "./filingWords.ts";
import { NoteDrawing } from "./icons.tsx";
import { noteHref } from "./route.ts";
import { usePiece } from "./usePiece.ts";

/** Whether night filing is on: a constant until `pompom features` answers it (stream B). */

/** Asked for from the command bar before Today was open: the card looks as soon as it is there. */
let asked = false;
export function requestFileDays() {
  asked = true;
  window.dispatchEvent(new Event("pompom-file-days"));
}

interface Suggestion {
  id: string;
  day: string;
  from: string;
  line: number;
  text: string;
  to: string;
  because: string;
  /** Other notes it could also go into, offered unticked; each has its own id to tick. */
  also: Array<{ id: string; to: string; because: string }>;
  /** Where it will appear in its note (plan item 2). */
  place?: {
    where: "new section" | "top" | "below";
    heading: string;
    newHeading: boolean;
    above?: string;
    below?: string;
  };
  private: boolean;
  /** Found by meaning alone, a Maybe: answered on its own, never by Echo N (filing-meaning-plan, 1). */
  maybe?: true;
  /** A Maybe's evidence: the start of the closest passage in the note it would echo in. */
  evidence?: string;
}
interface Question {
  day: string;
  from: string;
  line: number;
  text: string;
  /** One short reason for all its notes (review, 21 November 2026). */
  because: string;
  choices: Array<{ id: string; to: string; because: string }>;
  private: boolean;
}
interface Plan {
  /** The run that showed these: File all answers this card's suggestions and no others. */
  run: string;
  suggestions: Suggestion[];
  questions: Question[];
  repairs: Array<{ from: string; id: string }>;
  earlier: number;
  /** Paragraphs a note already shows: nothing new for them (bug, 24 November 2026). */
  showing?: number;
  /** A note's name too short to find a home alone, that a paragraph mentions. */
  shortName?: string;
  /** This look also went by meaning. */
  byMeaning?: boolean;
  /** Passages filing by meaning has not read yet (a count, never their words). */
  meaningUnread?: number;
  /** Passages the model failed on when last tried. */
  meaningFailed?: number;
  /** Why reading waits, from `meaning status`, asked only when something is unread. */
  paused?: "writing" | "battery";
  /** Meaning is on but could not look, and why (condition 5, 24 November 2026). */
  meaningMissing?: "file" | "getting" | "damaged" | "reading" | "unreadable";
}
interface Filed {
  /** One for each note a paragraph went into: a paragraph with an Also in is two. */
  filed: Array<{ id: string; to: string; from: string; anchor: string; line?: number }>;
  lapsed: Array<{ id: string; words: string }>;
  waiting: string[];
  change?: number;
}

const PAGE = 20;

/**
 * Where a paragraph will appear in its note, after the note's name (plan item 2): "In Gripper, at
 * the top of Echoes from your daily notes", "a new section at the end", or under its day further down.
 */
function placeWords(place: Suggestion["place"]): string {
  if (!place) return "";
  if (place.where === "new section") return "a new section at the end";
  if (place.where === "top") return "at the top of Echoes from your daily notes";
  return "under its day in Echoes from your daily notes";
}

/**
 * The place words, and on hover or focus a small preview of the section's head with the paragraph
 * drawn in place, blue and dashed until shown (plan item 2). Only dates and the paragraph's own
 * words, both already on the card: nothing more of the note is shown.
 */
function Place({ s, place }: { s: Suggestion; place: NonNullable<Suggestion["place"]> }) {
  const [open, show] = useState(false);
  const id = `filing-place-${s.id}`;
  // One preview at a time: the focus on one place and the pointer on another never show two.
  const setOpen = (v: boolean | ((o: boolean) => boolean)) => {
    const next = typeof v === "function" ? v(open) : v;
    if (next && !open) window.dispatchEvent(new CustomEvent("pompom-filing-place", { detail: id }));
    show(next);
  };
  useEffect(() => {
    const other = (e: Event) => {
      if ((e as CustomEvent<string>).detail !== id) show(false);
    };
    window.addEventListener("pompom-filing-place", other);
    return () => window.removeEventListener("pompom-filing-place", other);
  }, [id]);
  // Escape closes it whether the pointer or the focus opened it (Sonnet review).
  useEffect(() => {
    if (!open) return;
    const esc = (e: globalThis.KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.stopPropagation();
      show(false);
    };
    window.addEventListener("keydown", esc, true);
    return () => window.removeEventListener("keydown", esc, true);
  }, [open]);
  return (
    <span className="filing-place-wrap">
      {/* biome-ignore lint/a11y/useSemanticElements: a button never breaks inside a line, and these words wrap with their sentence; it takes the focus and the keys as a button does */}
      <span
        role="button"
        tabIndex={0}
        className="filing-place"
        aria-describedby={open ? id : undefined}
        aria-expanded={open}
        onMouseEnter={() => setOpen(true)}
        // The pointer leaving keeps a preview the focus holds open.
        onMouseLeave={(e) => {
          if (document.activeElement !== e.currentTarget) setOpen(false);
        }}
        onFocus={() => setOpen(true)}
        onBlur={() => setOpen(false)}
        // A click opens it: the pointer already did, so a toggle would close what it pointed at.
        onClick={() => setOpen(true)}
        onKeyDown={(e) => {
          if (e.key === "Enter" || e.key === " ") {
            e.preventDefault();
            e.stopPropagation();
            setOpen((o) => !o);
          }
        }}
      >
        {placeWords(place)}
      </span>
      {open ? (
        <span className="filing-preview" role="tooltip" id={id}>
          <span className="filing-preview-note">{titleOf(s.to)}</span>
          <span
            className={
              place.where === "new section"
                ? "filing-preview-section is-new"
                : "filing-preview-section"
            }
          >
            Echoes from your daily notes
          </span>
          {place.above ? <span className="filing-preview-day is-faint">{place.above}</span> : null}
          {place.above ? <span className="filing-preview-more">…</span> : null}
          <span className={place.newHeading ? "filing-preview-day is-new" : "filing-preview-day"}>
            {place.heading}
          </span>
          {!place.newHeading ? <span className="filing-preview-more">…</span> : null}
          <span className="filing-preview-entry">{passageWords(s.text)}</span>
          {place.below ? <span className="filing-preview-day is-faint">{place.below}</span> : null}
        </span>
      ) : null}
    </span>
  );
}

/** A paragraph's words as you read them: [[links]] and embeds as the notes' names, not brackets. */
function passageWords(text: string): ReactNode[] {
  return passageParts(text).map((p, i) =>
    p.link ? (
      // biome-ignore lint/suspicious/noArrayIndexKey: the parts of one paragraph, in order, never reordered
      <span key={i} className="filing-passage-link">
        {p.text}
      </span>
    ) : (
      p.text
    ),
  );
}

/** A day as the card names it: Today, Yesterday, else "Tue 17 Nov" (review, 21 November 2026). */
const weekday = (day: string) => dayWords(day);
/** The local date of a time, as YYYY-MM-DD. */
const localDay = (at: number) => {
  const d = new Date(at);
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
};
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
/** A note's title on a small button: long ones end in an ellipsis, the whole title in its label. */
const shortTitle = (t: string) => {
  // By characters, never half an emoji; a Chinese character counts as two, as wide as it is.
  const chars = Array.from(t);
  let width = 0;
  let cut = chars.length;
  for (let i = 0; i < chars.length; i++) {
    width += /[\u2e80-\u9fff\uac00-\ud7af\uf900-\ufaff\uff00-\uffef]/.test(chars[i] as string)
      ? 2
      : 1;
    if (width > 24) {
      cut = i;
      break;
    }
  }
  return cut < chars.length
    ? `${chars
        .slice(0, Math.max(1, cut - 1))
        .join("")
        .trimEnd()}…`
    : t;
};
/** What was shown, and that the words stay where they were written (19 November 2026). */

/** "from this week" when every paragraph is from the last 7 days, else "from the last 30 days". */
function windowWords(days: string[]): string {
  const now = new Date();
  const week = localDay(new Date(now.getFullYear(), now.getMonth(), now.getDate() - 6).getTime());
  return days.every((d) => d >= week) ? "from this week" : "from the last 30 days";
}

/** The plan without the passages these answers settled: a suggestion, or a question's choice. */
function answered(plan: Plan, gone: Set<string>): Plan {
  return {
    ...plan,
    suggestions: plan.suggestions.filter(
      (s) => !gone.has(s.id) && !s.also.some((a) => gone.has(a.id)),
    ),
    questions: plan.questions.filter((q) => !q.choices.some((c) => gone.has(c.id))),
  };
}

type State =
  | { kind: "idle" }
  | { kind: "looking" }
  | {
      kind: "shown";
      plan: Plan;
      open: boolean;
      page: number;
      /** Every answer this pass of the card has echoed so far, oldest first: one Undo takes all. */
      pass?: Filed[] | undefined;
      /** Echo N was pressed and Maybes are left: the card says what the pass did, with Undo. */
      afterAll?: boolean;
    }
  | {
      kind: "waiting";
      plan: Plan;
      notes: string[];
      ids: string[] | "all";
      /** The retries stopped (one failed, or the notes stayed unsaved): asked again by hand. */
      stuck?: { again: () => void };
    }
  | {
      kind: "filed";
      pass: Filed[];
      undone?: boolean;
      /** The entries Undo left, each with its note and why (core's `left`). */
      left?: LeftIn[];
      /** The notes Undo took an echo out of. */
      removed?: OutOf[];
    };

/** Everything one pass of the card echoed (Claude review: every answer, not the last two). */
const allFiled = (pass: Filed[]) => pass.flatMap((r) => r.filed);
/** Whether a pass made any change Undo can take out. */
const undoable = (pass: Filed[]) => pass.some((r) => r.change !== undefined);

export function FilingCard() {
  const on = usePiece("night-filing");
  const [state, setState] = useState<State>({ kind: "idle" });
  const [problem, setProblem] = useState<string>();
  // Bumped after each filing or undo, so the foot's last 7 days reads again.
  const [changes, setChanges] = useState(0);
  const retry = useRef<number | undefined>(undefined);
  useEffect(() => () => window.clearTimeout(retry.current), []);
  // One answer at a time: a second press while one is out would build its pass from the same old
  // state and drop the first from the card and its Undo (Codex review, round 3).
  const busy = useRef(false);
  // Shown too: the card's answers are disabled while one is out, so a click waits rather than
  // being lost (a key pressed meanwhile is ignored by the ref).
  const [pending, setPending] = useState(false);
  const setBusy = useCallback((b: boolean) => {
    busy.current = b;
    setPending(b);
  }, []);
  // The changes this card has taken out, so an Undo that failed partway starts where it stopped,
  // never again at one core already undid (Codex review, round 3).
  const undoneChanges = useRef(new Set<number>());
  // What core left in each change taken out (the user wrote around it), kept by change, so a retry after a
  // failure still says it (Codex recheck, round 3).
  const leftIn = useRef(new Map<number, LeftIn[]>());
  const removedFrom = useRef(new Map<number, OutOf[]>());
  // The card's own turn: Done, Close or another look starts a new one, and an answer still out
  // from the old turn is then not drawn over it (Codex recheck, round 3).
  const turn = useRef(0);
  const leave = useCallback(() => {
    turn.current++;
    window.clearTimeout(retry.current);
    setBusy(false);
    setState({ kind: "idle" });
  }, [setBusy]);

  const look = useCallback(() => {
    const mine = ++turn.current;
    window.clearTimeout(retry.current);
    setBusy(false);
    setProblem(undefined);
    setState({ kind: "looking" });
    call<Plan>("file run", {})
      .then(async (plan) => {
        // Something not read for meaning yet: say why reading waits, when it does. Never blocks.
        if (!plan.meaningUnread) return plan;
        const st = await call<{ paused?: "writing" | "battery" }>("meaning status", {}).catch(
          () => undefined,
        );
        return st?.paused ? { ...plan, paused: st.paused } : plan;
      })
      .then(
        (plan) => {
          // A newer look, Done or Close since: this answer is old (Codex follow-up).
          if (mine === turn.current) setState({ kind: "shown", plan, open: false, page: 1 });
        },
        (e: Error) => {
          if (mine !== turn.current) return;
          setProblem(e.message);
          setState({ kind: "idle" });
        },
      );
  }, [setBusy]);

  // The command bar's "File my days" opens the card at once.
  useEffect(() => {
    const open = () => {
      asked = false;
      look();
    };
    if (asked) open();
    window.addEventListener("pompom-file-days", open);
    return () => window.removeEventListener("pompom-file-days", open);
  }, [look]);

  const file = useCallback(
    (
      plan: Plan,
      ids: string[] | "all",
      tries = 0,
      to?: string,
      pass: Filed[] = [],
      afterAll = false,
    ) => {
      if (busy.current && tries === 0) return;
      setBusy(true);
      setProblem(undefined);
      const mine = turn.current;
      const again = () => file(plan, ids, 0, to, pass, afterAll);
      const asked =
        to !== undefined
          ? call<Filed>("file to", { id: (ids as string[])[0], note: to })
          : call<Filed>("file accept", ids === "all" ? { all: true, run: plan.run } : { ids });
      asked.then(
        (r) => {
          // The card moved on (Done, or another look): what this answer did shows in the foot.
          if (mine !== turn.current) {
            if (r.change !== undefined) setChanges((n) => n + 1);
            return;
          }
          if (r.waiting.length) {
            // A note it would write holds unsaved typing: filed when that is saved, never before.
            if (tries < 90) {
              setState({ kind: "waiting", plan, notes: r.waiting, ids });
              retry.current = window.setTimeout(
                () => file(plan, ids, tries + 1, to, pass, afterAll),
                2000,
              );
            } else {
              // Three minutes unsaved: the card stops promising and offers Try again (Codex, round 3).
              setBusy(false);
              setState({ kind: "waiting", plan, notes: r.waiting, ids, stuck: { again } });
            }
            return;
          }
          setBusy(false);
          if (r.change !== undefined) setChanges((n) => n + 1);
          const gone = new Set([
            ...r.filed.map((f) => f.id),
            ...r.lapsed.map((l) => l.id),
            ...(ids === "all" ? [] : ids),
          ]);
          const rest = answered(plan, gone);
          const maybes = rest.suggestions.filter((s) => s.maybe);
          const lapsed = () => {
            if (r.lapsed.length)
              setProblem(`Not echoed: ${r.lapsed[0]?.words}. Look again to see it as it is now.`);
          };
          const now = [...pass, r];
          if (ids === "all" && maybes.length) {
            // Echo N never takes a Maybe: the card stays open on them (filing-meaning-plan, 1).
            setState({
              kind: "shown",
              plan: { ...rest, suggestions: maybes, questions: [] },
              open: true,
              page: 1,
              pass: now,
              afterAll: true,
            });
            lapsed();
          } else if (ids === "all" || rest.suggestions.length + rest.questions.length === 0)
            setState({ kind: "filed", pass: now });
          else {
            // One filed from the list: the rest stay to be answered (Echo N's line too, if there).
            setState({ kind: "shown", plan: rest, open: true, page: 1, pass: now, afterAll });
            lapsed();
          }
        },
        (e: Error) => {
          if (mine !== turn.current) return;
          setBusy(false);
          setProblem(e instanceof CommandFailed ? e.message : "That did not work. Try again.");
          // A retry while waiting failed: nothing will retry by itself, so the card says so with
          // Try again and Done, never a promise left standing (Codex review, round 3).
          setState((s) => (s.kind === "waiting" ? { ...s, stuck: { again } } : s));
        },
      );
    },
    [setBusy],
  );

  // A tie is kept by each of its choices, so neither note offers it again (20 November 2026).
  // One that is no longer among those shown (it lapsed) counts as kept, so a tie never sticks.
  const keep = (plan: Plan, ids: string[], pass: Filed[] = [], afterAll = false) => {
    if (busy.current) return;
    setBusy(true);
    setProblem(undefined);
    const mine = turn.current;
    return Promise.allSettled(ids.map((id) => call("file keep", { id }))).then((all) => {
      if (mine !== turn.current) return;
      setBusy(false);
      const failed = all.flatMap((r) =>
        r.status === "rejected" &&
        !(r.reason instanceof CommandFailed && r.reason.code === "not_found")
          ? [r.reason as Error]
          : [],
      );
      if (failed.length === ids.length) return setProblem(failed[0]?.message);
      const rest = answered(plan, new Set(ids));
      // The last Maybe after Echo N answered: the card says what Echo N did, with Undo.
      // The last one answered: whatever the pass echoed is said, with its one Undo (Claude review).
      if (pass.length && rest.suggestions.length + rest.questions.length === 0)
        setState({ kind: "filed", pass });
      else setState({ kind: "shown", plan: rest, open: true, page: 1, pass, afterAll });
      if (failed.length) setProblem(failed[0]?.message);
    });
  };

  /**
   * Takes out each change the pass made, the newest first: what the card showed, as one Undo. Each
   * change taken out is remembered, so a retry after a failure goes on from where it stopped; what
   * core left because the user wrote around it is said, as the foot says it (Codex review, round 3).
   */
  const undo = (pass: Filed[], tries = 0, first = true, mine = turn.current) => {
    if (mine !== turn.current) return;
    if (first) {
      if (busy.current) return;
      setBusy(true);
      setProblem(undefined);
    }
    // The newest change not yet taken out, each in turn, until the whole pass is out.
    const next = pass
      .filter((r) => r.change !== undefined && !undoneChanges.current.has(r.change))
      .at(-1);
    if (next?.change === undefined) {
      setBusy(false);
      const kept = pass.flatMap((r) =>
        r.change === undefined ? [] : (leftIn.current.get(r.change) ?? []),
      );
      return setState({
        kind: "filed",
        pass,
        undone: true,
        ...(kept.length ? { left: kept } : {}),
        removed: pass.flatMap((r) => removedFrom.current.get(r.change ?? -1) ?? []),
      });
    }
    const change = next.change;
    call<{ waiting?: string[]; left?: LeftIn[]; removed?: OutOf[] }>("file undo", {
      change,
    }).then(
      (r) => {
        if (mine !== turn.current) {
          setChanges((n) => n + 1);
          return;
        }
        // A note it would write holds unsaved typing: undone once that is saved.
        if (r.waiting?.length) {
          if (tries < 90)
            retry.current = window.setTimeout(() => undo(pass, tries + 1, false, mine), 2000);
          else {
            setBusy(false);
            setProblem(
              `${r.waiting.map(titleOf).join(" and ")} still ${r.waiting.length === 1 ? "has" : "have"} words not saved. Undo again once saved.`,
            );
          }
          return;
        }
        undoneChanges.current.add(change);
        if (r.left?.length) leftIn.current.set(change, r.left);
        if (r.removed) removedFrom.current.set(change, r.removed);
        setChanges((n) => n + 1);
        undo(pass, 0, false, mine);
      },
      (e: Error) => {
        if (mine !== turn.current) return;
        // Already taken out (by the foot's Undo, or a step before a failure): go on with the rest.
        // Core says so only once it is out; one held part way is a conflict (Codex recheck, round 3).
        if (e instanceof CommandFailed && e.code === "not_found") {
          undoneChanges.current.add(change);
          return undo(pass, 0, false, mine);
        }
        setBusy(false);
        setProblem(e.message);
      },
    );
  };

  if (!on) return null;

  return (
    <section className="filing-card" aria-labelledby="filing-heading">
      <h2 id="filing-heading" className="rail-title">
        Echoes
      </h2>
      {state.kind === "idle" ? (
        <>
          {/* 22 November 2026, through Desk: "yes" to these words, not the site's line ("day"
              is vague in the app, and "each paragraph" reads as if every one is echoed). */}
          <p className="filing-lead">
            Write in your daily notes. When a paragraph belongs in another note, Pompom suggests
            echoing it there.
          </p>
          <button type="button" className="filing-button" onClick={look}>
            Suggest echoes
          </button>
        </>
      ) : null}
      {state.kind === "looking" ? <p className="filing-lead">Looking through your days…</p> : null}
      {state.kind === "shown" ? (
        <fieldset className="filing-fieldset" disabled={pending} aria-busy={pending}>
          <Shown
            plan={state.plan}
            open={state.open}
            page={state.page}
            pass={state.afterAll ? state.pass : undefined}
            onUndo={() => undo(state.pass ?? [])}
            onLookAgain={look}
            onFileAll={() => file(state.plan, "all", 0, undefined, state.pass, state.afterAll)}
            onFile={(ids) => file(state.plan, ids, 0, undefined, state.pass, state.afterAll)}
            onFileTo={(id, to) => file(state.plan, [id], 0, to, state.pass, state.afterAll)}
            onKeep={(ids) => keep(state.plan, ids, state.pass, state.afterAll)}
            onOpen={() => setState({ ...state, open: !state.open })}
            onMore={() => setState({ ...state, page: state.page + 1 })}
            onClose={leave}
          />
        </fieldset>
      ) : null}
      {state.kind === "waiting" && !state.stuck ? (
        <p className="filing-lead" role="status">
          {state.notes.map(titleOf).join(" and ")} {state.notes.length === 1 ? "has" : "have"} words
          not yet saved; echoed as soon as {state.notes.length === 1 ? "it is" : "they are"}.
        </p>
      ) : null}
      {state.kind === "waiting" && state.stuck ? (
        <p className="filing-lead" role="status">
          Not echoed yet: {state.notes.map(titleOf).join(" and ")}{" "}
          {state.notes.length === 1 ? "has" : "have"} words not saved.{" "}
          <button
            type="button"
            className="filing-link"
            disabled={pending}
            onClick={state.stuck.again}
          >
            Try again
          </button>{" "}
          <button type="button" className="filing-link" disabled={pending} onClick={leave}>
            Done
          </button>
        </p>
      ) : null}
      {state.kind === "filed" ? (
        <p className="filing-lead" role="status">
          {state.undone && leftWords(state.left ?? [], state.removed) ? (
            `${leftWords(state.left ?? [], state.removed)}${state.left?.length && state.removed?.length ? " The rest is taken out again." : ""}`
          ) : state.undone ? (
            "Taken out again. Your days are as you wrote them."
          ) : allFiled(state.pass).length ? (
            <ShownIn filed={allFiled(state.pass)} />
          ) : (
            "Nothing was echoed: the notes changed since. Look again."
          )}{" "}
          {!state.undone && undoable(state.pass) ? (
            <button
              type="button"
              className="filing-link"
              disabled={pending}
              onClick={() => undo(state.pass)}
            >
              Undo
            </button>
          ) : null}{" "}
          <button type="button" className="filing-link" disabled={pending} onClick={leave}>
            Done
          </button>
        </p>
      ) : null}
      {problem ? (
        <p className="filing-problem" role="alert">
          {problem}
        </p>
      ) : null}
      {state.kind === "idle" || state.kind === "filed" ? <LastWeek changes={changes} /> : null}
    </section>
  );
}

/** What Echo N did, said while the Maybes it left wait: "3 paragraphs now echo in 2 notes." */
function doneWords(filed: Filed["filed"]): string {
  const n = new Set(filed.map((f) => `${f.from}#${f.anchor}`)).size;
  const notes = new Set(filed.map((f) => f.to)).size;
  return `${plural(n, "paragraph")} now ${n === 1 ? "echoes" : "echo"} in ${plural(notes, "note")}.`;
}

/** What the card says of the passages meaning has not read yet, if any (filing-meaning-plan, 1). */
function unreadWords(plan: Plan): string | undefined {
  const failed = plan.meaningFailed ?? 0;
  if (failed > 0) return `Meaning could not read ${plural(failed, "passage")}.`;
  const n = plan.meaningUnread ?? 0;
  if (n <= 0) return undefined;
  const why =
    plan.paused === "writing"
      ? "; reading waits while you write"
      : plan.paused === "battery"
        ? "; reading waits until this computer is plugged in"
        : "";
  return `${plural(n, "passage")} ${n === 1 ? "is" : "are"} still to be read for meaning${why}.`;
}

/**
 * Why echoes by meaning could not look, said plainly, never a silent nothing (condition 5,
 * 24 November 2026): the model not here (Get it), downloading, damaged, or the notes not read yet.
 */
function missingWords(m: NonNullable<Plan["meaningMissing"]>): string {
  if (m === "file")
    return "Echoes by meaning need the meaning model on this computer, a one-time download.";
  if (m === "getting")
    return "The meaning model is downloading; echoes by meaning start once your notes are read.";
  if (m === "damaged") return "The meaning model on this computer is damaged.";

  if (m === "unreadable") return "Pompom could not open what it knows of your notes' meaning.";
  return "Pompom is still reading your notes for meaning; echoes by meaning start when it has.";
}

/** The card's lines about meaning: what is still to be read, or why meaning could not look. */
function MeaningLines(p: { plan: Plan; onLookAgain: () => void }) {
  const [asked, setAsked] = useState<"getting" | "failed">();
  const missing = p.plan.meaningMissing;
  const unread = unreadWords(p.plan);
  if (missing) {
    const get = missing === "file" || missing === "damaged";
    return (
      <p className="filing-why filing-unread" role="status">
        {asked === "getting" ? missingWords("getting") : missingWords(missing)}{" "}
        {asked === "failed" ? "Pompom couldn't start the download. " : ""}
        {get && asked !== "getting" ? (
          <button
            type="button"
            className="filing-link"
            onClick={() =>
              void call("meaning get", {}).then(
                () => setAsked("getting"),
                () => setAsked("failed"),
              )
            }
          >
            {missing === "damaged" || asked === "failed" ? "Get it again" : "Get it"}
          </button>
        ) : null}
        {missing === "reading" || missing === "unreadable" ? (
          <button type="button" className="filing-link" onClick={p.onLookAgain}>
            Look again
          </button>
        ) : null}
      </p>
    );
  }
  if (!unread) return null;
  return (
    <p className="filing-why filing-unread" role="status">
      {unread}{" "}
      <button type="button" className="filing-link" onClick={p.onLookAgain}>
        Look again
      </button>
    </p>
  );
}

function Shown(p: {
  plan: Plan;
  open: boolean;
  page: number;
  /** After Echo N: what the pass has echoed so far, with Undo, above the Maybes still waiting. */
  pass?: Filed[] | undefined;
  onUndo: () => void;
  onLookAgain: () => void;
  onFileAll: () => void;
  onFile: (ids: string[]) => void;
  onFileTo: (id: string, to: string) => void;
  onKeep: (ids: string[]) => void;
  onOpen: () => void;
  onMore: () => void;
  onClose: () => void;
}) {
  const { plan } = p;
  const sure = plan.suggestions.filter((s) => !s.maybe);
  const maybes = plan.suggestions.filter((s) => s.maybe);
  const notes = new Set(sure.map((s) => s.to)).size;
  const n = sure.length;
  const asks = plan.questions.length;
  const m = maybes.length;
  const shown = sure.slice(0, PAGE * p.page);
  // A row answered by its key: the focus goes to the row now in its place, so the keys go on.
  const listRef = useRef<HTMLOListElement>(null);
  const refocus = useRef<Refocus | undefined>(undefined);
  const rowsNow = shown.length + plan.questions.length + m;
  useEffect(() => {
    const at = refocus.current;
    if (at === undefined) return;
    refocus.current = undefined;
    // Only the answered row leaving moves the focus: Show more, or an answer that failed and a
    // later change, leaves it where the user put it (Claude's review).
    if (rowsNow === 0 || rowsNow >= at.rows) return;
    const rows = listRef.current?.querySelectorAll<HTMLElement>("li.filing-item");
    if (!rows?.length) return;
    rows[Math.min(at.index, rows.length - 1)]?.focus();
  }, [rowsNow]);
  if (n === 0 && asks === 0 && m === 0)
    return (
      <>
        {/* Why nothing came, and what to try (a friend's feedback; yes, 13 November 2026). */}
        {/* What this look saw, so a second look never reads as if it saw nothing (24 November 2026). */}
        <p className="filing-lead">
          {plan.showing ? "Nothing new to echo." : "Nothing to echo yet."}
        </p>
        {plan.showing ? (
          <p className="filing-lead filing-why">
            {plural(plan.showing, "paragraph")}{" "}
            {plan.showing === 1 ? "already echoes in its note." : "already echo in their notes."}
          </p>
        ) : null}
        <p className="filing-lead filing-why">
          {/* What this look did: with filing by meaning on, it said so too (20 November 2026). */}
          {plan.byMeaning
            ? "Pompom looks for a link, a tag, another note's name, or a note close in meaning to what you write, so it finds more as your notes grow."
            : "Pompom looks for a link, a tag or another note's name in what you write, so it finds more as your notes grow."}{" "}
          {plan.shortName
            ? `A short name like ${plan.shortName} needs a link: [[${plan.shortName}]].`
            : "Try linking a paragraph to a note with [[ ]]."}
        </p>
        <MeaningLines plan={plan} onLookAgain={p.onLookAgain} />
        <button type="button" className="filing-link" onClick={p.onClose}>
          Done
        </button>
      </>
    );
  // One line for the whole card, ties counted in it (review, 21 November 2026).
  const days = [...plan.suggestions.map((s) => s.day), ...plan.questions.map((q) => q.day)];
  const done = p.pass;
  return (
    <div className="filing-offer">
      {done ? (
        // Echo N answered, Maybes left: what it did, with Undo, and what still waits.
        <p className="filing-summary" role="status">
          {allFiled(done).length
            ? doneWords(allFiled(done))
            : "Nothing was echoed: the notes changed since."}{" "}
          {undoable(done) ? (
            <button type="button" className="filing-link" onClick={p.onUndo}>
              Undo
            </button>
          ) : null}
          <span className="filing-maybes-left">
            {/* Named as the list names them, so the count needs no explaining (4 December 2026). */}
            {m} found by meaning still {m === 1 ? "waits" : "wait"} for you.
          </span>
        </p>
      ) : (
        // Maybes counted apart: never in Echo N (filing-meaning-plan, section 1).
        <p className="filing-summary">
          {n + asks
            ? `${plural(n + asks, "paragraph")} ${windowWords(days)} could echo in your notes${m ? ` · ${m} more by meaning` : ""}`
            : `${plural(m, "paragraph")} ${windowWords(days)} might echo in your notes, found by meaning`}
        </p>
      )}
      <div className="filing-actions">
        {n ? (
          // Each sure suggestion, one change; ties are never in it (the review, item 3).
          <button
            type="button"
            className="filing-button"
            onClick={p.onFileAll}
            title={`Echo in ${plural(notes, "note")}, one change`}
          >
            Echo {n} in {n === 1 ? "its note" : "their notes"}
          </button>
        ) : null}
        <button
          type="button"
          className={n ? "filing-secondary" : "filing-button"}
          aria-expanded={p.open}
          onClick={p.onOpen}
        >
          {/* Open, it says how to put the list away (20 November 2026). */}
          {p.open ? "Hide the list" : n ? "Choose one by one" : "Choose for each"}
        </button>
        {/* Not now and Hide the list never side by side (the review, item 4). Not now becomes
            Ask me tomorrow when it keeps the card away until midnight (plan item 1). */}
        {p.open ? null : (
          <button type="button" className="filing-secondary" onClick={p.onClose}>
            Not now
          </button>
        )}
      </div>
      {p.open ? (
        <ol className="filing-list" ref={listRef} onKeyDown={(e) => listKeys(e, refocus)}>
          {shown.map((s) => (
            <Item key={s.id} s={s} onFile={p.onFile} onFileTo={p.onFileTo} onKeep={p.onKeep} />
          ))}
          {shown.length < n ? (
            <li>
              <button type="button" className="filing-link" onClick={p.onMore}>
                Show {Math.min(PAGE, n - shown.length)} more
              </button>
            </li>
          ) : null}
          {asks ? (
            <li className="filing-ties-head">
              {/* With sure ones above, the ties are named; alone, the count line has said it. */}
              {n ? (
                <span>{plural(asks, "paragraph")} could go in more than one note</span>
              ) : (
                <span />
              )}
              {/* A button with its count, one change and one Undo (the review, item 6); a single
                  tie has its own row's button. */}
              {asks > 1 ? (
                <button
                  type="button"
                  className="filing-small"
                  title="Echo each in all its notes, one change"
                  onClick={() =>
                    p.onFile(plan.questions.flatMap((q) => q.choices.map((c) => c.id)))
                  }
                >
                  Echo all {asks}
                </button>
              ) : null}
            </li>
          ) : null}
          {plan.questions.map((q) => (
            <Tie
              key={q.choices[0]?.id}
              q={q}
              onFile={p.onFile}
              onFileTo={p.onFileTo}
              onKeep={p.onKeep}
            />
          ))}
          {m ? (
            <li className="filing-maybes-head">
              <h3 className="filing-maybe-title">Maybe · found by meaning</h3>
            </li>
          ) : null}
          {maybes.map((s) => (
            <MaybeItem key={s.id} s={s} onFile={p.onFile} onKeep={p.onKeep} />
          ))}
        </ol>
      ) : null}
      <MeaningLines plan={plan} onLookAgain={p.onLookAgain} />
    </div>
  );
}

/**
 * A Maybe (filing-meaning-plan, section 1): found by meaning alone, so it says what in the note it
 * is close to, and is answered on its own: Echo in the note, or Keep it only here, which puts meaning
 * away for this paragraph until its words change (core's answer).
 */
function MaybeItem(p: {
  s: Suggestion;
  onFile: (ids: string[]) => void;
  onKeep: (ids: string[]) => void;
}) {
  const { s } = p;
  const label = `Echo in ${titleOf(s.to)}`;
  return (
    // biome-ignore lint/a11y/noNoninteractiveTabindex: a row the keys act on (plan item 6)
    <li className="filing-item filing-maybe" tabIndex={0} aria-keyshortcuts="E K">
      <Passage text={s.text} />
      <p className="filing-where">
        In{" "}
        <a className="filing-target" href={noteHref(s.to)}>
          {titleOf(s.to)}
        </a>{" "}
        · from{" "}
        <a className="filing-day" href={noteHref(s.from)}>
          {weekday(s.day)}
        </a>
        {s.private ? " · private" : ""}
      </p>
      {s.evidence ? (
        <p className="filing-why">
          Close to what you wrote there: <q className="filing-evidence">{s.evidence}</q>
        </p>
      ) : null}
      <div className="filing-row-actions">
        <button
          type="button"
          className="filing-small"
          aria-label={label}
          title={`${label} (E)`}
          data-key="e"
          aria-keyshortcuts="E"
          onClick={() => p.onFile([s.id])}
        >
          Echo in {shortTitle(titleOf(s.to))}
        </button>
        <button
          type="button"
          className="filing-small"
          title="Keep it only here (K)"
          data-key="k"
          aria-keyshortcuts="K"
          onClick={() => p.onKeep([s.id])}
        >
          Keep it only here
        </button>
      </div>
    </li>
  );
}

interface Filing {
  change: number;
  at: number;
  days: string[];
  notes: string[];
  /** Of `notes`, those that lead nowhere: gone, or not known which. Named, with no link. */
  lost?: string[];
  paragraphs: number;
  first?: string;
  private: boolean;
}
type RowNote = { kind: "left"; words: string } | { kind: "waiting"; notes: string[] };

/**
 * Undo that stays (plan item 5): at the card's foot, a small grey label, "Echoed in the last 7 days
 * · 3", over a quiet list always shown (22 November 2026, through Desk: "yes, go with your
 * suggestion"): one row for each change as it was made, two lines each. First the note it went to,
 * in ink, a link that opens it, with the day and time and Undo grey on the right; under it the words
 * echoed, grey, on one line. Undo undoes exactly that change and keeps everything written since.
 * Five rows, then "Show N more".
 */
const FOOT_ROWS = 5;
/**
 * Whether the list under "Echoed in the last 7 days" is open, remembered for this viewer (23
 * November 2026: it opened and could not be folded). Open unless folded before.
 */
const FOOT_OPEN = "pompom.echoes.foot";
function footOpen(): boolean {
  try {
    return localStorage.getItem(FOOT_OPEN) !== "0";
  } catch {
    return true;
  }
}
function LastWeek({ changes }: { changes: number }) {
  const [filings, setFilings] = useState<Filing[]>([]);
  const [all, setAll] = useState(false);
  const [open, setOpen] = useState(footOpen);
  const fold = () =>
    setOpen((was) => {
      try {
        localStorage.setItem(FOOT_OPEN, was ? "0" : "1");
      } catch {
        // Not remembered: it opens next time.
      }
      return !was;
    });
  const [notes, setNotes] = useState<Record<number, RowNote>>({});
  const [problem, setProblem] = useState<string>();
  const [read, setRead] = useState(0);
  // One timer for each waiting row, all cleared when the foot goes (Claude's review).
  const retries = useRef(new Map<number, number>());
  useEffect(() => {
    const timers = retries.current;
    return () => {
      for (const t of timers.values()) window.clearTimeout(t);
    };
  }, []);
  // biome-ignore lint/correctness/useExhaustiveDependencies: read again after each change
  useEffect(() => {
    let live = true;
    call<{ filed: Filing[] }>("file list", {}).then(
      (r) => live && setFilings(r.filed),
      () => undefined,
    );
    return () => {
      live = false;
    };
  }, [changes, read]);
  const undo = (f: Filing, tries = 0) => {
    setProblem(undefined);
    call<{ left: LeftIn[]; removed: OutOf[]; waiting?: string[] }>("file undo", {
      change: f.change,
    }).then(
      (r) => {
        if (r.waiting?.length) {
          setNotes((n) => ({ ...n, [f.change]: { kind: "waiting", notes: r.waiting ?? [] } }));
          if (tries < 90)
            retries.current.set(
              f.change,
              window.setTimeout(() => undo(f, tries + 1), 2000),
            );
          else setNotes(({ [f.change]: _, ...n }) => n);
          return;
        }
        retries.current.delete(f.change);
        const words = leftWords(r.left, r.removed);
        if (words) setNotes((n) => ({ ...n, [f.change]: { kind: "left", words } }));
        else setNotes(({ [f.change]: _, ...n }) => n);
        setRead((x) => x + 1);
      },
      (e: Error) => {
        // A row left waiting would have no Undo and nothing trying again.
        retries.current.delete(f.change);
        setNotes(({ [f.change]: _, ...n }) => n);
        setProblem(e.message);
      },
    );
  };
  const left = Object.entries(notes).flatMap(([change, v]) =>
    v.kind === "left" ? [[change, v.words] as const] : [],
  );
  if (filings.length === 0 && left.length === 0) return null;
  const shown = all ? filings : filings.slice(0, FOOT_ROWS);
  return (
    <div className="filing-foot">
      {/* The label is the fold, both ways: a turning chevron, a button for the keyboard and for
          VoiceOver, its choice remembered (Whiskers 3c kind 3). */}
      <p className="filing-foot-head">
        <button
          type="button"
          className="filing-foot-fold"
          id="filing-foot-head"
          aria-expanded={open}
          aria-controls={open ? "filing-foot-list" : undefined}
          onClick={fold}
        >
          <svg viewBox="0 0 16 16" aria-hidden="true" className={open ? "open" : undefined}>
            <path
              d="M3.5 6 8 10.5 12.5 6"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          </svg>
          Echoed in the last 7 days ·{" "}
          {filings.length === 1 ? "1 passage" : `${filings.length} passages`}
        </button>
      </p>
      {open ? (
        <>
          <ul className="filing-foot-list" id="filing-foot-list" aria-labelledby="filing-foot-head">
            {shown.map((f) => {
              const note = notes[f.change];
              const words =
                f.paragraphs === 1
                  ? f.first !== undefined
                    ? `“${f.first}”`
                    : f.private
                      ? "1 private paragraph"
                      : "1 paragraph"
                  : `${f.paragraphs} paragraphs`;
              const into = f.notes.map(titleOf).join(", ");
              return (
                <li key={f.change} className="filing-echo">
                  <div className="filing-echo-top">
                    {/* Each note its own link, so a click on a name opens that note (Claude's review). */}
                    <span className="filing-echo-note" title={into || undefined}>
                      <NoteDrawing />
                      <span>
                        {f.notes.map((n, i) => (
                          <Fragment key={n}>
                            {i ? ", " : ""}
                            {f.lost?.includes(n) ? (
                              titleOf(n)
                            ) : (
                              <a href={noteHref(n)}>{titleOf(n)}</a>
                            )}
                          </Fragment>
                        ))}
                      </span>
                    </span>
                    {/* The day and the time, one form (Desk's sweep, 22 November 2026). */}
                    <span className="filing-echo-when">
                      {weekday(localDay(f.at))}{" "}
                      {new Intl.DateTimeFormat("en-GB", {
                        hour: "2-digit",
                        minute: "2-digit",
                      }).format(f.at)}
                      {note?.kind === "waiting" ? null : (
                        <>
                          {" · "}
                          <button
                            type="button"
                            className="filing-echo-undo"
                            aria-label={into ? `Undo: ${words} into ${into}` : `Undo: ${words}`}
                            onClick={() => undo(f)}
                          >
                            Undo
                          </button>
                        </>
                      )}
                    </span>
                  </div>
                  <div className="filing-echo-words" title={words}>
                    {words}
                  </div>
                  {note?.kind === "waiting" ? (
                    <div className="filing-why">
                      Undone when {note.notes.map(titleOf).join(" and ")}{" "}
                      {note.notes.length === 1 ? "is" : "are"} saved
                    </div>
                  ) : null}
                </li>
              );
            })}
            {left.map(([change, v]) => (
              <li key={`left-${change}`} className="filing-why">
                {v}
              </li>
            ))}
          </ul>
          {filings.length > shown.length ? (
            <button
              type="button"
              className="filing-link filing-foot-more"
              onClick={() => setAll(true)}
            >
              Show {filings.length - shown.length} more
            </button>
          ) : all && filings.length > FOOT_ROWS ? (
            // What opens closes again by the same kind of control (Whiskers 3c kind 3).
            <button
              type="button"
              className="filing-link filing-foot-more"
              onClick={() => setAll(false)}
            >
              Show fewer
            </button>
          ) : null}
        </>
      ) : null}
      {problem ? (
        <p className="filing-problem" role="alert">
          {problem}
        </p>
      ) : null}
    </div>
  );
}

/**
 * The notes a filing went into, each a link that opens it at the first new entry (plan item 4):
 * "Gripper · Robot arm".
 */
function ShownIn({ filed }: { filed: Filed["filed"] }) {
  const paragraphs = new Set(filed.map((f) => `${f.from}#${f.anchor}`)).size;
  const first = new Map<string, number | undefined>();
  for (const f of filed) {
    const was = first.get(f.to);
    if (!first.has(f.to) || (f.line !== undefined && (was === undefined || f.line < was)))
      first.set(f.to, f.line);
  }
  return (
    <span className="filing-shown-in">
      {plural(paragraphs, "paragraph")} now {paragraphs === 1 ? "echoes" : "echo"} in{" "}
      {plural(first.size, "note")}:{" "}
      {[...first].map(([to, line], i) => (
        <Fragment key={to}>
          {i ? " · " : ""}
          <a href={noteHref(to, line ? `L${line}` : undefined)}>{titleOf(to)}</a>
        </Fragment>
      ))}
      . {paragraphs === 1 ? "It stays" : "They stay"} in your daily note.
    </span>
  );
}

/**
 * The list's keys (plan item 6), heard on the list itself and only when a paragraph's row holds the
 * focus, never a field in it, so typing in the editor or the note picker never answers anything:
 * E echoes it, K keeps it only here, A opens Another note…, the arrows move between paragraphs. Each
 * is a visible button too, and a row of the page's key list (pageKeys.ts).
 */
type Refocus = { index: number; rows: number };
function listKeys(e: KeyboardEvent<HTMLOListElement>, refocus: { current: Refocus | undefined }) {
  const row = e.target as HTMLElement;
  if (!row.matches("li.filing-item") || e.metaKey || e.ctrlKey || e.altKey) return;
  if (e.key === "ArrowDown" || e.key === "ArrowUp") {
    const rows = [...e.currentTarget.querySelectorAll<HTMLElement>("li.filing-item")];
    const next = rows[rows.indexOf(row) + (e.key === "ArrowDown" ? 1 : -1)];
    e.preventDefault();
    next?.focus();
    return;
  }
  const key = e.key.toLowerCase();
  if (e.shiftKey || !["e", "k", "a"].includes(key)) return;
  const button = row.querySelector<HTMLButtonElement>(`button[data-key="${key}"]`);
  if (!button) return;
  e.preventDefault();
  if (key !== "a") {
    const rows = [...e.currentTarget.querySelectorAll("li.filing-item")];
    refocus.current = { index: rows.indexOf(row), rows: rows.length };
  }
  button.click();
}

/** One passage in Choose one by one: Echo in it, Keep it only here, Another note…, any "Also in". */
function Item(p: {
  s: Suggestion;
  onFile: (ids: string[]) => void;
  onFileTo: (id: string, to: string) => void;
  onKeep: (ids: string[]) => void;
}) {
  const { s } = p;
  const [ticked, setTicked] = useState<string[]>([]);
  const [picking, setPicking] = useState(false);
  // With an Also in ticked, the button says it echoes in each of them (Claude's review).
  const into = [s.to, ...s.also.filter((a) => ticked.includes(a.id)).map((a) => a.to)].map(titleOf);
  const showLabel = `Echo in ${into.length > 1 ? `${into.slice(0, -1).join(", ")} and ${into.at(-1)}` : into[0]}`;
  return (
    // biome-ignore lint/a11y/noNoninteractiveTabindex: a row the keys act on (plan item 6)
    <li className="filing-item" tabIndex={0} aria-keyshortcuts="E K A">
      <Passage text={s.text} />
      {/* The suggested note blue and dashed, the day ink (the review, item 7); the place said
          only when it is not the usual top of the section (item 9). */}
      <p className="filing-where">
        In{" "}
        <a className="filing-target" href={noteHref(s.to)}>
          {titleOf(s.to)}
        </a>
        {s.place && s.place.where !== "top" ? ", " : ""}
        {s.place && s.place.where !== "top" ? <Place s={s} place={s.place} /> : null} · from{" "}
        <a className="filing-day" href={noteHref(s.from)}>
          {weekday(s.day)}
        </a>
        {s.private ? " · private" : ""}
      </p>
      <p className="filing-why">{passageWords(s.because)}.</p>
      {s.also.map((a) => (
        <label key={a.id} className="filing-also">
          <input
            type="checkbox"
            checked={ticked.includes(a.id)}
            onChange={(e) =>
              setTicked((t) => (e.target.checked ? [...t, a.id] : t.filter((x) => x !== a.id)))
            }
          />{" "}
          Also in {titleOf(a.to)} <span className="filing-also-why">· {a.because}</span>
        </label>
      ))}
      <div className="filing-row-actions">
        <button
          type="button"
          className="filing-small"
          aria-label={showLabel}
          title={`${showLabel} (E)`}
          data-key="e"
          aria-keyshortcuts="E"
          onClick={() => p.onFile([s.id, ...ticked])}
        >
          {ticked.length
            ? `Echo in ${plural(1 + ticked.length, "note")}`
            : `Echo in ${shortTitle(titleOf(s.to))}`}
        </button>
        <button
          type="button"
          className="filing-small"
          title="Keep it only here (K)"
          data-key="k"
          aria-keyshortcuts="K"
          onClick={() => p.onKeep([s.id])}
        >
          Keep it only here
        </button>
        <button
          type="button"
          className="filing-small"
          title="Another note (A)"
          data-key="a"
          aria-keyshortcuts="A"
          aria-expanded={picking}
          onClick={() => setPicking(!picking)}
        >
          Another note…
        </button>
      </div>
      {picking ? (
        <NotePick
          not={[s.from, s.to]}
          onPick={(to) => {
            setPicking(false);
            p.onFileTo(s.id, to);
          }}
        />
      ) : null}
    </li>
  );
}

/**
 * A paragraph that could go in more than one note: "Echo it in A, B and C?", each name echoing it
 * there alone, Echo in all, Keep it only here, or Another note…, which lists the tie's own notes
 * first (review, 21 November 2026, item 1).
 */
function Tie(p: {
  q: Question;
  onFile: (ids: string[]) => void;
  onFileTo: (id: string, to: string) => void;
  onKeep: (ids: string[]) => void;
}) {
  const { q } = p;
  const ids = q.choices.map((c) => c.id);
  const [picking, setPicking] = useState(false);
  return (
    // biome-ignore lint/a11y/noNoninteractiveTabindex: a row the keys act on (plan item 6)
    <li className="filing-item" tabIndex={0} aria-keyshortcuts="K A">
      <Passage text={q.text} />
      <p className="filing-where">
        From{" "}
        <a className="filing-day" href={noteHref(q.from)}>
          {weekday(q.day)}
        </a>
        {q.private ? " · private" : ""}
      </p>
      {/* The notes are named once, in the question, and pressed there: whole however long, so the
          row below keeps its buttons at the rail's width. */}
      <p className="filing-why filing-tie-names">
        Echo it in{" "}
        {q.choices.map((c, i) => (
          <Fragment key={c.id}>
            {i === 0 ? "" : i === q.choices.length - 1 ? " and " : ", "}
            <button
              type="button"
              className="filing-link filing-target"
              aria-label={`Echo in ${titleOf(c.to)} only`}
              title={`Echo in ${titleOf(c.to)} only`}
              onClick={() => p.onFile([c.id])}
            >
              {titleOf(c.to)}
            </button>
          </Fragment>
        ))}
        ?
      </p>
      {q.because ? <p className="filing-why">{passageWords(q.because)}.</p> : null}
      <div className="filing-row-actions">
        <button type="button" className="filing-small" onClick={() => p.onFile(ids)}>
          {ids.length === 2 ? "Echo in both" : `Echo in all ${ids.length}`}
        </button>
        <button
          type="button"
          className="filing-small"
          title="Keep it only here (K)"
          data-key="k"
          aria-keyshortcuts="K"
          onClick={() => p.onKeep(ids)}
        >
          Keep it only here
        </button>
        <button
          type="button"
          className="filing-small"
          title="Another note (A)"
          data-key="a"
          aria-keyshortcuts="A"
          aria-expanded={picking}
          onClick={() => setPicking(!picking)}
        >
          Another note…
        </button>
      </div>
      {picking && q.choices[0] ? (
        <NotePick
          not={[q.from]}
          first={q.choices.map((c) => c.to)}
          onPick={(to) => {
            setPicking(false);
            p.onFileTo((q.choices[0] as { id: string }).id, to);
          }}
        />
      ) : null}
    </li>
  );
}

/** A paragraph as written, three lines at most until Show all (20 November 2026). */
function Passage({ text }: { text: string }) {
  const ref = useRef<HTMLParagraphElement>(null);
  const [whole, setWhole] = useState(false);
  const [long, setLong] = useState(false);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el || whole) return;
    const measure = () => setLong(el.scrollHeight > el.clientHeight + 1);
    measure();
    // The rail narrows or the fonts arrive: measured again.
    const seen = new ResizeObserver(measure);
    seen.observe(el);
    return () => seen.disconnect();
  }, [whole]);
  return (
    <>
      <p ref={ref} className={whole ? "filing-passage" : "filing-passage is-clamped"}>
        {passageWords(text)}
      </p>
      {long ? (
        <button
          type="button"
          className="filing-link filing-more"
          aria-expanded={whole}
          onClick={() => setWhole(!whole)}
        >
          {whole ? "Show less" : "Show all"}
        </button>
      ) : null}
    </>
  );
}

/** The note to file it into instead, found as you type its name. */
function NotePick(p: { not: string[]; first?: string[]; onPick: (path: string) => void }) {
  const [typed, setTyped] = useState("");
  const [found, setFound] = useState<Array<{ path: string; folder: string }>>([]);
  useEffect(() => {
    const q = typed.trim();
    // Before you type, a tie's own notes, to choose one of them (the review, item 1).
    if (!q)
      return setFound(
        (p.first ?? []).map((path) => ({
          path,
          folder: path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : "",
        })),
      );
    let live = true;
    call<{ results: SearchResult[] }>("search", { query: q, limit: 12 }).then(
      (r) => {
        if (!live) return;
        const seen = new Set<string>(p.not);
        setFound(
          r.results
            .filter(
              (x) =>
                /\.md$/i.test(x.path) &&
                !x.path.startsWith("Daily/") &&
                !seen.has(x.path) &&
                seen.add(x.path),
            )
            .slice(0, 6)
            .map((x) => ({ path: x.path, folder: x.folder })),
        );
      },
      () => live && setFound([]),
    );
    return () => {
      live = false;
    };
  }, [typed, p.not, p.first]);
  return (
    <div className="filing-pick">
      <input
        className="filing-pick-input"
        // biome-ignore lint/a11y/noAutofocus: opened on request, to type the note's name at once
        autoFocus
        placeholder="Which note?"
        aria-label="The note to echo it in"
        value={typed}
        onChange={(e) => setTyped(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter" && found[0]) p.onPick(found[0].path);
        }}
      />
      {found.length ? (
        <ul className="filing-pick-list">
          {found.map((f) => (
            <li key={f.path}>
              <button type="button" className="filing-pick-row" onClick={() => p.onPick(f.path)}>
                {titleOf(f.path)}
                {f.folder ? <span className="filing-also-why"> · {f.folder}</span> : null}
              </button>
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}
