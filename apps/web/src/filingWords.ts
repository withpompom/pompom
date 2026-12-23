// The filing card's words for a paragraph (Day-first plan item 2): its [[links]] and embeds read as
// the notes' names, not brackets.

/** A note's name from its path: the file name without `.md`. */
export const titleOf = (path: string) =>
  path.slice(path.lastIndexOf("/") + 1).replace(/\.md$/i, "");

/** An entry Undo left in a note; `why` when it was not that the user wrote around it (core's `left`). */
export interface LeftIn {
  note: string;
  why?: "copies" | "unsure" | "gone";
}

/** An echo Undo took out of a note; `copies` when another note holds it too, and keeps it. */
export interface OutOf {
  note: string;
  copies?: true;
}

/**
 * What Undo left, said as it is: "you wrote around it" only where that is why (12 December 2026).
 * `out` is what it took out: in those notes, never "nothing was taken out"; and where a copy of
 * the note keeps its echo, the note is named with its folder, so it is plain which one changed.
 */
export function leftWords(left: LeftIn[], out: OutOf[] = []): string {
  const removed = out.map((o) => o.note);
  const from = [...new Set(out.filter((o) => o.copies).map((o) => o.note))];
  const names = (why?: LeftIn["why"]) => [
    ...new Set(left.filter((l) => l.why === why).map((l) => titleOf(l.note))),
  ];
  const around = names();
  const copies = names("copies");
  const unsure = names("unsure");
  const lost = left.filter((l) => l.why === "gone");
  const gone = [
    ...new Set(lost.filter((l) => !removed.includes(l.note)).map((l) => titleOf(l.note))),
  ];
  const already = [...new Set(lost.map((l) => l.note))].filter((n) => removed.includes(n));
  return [
    ...from.map(
      (note) => `Taken out of ${note.replace(/\.md$/i, "")}; a copy of that note still echoes it.`,
    ),
    around.length ? `Left in ${around.join(" and ")}: you wrote around it.` : "",
    copies.length ? `Left in ${copies.join(" and ")}: a copy of that note echoes it too.` : "",
    unsure.length
      ? `Left in ${unsure.join(" and ")}: it may not be the note this was echoed into.`
      : "",
    gone.length ? `Not in ${gone.join(" and ")} any more, so nothing was taken out there.` : "",
    ...already.map((note) => {
      const n = lost.filter((l) => l.note === note).length;
      return `${n === 1 ? "One echo was" : `${n} echoes were`} already gone from ${titleOf(note)}.`;
    }),
  ]
    .filter(Boolean)
    .join(" ");
}

/**
 * A day as the card names it (review, 21 November 2026): Today, Yesterday, else "Tue 17 Nov",
 * one way everywhere on the card. `day` is YYYY-MM-DD; `now` is for tests.
 */
export function dayWords(day: string, now = new Date()): string {
  const [y, m, d] = day.split("-").map(Number) as [number, number, number];
  const date = new Date(y, m - 1, d);
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const ago = Math.round((today.getTime() - date.getTime()) / 86_400_000);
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

/**
 * A daily note's path as a reader-text link leaves it (a link with no label reads as its target,
 * `Daily/2026-12-01`): the card draws it as its day (review, 21 November 2026).
 */
const DAILY_PATH = /(?<![\p{L}\p{N}/])Daily\/(\d{4}-\d{2}-\d{2})(?:\.md)?(?![\p{L}\p{N}])/gu;

/** The paragraph in parts, each link as the words it reads as. */
export function passageParts(
  text: string,
  now = new Date(),
): Array<{ text: string; link: boolean }> {
  const out: Array<{ text: string; link: boolean }> = [];
  const plain = (words: string) => {
    let from = 0;
    for (const m of words.matchAll(DAILY_PATH)) {
      if (m.index > from) out.push({ text: words.slice(from, m.index), link: false });
      out.push({ text: dayWords(m[1] as string, now), link: true });
      from = m.index + m[0].length;
    }
    if (from < words.length) out.push({ text: words.slice(from), link: false });
  };
  const link = /!?\[\[([^\]|#]*)(?:#([^\]|]*))?(?:\|([^\]]+))?\]\]/g;
  let at = 0;
  for (let m = link.exec(text); m; m = link.exec(text)) {
    if (m.index > at) plain(text.slice(at, m.index));
    // A link to a heading of the same note reads as the heading; a block's id is not words.
    const anchor = (m[2] ?? "").startsWith("^") ? "" : (m[2] ?? "");
    const day = !m[3] && m[1] ? /^(?:Daily\/)?(\d{4}-\d{2}-\d{2})(?:\.md)?$/.exec(m[1]) : null;
    const name = day
      ? dayWords(day[1] as string, now)
      : (m[3] ?? (m[1] ? titleOf(m[1]) : anchor)).trim() || m[0];
    out.push({ text: name, link: true });
    at = m.index + m[0].length;
  }
  if (at < text.length) plain(text.slice(at));
  return out;
}
