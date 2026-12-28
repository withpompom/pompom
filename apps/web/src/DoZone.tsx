// Today's Do zone (step 18): tasks due that day, at a time, and overdue from earlier days. Each one
// ticks with its checkbox, moves to tomorrow with M (or to another day with Shift-M, typed in plain
// words), and opens its note with a click. Every change names the note's hash as listed, so a list
// that is out of date changes nothing; the list is fetched again after each change and on every
// change to the vault. A zone with nothing in it shows nothing.
import { useCallback, useEffect, useId, useRef, useState } from "react";
import { CommandFailed, call } from "./api.ts";
import { lineHash, rowParam } from "./citedRow.ts";
import { countMark } from "./countSource.ts";
import { Calendar } from "./icons.tsx";
import { useMinute } from "./minute.ts";
import { noteHref } from "./route.ts";

interface Task {
  path: string;
  line: number;
  text: string;
  withoutTime?: string;
  done: boolean;
  day?: string;
  time?: string;
  hash: string;
  private?: boolean;
  /** Its moment has passed, by now. */
  late?: boolean;
  /** A repeating task: its rule, "Every Monday", and where Skip moves an open one. */
  repeat?: { says: string; long: string; skip?: string };
}
interface Lists {
  date: string;
  missed: Task[];
  today: Task[];
  overdue: Task[];
  timed: Task[];
  /** Tasks whose notice has come and whose day has not (part B). */
  ahead?: Task[];
  /**
   * Later (B3): the next 14 days after today, each task once under the day it is listed on (`on`):
   * its own day, or its notice's for a task due after them (`notice`).
   */
  later?: (Task & { on: string; notice?: true })[];
  /**
   * Not dated: open tasks with no day in ordinary notes, by note and line, so every open task has
   * a place here (28 November 2026).
   */
  undated?: Task[];
  /** How many there are: `undated` is the first of them, the rest asked for by Show N more. */
  undatedTotal?: number;
  /**
   * Coming up's dates from tables (smart tables, step 9): each date in the next 30 days, one with a
   * reminder under its table left out.
   */
  dates?: TableDate[];
  /**
   * Overdue's dates from tables (docs/decisions.md, "Overdue table dates in To do", 23 November
   * 2026): each passed date in a column that looks ahead, oldest first, until the row's date changes.
   */
  overdueDates?: TableDate[];
}

/** A date in a table's row, opened at its row. */
interface TableDate {
  path: string;
  title: string;
  line: number;
  tableLine: number;
  heading: string | null;
  words: string;
  header: string;
  written: string;
  day: string;
  /** Overdue's only: the row's line as written and the column (zero-based), to open it to edit. */
  row?: string;
  column?: number;
}

/** Later's length on Today: the next 14 days (docs/reminders-review-plan.md, B3). */
const LATER_DAYS = 14;
/** Not dated shows this many when opened, the rest a click away. */
const UNDATED_SHOWN = 20;
/** How long the notice's tasks are looked for in a note still being drawn. */
const NOTE_DRAWN_MS = 3000;
/** The same once its words are there: its task boxes are drawn with them or just after. */
const BOXES_DRAWN_MS = 300;

/**
 * The open tasks with no time in the note beside today's To do card (today's daily note), lit for
 * 1.6 s in the row highlight, fading out unless motion is reduced. A line with a time, or with a
 * repeat's day, is not one the morning notice counts as today's.
 */
function noteTasksLit(zone: HTMLElement | null, still: boolean): HTMLElement[] {
  // With nothing of its own to list, the card is not drawn: the page is then the one note shown.
  const page = zone?.closest(".note-layout") ?? document.querySelector(".note-layout");
  const lines = [
    ...(page?.querySelectorAll<HTMLElement>(
      "article.note-card .live-editor .cm-content > .cm-line",
    ) ?? []),
  ].filter(
    (l) =>
      l.querySelector("input.cm-lp-task:not(:checked)") &&
      !l.querySelector(".cm-lp-time, .cm-lp-daypill"),
  );
  // The same shape as the card's lit rows: a rounded box hugging the task's words with 6 px of room.
  // It is drawn in the note's card, first in its order so the editor's words paint over it, and not
  // on the editor's own line, whose box spans the column and whose scroller clips any room round it.
  for (const l of lines) {
    const card = l.closest<HTMLElement>("article.note-card");
    if (!card) continue;
    const words = document.createRange();
    words.selectNodeContents(l);
    const r = words.getBoundingClientRect();
    const c = card.getBoundingClientRect();
    const glow = document.createElement("div");
    glow.className = "note-lit";
    glow.dataset.text = (l.textContent ?? "").trim();
    glow.style.left = `${r.left - c.left - card.clientLeft - 6}px`;
    glow.style.top = `${r.top - c.top - card.clientTop - 6}px`;
    glow.style.width = `${r.width + 12}px`;
    glow.style.height = `${r.height + 12}px`;
    card.prepend(glow);
    const fade = still
      ? [{ opacity: 1 }, { opacity: 1 }]
      : [{ opacity: 1 }, { opacity: 1, offset: 0.7 }, { opacity: 0 }];
    const gone = () => glow.remove();
    glow.animate(fade, { duration: 1600 }).finished.then(gone, gone);
  }
  return lines;
}

/**
 * A Later day's heading: its date alone for one task, "Tue 1 Dec · 3 tasks" for more, so a bare
 * number never reads as part of the date (28 November 2026).
 */
export function laterDayLabel(day: string, tasks: number): string {
  const { date, count } = laterDayParts(day, tasks);
  return count ? `${date} · ${count}` : date;
}

/** The same heading in its parts, so the count alone carries its K1 marker (countMark). */
export function laterDayParts(day: string, tasks: number): { date: string; count?: string } {
  return tasks > 1 ? { date: shortDay(day), count: `${tasks} tasks` } : { date: shortDay(day) };
}

/**
 * The overdue fold's words: tasks and a table's dates each named, "1 overdue task, 2 overdue
 * dates", never a table's date counted as a task (bug hunt r8, 4 December 2026). Each part is its
 * own count site (countMark "overdue-tasks" and "overdue-dates"), checked by K1 against today --json.
 */
export function overdueParts(tasks: number, dates: number): { tasks?: string; dates?: string } {
  return {
    ...(tasks ? { tasks: `${tasks} overdue task${tasks === 1 ? "" : "s"}` } : {}),
    ...(dates ? { dates: `${dates} overdue date${dates === 1 ? "" : "s"}` } : {}),
  };
}

/** Asked from the morning notice's card: today's Do card shows the tasks it counted. */
const SHOW_TASKS = "pompom-show-tasks";
let showWanted = 0;
/**
 * The morning notice's "Show it" / "Open Today" (22 November 2026): today's Do card comes into
 * view with the tasks the notice counted (no time, due today or open from earlier days) lit for a
 * moment. Asked before Today is drawn, it is done once its lists arrive, within 10 seconds.
 */
export function showTasks(): void {
  showWanted = Date.now();
  window.dispatchEvent(new Event(SHOW_TASKS));
}

/** Today on this Mac's clock: "tomorrow" always means the day after today, whichever page is open. */
function today(): string {
  const t = new Date();
  const p = (n: number) => String(n).padStart(2, "0");
  return `${t.getFullYear()}-${p(t.getMonth() + 1)}-${p(t.getDate())}`;
}

/**
 * Where "the next day" takes a task: the day after today for one due today or earlier, the day
 * after its own day for one still to come. Never earlier than it was.
 */
function nextFor(t: Task): string {
  const now = today();
  const own = t.day ?? now;
  return shift(own > now ? own : now, 1);
}

function shift(day: string, by: number): string {
  const [y, m, d] = day.split("-").map(Number) as [number, number, number];
  const t = new Date(y, m - 1, d + by);
  const p = (n: number) => String(n).padStart(2, "0");
  return `${t.getFullYear()}-${p(t.getMonth() + 1)}-${p(t.getDate())}`;
}

const shortDay = (day: string) => {
  const [y, m, d] = day.split("-").map(Number) as [number, number, number];
  return new Intl.DateTimeFormat("en-GB", {
    weekday: "short",
    day: "numeric",
    month: "short",
  }).format(new Date(y, m - 1, d));
};

/** "19 Nov": a date that passed, said after the next one's full day. */
const shortDayOnly = (day: string) => {
  const [y, m, d] = day.split("-").map(Number) as [number, number, number];
  return new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short" }).format(
    new Date(y, m - 1, d),
  );
};

/** A date that passed: its year too when it is not this year's ("Mon 3 Nov 2025"). */
const pastDay = (day: string, today: string) =>
  day.slice(0, 4) === today.slice(0, 4) ? shortDay(day) : `${shortDay(day)} ${day.slice(0, 4)}`;

/** Where a table's date is: its heading, else a daily note as its day, else the note's title. */
const tableDatePlace = (d: { path: string; title: string; heading: string | null }) =>
  d.heading ?? (/^Daily\/\d{4}-\d{2}-\d{2}\.md$/.test(d.path) ? placeOf(d.path) : d.title);

/** A daily note's path in a task's words, as its link leaves it there. */
const DAY_IN_WORDS = /(^|\s)Daily\/(\d{4}-\d{2}-\d{2})(?=$|[\s.,;:!?)])/g;

/** A day that exists ("2026-02-31" does not). */
const realDay = (day: string) => {
  const [y, m, d] = day.split("-").map(Number) as [number, number, number];
  const t = new Date(y, m - 1, d);
  return t.getMonth() === m - 1 && t.getDate() === d;
};

/**
 * Core takes out a time shown apart, including a leading time. The `!` mark goes too. A link to the
 * task's own day goes too, since its day is shown beside it, and another day reads as its day,
 * "Wed 21 Oct", as links do in the note (20 October 2026). A task of nothing but its day keeps
 * the day as its words.
 */
const words = (t: Task) => {
  const text = (t.time && t.withoutTime ? t.withoutTime : t.text).replace(/^!\s*/, "");
  const days = (own: boolean) =>
    text
      .replace(DAY_IN_WORDS, (m, space: string, day: string) =>
        !realDay(day) ? m : own && day === t.day ? "" : `${space}${shortDay(day)}`,
      )
      .trim();
  return days(true) || days(false) || text;
};

/** Where a task is: its note, or a daily note as its day. */
const placeOf = (path: string) => {
  const day = /^Daily\/(\d{4}-\d{2}-\d{2})\.md$/.exec(path)?.[1];
  return day ? shortDay(day) : path.replace(/\.md$/i, "");
};
/** A row's day and place; a daily note's own day is said once ("Sat 31 Oct", not twice). */
export const metaOf = (t: Pick<Task, "path" | "day">, showDay: boolean, notePath?: string) => {
  const day = showDay && t.day ? shortDay(t.day) : "";
  const place = t.path === notePath ? "" : placeOf(t.path);
  return [day, place === day ? "" : place].filter(Boolean).join(" · ");
};
/**
 * Where a task in Later was written, shown only on hover or focus so the list stays calm (17 November 2026: "a", then "b", one line): "Thu 29 Oct's note" or another note's name beside the
 * moves, "Written in Thu 29 Oct's note" (a note with its folder) in full as its tooltip; nothing for the note on the page.
 */
export const sourceOf = (t: Pick<Task, "path">, notePath?: string) => {
  if (t.path === notePath) return undefined;
  const day = /^Daily\/(\d{4}-\d{2}-\d{2})\.md$/.exec(t.path)?.[1];
  const name = t.path.replace(/\.md$/i, "");
  const short = day ? `${shortDay(day)}'s note` : name.replace(/^.*\//, "");
  // In full, a note keeps its folder, so two notes of one name are told apart.
  return { short, full: `Written in ${day ? short : name}` };
};
/** A task as listed: its note, line and the note's hash, so a refreshed list never stands in. */
const keyOf = (t: Task) => `${t.path}:${t.line}:${t.hash}`;

/**
 * The Do card, at the top of the day's side rail. It never repeats the note beside it: a task
 * written there is ticked there. It lists what would otherwise be missed (tasks due that day in
 * other notes, what is overdue, missed reminders) and the day's schedule, every timed task by time,
 * the one list where order adds something the note does not show.
 */
export function DoZone({
  date,
  version,
  notePath,
}: {
  date: string;
  version: number;
  /** The note on the page: its tasks are there already. */
  notePath?: string;
}) {
  const [lists, setLists] = useState<Lists | undefined>();
  const [openOverdue, setOpenOverdue] = useState(true);
  // Each overdue table date's line, read with its link (aria-describedby).
  const idBase = useId();
  // The tasks lit for a moment by the morning notice's button, and the zone it brings into view.
  const [asked, setAsked] = useState(() =>
    date === today() && Date.now() - showWanted < 10_000 ? 1 : 0,
  );
  const [lit, setLit] = useState<Set<string>>(new Set());
  const zone = useRef<HTMLElement>(null);
  const litTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const litFrame = useRef(0);
  useEffect(() => {
    const ask = () => setAsked((n) => n + 1);
    window.addEventListener(SHOW_TASKS, ask);
    return () => window.removeEventListener(SHOW_TASKS, ask);
  }, []);
  /** Later is folded until opened, so the day's own list stays first (B3). */
  const [openLater, setOpenLater] = useState(false);
  /** Not dated is folded until opened, and shows its first ones until asked for all. */
  const [openUndated, setOpenUndated] = useState(false);
  const [allUndated, setAllUndated] = useState(false);
  const [problem, setProblem] = useState<string | undefined>();
  /**
   * A move's privacy question (Private I21, 23 November 2026): a task carried from a private
   * day to one that is not, or its undo, asks here before the words are no longer private; the
   * answer runs it again bound to the question's token, so a change since asks again.
   */
  const [question, setQuestion] = useState<
    | { message: string; answer: string; again: (token: string) => Promise<void>; token: string }
    | undefined
  >();
  const answerButton = useRef<HTMLButtonElement>(null);
  /** Move all as this render has it, so an answer moves the card's tasks as they are then. */
  const moveAllNow = useRef<(answer: Record<string, unknown>) => Promise<void>>(undefined);
  useEffect(() => {
    if (question) answerButton.current?.focus();
  }, [question]);
  /** True when `e` was a privacy question, now shown with its answer. */
  const asks = (e: unknown, again: (token: string) => Promise<void>) => {
    // A question with no token could not be answered: said as a problem, never asked again.
    if (!(e instanceof CommandFailed && e.code === "privacy_change" && e.data.token)) return false;
    setQuestion({
      message: e.message,
      answer: e.data.answer ?? "Move anyway",
      token: e.data.token,
      again,
    });
    return true;
  };
  /** The last Move all to today, kept until it is undone or something else is done. */
  const [movedAll, setMovedAll] = useState<{ change: number; count: number } | undefined>();
  /** The task whose "another day" box is open, as it was listed when the box opened. */
  const [moving, setMoving] = useState<Task | undefined>();
  const ticket = useRef(0);
  const [when, setWhen] = useState("");
  /** The last repeating task ticked here: its next date, and the change that Undo takes back. */
  const [doneNext, setDoneNext] = useState<
    | { next?: string; skipped: string[]; change?: number; already?: boolean; finished?: boolean }
    | undefined
  >();
  /** The latest repeating tick asked for: an earlier answer arriving after it is not said. */
  const tickTicket = useRef(0);
  /** Ticked here and not yet seen in a fresh list: shown ticked at once. */
  const [ticked, setTicked] = useState<Set<string>>(new Set());
  /** The newest lists asked for, so a tick waits for the one that will be shown. */
  const latest = useRef<Promise<void> | undefined>(undefined);

  // Only the latest answer is shown: an older one arriving late, or another day's, is dropped.
  // Settles once the answer is shown (or dropped), so a tick can keep its box until then.
  const load = useCallback((): Promise<void> => {
    const mine = ++ticket.current;
    // Later is today's alone: another day's page shows that day.
    // Not dated sends its first ones; all of them once asked for (a vault may hold thousands).
    const p = call<Lists>(
      "today",
      date === today()
        ? { date, ahead: LATER_DAYS, ...(allUndated ? { undated: 100_000 } : {}) }
        : { date },
    ).then(
      (l) => {
        if (mine === ticket.current && l.date === date) setLists(l);
      },
      (e) => {
        if (mine === ticket.current)
          setProblem(e instanceof CommandFailed ? e.message : "Tasks could not be read just now.");
      },
    );
    latest.current = p;
    return p;
  }, [date, allUndated]);
  /** Settles once the newest load has, however many began while waiting (the tick's own write
   *  bumps the vault's version and starts another, which drops the tick's answer). */
  const shown = async () => {
    let p: Promise<void> | undefined;
    while (p !== latest.current) {
      p = latest.current;
      await p;
    }
  };
  // A new day starts empty, never with the last day's list.
  // biome-ignore lint/correctness/useExhaustiveDependencies: reset when the day changes
  useEffect(() => {
    setLists(undefined);
    setMoving(undefined);
    setDoneNext(undefined);
  }, [date]);
  // Fetched again when the vault changes and when the day turns. Within a day, what has become
  // late is worked out here each minute, so the server is not asked to read every task again.
  useMinute();
  const day = today();
  // biome-ignore lint/correctness/useExhaustiveDependencies: fetched again when the vault changes
  useEffect(() => {
    void load();
  }, [load, version, day]);
  const late = (t: Task) => {
    if (t.done || !t.day) return false;
    if (t.day < day) return true;
    const n = new Date();
    const now = `${String(n.getHours()).padStart(2, "0")}:${String(n.getMinutes()).padStart(2, "0")}`;
    return t.day === day && t.time !== undefined && t.time < now;
  };

  const run = async (command: string, input: Record<string, unknown>) => {
    setProblem(undefined);
    setQuestion(undefined);
    try {
      await call(command, input);
    } catch (e) {
      if (!asks(e, (token) => run(command, { ...input, privacy: "accept", confirm: token })))
        setProblem(e instanceof CommandFailed ? e.message : "That did not work just now.");
    }
    await load();
  };
  const tick = async (t: Task) => {
    setTicked((s) => new Set(s).add(keyOf(t)));
    setDoneNext(undefined);
    const mine = ++tickTicket.current;
    if (t.repeat && !t.done) {
      // A repeating task: the next one is written in the same change, and said here with an Undo
      // that takes both back (docs/recurring-tasks-plan.md, section 7).
      setProblem(undefined);
      try {
        const r = await call<{
          repeat?: {
            next?: string;
            skipped?: string[];
            already?: boolean;
            finished?: boolean;
            change?: number;
          };
        }>("task tick", { path: t.path, line: t.line, hash: t.hash, undo: false });
        if (r.repeat && mine === tickTicket.current)
          setDoneNext({
            ...(r.repeat.next ? { next: r.repeat.next } : {}),
            skipped: r.repeat.skipped ?? [],
            ...(r.repeat.change !== undefined ? { change: r.repeat.change } : {}),
            ...(r.repeat.already ? { already: true } : {}),
            ...(r.repeat.finished ? { finished: true } : {}),
          });
      } catch (e) {
        setProblem(e instanceof CommandFailed ? e.message : "That did not work just now.");
      }
      await load();
    } else await run("task tick", { path: t.path, line: t.line, hash: t.hash, undo: t.done });
    // Cleared only once the newest lists read after the tick are shown, so the box never blinks
    // off between the tick's answer and the new lists (Stream C's Windows run, 10 November 2026).
    // Only this task's key goes: another tick still waiting keeps its box.
    await shown();
    setTicked((s) => {
      const left = new Set(s);
      left.delete(keyOf(t));
      return left;
    });
  };
  /** Skip a repeating task to its next date: the line moves, nothing is ticked. */
  const skip = (t: Task) => {
    setDoneNext(undefined);
    void run("task skip", { path: t.path, line: t.line, hash: t.hash });
  };
  const undoDone = async () => {
    if (doneNext?.change === undefined) return;
    setProblem(undefined);
    try {
      await call("change undo", { id: doneNext.change });
      setDoneNext(undefined);
    } catch (e) {
      setProblem(e instanceof CommandFailed ? e.message : "That could not be undone just now.");
    }
    void load();
  };
  const moveTo = (t: Task, to: string) => {
    setMoving(undefined);
    setDoneNext(undefined);
    setWhen("");
    void run("task move", { path: t.path, line: t.line, hash: t.hash, to });
  };
  /** Another day, from words such as "monday" or "下周三", read by the same reader as task add. */
  const moveToWords = async (t: Task) => {
    setProblem(undefined);
    try {
      const day = await call<{ day: string }>("task when", { words: when });
      moveTo(t, day.day);
    } catch (e) {
      setProblem(e instanceof CommandFailed ? e.message : "That day could not be read.");
    }
  };

  // Only today's card answers, once its lists are here; what it lights, it lets go after 1.6 s.
  // biome-ignore lint/correctness/useExhaustiveDependencies: run when asked and when the lists arrive
  useEffect(() => {
    if (!asked || !lists || date !== today()) return;
    setAsked(0);
    showWanted = 0;
    const away = (t: Task) => t.path !== notePath && !t.time && !t.done;
    const keys = [
      ...lists.today.filter(away),
      ...lists.overdue.filter((t) => away(t) && !!t.day && t.day < date),
    ].map(keyOf);
    if (keys.some((k) => lists.overdue.some((t) => keyOf(t) === k))) setOpenOverdue(true);
    setLit(new Set(keys));
    const still = matchMedia("(prefers-reduced-motion: reduce)").matches;
    // Today's own note: its open tasks with no time are counted too, and lit where they are
    // written (22 November 2026). An animation, not a class: the editor owns its lines. The lists
    // can come before the note is drawn: its lines are looked for until they are there, for a while.
    let until = performance.now() + NOTE_DRAWN_MS;
    let drawn = false;
    let shown = false;
    const show = () => {
      const row = zone.current?.querySelector(".do-flash");
      if (row && !shown) {
        shown = true;
        row.scrollIntoView({ block: "center", behavior: still ? "auto" : "smooth" });
      }
      const inNote = notePath ? noteTasksLit(zone.current, still) : [];
      if (!drawn && document.querySelector(".note-layout article.note-card .cm-content")) {
        drawn = true;
        until = Math.min(until, performance.now() + BOXES_DRAWN_MS);
      }
      if (notePath && !inNote.length && performance.now() < until) {
        litFrame.current = requestAnimationFrame(show);
        return;
      }
      if (!shown)
        (inNote[0] ?? zone.current)?.scrollIntoView({
          block: "center",
          behavior: still ? "auto" : "smooth",
        });
    };
    cancelAnimationFrame(litFrame.current);
    litFrame.current = requestAnimationFrame(show);
    clearTimeout(litTimer.current);
    litTimer.current = setTimeout(() => setLit(new Set()), 1600);
  }, [asked, lists]);
  useEffect(() => () => clearTimeout(litTimer.current), []);
  // Another day, or the page left: its note's lines are no longer looked for.
  // biome-ignore lint/correctness/useExhaustiveDependencies: let go when the day or its note changes
  useEffect(() => () => cancelAnimationFrame(litFrame.current), [date, notePath]);

  if (!lists) return problem ? <p className="edit-notice">{problem}</p> : null;
  const elsewhere = (t: Task) => t.path !== notePath;
  const others = lists.today.filter(elsewhere);
  const overdue = lists.overdue.filter(elsewhere);
  // A missed reminder from the note on the page is marked late there already.
  const missed = lists.missed.filter(elsewhere);
  const ahead = lists.ahead ?? [];
  const dates = lists.dates ?? [];
  const overdueDates = lists.overdueDates ?? [];
  const later = lists.later ?? [];
  const undated = lists.undated ?? [];
  const undatedTotal = lists.undatedTotal ?? undated.length;
  const total =
    missed.length +
    others.length +
    lists.timed.length +
    overdue.length +
    overdueDates.length +
    ahead.length;
  // The heading counts tasks; a table's date is not one, though Overdue's fold counts it.
  const tasks = total - overdueDates.length;
  const overdueWords = overdueParts(overdue.length, overdueDates.length);
  if (
    total === 0 &&
    later.length === 0 &&
    undated.length === 0 &&
    !dates.length &&
    !movedAll &&
    !doneNext
  )
    return null;
  // Later's days, in order, each with its tasks.
  const laterDays: [string, typeof later][] = [];
  for (const t of later) {
    const last = laterDays.at(-1);
    if (last && last[0] === t.on) last[1].push(t);
    else laterDays.push([t.on, [t]]);
  }
  // One command, so the tasks arrive together and one undo puts them all back; what could not move
  // is said, with its reason, in the zone's usual notice.
  // The answer runs it again with the lists and the day as they are then: a token bound to other
  // tasks or another day asks again rather than moving what is no longer on the card.
  const moveAllToToday = async (answer: Record<string, unknown> = {}): Promise<void> => {
    const input = {
      tasks: overdue.map((t) => ({ path: t.path, line: t.line, hash: t.hash })),
      to: today(),
      ...answer,
    };
    setProblem(undefined);
    setQuestion(undefined);
    setMovedAll(undefined);
    setDoneNext(undefined);
    try {
      const r = await call<{ moved: number; change?: number; left: { reason: string }[] }>(
        "task move all",
        input,
      );
      if (r.change !== undefined) setMovedAll({ change: r.change, count: r.moved });
      if (r.left.length) setProblem([...new Set(r.left.map((l) => l.reason))].join(" "));
    } catch (e) {
      if (
        !asks(
          e,
          (token) =>
            moveAllNow.current?.({ privacy: "accept", confirm: token }) ?? Promise.resolve(),
        )
      )
        setProblem(e instanceof CommandFailed ? e.message : "That did not work just now.");
    }
    void load();
  };

  moveAllNow.current = moveAllToToday;

  // One undo puts every task back, in every note it touched, as it was.
  const undoMoveAll = async (
    id = movedAll?.change,
    answer: Record<string, unknown> = {},
  ): Promise<void> => {
    if (id === undefined) return;
    setProblem(undefined);
    setQuestion(undefined);
    try {
      await call("change undo", { id, ...answer });
      setMovedAll(undefined);
    } catch (e) {
      // Undoing a move into a private day asks before the words leave it (Private I21).
      if (!asks(e, (token) => undoMoveAll(id, { privacy: "accept", confirm: token })))
        setProblem(e instanceof CommandFailed ? e.message : "That could not be undone just now.");
    }
    void load();
  };

  // In Later (`later`), the row's note and its moves wait for the pointer or the focus (17 November 2026: "a"); today's and late tasks keep them in sight.
  const row = (t: Task, showDay: boolean, notice = false, later = false) => (
    <li
      key={keyOf(t)}
      className={`do-task${late(t) ? " do-late" : ""}${later ? " do-later-task" : ""}${lit.has(keyOf(t)) ? " do-flash" : ""}`}
    >
      <input
        type="checkbox"
        checked={t.done || ticked.has(keyOf(t))}
        aria-label={`Done: ${words(t)}${t.time && t.withoutTime ? ` ${t.time}` : ""}`}
        onChange={() => void tick(t)}
        onKeyDown={(e) => {
          if (e.key === "m" || e.key === "M") {
            e.preventDefault();
            if (e.shiftKey) setMoving(t);
            else moveTo(t, nextFor(t));
          }
        }}
      />
      {t.time ? (
        <span className="do-time" aria-hidden={t.withoutTime ? true : undefined}>
          {t.time}
        </span>
      ) : null}
      {late(t) && !showDay ? <span className="do-late-mark">late</span> : null}
      {notice ? (
        <span
          className="do-notice-mark"
          title={t.day ? `Reminder for ${shortDay(t.day)}` : "Reminder"}
        >
          reminder
        </span>
      ) : null}
      <a
        className="do-text"
        href={noteHref(t.path)}
        // Under a pointer the moves have the row's end to themselves: where it was written is here.
        title={later ? sourceOf(t, notePath)?.full : undefined}
      >
        {words(t)}
        {t.repeat ? (
          <span
            className="do-repeat"
            role="img"
            title={`Repeats ${t.repeat.long}`}
            aria-label={`, repeats ${t.repeat.long}`}
          >
            ↻
          </span>
        ) : null}
        {t.repeat ? (
          // How often, in words beside the mark; said to a screen reader by the mark's own label.
          <span className="do-repeat-rule" aria-hidden="true">
            {t.repeat.long}
          </span>
        ) : null}
      </a>
      <span className="do-meta">
        {later ? (showDay && t.day ? shortDay(t.day) : "") : metaOf(t, showDay, notePath)}
      </span>
      <span className={later ? "do-actions do-later-more" : "do-actions"}>
        {later && sourceOf(t, notePath) ? (
          <span className="do-source" title={sourceOf(t, notePath)?.full}>
            {/* Said to a screen reader, which does not read the tooltip. */}
            <span className="visually-hidden">Written in </span>
            {sourceOf(t, notePath)?.short}
          </span>
        ) : null}
        {t.repeat?.skip && late(t) ? (
          <button
            type="button"
            className="do-move"
            title="Skip this one: the task moves to its next date, nothing ticked"
            onClick={() => skip(t)}
          >
            Skip to {shortDay(t.repeat.skip)}
          </button>
        ) : null}
        <button
          type="button"
          className="do-move"
          title={
            nextFor(t) === shift(today(), 1) ? "Move to tomorrow (M)" : "Move to the next day (M)"
          }
          onClick={() => moveTo(t, nextFor(t))}
        >
          {nextFor(t) === shift(today(), 1) ? "Tomorrow" : "Next day"}
        </button>
        <button
          type="button"
          className="do-move"
          title="Move to another day (Shift-M)"
          onClick={() => setMoving(moving && keyOf(moving) === keyOf(t) ? undefined : t)}
        >
          Another day
        </button>
      </span>
      {moving && keyOf(moving) === keyOf(t) ? (
        <form
          className="do-when"
          onSubmit={(e) => {
            e.preventDefault();
            void moveToWords(moving);
          }}
        >
          <input
            // biome-ignore lint/a11y/noAutofocus: opened by a key on purpose, to type the day
            autoFocus
            value={when}
            placeholder="monday, next friday, 下周三, 2026-10-20"
            aria-label="Move to which day"
            onChange={(e) => setWhen(e.currentTarget.value)}
            onKeyDown={(e) => {
              if (e.key === "Escape") setMoving(undefined);
            }}
          />
          <button type="submit" className="settings-button">
            Move
          </button>
        </form>
      ) : null}
    </li>
  );

  return (
    <section ref={zone} className="do-zone do-card" aria-labelledby="do-heading" data-date={date}>
      <h2 id="do-heading" className="rail-title do-title">
        To do{" "}
        <span className="do-count" {...countMark("tasks")}>
          {tasks === 1
            ? "1 task"
            : tasks > 1
              ? `${tasks} tasks`
              : overdueDates.length === 1
                ? "1 overdue date"
                : overdueDates.length
                  ? `${overdueDates.length} overdue dates`
                  : "nothing today"}
        </span>
      </h2>
      {missed.length ? (
        <>
          <h3 className="do-sub">Missed while the computer was asleep or off</h3>
          <ul className="do-list">{missed.map((t) => row(t, true))}</ul>
        </>
      ) : null}
      {lists.timed.length ? (
        <>
          <h3 className="do-sub">Schedule</h3>
          <ul className="do-list do-schedule">{lists.timed.map((t) => row(t, false))}</ul>
        </>
      ) : null}
      {others.length ? (
        <>
          <h3 className="do-sub">From other notes</h3>
          <ul className="do-list" aria-label="Due today">
            {others.map((t) => row(t, false))}
          </ul>
        </>
      ) : null}
      {overdue.length || overdueDates.length ? (
        <>
          <h3 className="do-sub do-overdue-head">
            <button
              type="button"
              className="do-fold"
              aria-expanded={openOverdue}
              onClick={() => setOpenOverdue((o) => !o)}
            >
              {overdueWords.tasks ? (
                <span {...countMark("overdue-tasks")}>{overdueWords.tasks}</span>
              ) : null}
              {overdueWords.tasks && overdueWords.dates ? ", " : null}
              {overdueWords.dates ? (
                <span {...countMark("overdue-dates")}>{overdueWords.dates}</span>
              ) : null}
            </button>
            {/* A table's date is changed in its table, never moved: Move all is for tasks. */}
            {openOverdue && overdue.length ? (
              <button type="button" className="do-move" onClick={() => void moveAllToToday()}>
                Move all to today
              </button>
            ) : null}
          </h3>
          {openOverdue ? (
            <ul className="do-list" aria-label="Overdue">
              {overdue.map((t) => row(t, true))}
              {overdueDates.map((d, i) => {
                const where = tableDatePlace(d);
                const href = (again?: string) =>
                  noteHref(
                    d.path,
                    `L${d.line}`,
                    undefined,
                    undefined,
                    rowParam({
                      table: d.tableLine,
                      line: d.line,
                      cells: [],
                      ...(d.row !== undefined ? { hash: lineHash(d.row) } : {}),
                      edit: {
                        column: d.column ?? 0,
                        header: d.header,
                        ...(again ? { again } : {}),
                      },
                    }),
                  );
                return (
                  <li
                    key={`${d.path}:${d.line}:${d.column ?? d.header}:${d.day}`}
                    className="do-task do-table-date do-overdue-date"
                  >
                    {/* In the checkbox's place: a date in a table, not a task to tick. */}
                    <span className="do-date-mark" title="A date in a table">
                      <Calendar />
                    </span>
                    <a
                      className="do-text"
                      href={href()}
                      // Each press its own address, so a second press opens the cell again.
                      onClick={(e) => {
                        if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey)
                          return;
                        e.preventDefault();
                        window.location.hash = href(Date.now().toString(36)).slice(1);
                      }}
                      title={`${d.header} ${d.written}, in ${where}: open the row to change the date`}
                      aria-describedby={`${idBase}-od-${i}`}
                    >
                      {d.words}
                    </a>
                    <span className="do-meta" id={`${idBase}-od-${i}`}>
                      {[d.header, pastDay(d.day, date), where].filter(Boolean).join(" · ")}
                      <span className="visually-hidden">, overdue: open to change the date</span>
                    </span>
                  </li>
                );
              })}
            </ul>
          ) : null}
        </>
      ) : null}
      {ahead.length || dates.length ? (
        <>
          <h3 className="do-sub">Coming up</h3>
          <ul className="do-list do-ahead" aria-label="Coming up">
            {ahead.map((t) => (
              <li key={keyOf(t)} className="do-ahead-task">
                <a className="do-text" href={noteHref(t.path)}>
                  {words(t)}
                </a>
                <span className="do-meta">
                  {[t.day ? shortDay(t.day) : "", t.time ?? ""].filter(Boolean).join(" ")}
                </span>
              </li>
            ))}
            {dates.map((d) => (
              <li
                key={`${d.path}:${d.line}:${d.header}:${d.day}`}
                className="do-ahead-task do-table-date"
              >
                <a
                  className="do-text"
                  href={noteHref(d.path, `L${d.line}`)}
                  title={`${d.header} ${d.written}, in ${d.heading ?? d.title}`}
                >
                  {d.words}
                </a>
                <span className="do-meta">
                  {d.header} · {shortDay(d.day)}
                </span>
              </li>
            ))}
          </ul>
        </>
      ) : null}
      {laterDays.length ? (
        <>
          <h3 className="do-sub do-later-head">
            <button
              type="button"
              className="do-fold do-later-fold"
              aria-expanded={openLater}
              onClick={() => setOpenLater((o) => !o)}
            >
              Later ·{" "}
              <span {...countMark("later-tasks")}>
                {later.length === 1 ? "1 task" : `${later.length} tasks`}
              </span>{" "}
              in the next {LATER_DAYS} days
            </button>
          </h3>
          {openLater
            ? laterDays.map(([on, tasks]) => (
                <div key={on} className="do-later-day">
                  <h4 className="do-later-date">
                    {shortDay(on)}
                    {laterDayParts(on, tasks.length).count ? (
                      <>
                        {" · "}
                        <span {...countMark("later-day-tasks")}>
                          {laterDayParts(on, tasks.length).count}
                        </span>
                      </>
                    ) : null}
                  </h4>
                  <ul className="do-list" aria-label={`Later, ${shortDay(on)}`}>
                    {tasks.map((t) => row(t, t.notice === true, t.notice === true, true))}
                  </ul>
                </div>
              ))
            : null}
        </>
      ) : null}
      {undated.length ? (
        <>
          <h3 className="do-sub do-undated-head">
            <button
              type="button"
              className="do-fold do-undated-fold"
              aria-expanded={openUndated}
              onClick={() => setOpenUndated((o) => !o)}
            >
              Not dated ·{" "}
              <span {...countMark("undated-tasks")}>
                {undatedTotal === 1 ? "1 task" : `${undatedTotal} tasks`}
              </span>
            </button>
          </h3>
          {openUndated ? (
            <>
              <ul className="do-list" aria-label="Not dated">
                {(allUndated ? undated : undated.slice(0, UNDATED_SHOWN)).map((t) =>
                  row(t, false, false, true),
                )}
              </ul>
              {undatedTotal > UNDATED_SHOWN ? (
                <button
                  type="button"
                  className="text-button do-undated-more"
                  onClick={() => setAllUndated((a) => !a)}
                >
                  {allUndated ? "Show fewer" : `Show ${undatedTotal - UNDATED_SHOWN} more`}
                </button>
              ) : null}
            </>
          ) : null}
        </>
      ) : null}
      {doneNext ? (
        <p className="do-undo" role="status">
          {doneNext.finished
            ? "Done. Series finished."
            : doneNext.already
              ? "Done. The next one is already in the note."
              : `Done. Next: ${doneNext.next ? shortDay(doneNext.next) : ""}${
                  doneNext.skipped.length
                    ? `; ${doneNext.skipped.map(shortDayOnly).join(", ")} passed`
                    : ""
                }.`}{" "}
          {doneNext.change !== undefined ? (
            <button type="button" className="text-button" onClick={() => void undoDone()}>
              Undo
            </button>
          ) : null}
        </p>
      ) : null}
      {movedAll ? (
        <p className="do-undo">
          Moved {movedAll.count} {movedAll.count === 1 ? "task" : "tasks"} to today.{" "}
          <button type="button" className="text-button" onClick={() => void undoMoveAll()}>
            Undo
          </button>
        </p>
      ) : null}
      {question ? (
        <div className="do-question" role="alert">
          <p className="move-question-text">{question.message}</p>
          <div className="rename-confirm">
            <button
              type="button"
              ref={answerButton}
              className="rename-yes"
              onClick={() => {
                const q = question;
                setQuestion(undefined);
                void q.again(q.token);
              }}
            >
              {question.answer}
            </button>
            <button type="button" onClick={() => setQuestion(undefined)}>
              Cancel
            </button>
          </div>
        </div>
      ) : null}
      {problem ? <p className="edit-notice">{problem}</p> : null}
    </section>
  );
}
