// Wall-clock times in a time zone: when a day and a time come round, through clock changes.
const MINUTE = 60 * 1000;

/** This Mac's time zone, as reminders are worked out in it; read again only when TZ changes. */
let zoneFor: { tz: string | undefined; zone: string } | undefined;
export const macZone = (): string => {
  if (zoneFor === undefined || zoneFor.tz !== process.env.TZ)
    zoneFor = {
      tz: process.env.TZ,
      zone: Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC",
    };
  return zoneFor.zone;
};

/** One formatter per zone: making one costs far more than using it. */
const walls = new Map<string, Intl.DateTimeFormat>();

/** The wall clock at an instant, in a time zone, as YYYY-MM-DDTHH:MM. */
export function wall(t: number, zone: string): string {
  let f = walls.get(zone);
  if (!f) {
    f = new Intl.DateTimeFormat("en-CA", {
      timeZone: zone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
    });
    walls.set(zone, f);
  }
  const p = Object.fromEntries(f.formatToParts(new Date(t)).map((x) => [x.type, x.value]));
  return `${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}`;
}

/** How far a time zone's clock is ahead of UTC at an instant, in ms. */
function offsetAt(t: number, zone: string): number {
  const w = wall(t, zone);
  const [d, hm] = w.split("T") as [string, string];
  const [y, m, day] = d.split("-").map(Number) as [number, number, number];
  const [h, min] = hm.split(":").map(Number) as [number, number];
  return Date.UTC(y, m - 1, day, h, min) - Math.floor(t / MINUTE) * MINUTE;
}

/**
 * The instant a day and time come round in a time zone (this Mac's unless given). A minute that
 * happens twice (the clocks go back) is due the first time; one that never happens (they go
 * forward) at the first minute after the gap.
 */
export function dueAt(day: string, time: string, zone: string = macZone()): number {
  const [y, m, d] = day.split("-").map(Number) as [number, number, number];
  const [h, min] = time.split(":").map(Number) as [number, number];
  const target = `${day}T${time}`;
  const asUtc = Date.UTC(y, m - 1, d, h, min);
  // Every offset in force around that day: each gives an instant whose clock may read the target.
  const offsets = new Set(
    [-36, -24, -12, 0, 12, 24, 36].map((hours) => offsetAt(asUtc + hours * 60 * MINUTE, zone)),
  );
  const hits = [...offsets].map((o) => asUtc - o).filter((t) => wall(t, zone) === target);
  if (hits.length) return Math.min(...hits);
  // In a gap: the first minute whose clock is past the target. The clock only moves forward here.
  const all = [...offsets];
  let lo = asUtc - Math.max(...all);
  let hi = asUtc - Math.min(...all);
  while (hi - lo > MINUTE) {
    const mid = lo + Math.floor((hi - lo) / 2 / MINUTE) * MINUTE;
    if (wall(mid, zone) >= target) hi = mid;
    else lo = mid;
  }
  return hi;
}

/** Whether an instant falls in quiet hours ("22:00-07:30", across midnight or not; "off" never). */
export function quietAt(t: number, zone: string, hours: string | undefined): boolean {
  const m = /^(\d{2}:\d{2})-(\d{2}:\d{2})$/.exec(hours ?? "");
  if (!m) return false;
  const [from, to] = [m[1] as string, m[2] as string];
  const now = wall(t, zone).slice(11);
  if (from === to) return false;
  return from < to ? now >= from && now < to : now >= from || now < to;
}

/** The day after a day, as YYYY-MM-DD. */
export function nextDay(day: string): string {
  const [y, m, d] = day.split("-").map(Number) as [number, number, number];
  return new Date(Date.UTC(y, m - 1, d + 1)).toISOString().slice(0, 10);
}
