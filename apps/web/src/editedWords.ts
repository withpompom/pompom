// The note's "Edited …" line under its title. Days are counted by the calendar on this computer, not
// in 24-hour spans: a note written at 23:00 on Saturday reads "Edited yesterday" at 09:00 on Sunday,
// never "Edited today" (Desk, 29 November 2026: a note last written on Saturday read "Edited today"
// on Sunday).

/** Whole calendar days from the day of `then` to the day of `now`, in local time. */
export function calendarDaysBetween(then: number, now: number): number {
  const a = new Date(then);
  const b = new Date(now);
  // Noon of each day, so a change of clocks (summer time) never moves the count.
  const dayA = new Date(a.getFullYear(), a.getMonth(), a.getDate(), 12).getTime();
  const dayB = new Date(b.getFullYear(), b.getMonth(), b.getDate(), 12).getTime();
  return Math.round((dayB - dayA) / 86_400_000);
}

export function editedWords(ms: number, now: number = Date.now()): string {
  const days = calendarDaysBetween(ms, now);
  if (days <= 0) return "Edited today";
  if (days === 1) return "Edited yesterday";
  if (days < 30) return `Edited ${days} days ago`;
  return `Edited ${new Date(ms).toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric" })}`;
}
