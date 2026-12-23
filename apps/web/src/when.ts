// One way to write a day and a time on every screen (Desk's consistency sweep, item 5; 22
// November 2026, "yes"): "Today", "Yesterday", "Tue 17 Nov", with the year when not this year; a
// time after it, "Today 23:14". en-GB, 24-hour, as the rest of Pompom. `now` is for tests.

const startOf = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate());

/** A day: "Today", "Yesterday", else "Tue 17 Nov" ("Tue 17 Nov 2025" when not this year). */
export function formatDay(at: Date | number, now = new Date()): string {
  const date = new Date(at);
  const ago = Math.round((startOf(now).getTime() - startOf(date).getTime()) / 86_400_000);
  if (ago === 0) return "Today";
  if (ago === 1) return "Yesterday";
  return new Intl.DateTimeFormat("en-GB", {
    weekday: "short",
    day: "numeric",
    month: "short",
    ...(date.getFullYear() === now.getFullYear() ? {} : { year: "numeric" }),
  })
    .format(date)
    .replace(",", "");
}

/** A moment: its day and its time, "Today 23:14", "Yesterday 22:50", "Tue 17 Nov 10:57". */
export function formatWhen(at: Date | number, now = new Date()): string {
  const time = new Date(at).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" });
  return `${formatDay(at, now)} ${time}`;
}
