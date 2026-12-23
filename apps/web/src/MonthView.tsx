// A month at a glance, opened from the calendar button on Today: each day with a note has a dot, and a click
// opens that day, past or future. A way to move between days, not a calendar of events.
import { useEffect, useRef, useState } from "react";
import { call } from "./api.ts";

const WEEKDAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
const pad = (n: number) => String(n).padStart(2, "0");

export function MonthView({
  day,
  today,
  onPick,
  onClose,
}: {
  /** The day shown on the page, YYYY-MM-DD. */
  day: string;
  today: string;
  onPick: (day: string) => void;
  /** Closes it; true when Escape closed it, so the focus goes back to what opened it. */
  onClose: (returnFocus?: boolean) => void;
}) {
  const [month, setMonth] = useState(day.slice(0, 7));
  const [withNotes, setWithNotes] = useState<Set<string>>(new Set());
  const box = useRef<HTMLDivElement>(null);

  useEffect(() => {
    let live = true;
    call<{ days: string[]; blank: string[] }>("daily list", { month }).then(
      (r) => {
        // A day opened and never written in is not marked.
        const blank = new Set(r.blank);
        if (live) setWithNotes(new Set(r.days.filter((d) => !blank.has(d))));
      },
      () => {},
    );
    return () => {
      live = false;
    };
  }, [month]);

  // Opened, the focus goes to the day shown, so Tab and Enter work from there at once.
  useEffect(() => {
    const shown = box.current?.querySelector<HTMLElement>(".month-day.is-shown");
    shown?.focus({ preventScroll: true });
  }, []);

  // Escape, or a click anywhere else, closes it.
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose(true);
    };
    // A press on what opened it is left to that control, which closes it, so it never reopens.
    const away = (e: MouseEvent) => {
      const at = e.target as Element | null;
      if (box.current?.contains(at) || at?.closest?.("[data-month-opener]")) return;
      onClose(false);
    };
    window.addEventListener("keydown", key);
    window.addEventListener("mousedown", away);
    return () => {
      window.removeEventListener("keydown", key);
      window.removeEventListener("mousedown", away);
    };
  }, [onClose]);

  const [y, m] = month.split("-").map(Number) as [number, number];
  const first = new Date(y, m - 1, 1);
  const days = new Date(y, m, 0).getDate();
  // Weeks start on Monday.
  const lead = (first.getDay() + 6) % 7;
  const shift = (by: number) => {
    const d = new Date(y, m - 1 + by, 1);
    setMonth(`${d.getFullYear()}-${pad(d.getMonth() + 1)}`);
  };
  const name = new Intl.DateTimeFormat("en-GB", { month: "long", year: "numeric" }).format(first);

  return (
    <div className="month" ref={box} role="dialog" aria-label="Choose a day">
      <div className="month-head">
        <button
          type="button"
          className="month-move"
          aria-label="The month before"
          onClick={() => shift(-1)}
        >
          ‹
        </button>
        <span className="month-name">{name}</span>
        <button
          type="button"
          className="month-move"
          aria-label="The month after"
          onClick={() => shift(1)}
        >
          ›
        </button>
      </div>
      <div className="month-grid">
        {WEEKDAYS.map((w) => (
          <span key={w} className="month-weekday">
            {w}
          </span>
        ))}
        {Array.from({ length: lead }, (_, i) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: blank cells before the 1st, fixed in number
          <span key={`blank-${i}`} />
        ))}
        {Array.from({ length: days }, (_, i) => {
          const d = `${month}-${pad(i + 1)}`;
          const cls = [
            "month-day",
            withNotes.has(d) ? "has-note" : "",
            d === today ? "is-today" : "",
            d === day ? "is-shown" : "",
          ]
            .filter(Boolean)
            .join(" ");
          return (
            <button
              type="button"
              key={d}
              className={cls}
              aria-label={`${d}${withNotes.has(d) ? ", has a note" : ""}`}
              aria-current={d === day ? "date" : undefined}
              onClick={() => onPick(d)}
            >
              {i + 1}
            </button>
          );
        })}
      </div>
      {/* Back to today from any other day or month, inside the month (17 November 2026). */}
      {month !== today.slice(0, 7) || day !== today ? (
        <button type="button" className="month-today" onClick={() => onPick(today)}>
          Today
        </button>
      ) : null}
    </div>
  );
}
