// The place kept when what sits above the note's text grows or shrinks (the From line
// of a clipped page, an icon set, a notice, a tag). Chromium keeps it itself (scroll anchoring);
// WebKit, the engine of Safari and of Pompom's own window on a Mac, says it can but did not here,
// so the lines on screen moved (the Dock app's WebKit gate, docs/dock-app-plan.md step 1).

/** Until when the next change above the text is held even with the text's top on screen. */
let holdUntil = 0;

/**
 * The next change in height above the text keeps the text where it is on screen even when its top
 * is in sight: for something drawn at rest above words being written (an agent's property line,
 * docs/props-agent-line-plan.md, section 3), so the line the cursor is on does not move. Called
 * just before the change is committed; it lapses if no change follows.
 */
export function holdNextShift() {
  holdUntil = performance.now() + 500;
}

/**
 * Whether the page can scroll down by `by` to hold the text in place: a short note, or one at its
 * end, cannot, and what would move it waits.
 */
export const roomToHold = (by: number) =>
  window.scrollY + by <= document.documentElement.scrollHeight - window.innerHeight + 0.5;

/**
 * Watches the text's box `below` within its card: when what is above it changes height while it
 * starts above the window's top, and the browser has not kept the place itself, the page scrolls by
 * as much, as scroll anchoring would. Returns the way to stop.
 */
export function keepPlaceAbove(below: HTMLElement): () => void {
  const card = below.parentElement;
  if (!card || typeof ResizeObserver !== "function") return () => {};
  let top = below.offsetTop;
  /** Where the box was in the window when last seen. */
  let seen = below.getBoundingClientRect().top;
  let y = window.scrollY;
  const look = () => {
    seen = below.getBoundingClientRect().top;
    y = window.scrollY;
  };
  // A scroll event where the page did not move (WebKit sends one as what is above changes) is not
  // a new place: looking then would take the moved box as where it was, and the move be kept.
  const scrolled = () => {
    if (window.scrollY !== y) look();
  };
  const watch = new ResizeObserver(() => {
    const now = below.offsetTop;
    const by = now - top;
    top = now;
    const at = below.getBoundingClientRect().top;
    const held = performance.now() < holdUntil;
    if (by) holdUntil = 0;
    // Only a change wholly above the window's top (one in sight is seen happen), or one asked to be
    // held (holdNextShift), and only when the box moved with it: where the browser anchored, it
    // stayed, and nothing is done twice.
    if (by && (seen < 0 || held) && Math.abs(at - seen - by) < 1) window.scrollBy(0, by);
    look();
  });
  watch.observe(card);
  window.addEventListener("scroll", scrolled, { passive: true });
  return () => {
    watch.disconnect();
    window.removeEventListener("scroll", scrolled);
  };
}
