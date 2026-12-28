// The checks shared by the block matrix and the walker (docs/hand-checks-plan.md, sections 3 and
// 3a): what moved on every frame from the key to settled, the cursor or edge line drawn where typing
// would go, a selected picture's ring whole, no raw Markdown where something is drawn, at most one
// menu. Each returns the faults it found, in words, empty when the page keeps the rule.
import type { Page } from "playwright";
import { PNG } from "pngjs";

/** How far a line may move by rounding, in CSS pixels. */
export const SLACK = 2;

/** Starts reading, each frame, where each anchor's line stands on the screen. */
export async function startFrames(page: Page, anchors: string[]): Promise<void> {
  await page.evaluate((anchors) => {
    const w = window as unknown as { __whFrames: (number | null)[][]; __whOn: boolean };
    w.__whFrames = [];
    w.__whOn = true;
    // What is drawn, not what the editor reckons: each anchor's own line on the screen, measured
    // from the note's card, which scrolls with the page, so a scroll moves nothing.
    const read = () => {
      const card = document.querySelector(".note-card") ?? document.querySelector(".live-editor");
      const top = card ? card.getBoundingClientRect().top : 0;
      const lines = [...document.querySelectorAll(".live-editor .cm-content > .cm-line")];
      w.__whFrames.push(
        anchors.map((a) => {
          // Its own line, or, where the Markdown took it into a block (a line straight under a
          // table is the table's next row), the deepest element holding it.
          const line =
            lines.find((l) => (l.textContent ?? "").startsWith(a)) ??
            [...document.querySelectorAll(".live-editor .cm-content *")]
              .filter((e) => (e.textContent ?? "").includes(a))
              .pop();
          return line ? line.getBoundingClientRect().top - top : null;
        }),
      );
      if (w.__whOn) requestAnimationFrame(read);
    };
    read();
  }, anchors);
}

/** Stops reading and returns each frame's places, one list per anchor. */
export async function stopFrames(page: Page): Promise<(number | null)[][]> {
  return page.evaluate(() => {
    const w = window as unknown as { __whFrames: (number | null)[][]; __whOn: boolean };
    w.__whOn = false;
    const frames = w.__whFrames;
    return frames[0] ? frames[0].map((_, i) => frames.map((f) => f[i] ?? null)) : [];
  });
}

/**
 * Nothing moved that should not have: a line held stays within SLACK of where it started on every
 * frame; a line allowed to move by the step's own change never leaves the span between where it
 * started and where it ended (a jump that comes back still fails).
 */
export function movedFaults(
  name: string,
  frames: (number | null)[],
  rule: "held" | "between",
  /** For "between": how far it may end from where it started (the room the step's text made). */
  most = Number.POSITIVE_INFINITY,
): string[] {
  const seen = frames.filter((y): y is number => y !== null);
  if (!seen.length) return [`${name}: never drawn`];
  const faults: string[] = [];
  // Once drawn, a line gone for a frame or more is a flash, not a pass.
  const firstSeen = frames.findIndex((y) => y !== null);
  const gone = frames.slice(firstSeen).filter((y) => y === null).length;
  if (gone) faults.push(`${name} was not drawn on ${gone} of ${frames.length - firstSeen} frames`);
  const first = seen[0] as number;
  const last = seen[seen.length - 1] as number;
  const lo = (rule === "held" ? first : Math.min(first, last)) - SLACK;
  const hi = (rule === "held" ? first : Math.max(first, last)) + SLACK;
  const out = seen.filter((y) => y < lo || y > hi);
  if (out.length) {
    const worst = out.reduce((a, y) => (Math.abs(y - first) > Math.abs(a - first) ? y : a));
    faults.push(
      `${name} moved ${Math.round(worst - first)} px on ${out.length} of ${seen.length} frames` +
        (rule === "held" ? "" : ` (it ended ${Math.round(last - first)} px from where it started)`),
    );
  }
  if (rule === "between" && Math.abs(last - first) > most + SLACK)
    faults.push(
      `${name} ended ${Math.round(last - first)} px from where it started, more than the ${Math.round(most)} px the step's text makes room for`,
    );
  return faults;
}

/** How tall a line of text may be, for the room a step's added or removed lines make. */
export const LINE_ROOM = 40;

/**
 * Whether the line above is held after an edit: while a blank line still stands between it and
 * where the block starts (`at`, in the text before the step); an edit that joins the block to it
 * (Backspace taking the blank line) may restyle it.
 */
export function aboveHeld(after: string, above: string, at: number, edits: boolean): boolean {
  if (!edits) return true;
  return /\n\s*\n/.test(after.slice(after.indexOf(above) + above.length, at));
}

interface Box {
  left: number;
  right: number;
  top: number;
  bottom: number;
}

/** The page's state after the step, read in one go. */
export interface After {
  focused: boolean;
  empty: boolean;
  cursor: Box | null;
  gap: Box | null;
  selected: Box[];
  editor: Box;
  menus: number;
  viewport: { width: number; height: number };
  raw: string[];
}

/** Reads the page after the step; `sourceOpen` is the block's range when it shows its source. */
export async function readAfter(
  page: Page,
  sourceOpen: [number, number] | null,
  rawMarks: string[] = [],
): Promise<After> {
  return page.evaluate(
    ([sourceOpen, rawMarks]) => {
      const marks = [/!\[\[|\]\(|^\s*\|.*\|\s*$/, ...rawMarks.map((m) => new RegExp(m))];
      const box = (e: Element | null | undefined) => {
        if (!e) return null;
        const r = e.getBoundingClientRect();
        if (!r.width && !r.height) return null;
        return { left: r.left, right: r.right, top: r.top, bottom: r.bottom };
      };
      const ed = document.querySelector(".live-editor") as HTMLElement & {
        liveView: {
          state: { selection: { main: { empty: boolean; head: number } } };
          posAtDOM(n: Node): number;
          lineBlockAt(pos: number): { from: number; to: number };
          coordsAtPos(
            pos: number,
          ): { left: number; right: number; top: number; bottom: number } | null;
          contentDOM: HTMLElement;
        };
      };
      const v = ed.liveView;
      const head = v.state.selection.main.head;
      const raw: string[] = [];
      for (const line of ed.querySelectorAll(".cm-content > .cm-line")) {
        let pos: number;
        try {
          pos = v.posAtDOM(line);
        } catch {
          continue;
        }
        const b = v.lineBlockAt(pos);
        if (head >= b.from && head <= b.to) continue;
        if (sourceOpen && b.to >= sourceOpen[0] && b.from <= sourceOpen[1]) continue;
        const t = line.textContent ?? "";
        if (marks.some((m) => m.test(t))) raw.push(t.slice(0, 60));
      }
      const shown = (e: Element) => {
        const r = e.getBoundingClientRect();
        return r.width > 0 && r.height > 0;
      };
      return {
        focused: !!document.activeElement?.closest(".live-editor"),
        empty: v.state.selection.main.empty,
        // The browser's own caret: where the text says it is, and not hidden by its colour.
        cursor: /transparent|rgba\(0, 0, 0, 0\)/.test(getComputedStyle(v.contentDOM).caretColor)
          ? null
          : v.coordsAtPos(head),
        gap: box(ed.querySelector(".cm-lp-gap-cursor")),
        selected: [...ed.querySelectorAll(".cm-lp-picture.is-selected img")]
          .map(box)
          .filter((b): b is NonNullable<typeof b> => !!b),
        editor: box(ed) as NonNullable<ReturnType<typeof box>>,
        menus: [...document.querySelectorAll('[role="menu"]')].filter(shown).length,
        viewport: { width: window.innerWidth, height: window.innerHeight },
        raw,
      };
    },
    [sourceOpen, rawMarks] as const,
  );
}

/** The cursor, or the edge line standing in for it, drawn where typing would go. */
export function cursorFaults(a: After): string[] {
  if (!a.focused) return ["the focus left the editor"];
  if (!a.empty) return [];
  const shown = a.gap ?? a.cursor;
  // Where typing would go is in sight: inside the editor across, and in the window.
  if (
    shown &&
    (shown.left < a.editor.left - 1 ||
      shown.right > a.editor.right + 1 ||
      shown.bottom < 0 ||
      shown.top > a.viewport.height)
  )
    return [
      `the ${a.gap ? "edge line" : "cursor"} is drawn out of sight (at ${Math.round(shown.left)}, ${Math.round(shown.top)} to ${Math.round(shown.bottom)}; the editor ${Math.round(a.editor.left)} to ${Math.round(a.editor.right)} across, the window ${a.viewport.height} high)`,
    ];
  if (a.gap) {
    const over = a.selected.length ? a.selected : [];
    // A gap line over a block drawn whole (a table, code) stands over no picture.
    if (!over.length) return [];
    // As wide as the one picture it stands over, no wider.
    const fits = over.some((p) => a.gap && a.gap.left >= p.left - 1 && a.gap.right <= p.right + 1);
    return fits
      ? []
      : [`the edge line (${Math.round(a.gap.right - a.gap.left)} px) is wider than its picture`];
  }
  if (!a.cursor) return ["no cursor drawn"];
  // A cursor shorter than a line of text's looks like no cursor or a broken line: a line of text
  // is about 30 px and its cursor about 20 (10 December 2026: half a cursor on a rule's line).
  if (a.cursor.bottom - a.cursor.top < 12)
    return [`the cursor is drawn ${Math.round(a.cursor.bottom - a.cursor.top)} px high`];
  return [];
}

/** No raw Markdown where something is drawn; at most one menu. */
export function drawnFaults(a: After): string[] {
  const out = a.raw.map((t) => `raw Markdown shown: "${t}"`);
  if (a.menus > 1) out.push(`${a.menus} menus open at once`);
  return out;
}

const lum = (png: PNG, x: number, y: number) => {
  const xi = Math.max(0, Math.min(png.width - 1, Math.round(x)));
  const yi = Math.max(0, Math.min(png.height - 1, Math.round(y)));
  const i = (yi * png.width + xi) * 4;
  return (
    0.2126 * (png.data[i] as number) +
    0.7152 * (png.data[i + 1] as number) +
    0.0722 * (png.data[i + 2] as number)
  );
};

/**
 * A selected picture's ring whole: just inside each of its four sides (those in view), the screen
 * differs from the picture's inside and from the page outside it, read at the screenshot's own
 * pixel ratio, from the window's real width (one written down as 1,280 while the window was 1,440
 * read beside the picture, and called every whole ring missing until 21 December 2026).
 */
export async function ringFaults(page: Page, a: After): Promise<string[]> {
  if (!a.selected.length) return [];
  const shot = PNG.sync.read(await page.screenshot());
  const k = shot.width / a.viewport.width;
  const out: string[] = [];
  const h = shot.height / k;
  a.selected.forEach((p, n) => {
    const midX = (p.left + p.right) / 2;
    const midY = (Math.max(p.top, 0) + Math.min(p.bottom, h)) / 2;
    const sides: [string, number, number, number, number, number, number, boolean][] = [
      ["left", p.left + 1, midY, p.left + 10, midY, p.left - 4, midY, true],
      ["right", p.right - 1.5, midY, p.right - 10, midY, p.right + 4, midY, true],
      ["top", midX, p.top + 1, midX, p.top + 10, midX, p.top - 4, p.top >= 0],
      ["bottom", midX, p.bottom - 1.5, midX, p.bottom - 10, midX, p.bottom + 4, p.bottom <= h],
    ];
    for (const [side, rx, ry, ix, iy, ox, oy, inView] of sides) {
      if (!inView) continue;
      const ring = lum(shot, rx * k, ry * k);
      const inside = lum(shot, ix * k, iy * k);
      const outside = lum(shot, ox * k, oy * k);
      if (Math.abs(ring - inside) < 20 || Math.abs(ring - outside) < 20)
        out.push(`picture ${n + 1}'s ring is missing on its ${side} side`);
    }
  });
  return out;
}

/** Where a change between two texts lies in the first: [from, to), read from the start or the end first. */
function changed(before: string, after: string, fromEnd: boolean): [number, number] {
  let p = 0;
  let q = 0;
  const same = (a: number, b: number) => before[a] === after[b];
  if (!fromEnd) {
    while (p < before.length && p < after.length && same(p, p)) p++;
    while (
      q < before.length - p &&
      q < after.length - p &&
      same(before.length - 1 - q, after.length - 1 - q)
    )
      q++;
  } else {
    while (
      q < before.length &&
      q < after.length &&
      same(before.length - 1 - q, after.length - 1 - q)
    )
      q++;
    while (p < before.length - q && p < after.length - q && same(p, p)) p++;
  }
  return [p, before.length - q];
}

/** An ordered list's numbers, which a list renumbers by itself, read as one mark; `at` moved to match. */
function unnumbered(text: string, at: number): [string, number] {
  let shift = 0;
  const out = text.replace(/^(\s*)\d+([.)])/gm, (m, sp: string, dot: string, offset: number) => {
    const r = `${sp}#${dot}`;
    if (offset < at) shift += m.length - r.length;
    return r;
  });
  return [out, at - shift];
}

const lineOf = (t: string, i: number) => t.slice(0, i).split("\n").length;

/**
 * The text: outside the lines next to the step (the line before its line to the line after), nothing
 * changed, an ordered list's own renumbering aside. Returns the faults, none when it keeps the rule.
 */
export function textFaults(before: string, after: string, at: number): string[] {
  if (before === after) return [];
  const within = (b: string, a: string, x: number) => {
    const lineStart = (i: number) => b.lastIndexOf("\n", i - 1) + 1;
    const lineEnd = (i: number) => {
      const e = b.indexOf("\n", i);
      return e < 0 ? b.length : e;
    };
    const lo = lineStart(Math.max(0, lineStart(x) - 1));
    const hi = lineEnd(Math.min(b.length, lineEnd(x) + 1));
    // A change among repeated letters (a line break beside others) can be placed either way.
    return [false, true].some((fromEnd) => {
      const [from, to] = changed(b, a, fromEnd);
      return from >= lo && to <= hi;
    });
  };
  if (within(before, after, at)) return [];
  const [b, x] = unnumbered(before, at);
  const [a] = unnumbered(after, 0);
  if (b === a || within(b, a, x)) return [];
  const [from, to] = changed(before, after, false);
  const d = after.length - before.length;
  return [
    `the text changed outside the step's lines (the step on line ${lineOf(before, at)}, the change on lines ${lineOf(before, from)} to ${lineOf(before, to)}): ${JSON.stringify(before.slice(from, to).slice(0, 60))} became ${JSON.stringify(after.slice(from, to + d).slice(0, 60))}`,
  ];
}
