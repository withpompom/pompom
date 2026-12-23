// The margin's own hint (docs/margin-grows-plan.md, section 1): a mark under a resting pointer, or with
// the focus, shows its facts one per line and what a click does. It sits to the left of the mark,
// over the page's margin, where the window leaves room; else just above the mark, never over the
// block it tells of. It lives outside the note's card, which clips what is drawn beyond its edge.
// One hint for the whole layer, moved to the mark it tells of, so a note with 300 marks has one. It
// never takes the focus, stays while the pointer moves onto it, and Escape closes it (WCAG 1.4.13).
// Hidden from screen readers: the mark's own name says the same.

/** How long the pointer rests on a mark before its hint shows. */
export const HINT_DELAY_MS = 300;
/** Under this much room to the left of the mark, the hint sits above it instead. */
export const HINT_LEFT_ROOM_PX = 200;
const GAP_PX = 8;
/** Kept clear of the window's edges. */
const EDGE_PX = 12;
const WIDEST_PX = 280;
/** The pointer may cross the gap between the mark and the hint without it closing. */
const LEAVE_GRACE_MS = 120;

/** The facts a mark tells, one per line; kept on the mark when it is drawn. */
export function factsOf(mark: HTMLElement): string[] {
  return (mark.dataset.facts ?? "").split("\n").filter(Boolean);
}

export class MarginHint {
  readonly el: HTMLDivElement;
  private shownFor: HTMLElement | null = null;
  private shownBy: "pointer" | "keys" = "pointer";
  /** Where the pointer last was over the lane, to find the mark under it after a redraw. */
  private at = { x: -1, y: -1 };
  private wait: ReturnType<typeof setTimeout> | undefined;
  private leave: ReturnType<typeof setTimeout> | undefined;
  private readonly hover = window.matchMedia?.("(hover: hover) and (min-width: 601px)");

  constructor(
    private readonly layer: HTMLElement,
    /** False while a key may be waiting or the card is open: no hint then. */
    private readonly allowed: () => boolean,
  ) {
    const el = document.createElement("div");
    el.className = "margin-hint";
    el.setAttribute("aria-hidden", "true");
    el.hidden = true;
    this.el = el;
    document.body.append(el);
    layer.addEventListener("pointerover", this.over);
    layer.addEventListener("pointerout", this.out);
    layer.addEventListener("focusin", this.focusIn);
    layer.addEventListener("focusout", this.focusOut);
    el.addEventListener("pointerenter", () => clearTimeout(this.leave));
    el.addEventListener("pointerleave", () => this.later());
    document.addEventListener("keydown", this.key, true);
    // Away from the window, or the focus gone somewhere else (the command bar, a dialog): gone too.
    window.addEventListener("blur", this.away);
    document.addEventListener("focusin", this.elsewhere, true);
  }
  private away = () => this.hide();
  private elsewhere = (e: FocusEvent) => {
    if (this.shownFor && !this.layer.contains(e.target as Node | null)) this.hide();
  };

  private markOf(t: EventTarget | null): HTMLElement | null {
    return t instanceof Element ? (t.closest(".margin-mark") as HTMLElement | null) : null;
  }

  private over = (e: PointerEvent) => {
    if (e.pointerType !== "mouse" && e.pointerType !== "pen") return;
    const mark = this.markOf(e.target);
    if (!mark) return;
    this.at = { x: e.clientX, y: e.clientY };
    clearTimeout(this.leave);
    if (mark === this.shownFor) return;
    clearTimeout(this.wait);
    // Already showing for another mark: moving along the lane tells each at once.
    if (this.shownFor) this.show(mark, "pointer");
    else this.wait = setTimeout(() => this.rested(mark), HINT_DELAY_MS);
  };
  /** The wait is over: the mark may have been drawn again meanwhile, so it is found again by its block. */
  private rested(mark: HTMLElement) {
    if (mark.isConnected) return this.show(mark, "pointer");
    const again = this.layer.querySelector<HTMLElement>(
      `.margin-mark[data-from="${mark.dataset.from}"]`,
    );
    const under = document.elementFromPoint(this.at.x, this.at.y)?.closest(".margin-mark");
    if (again && under === again) this.show(again, "pointer");
  }
  private out = (e: PointerEvent) => {
    const mark = this.markOf(e.target);
    if (!mark || mark.contains(e.relatedTarget as Node | null)) return;
    clearTimeout(this.wait);
    if (this.shownFor === mark) this.later();
  };
  private focusIn = (e: FocusEvent) => {
    const mark = this.markOf(e.target);
    if (!mark) return;
    clearTimeout(this.wait);
    // Only a focus the keyboard gave: a click opens the card instead.
    if (mark.matches(":focus-visible")) this.show(mark, "keys");
  };
  private focusOut = () => {
    if (this.shownFor && !this.shownFor.matches(":hover")) this.hide();
  };
  /** Closed by the Escape being handled now; the note's own Escape asks `tookEscape`. */
  private escaped = false;
  private key = (e: KeyboardEvent) => {
    // A key from an input method is never the hint's (the editor's other Escapes skip it too).
    if (e.key !== "Escape" || e.isComposing || e.keyCode === 229 || !this.shownFor) return;
    this.hide();
    const at = document.activeElement;
    // The focus on a mark, or nowhere: the key closes the hint and does nothing else.
    if (!at || at === document.body || this.layer.contains(at)) {
      e.preventDefault();
      e.stopPropagation();
      return;
    }
    // Anywhere else (the note's text, its find bar, a tag or property menu, a bar or dialog): the
    // key goes on to what it closes there, so one Escape does what the writer meant. Where it would
    // only put the note at rest, the note asks `tookEscape` and leaves itself as it is.
    this.escaped = true;
    setTimeout(() => {
      this.escaped = false;
    });
  };
  /** Whether the Escape being handled closed the hint; asked once, by the note's own Escape. */
  tookEscape(): boolean {
    const was = this.escaped;
    this.escaped = false;
    return was;
  }
  private later() {
    clearTimeout(this.leave);
    this.leave = setTimeout(() => this.hide(), LEAVE_GRACE_MS);
  }

  show(mark: HTMLElement, by: "pointer" | "keys") {
    if (!this.allowed() || !mark.isConnected) return;
    if (this.hover && !this.hover.matches && by === "pointer") return;
    const facts = factsOf(mark);
    if (facts.length === 0) return;
    const m = mark.getBoundingClientRect();
    const room = m.left - GAP_PX - EDGE_PX;
    const left = room >= HINT_LEFT_ROOM_PX;
    const el = this.el;
    el.replaceChildren(
      ...facts.map((f) => {
        const p = document.createElement("p");
        p.className = "margin-hint-fact";
        p.textContent = f;
        return p;
      }),
    );
    const act = document.createElement("p");
    act.className = "margin-hint-action";
    act.textContent = by === "keys" ? "Press Enter to see the story" : "Click to see the story";
    el.append(act);
    const wide = left ? room : window.innerWidth - m.left - EDGE_PX;
    el.style.maxWidth = `${Math.max(120, Math.min(WIDEST_PX, Math.floor(wide)))}px`;
    el.style.visibility = "hidden";
    el.hidden = false;
    const high = el.offsetHeight;
    let x: number;
    let y: number;
    if (left) {
      x = m.left - GAP_PX - el.offsetWidth;
      y = Math.min(m.top, window.innerHeight - EDGE_PX - high);
    } else {
      // Above the mark, starting at it; no hint where the window's top leaves no room, since below
      // it would cover the block it tells of.
      x = m.left;
      y = m.top - GAP_PX - high;
      if (y < EDGE_PX) {
        el.style.visibility = "";
        return this.hide();
      }
    }
    el.style.left = `${Math.round(Math.max(EDGE_PX, x))}px`;
    el.style.top = `${Math.round(Math.max(EDGE_PX, y))}px`;
    el.dataset.side = left ? "left" : "above";
    el.style.visibility = "";
    this.shownFor = mark;
    this.shownBy = by;
  }

  /**
   * After the marks are drawn again (a save, the minute's tick): the hint stays on the new mark of
   * the same block if the pointer or the focus is still there, else it goes.
   */
  redrawn() {
    const was = this.shownFor;
    if (!was || was.isConnected) return;
    const again = this.layer.querySelector<HTMLElement>(
      `.margin-mark[data-from="${was.dataset.from}"]`,
    );
    const by = this.shownBy;
    this.shownFor = null;
    // The browser's own hover state is not updated for a new element until the pointer moves.
    const under = document.elementFromPoint(this.at.x, this.at.y)?.closest(".margin-mark");
    if (again && by === "pointer" && under === again) this.show(again, "pointer");
    else if (again && by === "keys" && again.matches(":focus-visible")) this.show(again, "keys");
    else this.hide();
  }

  hide() {
    clearTimeout(this.wait);
    clearTimeout(this.leave);
    if (!this.shownFor && this.el.hidden) return;
    this.shownFor = null;
    this.el.hidden = true;
  }

  destroy() {
    this.hide();
    document.removeEventListener("keydown", this.key, true);
    document.removeEventListener("focusin", this.elsewhere, true);
    window.removeEventListener("blur", this.away);
    this.el.remove();
  }
}
