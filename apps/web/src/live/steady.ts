// The steady line (docs/keyboard-plan.md, section 5 and decision 3): while writing with Dim the rest
// on, the line being written stays at one height in the window as you type on. When a new line
// starts (Enter, or a soft wrap moving the caret to a new visual line) the page scrolls under it by
// that line's height, and not otherwise: a key that stays on its line scrolls nothing.
//
// The height is chosen when writing begins: where the caret is, brought into a comfortable band of
// the window (35 to 55 percent from the top) one line at a time, never by a jump. A click, a scroll
// by hand, Find, or any move of more than a couple of lines moves the steady height to wherever the
// caret then is, so the page never fights the user. While an input method composes nothing
// scrolls; it settles when the composition ends.
//
// Cost: a key asks the editor's measure cycle for the caret's position, as the editor itself does to
// keep the caret in view; the page is scrolled only when the caret's visual line changed.
import type { Extension, Transaction } from "@codemirror/state";
import { type EditorView, ViewPlugin, type ViewUpdate } from "@codemirror/view";
import { dimActive } from "./dim.ts";

/** Where the steady height may begin, as a share of the window from its top. */
const BAND = [0.35, 0.55] as const;
/** A move of more than this many lines is a jump of the caret, not a line being written. */
const FOLLOW_LINES = 2.5;

const bandOf = (top: number, height: number) =>
  Math.min(Math.max(top, BAND[0] * height), BAND[1] * height);

/** A height taken from where the caret is, kept off the window's edges (a line at the very bottom has no room to grow). */
const edgeOf = (top: number, height: number) =>
  Math.min(Math.max(top, 0.08 * height), 0.85 * height);

const pointer = (tr: Transaction) => tr.isUserEvent("select.pointer");

class Steady {
  /** The steady height, from the window's top; null until the caret is next read. */
  steady: number | null = null;
  /** True once the height was chosen by the band rule, not yet by a re-anchor. */
  fresh = false;
  /** The caret line's top in the page, and its top in the window, as last settled. */
  lastAbs = 0;
  lastTop = 0;
  /** The page's scroll as this plugin last left it: another value is the user's or Find's. */
  known = 0;
  /** The next read starts the height again from where the caret is. */
  anchor = true;
  /** The window moved without this plugin: the height is the user's now. */
  readonly onScroll = () => {
    if (Math.abs(window.scrollY - this.known) > 1) {
      this.known = window.scrollY;
      // Just after this plugin put the page back for a change of height, a further move is the
      // editor keeping its own place as well: the caret is looked at again, not taken as the
      // user's scroll.
      if (performance.now() - this.compensatedAt < 200 && !this.pending) {
        this.rebase = true;
        this.ask();
      } else this.anchor = true;
    }
  };
  compensatedAt = -1e9;
  listening = false;
  /** The doc changed in the update being settled (a paste, an undo), not only the caret. */
  byDoc = false;
  /** A read was held back by a composition: the caret's line is settled when it ends, not before. */
  held = false;
  /** The read asked for is of a height change with no key: the caret is put back, not followed. */
  rebase = false;
  /** Looks again at the caret after a compensation, so a second adjustment by the editor is met. */
  tries = 0;
  /** A read of the caret has been asked for and not yet made: a height change now is that key's own. */
  pending = false;
  composedTimer: ReturnType<typeof setTimeout> | undefined;
  constructor(readonly view: EditorView) {
    if (dimActive(view.state)) this.begin();
  }
  begin() {
    this.anchor = true;
    this.fresh = true;
    this.known = window.scrollY;
    if (!this.listening) {
      window.addEventListener("scroll", this.onScroll, { passive: true });
      this.listening = true;
    }
    this.ask();
  }
  end() {
    if (this.listening) window.removeEventListener("scroll", this.onScroll);
    this.listening = false;
    this.steady = null;
    clearTimeout(this.composedTimer);
  }
  update(u: ViewUpdate) {
    const on = dimActive(u.state);
    if (!on) {
      if (dimActive(u.startState)) this.end();
      return;
    }
    if (!dimActive(u.startState)) {
      this.begin();
      return;
    }
    if (u.focusChanged) this.anchor = true;
    if (!u.docChanged && !u.selectionSet) {
      // Something above the caret changed height with no key (a render arriving, a picture, KaTeX):
      // the caret is where it now is, and the next key on this line must not scroll for it.
      if (u.heightChanged && !this.pending && !this.held && !u.view.composing) {
        this.rebase = true;
        this.ask();
      }
      return;
    }
    if (u.transactions.some(pointer)) this.anchor = true;
    this.byDoc = u.docChanged;
    this.ask();
  }
  ask() {
    this.pending = true;
    this.view.requestMeasure<{ top: number; height: number; abs: number } | null>({
      key: this,
      read: (view) => {
        // An input method composes: nothing scrolls until it is done (compositionend asks again).
        if (!dimActive(view.state)) return null;
        if (view.composing || view.compositionStarted) {
          this.held = true;
          return null;
        }
        const c = view.coordsAtPos(view.state.selection.main.head);
        if (!c) return null;
        return { top: c.top, height: view.defaultLineHeight, abs: c.top + window.scrollY };
      },
      write: (m) => {
        this.pending = false;
        if (!m || !dimActive(this.view.state)) return;
        this.settle(m.top, m.height, m.abs);
      },
    });
  }
  /** Decide whether the caret's visual line changed, and scroll the page under it if so. */
  settle(top: number, h: number, abs: number) {
    this.held = false;
    const H = window.innerHeight;
    if (this.rebase) {
      this.rebase = false;
      // The page moved since this plugin last left it and its scroll event has not come yet (a
      // scroll and a press in one frame, the note's menu opening): the user's, not to be undone.
      if (
        Math.abs(window.scrollY - this.known) > 1 &&
        performance.now() - this.compensatedAt >= 200
      ) {
        this.known = window.scrollY;
        this.anchor = true;
      }
      if (!this.anchor && this.steady !== null) {
        // Something above the caret changed height (a render arriving, a picture, KaTeX): the page
        // is moved back by that much at once, so the next key on this line finds it where it was.
        const shift = top - this.lastTop;
        this.lastAbs = abs;
        if (Math.abs(shift) <= 1) {
          this.tries = 0;
          return;
        }
        // Any size: a picture loading above can be far more than a couple of lines, and the caret
        // is not to move for it (the limit is for the caret's own moves).
        {
          const before = window.scrollY;
          window.scrollBy({ top: shift, behavior: "instant" });
          this.known = window.scrollY;
          this.lastTop = top - (window.scrollY - before);
          this.compensatedAt = performance.now();
          // The editor may be keeping its own place as well, and a picture may still be arriving:
          // looked at again next frame, a few times, until the caret is where it was left.
          if (this.tries++ < 4)
            requestAnimationFrame(() => {
              if (!dimActive(this.view.state) || this.pending) return;
              this.rebase = true;
              this.ask();
            });
          return;
        }
      }
    }
    if (this.anchor || this.steady === null) {
      // Begin: the height is where the caret is, brought into the band a line at a time (fresh), or
      // exactly where it is (after a click, a scroll by hand or a jump).
      // (`fresh` stays until the first line is written: the caret may still be on its way to where
      // the click puts it when writing begins.)
      this.steady = this.fresh ? bandOf(top, H) : edgeOf(top, H);
      this.anchor = false;
      this.lastAbs = abs;
      this.lastTop = top;
      this.known = window.scrollY;
      return;
    }
    const moved = abs - this.lastAbs;
    // The same visual line: nothing scrolls.
    if (Math.abs(moved) < Math.max(2, h * 0.4)) return;
    this.lastAbs = abs;
    this.fresh = false;
    if (Math.abs(moved) > h * FOLLOW_LINES) {
      // A jump of the caret, not a line written. By a click or a move the height is wherever it
      // landed; by an edit (a paste, an undo) it eases back into the band a line at a time, so the
      // line never parks at the window's edge.
      this.steady = this.byDoc ? bandOf(top, H) : edgeOf(top, H);
      this.lastTop = top;
      this.known = window.scrollY;
      return;
    }
    // Where the line was left, against the steady height: nonzero only while it is still coming
    // into the band from where writing began, which takes one extra line a time.
    const gap = this.lastTop - this.steady;
    const extra = Math.abs(gap) > h ? Math.sign(gap) * h : gap;
    const want = moved + extra;
    const before = window.scrollY;
    window.scrollBy({ top: want, behavior: "instant" });
    const did = window.scrollY - before;
    this.known = window.scrollY;
    this.lastTop = top - did;
    // The page could not go as far as asked (its top or its end): the height is where the line is.
    if (Math.abs(did - want) > 1) this.steady = this.lastTop;
  }
  /** After an input method's composition: the settle that was held back. */
  composed() {
    clearTimeout(this.composedTimer);
    // The editor clears its own composing flag a moment after compositionend: asked once it has.
    this.composedTimer = setTimeout(() => {
      if (!dimActive(this.view.state)) return;
      if (this.view.composing || this.view.compositionStarted) this.composed();
      else this.ask();
    }, 30);
  }
  destroy() {
    clearTimeout(this.composedTimer);
    this.end();
  }
}

export const steadyLine: Extension = ViewPlugin.fromClass(Steady, {
  eventHandlers: {
    compositionend(this: Steady) {
      if (dimActive(this.view.state)) this.composed();
    },
  },
});
