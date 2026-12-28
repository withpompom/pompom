// What turns a note's text into another version of it (the file changed on disk, a move that rewrote
// its links), as small changes, so the cursor, what is drawn and a word being composed stay where
// they are.
import { ChangeSet } from "@codemirror/state";

/** The smallest one change that turns `from` into `to`. */
export function difference(from: string, to: string) {
  let a = 0;
  while (a < from.length && a < to.length && from[a] === to[a]) a++;
  let b = 0;
  while (
    b < from.length - a &&
    b < to.length - a &&
    from[from.length - 1 - b] === to[to.length - 1 - b]
  )
    b++;
  return { from: a, to: from.length - b, insert: to.slice(a, to.length - b) };
}

/** Lines to compare one by one: past this many pairs, the lines that stand once in each text are
 * matched first, and only what lies between them is compared. */
const MOST_PAIRS = 250_000;
/** With no such line, still one by one up to here (about 30 ms, 16 MB): past it, one change. */
const MOST_REPEATED = 4_000_000;

/** Runs of lines that differ: `a` lines `i` to `iEnd` became `b` lines `j` to `jEnd`. */
interface Run {
  i: number;
  iEnd: number;
  j: number;
  jEnd: number;
}

/** The lines that stand once in each stretch, as pairs in order in both (the most that can be). */
function anchors(a: string[], b: string[], r: Run): [number, number][] {
  const once = (lines: string[], from: number, to: number) => {
    const at = new Map<string, number>();
    for (let k = from; k < to; k++) at.set(lines[k] as string, at.has(lines[k] as string) ? -1 : k);
    return at;
  };
  const inB = once(b, r.j, r.jEnd);
  const pairs: [number, number][] = [];
  for (const [line, i] of once(a, r.i, r.iEnd)) {
    const j = inB.get(line) ?? -1;
    if (i >= 0 && j >= 0) pairs.push([i, j]);
  }
  pairs.sort((x, y) => x[0] - y[0]);
  // The longest row of them that goes forward in b too: ends[k] is the last pair of the best row
  // of k + 1 pairs.
  const ends: number[] = [];
  const before: number[] = [];
  pairs.forEach(([, j], k) => {
    let lo = 0;
    let hi = ends.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if ((pairs[ends[mid] as number] as [number, number])[1] < j) lo = mid + 1;
      else hi = mid;
    }
    before[k] = lo ? (ends[lo - 1] as number) : -1;
    ends[lo] = k;
  });
  const row: [number, number][] = [];
  for (let k = ends.at(-1) ?? -1; k >= 0; k = before[k] as number)
    row.push(pairs[k] as [number, number]);
  return row.reverse();
}

/** The runs between the lines both hold, in order. */
function runs(a: string[], b: string[]): Run[] {
  const out: Run[] = [];
  const differ = (r: Run) => {
    const last = out.at(-1);
    if (last && last.iEnd === r.i && last.jEnd === r.j) {
      last.iEnd = r.iEnd;
      last.jEnd = r.jEnd;
    } else out.push(r);
  };
  // What is left to compare, the next at the end (no recursion: a note may have many lines).
  const left: Run[] = [{ i: 0, iEnd: a.length, j: 0, jEnd: b.length }];
  for (let r = left.pop(); r; r = left.pop()) {
    let { i, iEnd, j, jEnd } = r;
    while (i < iEnd && j < jEnd && a[i] === b[j]) {
      i++;
      j++;
    }
    while (iEnd > i && jEnd > j && a[iEnd - 1] === b[jEnd - 1]) {
      iEnd--;
      jEnd--;
    }
    const n = iEnd - i;
    const m = jEnd - j;
    if (!n && !m) continue;
    if (!n || !m) {
      differ({ i, iEnd, j, jEnd });
      continue;
    }
    const row = n * m > MOST_PAIRS ? anchors(a, b, { i, iEnd, j, jEnd }) : [];
    const many = n * m > MOST_REPEATED;
    if (!row.length && many) {
      differ({ i, iEnd, j, jEnd });
      continue;
    }
    // Only where most lines are matched so, or there are too many for the other way: one heading
    // moved past hundreds of lines alike would else leave none of them matched.
    if (row.length && (many || row.length * 2 >= Math.min(n, m))) {
      const parts: Run[] = [];
      for (const [x, y] of row) {
        parts.push({ i, iEnd: x, j, jEnd: y });
        i = x + 1;
        j = y + 1;
      }
      parts.push({ i, iEnd, j, jEnd });
      for (const part of parts.reverse()) left.push(part);
      continue;
    }
    // kept: the most lines kept of what follows a's line x and b's line y, in one block of memory.
    const wide = m + 1;
    const kept = new Uint32Array((n + 1) * wide);
    const at = (x: number, y: number) => kept[x * wide + y] as number;
    for (let x = n - 1; x >= 0; x--)
      for (let y = m - 1; y >= 0; y--)
        kept[x * wide + y] =
          a[i + x] === b[j + y] ? at(x + 1, y + 1) + 1 : Math.max(at(x + 1, y), at(x, y + 1));
    let x = 0;
    let y = 0;
    while (x < n || y < m) {
      const [fromX, fromY] = [x, y];
      while ((x < n || y < m) && !(x < n && y < m && a[i + x] === b[j + y])) {
        if (y >= m || (x < n && at(x + 1, y) >= at(x, y + 1))) x++;
        else y++;
      }
      if (x > fromX || y > fromY) differ({ i: i + fromX, iEnd: i + x, j: j + fromY, jEnd: j + y });
      while (x < n && y < m && a[i + x] === b[j + y]) {
        x++;
        y++;
      }
    }
  }
  return out;
}

/**
 * What turns `from` into `to`, as changes at each line or run of lines that differs, never over
 * the lines between that both hold: so words typed between two rewritten links stay where they are
 * when the changes are laid over them, and a picture between two changes stays drawn (17 December 2026:
 * with lines added above and below, one change took in everything between, and the picture and the
 * Chinese word being composed with it). Text only put in, or only taken out, in one place is that one
 * change, by the character: a line put in the middle of another is never a copy taken for the line
 * itself. Anything else is compared by whole lines: cut by the character first, "Item A." to
 * "Item C." with the first moved last had no line left to match. (A copy of a line put inside it and
 * another change in the same save may take the copy for the line, and 2,000 lines with none of their
 * own become one change: accepted, 17 December 2026.)
 */
export function lineChanges(from: string, to: string, lineSep = "\n"): ChangeSet {
  const specs: { from: number; to: number; insert: string }[] = [];
  const change = (at: number, was: string, now: string) => {
    const d = difference(was, now);
    // Its line breaks in the editor's own separator: `from` and `to` count one character per break.
    if (d.from !== d.to || d.insert !== "")
      specs.push({
        from: at + d.from,
        to: at + d.to,
        insert: d.insert.split("\n").join(lineSep),
      });
  };
  const whole = difference(from, to);
  if (whole.from === whole.to || !whole.insert) change(0, from, to);
  else {
    const a = from.split("\n");
    const b = to.split("\n");
    const starts = [0];
    for (const line of a) starts.push((starts.at(-1) as number) + line.length + 1);
    for (const r of runs(a, b)) {
      if (r.iEnd - r.i === r.jEnd - r.j) {
        for (let k = 0; r.i + k < r.iEnd; k++)
          change(starts[r.i + k] as number, a[r.i + k] as string, b[r.j + k] as string);
        continue;
      }
      // With the break after each line; at the end, where the last line has none, with the break
      // before the run instead.
      const old = a.slice(r.i, r.iEnd);
      const fresh = b.slice(r.j, r.jEnd);
      if (r.iEnd < a.length)
        change(
          starts[r.i] as number,
          old.map((l) => `${l}\n`).join(""),
          fresh.map((l) => `${l}\n`).join(""),
        );
      else if (r.i > 0)
        change(
          (starts[r.i] as number) - 1,
          old.map((l) => `\n${l}`).join(""),
          fresh.map((l) => `\n${l}`).join(""),
        );
      else change(0, from, to);
    }
  }
  // Split by the editor's own line separator, as its own updates are: a lone "\r" in a line
  // stays in the line (Claude's review).
  return ChangeSet.of(specs, from.length, lineSep);
}
