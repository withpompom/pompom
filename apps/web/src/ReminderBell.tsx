// The bell (notifications plan): how many reminders are open now, on every screen. Click it, or
// press N, for the list, each with Done, its snoozes, Tomorrow and Another time. A reminder that arrives while
// a Pompom tab is open also shows as a card in the corner, with the same answers. A reminder is
// your own words, so it is drawn in ink with solid lines. Focus sessions start and end here too.
// Every answer is a command (`reminder answer`), named by the reminder's opaque id.
import { useCallback, useEffect, useRef, useState } from "react";
import { CommandFailed, call } from "./api.ts";
import { CountPill } from "./CountPill.tsx";
import { countMark } from "./countSource.ts";
import { showTasks } from "./DoZone.tsx";
import { signal } from "./mascot/signals.ts";
import { moveInPlace, noteHref, parseRoute } from "./route.ts";

interface Open {
  id: string;
  path: string;
  line: number;
  text: string;
  day: string;
  time: string;
  state: "open" | "missed" | "held" | "snoozed";
  important: boolean;
  snoozeUntil?: number;
  private?: boolean;
  /** A notice before the event: no Tomorrow, which would move the event (part B). */
  kind?: "notice" | "undated";
  /**
   * The snoozes beyond In 10 minutes: for a notice those that still land before the event (A4),
   * for a task In 1 hour and, before 17:00, This evening (B2).
   */
  later?: Later[];
}
type Later = "hour" | "evening" | "tomorrow";
interface Focus {
  active: boolean;
  started?: number;
  ends?: number;
}
/** What the server sends a tab when a reminder or a notice arrives. */
export interface Arrival {
  kind: "reminder" | "nudge" | "missed" | "held" | "test" | "morning";
  key: string;
  id?: string;
  /** A notice before the event, and its snoozes that land before it (A4). */
  before?: boolean;
  later?: Later[];
  /** The morning notice: how many tasks it counts, never which. */
  count?: number;
  title: string;
  body: string;
}

type Action = "done" | "snooze" | "tomorrow" | "gotit" | "hour" | "evening";

const hhmm = (t: number) =>
  new Date(t).toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit", hour12: false });

/** When a snooze ends: its time today, else its day too ("Fri 6 Nov, 09:00"). */
const until = (t: number) => {
  const d = new Date(t);
  const now = new Date();
  const sameDay = d.toDateString() === now.toDateString();
  if (sameDay) return hhmm(t);
  const day = new Intl.DateTimeFormat("en-GB", {
    weekday: "short",
    day: "numeric",
    month: "short",
  }).format(d);
  return `${day}, ${hhmm(t)}`;
};

const dayLabel = (day: string) => {
  const [y, m, d] = day.split("-").map(Number) as [number, number, number];
  return new Intl.DateTimeFormat("en-GB", {
    weekday: "short",
    day: "numeric",
    month: "short",
  }).format(new Date(y, m - 1, d));
};

const STATE: Record<Open["state"], string> = {
  open: "",
  missed: "Missed while the computer was asleep",
  held: "Held while you focus",
  snoozed: "Snoozed",
};

function BellIcon() {
  return (
    <svg
      viewBox="0 0 24 24"
      aria-hidden="true"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d="M6 9a6 6 0 0 1 12 0v4l2 3H4l2-3z" />
      <path d="M10 19a2 2 0 0 0 4 0" />
    </svg>
  );
}

/**
 * The answers, the same everywhere. A task's own reminder: Done, In 10 minutes, In 1 hour, This
 * evening before 17:00, and Tomorrow, which moves the task (docs/reminders-review-plan.md, B2). A
 * notice before an event answers the notice only, never the task: Got it, and In 1 hour and
 * Tomorrow where they still come before the event (A4). In the bell, Another time takes a time
 * typed as you would say it ("Fri 9am"), a snooze that leaves the note as it is (B2).
 */
function Answers({
  id,
  onAnswer,
  onAt,
  notice,
  later,
}: {
  id: string;
  onAnswer: (id: string, a: Action) => void;
  /** The bell's own: a time typed for it to come back; resolves to a problem to show, if any. */
  onAt?: (id: string, when: string) => Promise<string | undefined>;
  notice?: boolean;
  later?: Later[] | undefined;
}) {
  const [typing, setTyping] = useState(false);
  const [when, setWhen] = useState("");
  const [wrong, setWrong] = useState<string>();
  const field = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (typing) field.current?.focus();
  }, [typing]);
  const button = (a: Action, words: string, solid = false) => (
    <button
      type="button"
      className={solid ? "rem-button solid" : "rem-button"}
      onClick={() => onAnswer(id, a)}
    >
      {words}
    </button>
  );
  // An older server names no snoozes for a task: its three answers, as before.
  const offered = later ?? (notice ? ["hour", "tomorrow"] : []);
  const another = onAt ? (
    typing ? (
      <form
        className="rem-at"
        onSubmit={(e) => {
          e.preventDefault();
          if (!when.trim()) return;
          void onAt(id, when.trim()).then((problem) => {
            if (problem) setWrong(problem);
            else {
              setTyping(false);
              setWhen("");
            }
          });
        }}
      >
        <input
          ref={field}
          className="rem-at-input"
          aria-label="When it comes back"
          placeholder="Fri 9am"
          value={when}
          onChange={(e) => {
            setWhen(e.target.value);
            setWrong(undefined);
          }}
          onKeyDown={(e) => {
            if (e.key !== "Escape") return;
            // Escape closes the field, not the bell.
            e.stopPropagation();
            setTyping(false);
            setWrong(undefined);
          }}
        />
        <button type="submit" className="rem-button">
          Set
        </button>
        {wrong ? <span className="rem-at-wrong">{wrong}</span> : null}
      </form>
    ) : (
      <button type="button" className="rem-button" onClick={() => setTyping(true)}>
        Another time…
      </button>
    )
  ) : null;
  if (notice)
    return (
      <span className="rem-actions">
        {button("gotit", "Got it", true)}
        {offered.includes("hour") ? button("hour", "In 1 hour") : null}
        {offered.includes("tomorrow") ? button("tomorrow", "Tomorrow") : null}
        {another}
      </span>
    );
  return (
    <span className="rem-actions">
      {button("done", "Done", true)}
      {button("snooze", "In 10 minutes")}
      {offered.includes("hour") ? button("hour", "In 1 hour") : null}
      {offered.includes("evening") ? button("evening", "This evening") : null}
      {button("tomorrow", "Tomorrow")}
      {another}
    </span>
  );
}

/**
 * Whether today's Do card is on screen: Today, or today's day page. A daily note opened on the Note
 * page has no Do card, so it does not count (22 November 2026, through Desk).
 */
function useOnToday(): boolean {
  const [hash, setHash] = useState(location.hash);
  useEffect(() => {
    const seen = () => setHash(location.hash);
    window.addEventListener("hashchange", seen);
    return () => window.removeEventListener("hashchange", seen);
  }, []);
  const r = parseRoute(hash);
  const d = new Date();
  const p = (n: number) => String(n).padStart(2, "0");
  return (
    r.screen === "home" ||
    (r.screen === "day" && r.date === `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`)
  );
}

export function ReminderBell({ version }: { version: number }) {
  const onToday = useOnToday();
  const [open, setOpen] = useState(false);
  const [list, setList] = useState<Open[]>([]);
  const [focus, setFocus] = useState<Focus>({ active: false });
  const [cards, setCards] = useState<Arrival[]>([]);
  const [problem, setProblem] = useState<string | undefined>();
  const [pulse, setPulse] = useState(0);
  // The open reminders are known once the first list comes; until then the count pill waits.
  const [loaded, setLoaded] = useState(false);
  const [, tick] = useState(0);
  const ticket = useRef(0);

  const load = useCallback(() => {
    const mine = ++ticket.current;
    call<{ reminders: Open[]; focus: Focus }>("reminder open", {}).then(
      (r) => {
        if (mine !== ticket.current) return;
        setList(r.reminders);
        setLoaded(true);
        setFocus(r.focus);
      },
      () => {},
    );
  }, []);
  // Read again whenever the vault changes or a reminder arrives.
  // biome-ignore lint/correctness/useExhaustiveDependencies: version is the signal to read again
  useEffect(load, [load, version]);

  // The mascot shows it: alert while something is open, focusing during a session.
  const live = list.filter((r) => r.state === "open" || r.state === "missed");
  useEffect(() => {
    signal({ reminders: live.length, focusing: focus.active });
  }, [live.length, focus.active]);

  // A reminder arriving: a card in the corner, and the bell pulses once.
  useEffect(() => {
    const arrive = (e: Event) => {
      const a = (e as CustomEvent<Arrival>).detail;
      setCards((c) => [a, ...c.filter((x) => x.key !== a.key)].slice(0, 3));
      setPulse((n) => n + 1);
      load();
    };
    const gone = (e: Event) => {
      const keys = (e as CustomEvent<string[]>).detail;
      setCards((c) => c.filter((x) => !keys.includes(x.key)));
      load();
    };
    window.addEventListener("pompom-reminder", arrive);
    window.addEventListener("pompom-reminders-answered", gone);
    return () => {
      window.removeEventListener("pompom-reminder", arrive);
      window.removeEventListener("pompom-reminders-answered", gone);
    };
  }, [load]);

  // N opens the list, unless you are typing; Escape closes it; a click away closes it.
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement;
      const typing = t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName);
      // A key pressed in an open dialog (a capture's card) is that dialog's, never the bell's.
      if (t.closest?.('[role="dialog"][aria-modal="true"]')) return;
      if (e.key === "Escape" && open) setOpen(false);
      else if (!typing && !e.metaKey && !e.ctrlKey && !e.altKey && (e.key === "n" || e.key === "N"))
        setOpen((o) => !o);
    };
    const away = (e: MouseEvent) => {
      if (open && !(e.target as Element).closest(".bell-panel, .bell-button")) setOpen(false);
    };
    window.addEventListener("keydown", key);
    window.addEventListener("mousedown", away);
    return () => {
      window.removeEventListener("keydown", key);
      window.removeEventListener("mousedown", away);
    };
  }, [open]);

  // The minutes left of a Focus session, counted down each minute.
  useEffect(() => {
    if (!focus.active) return;
    const t = setInterval(() => {
      tick((n) => n + 1);
      if ((focus.ends ?? 0) <= Date.now()) load();
    }, 30_000);
    return () => clearInterval(t);
  }, [focus, load]);

  const answer = useCallback(
    async (id: string, action: Action) => {
      setProblem(undefined);
      try {
        const r = await call<{ outcome: string }>("reminder answer", { id, action });
        if (r.outcome === "open in Pompom") {
          const it = list.find((x) => x.id === id);
          if (it) location.hash = noteHref(it.path);
          setProblem("That task changed, so it was opened to finish by hand.");
        } else if (
          r.outcome === "already" &&
          (action === "snooze" || action === "hour" || action === "evening")
        )
          setProblem("Already snoozed. It comes back at its time.");
        // A notice's snooze that would come after the task itself: the task reminds then.
        else if (
          r.outcome === "noted" &&
          (action === "hour" || action === "tomorrow" || action === "snooze")
        )
          setProblem("That would come after the task, so it reminds you at its own time.");
      } catch (e) {
        setProblem(e instanceof CommandFailed ? e.message : "That did not work just now.");
      }
      setCards((c) => c.filter((x) => x.id !== id));
      load();
    },
    [list, load],
  );

  // Another time: a snooze to the time typed, read by the server as a task's words are (B2).
  const answerAt = useCallback(
    async (id: string, when: string): Promise<string | undefined> => {
      setProblem(undefined);
      try {
        const r = await call<{ outcome: string }>("reminder answer", { id, action: "at", when });
        if (r.outcome === "noted")
          setProblem("That would come after the task, so it reminds you at its own time.");
        else if (r.outcome === "open in Pompom") {
          const it = list.find((x) => x.id === id);
          if (it) location.hash = noteHref(it.path);
          setProblem("That task changed, so it was opened to finish by hand.");
        } else if (r.outcome === "already") setProblem("That reminder was answered meanwhile.");
      } catch (e) {
        // Not read, or already past: said beside the field, which stays open to try again.
        if (e instanceof CommandFailed) return e.message;
        return "That did not work just now.";
      }
      setCards((c) => c.filter((x) => x.id !== id));
      load();
      return undefined;
    },
    [list, load],
  );

  const startFocus = async (minutes: number) => {
    try {
      setFocus(await call<Focus>("focus start", { minutes }));
    } catch (e) {
      setProblem(e instanceof CommandFailed ? e.message : "Focus could not start just now.");
    }
  };
  const stopFocus = async () => {
    try {
      setFocus(await call<Focus>("focus stop", {}));
      load();
    } catch {
      // The session ends at its time anyway.
    }
  };

  // A link from a notification, #/r/<id>: its note opens with the bell showing that reminder, to
  // answer by hand. Opening a link never answers anything: a bookmark or a restored tab can't.
  const [marked, setMarked] = useState<string | undefined>();
  useEffect(() => {
    const go = async () => {
      const m = /^#\/r\/([A-Za-z0-9_-]{8,64})/.exec(location.hash);
      if (!m) return;
      const id = m[1] as string;
      const r = await call<{ reminders: Open[] }>("reminder open", {}).catch(() => ({
        reminders: [] as Open[],
      }));
      const it = r.reminders.find((x) => x.id === id);
      // A reminder's own address, turned into its note by Pompom: in place.
      moveInPlace(it ? noteHref(it.path) : "#/");
      location.replace(it ? noteHref(it.path) : "#/");
      setMarked(it ? id : undefined);
      setOpen(true);
    };
    void go();
    window.addEventListener("hashchange", go);
    return () => window.removeEventListener("hashchange", go);
  }, []);

  const left = focus.active
    ? Math.max(1, Math.round(((focus.ends ?? 0) - Date.now()) / 60_000))
    : 0;
  const count = live.length;

  return (
    <>
      {focus.active ? (
        <button
          type="button"
          className="focus-chip"
          onClick={() => void stopFocus()}
          title="End the Focus session"
        >
          <span className="focus-dot" aria-hidden="true" />
          Focusing · {left} min
        </button>
      ) : null}
      <button
        type="button"
        className={`bell-button${count ? " has-open" : ""}`}
        {...countMark("reminders")}
        aria-expanded={open}
        aria-label={count ? `Reminders: ${count} open` : "Reminders"}
        title="Reminders (N)"
        onClick={() => setOpen((o) => !o)}
      >
        <span key={pulse} className={pulse ? "bell-icon pulse" : "bell-icon"}>
          <BellIcon />
        </span>
        <CountPill n={loaded ? count : undefined} className="bell-count" />
      </button>
      {open ? (
        <div className="bell-panel" role="dialog" aria-label="Reminders">
          <header className="bell-head">
            <h2>Reminders</h2>
            <span {...countMark("reminder-heading")}>
              {count ? `${count} open` : "Nothing open"}
            </span>
          </header>
          {list.length === 0 ? (
            <p className="bell-empty">
              Nothing waiting on you. Reminders you set show here until you answer them.
            </p>
          ) : (
            <ul className="bell-list">
              {list.map((r) => (
                <li
                  key={r.id}
                  className={`rem rem-${r.state}${r.id === marked ? " rem-marked" : ""}`}
                >
                  <span className="rem-time">{r.time}</span>
                  <span className="rem-body">
                    <a className="rem-text" href={noteHref(r.path)} onClick={() => setOpen(false)}>
                      {r.text}
                    </a>
                    <span className="rem-meta">
                      {dayLabel(r.day)}
                      {r.important ? " · may interrupt a Focus" : ""}
                      {STATE[r.state] ? ` · ${STATE[r.state]}` : ""}
                      {r.state === "snoozed" && r.snoozeUntil
                        ? ` until ${until(r.snoozeUntil)}`
                        : ""}
                    </span>
                    <Answers
                      id={r.id}
                      notice={r.kind === "notice"}
                      later={r.later}
                      onAnswer={(id, a) => void answer(id, a)}
                      onAt={answerAt}
                    />
                  </span>
                </li>
              ))}
            </ul>
          )}
          {problem ? <p className="edit-notice">{problem}</p> : null}
          <footer className="bell-foot">
            {focus.active ? (
              <>
                <span>
                  Focusing until {hhmm(focus.ends ?? 0)}. Only reminders marked ! get through.
                </span>
                <button type="button" className="rem-button" onClick={() => void stopFocus()}>
                  End now
                </button>
              </>
            ) : (
              <>
                <span>Focus: hold every reminder not marked !</span>
                <span className="rem-actions">
                  {[25, 45, 90].map((m) => (
                    <button
                      key={m}
                      type="button"
                      className="rem-button"
                      onClick={() => void startFocus(m)}
                    >
                      {m} min
                    </button>
                  ))}
                </span>
              </>
            )}
          </footer>
        </div>
      ) : null}
      {/* The cards step aside while the bell is open: it shows the same reminders. */}
      {cards.length && !open ? (
        <div className="rem-cards" aria-live="polite">
          {cards.map((c) => (
            <div key={c.key} className="rem-card" role="status">
              <div className="rem-card-head">
                <span>
                  {c.kind === "nudge"
                    ? "Still waiting"
                    : c.kind === "missed"
                      ? "Missed"
                      : c.kind === "held"
                        ? "Back from Focus"
                        : c.kind === "morning"
                          ? "Today"
                          : "Reminder"}
                </span>
                <button
                  type="button"
                  className="rem-close"
                  aria-label="Close"
                  onClick={() => setCards((x) => x.filter((y) => y.key !== c.key))}
                >
                  ×
                </button>
              </div>
              <p className="rem-card-text">{c.body}</p>
              {c.id ? (
                <Answers
                  id={c.id}
                  notice={c.before || list.find((r) => r.id === c.id)?.kind === "notice"}
                  later={c.later ?? list.find((r) => r.id === c.id)?.later}
                  onAnswer={(id, a) => void answer(id, a)}
                />
              ) : c.kind === "morning" ? (
                // The day's tasks with no time (B4), and those open from earlier days: on Today's
                // Do card. With Today on screen it shows them there; anywhere else it opens Today
                // and shows them (22 November 2026).
                <button
                  type="button"
                  className="rem-button"
                  onClick={() => {
                    if (!onToday) location.hash = "#/";
                    showTasks();
                    setCards((x) => x.filter((y) => y.key !== c.key));
                  }}
                >
                  {onToday ? (c.count === 1 ? "Show it" : "Show them") : "Open Today"}
                </button>
              ) : (
                <button type="button" className="rem-button" onClick={() => setOpen(true)}>
                  Show them
                </button>
              )}
            </div>
          ))}
        </div>
      ) : null}
    </>
  );
}
