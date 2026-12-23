// What every painted frame shows, and the "nothing moves that you did not move" rule over them
// (private run notes; 7 December 2026: "yes, before the freeze"). The reader
// is the Enter checks' watchPainted (test/whiskers/blocks/enter.test.ts), made general: a
// ResizeObserver made now runs after Pompom's own in each frame, after layout and just before the
// paint, so it sees what is shown; a tick resized each frame makes it run every frame. Each frame
// keeps the window's scroll, the caret's line and every drawn line in or near the window, keyed by
// its words, so a line is followed across frames even as the editor redraws its element.
//
// The rule (`judge`, pure, so it is unit-tested apart from a browser):
// - the caret's line and every line above it stay within SLACK px of where they stood before the
//   step, in every frame, measured in the note: the screen's top plus every scroll above the editor,
//   so a scroll moves nothing and the whole card moving (a bar above it growing) is seen;
// - every line below may move at most once, straight to where it settles, at the key: no frame
//   between, no back and forth, no slow drift, never late;
// - the window scrolls at most once, and the caret ends in it;
// - a move the user asked for (a scroll key, a click elsewhere, Find's jump, Back, a link) is one
//   move of everything, then still: each line and the scroll move at most once on the screen.
import type { Page } from "playwright";

/** How far a held line may move by rounding, in CSS pixels (the caret's own line: CARET_SLACK). */
export const SLACK = 1;
export const CARET_SLACK = 2;
/** A move smaller than this between two frames is rounding, not a move. */
export const MOVE = 2;
/**
 * A move allowed "at the key" (Enter, a change of kind, an arrow) comes in the frame that first
 * shows the key's own change; when no words change (an arrow), within the typing budget's ceiling.
 * Later, it is late (Stream A, 7 December 2026).
 */
export const AT_KEY_MS = 100;

/** One painted frame. Tops are on the screen; `scroll` is every scroll above the editor, so top + scroll is in the note. */
export interface Frame {
  t: number;
  /** The window's scroll and every scrolling box's above the editor, added up. */
  scroll: number;
  /** The note card's top on the screen, for the evidence only. */
  card: number;
  /** The top of the caret's line, or of the edge line standing in for it; null when none is drawn. */
  caret: number | null;
  /** The window's height, for the caret ending in view. */
  height: number;
  /** Each drawn line's top on the screen, by its key (its words, and which time they occur). */
  lines: Record<string, number>;
}

/** Starts reading every painted frame; `markStep` then says where the step began. */
export async function startPainted(page: Page): Promise<void> {
  await page.evaluate(() => {
    const w = window as unknown as {
      __npFrames: unknown[];
      __npOn: boolean;
      __npAt: number;
      __npStop?: () => void;
    };
    // One reader at a time: a reader left running from the step before would push its own frames,
    // timed from its own start, among this one's.
    w.__npStop?.();
    w.__npFrames = [];
    w.__npOn = true;
    w.__npAt = -1;
    const tick = document.createElement("div");
    tick.style.cssText =
      "position:fixed;left:0;top:0;width:1px;height:1px;pointer-events:none;opacity:0";
    // Marked, so a settle that watches the page (replay.ts's stand-in) knows it for the reader's own.
    tick.dataset.whiskersTick = "";
    document.body.append(tick);
    const t0 = performance.now();
    const r1 = (x: number) => Math.round(x * 10) / 10;
    const read = () => {
      const ed = document.querySelector(".live-editor");
      const card = ed?.closest(".note-card") ?? ed;
      const cardTop = card ? card.getBoundingClientRect().top : 0;
      const h = window.innerHeight;
      // Every scroll between the editor and the page, the window's own among them: a line's top
      // plus this is where it stands in the note, so only a scroll is taken away, never the card
      // itself moving (Claude's review, 9 December 2026, finding 5).
      let scroll = 0;
      for (let e = ed?.parentElement; e; e = e.parentElement) scroll += e.scrollTop;
      if (!document.scrollingElement?.contains(ed ?? null)) scroll += window.scrollY;
      const lines: Record<string, number> = {};
      const seen = new Map<string, number>();
      // Every block the editor draws: a line of words, or a drawn thing (a picture, a table, a
      // diagram, a rule) keyed by what it holds.
      for (const el of document.querySelectorAll(".live-editor .cm-content > *")) {
        const r = el.getBoundingClientRect();
        if (r.height === 0 || r.bottom < -h || r.top > 2 * h) continue;
        let words = (el.textContent ?? "").replace(/\s+/g, " ").trim().slice(0, 60);
        if (!words) {
          const img = el.querySelector("img");
          const src = img?.getAttribute("src") ?? img?.getAttribute("alt");
          if (src) words = `picture ${src.split("/").pop()}`;
          else if (el.querySelector("hr, .cm-lp-rule") || /rule/.test(el.className))
            words = "a rule";
          else continue;
        }
        const n = (seen.get(words) ?? 0) + 1;
        seen.set(words, n);
        lines[`${words}#${n}`] = r1(r.top);
      }
      const sel = window.getSelection()?.focusNode;
      const own = (sel instanceof Element ? sel : sel?.parentElement)?.closest(".cm-line");
      const gap = document.querySelector(".live-editor .cm-lp-gap-cursor");
      const caretEl = gap ?? (own && ed?.contains(own) ? own : null);
      if (w.__npFrames.length < 20000)
        w.__npFrames.push({
          t: Math.round(performance.now() - t0),
          scroll: r1(scroll),
          card: r1(cardTop),
          caret: caretEl ? r1(caretEl.getBoundingClientRect().top) : null,
          height: h,
          lines,
        });
    };
    const ro = new ResizeObserver(read);
    ro.observe(tick);
    let wide = false;
    let raf = 0;
    w.__npStop = () => {
      cancelAnimationFrame(raf);
      ro.disconnect();
      tick.remove();
      w.__npStop = undefined;
    };
    const frame = () => {
      wide = !wide;
      tick.style.width = wide ? "2px" : "1px";
      raf = requestAnimationFrame(frame);
    };
    raf = requestAnimationFrame(frame);
  });
  // Two frames before the step, so the step has a frame to be judged from.
  await page.evaluate(
    () => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))),
  );
}

/** Marks the step's start: the frames from here on are the step's. Returns where it begins. */
export async function markStep(page: Page): Promise<number> {
  return page.evaluate(() => {
    const w = window as unknown as { __npFrames: unknown[]; __npAt: number };
    w.__npAt = w.__npFrames.length;
    return w.__npAt;
  });
}

/** Stops reading; the frames, and where the step began in them. */
export async function stopPainted(page: Page): Promise<{ frames: Frame[]; at: number }> {
  return page.evaluate(() => {
    const w = window as unknown as {
      __npFrames: Frame[];
      __npOn: boolean;
      __npAt: number;
      __npStop?: () => void;
    };
    // Stopped here and now, not at the reader's next frame, so a start that follows at once is alone.
    w.__npStop?.();
    w.__npOn = false;
    return { frames: w.__npFrames, at: w.__npAt };
  });
}

/**
 * The faults `judge` gives for a move, each by the words it starts with (after the step's name): a
 * line by its key, the caret's line, the window. Anything else (a frame missing, the caret not drawn,
 * an exception) is not a move. The replay counts only these as a catch (Codex's review, finding 2).
 */
export const MOVE_FAULT =
  /^(?:".*?#\d+"(?:, (?:at or above the caret|below the caret|above the line clicked),)? moved |the caret's line moved |the caret's line ended out of the window|the window scrolled)/;

/** What the step may move. */
export interface Allowed {
  /**
   * "still": the caret's line does not move (a letter, a menu, a redraw); "once": it moves to another
   * line once and stays there (Enter, an arrow to the next line); "any": the step chose where it goes
   * (a click, Find's jump, Back), judged as asked below.
   */
  caret: "still" | "once" | "any";
  /**
   * The user asked for the move (a scroll key, a click elsewhere, Find, Back, a link, a button that
   * shows more): everything may move once. Without it, caret "any" frees only the caret's own line;
   * every line above it stays held (Claude's review, 9 December 2026, finding 1).
   */
  asked?: boolean;
  /**
   * With asked: the last line to hold (by part of its words), above the thing clicked. It and every
   * line above it stay held, and each line's one move comes at the click, never late (the recheck's
   * finding 1b). A picture's own line reads as its toolbar's words, so name the words above it.
   */
  aboveHeld?: string;
  /**
   * A note opening (or coming back): judged from the first frame that shows a line with these words,
   * and from there each line, from the frame it first shows, stays where it stands in the note: a
   * picture or a diagram loading never moves it (rule 17; the review's finding 2).
   */
  from?: string;
  /**
   * The step moves the caret's own line, once (with caret "once"): Enter splitting it, its words going
   * down with the caret, or the key that changes the line's kind (the space that makes an item), as
   * / Heading does. Every line above stays held. Only those steps set it (Stream A, 7 December 2026).
   */
  ownLine?: boolean;
  /**
   * With ownLine: the key changes the line's kind, or Enter goes before its words, so its line is free to move once even with its
   * words the same. Without it (Enter), the line Enter was pressed on is freed only if its words
   * changed (split); Enter at a line's end leaves it held (the review's finding 3).
   */
  kind?: boolean;
  /**
   * Nothing below the caret moves either, not even once: a step that only moves the cursor (an
   * arrow, Home, End), or a key on a short line that does not change the line's kind (the first
   * dashes of a rule, a letter on an empty item). As the tests written for those jumps ask (rows 7,
   * 8, 15, 18, 28 and 32 of the replay list). The caret's line goes as `caret` says.
   */
  belowHeld?: boolean;
  /**
   * The step takes the focus to a field outside the editor (Find's box), so the page's selection, and
   * with it the caret this reader sees, leaves the editor: not drawn at the end is no fault then. The
   * caret's line is still not taken for having left (Codex's finding 4).
   */
  focusOut?: boolean;
  /**
   * The step brings the focus back to the editor after a `focusOut` (Escape closing Find): the caret
   * must be drawn on its last frame, even though none was drawn at its start, so a caret Escape loses
   * cannot pass (Stream A's narrow check, 9 December 2026, finding 4). A case with a `focusOut` step
   * needs a later step with this, or it fails.
   */
  caretBack?: boolean;
  /** Lines (by part of their words) the step itself rewrites, left out of the held lines. */
  rewrites?: string[];
}

/** How many times a series moves: each time it leaves the place it last settled by more than `by`. */
export function moves(series: (number | null)[], by = MOVE): number {
  let at: number | null = null;
  let n = 0;
  for (const y of series) {
    if (y === null) continue;
    if (at === null) at = y;
    else if (Math.abs(y - at) > by) {
      n++;
      at = y;
    }
  }
  return n;
}

const fmt = (x: number) => Math.round(x * 10) / 10;

/**
 * Where a series went, for the evidence in a fault: its first value, then each place it settled
 * after a move with the frame (counted from the step) and the time, e.g. "120 → 84 @f3 18ms".
 */
export function trail(series: (number | null)[], times: number[], by = MOVE, most = 6): string {
  let at: number | null = null;
  const out: string[] = [];
  series.forEach((y, i) => {
    if (y === null) return;
    if (at === null) {
      at = y;
      out.push(`${fmt(y)}`);
    } else if (Math.abs(y - at) > by) {
      at = y;
      out.push(`${fmt(y)} @f${i} ${times[i] ?? "?"}ms`);
    }
  });
  return out.length > most ? `${out.slice(0, most).join(" → ")} → …` : out.join(" → ");
}

/** The step's faults over its frames, in words; empty when nothing moved that should not have. */
export function judge(frames: Frame[], at: number, allowed: Allowed): string[] {
  const faults: string[] = [];
  if (at < 1 || at > frames.length) return [`no frame before the step (at ${at})`];
  const base = frames[at - 1] as Frame;
  const step = frames.slice(at);
  if (step.length < 4) return [`only ${step.length} frames painted after the step`];
  // One reader's frames come in time order; out of order, two readers wrote them and no time holds.
  const back = frames.findIndex((f, i) => i > 0 && f.t < (frames[i - 1] as Frame).t);
  if (back > 0)
    return [`the frames are out of time order at frame ${back}: two readers wrote them`];
  const inNote = (f: Frame, y: number) => y + f.scroll;
  if (allowed.from) {
    // A note opening: from the first frame that shows it, each line stays where it first stands in
    // the note; the window may scroll once (Back putting the place back), the caret ends in view.
    const from = allowed.from;
    const j = frames.findIndex(
      (f, i) => i >= at && Object.keys(f.lines).some((k) => k.startsWith(from)),
    );
    if (j < 0) return [`the note never showed "${from}"`];
    const all = frames.slice(j);
    if (all.length < 5) return [`only ${all.length - 1} frames painted after the note showed`];
    const ts = all.map((f) => f.t - (all[0] as Frame).t);
    const end = all[all.length - 1] as Frame;
    // Back: the note was shown before the step, so the caret need only end in view if it was in
    // view when the note was left (the place put back), and the fault says where it stood then.
    let left: Frame | undefined;
    for (let i = at - 1; i >= 0 && !left; i--)
      if (Object.keys((frames[i] as Frame).lines).some((k) => k.startsWith(from)))
        left = frames[i] as Frame;
    // The window may scroll once only for Back, putting the place back; a fresh note never.
    const scrolled = moves(
      all.map((f) => f.scroll),
      1,
    );
    if (scrolled > (left ? 1 : 0))
      faults.push(`the window scrolled ${scrolled} times after the note showed`);
    const inView = (f: Frame) => f.caret !== null && f.caret >= -1 && f.caret <= f.height;
    if (end.caret !== null && !inView(end) && (!left || inView(left)))
      faults.push(
        `the caret's line ended out of the window (top ${fmt(end.caret)} px of ${end.height}${
          left ? `; when the note was left it stood at ${fmt(left.caret as number)} px` : ""
        })`,
      );
    const shownKeys = [...new Set(all.flatMap((f) => Object.keys(f.lines)))].filter(
      (k) => !(allowed.rewrites ?? []).some((r) => k.includes(r)),
    );
    for (const k of shownKeys) {
      const series = all.map((f) => (f.lines[k] === undefined ? null : inNote(f, f.lines[k])));
      const first = series.findIndex((y) => y !== null);
      const y0 = series[first] as number;
      const i = series.findIndex((y, n) => n > first && y !== null && Math.abs(y - y0) > SLACK);
      if (i > 0)
        faults.push(
          `"${k}" moved ${fmt((series[i] as number) - y0)} px in the note after it showed, at frame ${i} after the note showed (${ts[i]} ms; ${trail(series, ts, SLACK)})`,
        );
    }
    return faults;
  }
  const last = frames[frames.length - 1] as Frame;
  const frameOf = (i: number) => `frame ${i - at + 1} (${(frames[i] as Frame).t - base.t} ms)`;
  // Times from the frame before the step, for each entry of [base, ...step].
  const times = [base, ...step].map((f) => f.t - base.t);
  // The lines that stood elsewhere in a frame, for the evidence: what moved with the fault.
  const movedAt = (f: Frame) =>
    Object.keys(base.lines)
      .filter((k) => f.lines[k] !== undefined)
      .map(
        (k) =>
          [k, inNote(f, f.lines[k] as number) - inNote(base, base.lines[k] as number)] as const,
      )
      .filter(([, d]) => Math.abs(d) > SLACK)
      .slice(0, 4)
      .map(([k, d]) => `"${k}" ${fmt(d)}`)
      .join(", ");

  // The scroll: at most once.
  const scrolls = moves(
    [base, ...step].map((f) => f.scroll),
    1,
  );
  if (scrolls > 1) faults.push(`the window scrolled ${scrolls} times`);
  // A step that may move nothing and keeps the caret still may not scroll the window either: a scroll
  // moves every line on the screen though none moves in the note (the recheck's nit on finding 5).
  // An arrow may, once, to keep the caret in view.
  else if (allowed.belowHeld && allowed.caret === "still" && scrolls === 1)
    faults.push("the window scrolled, where nothing may move");
  // The caret ends where it can be seen.
  if (last.caret !== null && (last.caret < -1 || last.caret > last.height))
    faults.push(`the caret's line ended out of the window (top ${fmt(last.caret)} px)`);

  const rewrites = allowed.rewrites ?? [];
  const kept = (k: string) => !rewrites.some((r) => k.includes(r));
  const keys = Object.keys(base.lines).filter(kept);
  // Every line any frame of the step shows, for a move asked for: a line that comes into the window
  // is followed from the frame it first shows.
  const every = [...new Set(step.flatMap((f) => Object.keys(f.lines)))].filter(kept);
  // The frame that first shows the key's own change: the first whose words differ.
  const words = (f: Frame) => Object.keys(f.lines).sort().join("\n");
  const shown = step.findIndex((f) => words(f) !== words(base));
  /** Whether a move at series index i (of [base, ...step]) comes after the key: late. */
  const isLate = (i: number) => (shown >= 0 ? i > shown + 1 : (times[i] ?? 0) > AT_KEY_MS);

  if (allowed.asked) {
    // Above the line clicked: held, in the note.
    if (allowed.aboveHeld !== undefined) {
      const anchor = keys.find((k) => k.includes(allowed.aboveHeld as string));
      if (anchor === undefined)
        return [...faults, `no line "${allowed.aboveHeld}" before the step, to hold`];
      const top = inNote(base, base.lines[anchor] as number);
      for (const k of keys) {
        const y0 = inNote(base, base.lines[k] as number);
        if (y0 > top + 0.5) continue;
        const series = [base, ...step].map((g) =>
          g.lines[k] === undefined ? null : inNote(g, g.lines[k] as number),
        );
        const i = series.findIndex((y) => y !== null && Math.abs(y - y0) > SLACK);
        if (i > 0)
          faults.push(
            `"${k}", above the line clicked, moved ${fmt((series[i] as number) - y0)} px at ${frameOf(at + i - 1)} (${trail(series, times, SLACK)})`,
          );
      }
    }
    // One move of everything on the screen, then still; with aboveHeld, that move at the click.
    for (const k of every) {
      const series = [base, ...step].map((f) => f.lines[k] ?? null);
      const n = moves(series);
      if (n > 1)
        faults.push(
          `"${k}" moved ${n} times on the screen after a move asked for (${trail(series, times)})`,
        );
      else if (n === 1 && allowed.aboveHeld !== undefined) {
        const y0 = series.find((x) => x !== null) as number;
        const i = series.findIndex((y, j) => j > 0 && y !== null && Math.abs(y - y0) > MOVE);
        if (isLate(i))
          faults.push(
            `"${k}" moved late after a move asked for, at ${frameOf(at + i - 1)}${shown >= 0 ? `, after the click showed at frame ${shown + 1}` : ""} (${trail(series, times)})`,
          );
      }
    }
    return faults;
  }

  // The caret's line (caret "any": it goes where the step puts it, and only it is freed).
  if (base.caret !== null && allowed.caret !== "any") {
    const series = [base, ...step].map((f) => (f.caret === null ? null : inNote(f, f.caret)));
    const n = moves(series, CARET_SLACK);
    if (allowed.caret === "still" && n > 0) {
      const i = step.findIndex(
        (f) =>
          f.caret !== null &&
          Math.abs(inNote(f, f.caret) - inNote(base, base.caret as number)) > CARET_SLACK,
      );
      const f = step[i] as Frame;
      const others = movedAt(f);
      faults.push(
        `the caret's line moved ${fmt(inNote(f, f.caret as number) - inNote(base, base.caret as number))} px at ${frameOf(at + i)} (${trail(series, times, CARET_SLACK)}${others ? `; with it ${others}` : ""})`,
      );
    }
    if (allowed.caret === "once" && n > 1)
      faults.push(`the caret's line moved ${n} times (${trail(series, times, CARET_SLACK)})`);
    if (allowed.caret === "once" && n === 1) {
      const i = series.findIndex(
        (y, k) => k > 0 && y !== null && Math.abs(y - (series[0] as number)) > CARET_SLACK,
      );
      if (isLate(i)) {
        const f = step[i - 1] as Frame;
        faults.push(
          `the caret's line moved ${fmt(inNote(f, f.caret as number) - inNote(base, base.caret as number))} px late, at ${frameOf(at + i - 1)}${shown >= 0 ? `, after the key showed at frame ${shown + 1}` : ""} (${trail(series, times, CARET_SLACK)})`,
        );
      }
    }

    const gone = step.filter((f) => f.caret === null).length;
    if (gone && step[step.length - 1]?.caret !== null)
      faults.push(`the caret's line was not drawn on ${gone} of ${step.length} frames`);
  }

  // A caret drawn before the step and not on its last frame: lost, never taken for having left its
  // line (Codex's review, 9 December 2026, finding 4).
  if (base.caret !== null && last.caret === null && !allowed.focusOut)
    faults.push("the caret's line was not drawn on the step's last frame");
  if (allowed.caretBack && last.caret === null)
    faults.push("the caret was not drawn back on the step's last frame");

  // Above the caret, and the caret's own line unless the step moves it once (`ownLine`): held, in
  // every frame. The caret's own line, when it may move, is judged as a line below: once at most.
  const caretTop = base.caret === null ? Number.POSITIVE_INFINITY : inNote(base, base.caret);
  for (const k of keys) {
    const y0 = inNote(base, base.lines[k] as number);
    // The caret's own line is freed by caret "any", by a key that changes its kind or an Enter before
    // its words (`kind`), and by an Enter that changed its words (a split): not by an Enter at its
    // end, which leaves its words as they were.
    const own = Math.abs(y0 - caretTop) <= 0.5;
    // With caret "any", the caret's own line goes free only if the caret left it by the step's end;
    // else it is timed as a line below: once, at the key (the recheck's finding 1a). A caret not
    // drawn at the end is no evidence it left (Codex's finding 4).
    const caretLeft =
      last.caret !== null &&
      (last.lines[k] === undefined ||
        Math.abs(inNote(last, last.caret) - inNote(last, last.lines[k] as number)) > 0.5);
    const anyOwn = allowed.caret === "any";
    const freed =
      (anyOwn && caretLeft) || (allowed.ownLine && (allowed.kind || last.lines[k] === undefined));
    const held = y0 < caretTop - 0.5 || (own && !freed && !anyOwn);
    if (held) {
      for (let i = at; i < frames.length; i++) {
        const f = frames[i] as Frame;
        const y = f.lines[k];
        if (y === undefined) continue;
        const d = inNote(f, y) - y0;
        if (Math.abs(d) > SLACK) {
          faults.push(
            `"${k}", at or above the caret, moved ${fmt(d)} px at ${frameOf(i)} (${trail(
              [base, ...step].map((g) =>
                g.lines[k] === undefined ? null : inNote(g, g.lines[k] as number),
              ),
              times,
              SLACK,
            )})`,
          );
          break;
        }
      }
    } else if (allowed.belowHeld) {
      // Below, when the step may move nothing there: held too.
      for (let i = at; i < frames.length; i++) {
        const f = frames[i] as Frame;
        const y = f.lines[k];
        if (y === undefined) continue;
        const d = inNote(f, y) - y0;
        if (Math.abs(d) > SLACK) {
          faults.push(
            `"${k}", below the caret, moved ${fmt(d)} px at ${frameOf(i)}, where nothing below may move (${trail(
              [base, ...step].map((g) =>
                g.lines[k] === undefined ? null : inNote(g, g.lines[k] as number),
              ),
              times,
              SLACK,
            )})`,
          );
          break;
        }
      }
    } else {
      // Below: at most once, straight to where it settles.
      const series = [base, ...step].map((f) =>
        f.lines[k] === undefined ? null : inNote(f, f.lines[k] as number),
      );
      const n = moves(series);
      if (n > 1) {
        faults.push(
          `"${k}", below the caret, moved ${n} times before it settled (${trail(series, times)})`,
        );
      } else if (n === 1) {
        // Once, and at the key: with the frame that first shows the key's own change, or within
        // AT_KEY_MS when no words change; later is a jump of its own (the review's finding 4).
        const i = series.findIndex(
          (y, j) =>
            j > 0 && y !== null && Math.abs(y - (series.find((x) => x !== null) as number)) > MOVE,
        );
        // The caret's own line, freed, is timed by the caret's rule above, not twice; with caret
        // "any" no caret rule runs, so it is timed here unless the caret left it.
        if (isLate(i) && !(own && (anyOwn ? caretLeft : freed)))
          faults.push(
            `"${k}", below the caret, moved late, at ${frameOf(at + i - 1)}${shown >= 0 ? `, after the key showed at frame ${shown + 1}` : ""} (${trail(series, times)})`,
          );
      }
    }
  }
  return faults;
}
