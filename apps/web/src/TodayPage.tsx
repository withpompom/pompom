// Today's Write zone: the day's note, ready to type into. Earlier and later days are one key away.
// A day with no note yet starts one with a click.

import {
  type ReactNode,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";
import { NOT_ANSWERING, NotAnswering, useAgain } from "./again.tsx";
import { CommandFailed, call } from "./api.ts";
import { DoZone } from "./DoZone.tsx";
import { ExamplesCard } from "./ExamplesCard.tsx";
import { FilingCard } from "./FilingCard.tsx";
import { InstallAppCard } from "./InstallApp.tsx";
import { Calendar, ChevronLeft, ChevronRight, Dots, Magnifier, Pin } from "./icons.tsx";
import { KeyCard } from "./KeyCard.tsx";
import { MeaningCard } from "./MeaningCard.tsx";
import { MonthView } from "./MonthView.tsx";
import { Mascot } from "./mascot/Mascot.tsx";
import { signal } from "./mascot/signals.ts";
import { useMinute } from "./minute.ts";
import { NeedsCard } from "./NeedsCard.tsx";
import { NotePage, Peek } from "./NotePage.tsx";
import { Opening } from "./Opening.tsx";
import { PendingChanges } from "./PendingChanges.tsx";
import { Rail } from "./Rail.tsx";
import { besideAfter, untilRead } from "./readAgain.ts";
import { parseRoute } from "./route.ts";
import { SafeAddressCard } from "./SafeAddress.tsx";
import { touchOnly } from "./touchOnly.ts";
import { typedAhead } from "./typed-ahead.ts";
import { usePiece } from "./usePiece.ts";

type Changes = { version: number; last?: { all?: boolean; paths?: string[] } };

/** A day as YYYY-MM-DD, in this Mac's own time zone. */
export function dayOf(d: Date): string {
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

function shift(day: string, by: number): string {
  const [y, m, d] = day.split("-").map(Number) as [number, number, number];
  return dayOf(new Date(y, m - 1, d + by));
}

function title(day: string): string {
  const [y, m, d] = day.split("-").map(Number) as [number, number, number];
  const date = new Date(y, m - 1, d);
  const weekday = new Intl.DateTimeFormat("en-GB", { weekday: "long" }).format(date);
  const rest = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "long" }).format(date);
  // As the mockup writes it: "Monday, 5 October"; a day in another year says its year, as the
  // day names elsewhere do ("Thursday, 19 September 2024").
  return y === new Date().getFullYear() ? `${weekday}, ${rest}` : `${weekday}, ${rest} ${y}`;
}

const dayHref = (day: string, today: string) => (day === today ? "#/" : `#/day/${day}`);

/** When Today's note was last changed in its editor (typed, pasted, dropped, undone). */
let lastTypedInToday = 0;
const typedInToday = () => {
  lastTypedInToday = Date.now();
};
/** How long after the last change Today still counts as being written in: a tab left with the
 * focus in the note overnight turns to the new day, as nobody is writing (Claude's review, 14 Nov). */
const WRITING_PAUSE = 5 * 60_000;

/** Whether someone is writing in Today's note: its editor holds the focus, and was typed in lately. */
const writingInToday = () =>
  // In the first line's field as in the note: a word is never cut in two by the day's turn.
  typedAhead.writing(WRITING_PAUSE) ||
  (!!document.activeElement?.closest(".today .live-editor") &&
    Date.now() - lastTypedInToday < WRITING_PAUSE);

/** The day Today turned to from under a note with the cursor in it: its first key is of words. */
let turnedTo: string | undefined;

/** The day Today shows: the clock's day, held while its note is being written in. `minute` makes
 * it look again each minute, so a pause in the writing turns it too. */
function useHeldDay(clockDay: string, minute: number, onToday: boolean): string {
  const [held, setHeld] = useState(clockDay);
  // biome-ignore lint/correctness/useExhaustiveDependencies: minute only asks again
  useEffect(() => {
    if (held === clockDay) return;
    const turn = () => {
      if (onToday && document.activeElement?.closest(".today .live-editor, .typed-ahead"))
        turnedTo = clockDay;
      setHeld(clockDay);
    };
    if (!writingInToday()) {
      turn();
      return;
    }
    // After the focus has moved (focusout fires before it lands), turn if it left the note.
    const check = () =>
      setTimeout(() => {
        if (!writingInToday()) turn();
      }, 0);
    document.addEventListener("focusout", check, true);
    document.addEventListener("visibilitychange", check);
    return () => {
      document.removeEventListener("focusout", check, true);
      document.removeEventListener("visibilitychange", check);
    };
  }, [held, clockDay, minute, onToday]);
  return held;
}

/** Days whose note this window has seen or made: gone since, it is not made again by itself. */
const opened = new Set<string>();
/** Notes being made by themselves: a page left and come back to waits for the same one. */
const coming = new Map<string, Promise<unknown>>();
/** Ends the making of a day's note: it is there, so it is never asked for again. */
const made = new Map<string, () => void>();
/** Days whose note could not be made: tried again when Today is next opened, never in a loop. */
const failed = new Set<string>();

/**
 * Today's note, made once, unless the day was put in the trash. With no answer it is asked for
 * beside the first: whichever makes it, the other is refused (a conflict), and the note opens.
 */
function makeToday(date: string): Promise<unknown> {
  const was = coming.get(date);
  if (was) return was;
  opened.add(date);
  let asked = false;
  let over = false;
  // Its requests still out are broken off as it ends: one that comes late makes nothing.
  const out = new AbortController();
  const job = new Promise<unknown>((resolve, reject) => {
    made.set(date, () => {
      over = true;
      resolve(undefined);
    });
    untilRead(
      (_first, signal) => {
        asked = true;
        return call(
          "note new",
          { name: date, folder: "Daily", unlessTrashed: true, exact: true },
          signal,
        );
      },
      {
        // Not asked again once its day is over, unless words are being typed for it.
        closed: () => {
          const past = dayOf(new Date()) !== date && !typedAhead.writing(WRITING_PAUSE, date);
          if (!over && asked && past) {
            over = true;
            reject(new Error("Pompom did not answer before the day was over."));
          }
          return over;
        },
        final: () => true,
        waiting: () => {},
        left: out.signal,
      },
    ).then(resolve, reject);
  });
  coming.set(date, job);
  job
    .catch((e: unknown) => {
      if (!(e instanceof CommandFailed && (e.code === "conflict" || e.code === "in_trash")))
        failed.add(date);
    })
    .finally(() => {
      over = true;
      out.abort();
      coming.delete(date);
      made.delete(date);
    });
  return job;
}
/** Pompom is in front: not a tab behind another, nor a window behind another app's. */
const inFront = () => document.visibilityState === "visible" && document.hasFocus();

/**
 * The day someone is here on: the day the page opened on, if it is in front. A window left open past
 * midnight is on the new day only once someone comes back to it, by a key, a move or a click.
 */
function useHereOn(today: string): boolean {
  const [on, setOn] = useState(() => (inFront() ? today : ""));
  useEffect(() => {
    if (on === today) return;
    const here = () => inFront() && setOn(today);
    // Come back to by a press on something: its click first, or the page would change under it.
    let pressed = false;
    let t: ReturnType<typeof setTimeout> | undefined;
    const soon = (ms: number) => {
      clearTimeout(t);
      t = setTimeout(here, ms);
    };
    const back = (e: Event) => {
      if (e.type === "pointerdown") {
        pressed = true;
        clearTimeout(t);
      } else if (e.type === "pointerup" || e.type === "pointercancel") {
        pressed = false;
        soon(0);
      } else if (e.type === "keydown") here();
      else if (!pressed) soon(e.type === "pointermove" ? 0 : 150);
    };
    const kinds = [
      "pointermove",
      "pointerdown",
      "pointerup",
      "pointercancel",
      "keydown",
      "focus",
    ] as const;
    for (const k of kinds) window.addEventListener(k, back, true);
    document.addEventListener("visibilitychange", back);
    return () => {
      clearTimeout(t);
      for (const k of kinds) window.removeEventListener(k, back, true);
      document.removeEventListener("visibilitychange", back);
    };
  }, [on, today]);
  return on === today;
}

/**
 * Where the To do card stands on the page. There is one card, drawn into `card`, and each page Today
 * shows (the day's note being made, the note, an empty day) puts it in its own rail: going from one
 * to the next, the card keeps its lists, what is typed in it and the focus.
 */
function TodoPlace({ card, onThere }: { card: HTMLElement; onThere: () => void }) {
  const place = useRef<HTMLDivElement>(null);
  const there = useRef(onThere);
  there.current = onThere;
  useLayoutEffect(() => {
    place.current?.append(card);
    const had = focusIn.get(card);
    focusIn.delete(card);
    // Given back only if nothing else has it: someone may have gone on to write, or to the bar.
    if (had?.isConnected && document.activeElement === document.body)
      had.focus({ preventScroll: true });
    there.current();
    return () => {
      const at = document.activeElement;
      if (at instanceof HTMLElement && card.contains(at)) focusIn.set(card, at);
    };
  }, [card]);
  return <div className="todo-place" ref={place} />;
}
/** What had the focus in a To do card as it was taken from one page to the next. */
const focusIn = new WeakMap<HTMLElement, HTMLElement>();

export function TodayPage({
  day,
  changes,
  at,
  hl,
  pic,
  row,
  peek,
  words,
}: {
  day?: string;
  changes: Changes;
  /** A place in the day's note, or a search's words to show in it, as the note page takes them. */
  at?: string;
  hl?: string[];
  /** A picture in the day's note whose words a search found, outlined where they are. */
  pic?: string;
  /** A table's row an Ask citation rests on, in view with its cells lit (citedRow.ts). */
  row?: string;
  /** A note previewed in the side rail, above the To do card (17 November 2026). */
  peek?: string;
  /** An Ask citation's words, lit in the preview. */
  words?: string;
}) {
  // Looked at each minute, so an open Today turns to the new day at midnight, but never from under
  // someone writing in it: while the day's note has the focus, Today stays on its day, so the next
  // words go on into it; it turns once the focus leaves the note (hunt W, 14 November 2026: the
  // words typed after midnight were in no note). Leaving saves the note, as any leaving does.
  const minute = useMinute();
  // The header's pin shows where the Desk piece is on; an empty day keeps its room too.
  const pinShown = usePiece("at-hand");
  // Clip a page needs Captures too: the clipped page shows on the capture card (as the bar decides).
  const clipperPiece = usePiece("clipper");
  const capturePiece = usePiece("capture");
  const clipperOn = clipperPiece && capturePiece;
  const today = useHeldDay(dayOf(new Date(minute * 60_000 + 1)), minute, day === undefined);
  const date = day ?? today;
  const [daily, setShown] = useState<{ date: string; path: string; exists: boolean }>();
  /**
   * The day's note removed outside Pompom while its editor is open (Rail's leave-guard sweep,
   * finding 9): the editor stays, so words typed and not yet saved are never swapped for the empty
   * day; the note's page says what happened and keeps them, and Pompom never writes the removed
   * day back by itself. `gone` is the path the page found gone with no unsaved words: then the
   * empty day shows as usual.
   */
  const [held, setHeld] = useState<string>();
  /** Bumped when the kept words are saved as the day again: the note's page opens afresh. */
  const [restored, setRestored] = useState(0);
  const [gone, setGone] = useState<string>();
  /** The note's page answers whether its editor holds words not yet saved. */
  const unsaved = useRef<(() => boolean) | undefined>(undefined);
  const shownNow = useRef(daily);
  shownNow.current = daily;
  const shown =
    daily && held !== undefined && held !== gone && !daily.exists
      ? { ...daily, exists: true, path: held }
      : daily;
  const [added, setAdded] = useState(0);
  // The month view, opened from the calendar button after the day arrows, under it; the date
  // itself is a plain heading (21 November 2026: the button alone, the title opens nothing).
  // A press on the button while it is open closes it.
  const [picking, setPicking] = useState(false);
  const buttonOpener = useRef<HTMLButtonElement>(null);
  // Escape gives the focus back to the button; a click elsewhere leaves it where it was clicked.
  const closePicker = useCallback((returnFocus?: boolean) => {
    setPicking(false);
    if (returnFocus) buttonOpener.current?.focus();
  }, []);
  const month = (
    <MonthView
      day={date}
      today={today}
      onPick={(d) => {
        setPicking(false);
        location.hash = dayHref(d, today);
      }}
      onClose={closePicker}
    />
  );
  /** The day's note was just started here: the cursor goes into it. */
  const [started, setStarted] = useState(false);
  /** The day was reached by [ or ] at rest: its note opens at rest too, so the next bracket still
   * moves a day and is never typed into the note. `keyed` is the address the key went to; any other
   * address (the arrows, a link, Today, Back) clears it and opens as before. */
  const [keyedRest, setKeyedRest] = useState(false);
  const keyed = useRef<string | undefined>(undefined);
  useEffect(() => {
    const onHash = () => {
      if (keyed.current !== undefined && location.hash === keyed.current) return;
      keyed.current = undefined;
      setKeyedRest(false);
    };
    window.addEventListener("hashchange", onHash);
    return () => window.removeEventListener("hashchange", onHash);
  }, []);
  /** Why the day's note could not be started, and the visit it was asked on. */
  const [problem, setProblem] = useState<{ visit: number; text: string } | undefined>();
  /** The day shown now, for an answer that comes back after a key has moved on. */
  const dayNow = useRef(date);
  /** How many times the day shown has changed: a day left and come back to is a new visit, by
   * any route; a late answer then leaves the cursor as the visit set it. */
  const visits = useRef(0);
  if (dayNow.current !== date) visits.current += 1;
  dayNow.current = date;
  /** The visit on which Escape was pressed in the first line's field: its note opens at rest. */
  const [leftField, setLeftField] = useState<number>();
  const leftOn = useRef<number | undefined>(undefined);
  leftOn.current = leftField;
  const field = (unseen = false) =>
    typedAhead.start(date, {
      unseen,
      onLeft: () => {
        leftOn.current = visits.current;
        setLeftField(visits.current);
      },
    });
  /** The field goes, its words shown on the page: a word an input method is in is finished first. */
  const [, setStopped] = useState(0);
  const stopField = () => {
    const composing = typedAhead.settled();
    if (!composing) return typedAhead.stop(date);
    void composing.then(() => {
      typedAhead.stop(date);
      setStopped((n) => n + 1);
    });
  };
  const start = () => {
    setProblem(undefined);
    setLeftField(undefined);
    // Nor is the focus elsewhere now, wherever it was as an earlier note of the day arrived.
    setElsewhere(undefined);
    // The note started here takes the cursor, even on a day reached by a key: cleared before the
    // call, so a note drawn by the vault's change before the answer does not open at rest.
    setKeyedRest(false);
    const asked = date;
    const visit = visits.current;
    // The page stays, To do with it, also if the vault's change shows the note before the answer.
    setFramed(visit);
    call("note new", { name: asked, folder: "Daily" }).then(
      () => {
        // Only on the same visit to the day asked for: a ] pressed meanwhile moved on, at rest,
        // and a [ back to it is a visit by key, at rest too (an outside review, 8 December 2026).
        if (dayNow.current === asked && visits.current === visit) {
          setStarted(true);
        }
        setAdded((n) => n + 1);
      },
      // Shown on the visit that asked only (12 December 2026): never on a day moved to
      // meanwhile, nor on the day come back to, where nothing was asked.
      (e: Error) => {
        if (visits.current === visit) setProblem({ visit, text: e.message });
      },
    );
  };

  /** The day not answered: asked again by itself (again.tsx). Another refusal is said as it is. */
  const again = useAgain(date);
  const [refused, setRefused] = useState<{ date: string; words: string }>();
  /** The day was not answered before it opened: when it lands, it opens at rest if the user has
   * gone on to something else meanwhile (the bar, a field), never taking the focus from it. */
  const fromRetry = useRef(false);
  const [elsewhere, setElsewhere] = useState<string>();
  // biome-ignore lint/correctness/useExhaustiveDependencies: refetch when the vault changes
  useEffect(() => {
    let live = true;
    again.asking();
    const missed = (e: unknown) => {
      if (!again.missed(e)) return false;
      fromRetry.current = true;
      typedAhead.late(date);
      return true;
    };
    // Never answered is a miss as well, or "Opening…" would stay for good: said, and asked again
    // beside the first, so an answer that is only slow is still taken.
    const left = new AbortController();
    untilRead(
      (_first, signal) =>
        call<{ date: string; path: string; exists: boolean }>("daily show", { date }, signal),
      {
        closed: () => !live,
        // What passes is asked again by untilRead, the first read still waited for meanwhile.
        final: (e) => e instanceof CommandFailed && e.code !== "unavailable",
        waiting: () => {
          missed(new CommandFailed({ code: "unavailable", message: NOT_ANSWERING }));
          // Asked beside already: not a second time by `again`.
          again.asking();
        },
        left: left.signal,
      },
    ).then(
      (r) => {
        if (!live) return;
        again.answered();
        setRefused(undefined);
        if (fromRetry.current) {
          fromRetry.current = false;
          const at = document.activeElement;
          if (at && at !== document.body && !at.matches(".typed-ahead")) setElsewhere(r.date);
        }
        const before = shownNow.current;
        if (!r.exists && before?.date === r.date && before.exists && unsaved.current?.())
          setHeld(before.path);
        else if (r.exists || before?.date !== r.date) setHeld(undefined);
        if (r.exists) setGone(undefined);
        setShown(r);
        document.body.dataset.homeShown = "1";
      },
      (e: unknown) => {
        if (!live) return;
        if (missed(e)) return;
        stopField();
        setRefused({ date, words: e instanceof Error ? e.message : String(e) });
      },
    );
    return () => {
      live = false;
      left.abort();
    };
  }, [date, changes.version, added, again.attempt]);

  useEffect(() => {
    document.title = `${date === today ? "Today" : title(date)} · Pompom`;
  }, [date, today]);

  // An empty Today is ready to write in as it opens: its note is made, once, and opens in its editor.
  // A day put in the trash, or gone since, is left gone; its page and button are there.
  const hereOn = useHereOn(today);
  const [making, setMaking] = useState<string>();
  /** The visit its note was made on: the page it was made under stays till the note is read. */
  const [framed, setFramed] = useState<number>();
  /** The To do card's own place, and the day it is drawn for: once a page has put it somewhere. */
  const [todoCard] = useState(() => {
    const card = document.createElement("div");
    card.className = "todo-place";
    return card;
  });
  const [todoFor, setTodoFor] = useState<string>();
  const todo = <TodoPlace key={date} card={todoCard} onThere={() => setTodoFor(date)} />;
  /** The day whose note is long in being made: said, never "Opening…" for good. */
  const [slow, setSlow] = useState<string>();
  useEffect(() => {
    if (!making) return;
    const t = setTimeout(() => setSlow(making), besideAfter(1));
    return () => {
      clearTimeout(t);
      setSlow(undefined);
    };
  }, [making]);
  /** The day whose note was said to be there, until it is looked at. */
  const answered = useRef<string | undefined>(undefined);
  /** The visit that waits for the day's note already. */
  const waiting = useRef<number | undefined>(undefined);
  /** The visit whose first answer, that the day has its note, has been acted on. */
  const metVisit = useRef<number | undefined>(undefined);
  // biome-ignore lint/correctness/useExhaustiveDependencies: field reads the day shown now
  useEffect(() => {
    if (!daily || daily.date !== date) return;
    if (daily.exists) {
      // There already: the focus and the plain keys are the page's, as on any other day. Made here
      // just now, the words typed meanwhile are for its editor.
      const visit = visits.current;
      if (metVisit.current !== visit && waiting.current !== visit && !coming.has(date))
        typedAhead.giveUp(date);
      metVisit.current = visit;
      opened.add(date);
      failed.delete(date);
      made.get(date)?.();
      setMaking(undefined);
      return;
    }
    // Made, and gone again before it was looked at: the empty day, never "Opening…" for good.
    if (answered.current === date) {
      answered.current = undefined;
      setMaking((m) => (m === date ? undefined : m));
      stopField();
    }
    if (opened.has(date) && !coming.has(date)) {
      // Gone since: left gone, and words typed as it opened are shown; a key alone is a command.
      typedAhead.giveUp(date);
      stopField();
      return;
    }
    if (date !== today || !hereOn) return;
    const visit = visits.current;
    if (waiting.current === visit) return;
    waiting.current = visit;
    setMaking(date);
    setFramed(visit);
    // Reached by [ or ], the day opens at rest and its keys are commands still.
    if (keyed.current === undefined && !touchOnly()) field();
    const there = () => {
      answered.current = date;
      // Gone to the To do card or the bar meanwhile: the note opens without taking the focus.
      const at = document.activeElement;
      if (at && at !== document.body && !at.matches(".typed-ahead") && visits.current === visit)
        if (at.closest("input, textarea, .do-zone, [role='dialog']")) setElsewhere(date);
      setAdded((n) => n + 1);
    };
    makeToday(date).then(there, (e: unknown) => {
      // Made meanwhile by another window, a capture or an agent: that note opens.
      if (e instanceof CommandFailed && e.code === "conflict") return there();
      // This day's only: past midnight another day may be on its way.
      setMaking((m) => (m === date ? undefined : m));
      stopField();
      if (e instanceof CommandFailed && e.code === "in_trash") return;
      if (visits.current === visit) setProblem({ visit, text: (e as Error).message });
    });
  }, [daily, date, today, hereOn]);
  // From the moment Today opens, before it is known whether the day has a note: each time it opens,
  // as the answer may be slow or not come on any visit.
  // biome-ignore lint/correctness/useExhaustiveDependencies: only as the day opens
  useLayoutEffect(() => {
    if (failed.delete(date)) opened.delete(date);
    // Turned to at midnight from under a note being written in: nothing is made until someone is
    // back, but the key they come back with is the first letter, not a command of the page.
    const turned = date === today && turnedTo === date;
    turnedTo = undefined;
    if (turned) {
      keyed.current = undefined;
      setKeyedRest(false);
    }
    if (turned && !touchOnly()) field(true);
    else if (date === today && hereOn && keyed.current === undefined && !touchOnly()) field();
    // Another day, or this page left: words no note has taken are added to their day.
    return () => void typedAhead.leave(date);
  }, [date]);
  const typedBefore = useMemo(
    () => ({
      today: date === today,
      settled: typedAhead.settled,
      typing: () => typedAhead.typing(date),
      // Or someone is in the To do card as the note opens, on a button no less than in a field.
      left: () =>
        leftOn.current === visits.current || !!document.activeElement?.closest(".do-zone"),
      take: () => typedAhead.take(date),
      writing: () => typedAhead.atField(date),
      unread: () => {
        const empty = () => {
          if (!typedAhead.words(date).trim()) typedAhead.stop(date);
        };
        // A word an input method is in is finished first.
        const composing = typedAhead.settled();
        if (composing) void composing.then(empty);
        else empty();
      },
    }),
    [date, today],
  );

  // [ and ] move a day earlier or later, when not typing.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      const t = e.target as HTMLElement | null;
      // Not while writing; at rest they work, a link focused by Tab included.
      if (t?.closest("input, textarea, [contenteditable='true'], .cm-tooltip")) return;
      // The day is read from the address each time, so keys pressed quickly in a row add up.
      const route = parseRoute(location.hash);
      const now = route.screen === "day" ? route.date : today;
      const by = e.key === "[" ? -1 : e.key === "]" ? 1 : 0;
      if (!by) return;
      const to = dayHref(shift(now, by), today);
      keyed.current = to;
      // A new visit at once, not at the next render: ] and [ pressed before React draws the day
      // between would otherwise leave the count as it was, and a late answer take the cursor.
      visits.current += 1;
      setKeyedRest(true);
      // A note started here earlier is left behind: the day reached opens at rest as well.
      setStarted(false);
      location.hash = to;
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [today]);

  const heading = (menu?: ReactNode, trash?: ReactNode, icon?: ReactNode) => (
    <header className="day-heading">
      <div className="day-nav">
        <span className="day-label">Daily note</span>
        <span className="day-tools">
          <span className="day-moves">
            {/* How to move a day by keys (7 December 2026, "(b)"): "[ ]" at rest, "Esc, then [ ]"
                on the arrows while writing, nothing else while writing. Out of the flow, so it never
                moves anything; the arrows' own names say it to a screen reader. */}
            <span className="day-keys" aria-hidden="true">
              <span className="day-keys-rest">
                <kbd>[</kbd> <kbd>]</kbd>
              </span>
              <span className="day-keys-writing">
                Esc, then <kbd>[</kbd> <kbd>]</kbd>
              </span>
            </span>
            <a
              className="icon-button"
              href={dayHref(shift(date, -1), today)}
              aria-label="The day before"
              title="The day before: [ (Esc first, when writing)"
            >
              <ChevronLeft />
            </a>
            {date === today ? (
              <span className="day-today" aria-current="date">
                Today
              </span>
            ) : (
              <a className="day-today" href="#/" title="Back to today">
                Today
              </a>
            )}
            <a
              className="icon-button"
              href={dayHref(shift(date, 1), today)}
              aria-label="The day after"
              title="The day after: ] (Esc first, when writing)"
            >
              <ChevronRight />
            </a>
            <span className="day-calendar">
              <button
                type="button"
                className="icon-button"
                aria-label="Choose a day"
                title="Choose a day"
                aria-expanded={picking}
                aria-haspopup="dialog"
                data-month-opener=""
                ref={buttonOpener}
                onClick={() => setPicking((p) => !p)}
              >
                <Calendar />
              </button>
              {picking ? month : null}
            </span>
          </span>
          {menu ? (
            <span className="note-tools">
              {menu}
              {trash}
            </span>
          ) : (
            // An empty day keeps the tools' room, so the arrows and Today never move between days.
            <span className="note-tools placeholder" aria-hidden="true" inert>
              <button type="button" className="icon-button note-find-button" tabIndex={-1}>
                <Magnifier />
              </button>
              {/* The header's pin, where the Desk piece is on (13 November 2026). */}
              {pinShown ? (
                <button type="button" className="icon-button note-pin-button" tabIndex={-1}>
                  <Pin />
                </button>
              ) : null}
              <button type="button" className="icon-button note-menu-button" tabIndex={-1}>
                <Dots />
              </button>
              <span className="trash-tool in-menu" />
            </span>
          )}
        </span>
      </div>
      <div className="day-title">
        {icon}
        <h1 className="note-title">{title(date)}</h1>
      </div>
    </header>
  );

  // An empty day: the hamster dozes until there is something to read.
  const empty = shown?.date === date && !shown.exists;
  useEffect(() => {
    if (empty) signal({ text: "" });
  }, [empty]);

  const why = problem?.visit === visits.current ? problem.text : undefined;
  // Words typed here that no note has taken: shown, and put in by the note when it is made.
  const typed = typedAhead.words(date);
  const keptWords = typed.trim() ? (
    <>
      <p className="typed-kept">{typed}</p>
      <p className="edit-notice" role="status">
        {why ? `${why} ` : null}Not saved yet. These words go into the day's note when it opens.
      </p>
    </>
  ) : null;
  // Today's note being made: the blank page it opens as, for the moment that takes.
  const beingMade = shown?.date === date && !shown.exists && making === date;
  // Today's note being made and first read: the page it opens as, with what is due beside it at once
  // (19 December 2026: To do waited for the note to be made and read).
  const frame = (
    <div className="note-layout today">
      <article className="note-card day-making">
        {heading()}
        {slow === date ? (
          <p className="rail-empty" role="status">
            {NOT_ANSWERING}
          </p>
        ) : (
          <Opening key={date} className="rail-empty" />
        )}
      </article>
      <Rail label="To do, links and history">{todo}</Rail>
    </div>
  );
  const page = (): ReactNode => {
    if (!shown || shown.date !== date || beingMade)
      return again.failed ? (
        <NotAnswering again={again} />
      ) : refused?.date === date ? (
        <div className="status" role="status">
          <p>{refused.words}</p>
          {keptWords}
          <button
            type="button"
            className="text-button"
            onClick={() => {
              // The words back in their field while it is asked again, to be gone on with.
              setRefused(undefined);
              if (date === today && !touchOnly()) field();
              again.now();
            }}
          >
            Try again
          </button>
        </div>
      ) : beingMade ? (
        frame
      ) : (
        <Opening key={date} className="status" />
      );
    if (!shown.exists)
      return (
        // The same panels as a written day, so nothing on the page moves between days.
        <div className="note-layout today">
          <article className="note-card">
            <PendingChanges version={changes.version} />
            {heading()}
            <Mascot mood="sleepy" size={112} title="" />
            {keptWords ?? (
              <p className="day-empty">
                {date === today
                  ? "Nothing written today yet."
                  : date < today
                    ? "Nothing was written on this day."
                    : "Nothing for this day yet."}
              </p>
            )}
            {/* Ways to start, each one click; Clip a page where the clipper and Captures are on. */}
            <div className="day-starts">
              <button type="button" className="day-start" onClick={start}>
                {keptWords
                  ? "Try again"
                  : date === today
                    ? "Write a thought"
                    : "Start this day's note"}
              </button>
              {date === today ? (
                <button
                  type="button"
                  className="day-start"
                  onClick={() => window.dispatchEvent(new Event("pompom-paste"))}
                >
                  Paste something
                </button>
              ) : null}
              {/* Clip a page opens the bar ready for a web page's address, as the Captures tray's
                  button does (an empty vault shows how to start; Desk's claims audit #22). */}
              {date === today && clipperOn ? (
                <button
                  type="button"
                  className="day-start"
                  onClick={() => window.dispatchEvent(new Event("pompom-clip"))}
                >
                  Clip a page
                </button>
              ) : null}
            </div>
            {why && !keptWords ? <p className="edit-notice">{why}</p> : null}
          </article>
          <Rail
            label="To do, links and history"
            {...(peek ? { preview: JSON.stringify([peek, words, row]) } : {})}
          >
            {peek ? (
              <Peek path={peek} {...(words ? { words } : {})} {...(row ? { row } : {})} />
            ) : null}
            {/* What is due or overdue shows even before the day has a note. */}
            {todo}
            {date === today ? (
              <>
                <NeedsCard />
                <SafeAddressCard />
                <InstallAppCard />
                <FilingCard />
                <KeyCard />
                <MeaningCard />
                <ExamplesCard changes={changes} />
              </>
            ) : null}
            <section>
              <h2 className="rail-title">Backlinks</h2>
              <p className="rail-empty">No notes link here yet.</p>
            </section>
          </Rail>
        </div>
      );
    return (
      <div className="today">
        <PendingChanges version={changes.version} />
        <NotePage
          key={restored}
          path={shown.path}
          changes={changes}
          heading={heading}
          {...(at ? { at } : {})}
          {...(hl ? { hl } : {})}
          {...(pic ? { pic } : {})}
          {...(row ? { row } : {})}
          {...(peek ? { peek, peekFirst: true } : {})}
          {...(peek && words ? { words } : {})}
          onEdit={typedInToday}
          onGone={() => setGone(shown.path)}
          unsaved={unsaved}
          typedBefore={typedBefore}
          {...(framed === visits.current ? { opening: frame } : {})}
          {...(date === today
            ? {
                // Shown until the first word (styles.css, .day-quiet).
                after: (
                  <div className="day-quiet" aria-hidden="true">
                    <Mascot mood="sleepy" size={72} title="" />
                  </div>
                ),
              }
            : {})}
          keepAction={{
            label: "Save them as this day's note again",
            // Made afresh with the words kept, at the path the day was at; a note another app has
            // put there meanwhile is never written over ("note new" refuses), and the page says so.
            run: (text, stillHere) => {
              const asked = date;
              const visit = visits.current;
              return call("note new", {
                name: shown.path.replace(/^.*\//, "").replace(/\.md$/i, ""),
                folder: shown.path.includes("/") ? shown.path.replace(/\/[^/]*$/, "") : "",
                text,
              }).then(() => {
                // The page opens afresh on the saved day, the cursor in it, as a day started here;
                // the cursor only on the same visit to that day, as for start(): a day moved to
                // meanwhile is left as it is, and the day come back to by key opens at rest (Gemini
                // review of batch Q; Fable review, 10 December 2026).
                if (dayNow.current === asked && visits.current === visit) {
                  setStarted(true);
                  setLeftField(undefined);
                }
                // Opened afresh only while the editor held still is the one on the page: a day left
                // and come back to was opened afresh on its return, and opening it again would take
                // words typed there (Gemini review of a-q-review-fixes, 11 December 2026); but ]
                // then [ before the day between is drawn leaves the held editor in place, which
                // would otherwise stay read-only (Codex review, 13 December 2026).
                if (stillHere()) setRestored((n) => n + 1);
                setAdded((n) => n + 1);
              });
            },
          }}
          railTop={
            <>
              {todo}
              {date === today ? (
                <>
                  <NeedsCard />
                  <SafeAddressCard />
                  <InstallAppCard />
                  <FilingCard />
                  <KeyCard />
                  <MeaningCard />
                  <ExamplesCard changes={changes} />
                </>
              ) : null}
            </>
          }
          {...(elsewhere === date || leftField === visits.current
            ? { focus: false }
            : started
              ? { focus: true }
              : keyedRest
                ? { focus: false }
                : {})}
        />
      </div>
    );
  };
  return (
    <>
      {page()}
      {todoFor === date
        ? createPortal(
            <DoZone
              key={date}
              date={date}
              version={changes.version}
              {...(shown?.date === date && shown.exists ? { notePath: shown.path } : {})}
            />,
            todoCard,
          )
        : null}
    </>
  );
}
