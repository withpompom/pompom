import { useEffect, useState } from "react";

/** How long an open may take before "Opening…" shows: the budget for opening a note. */
export const OPENING_AFTER_MS = 200;

/**
 * The place a page or note keeps while it opens. "Opening…" shows only once the open has taken
 * longer than its 200 ms budget, so a fast open, such as one note after another in quick
 * succession, never flashes it (29 November 2026, through Desk: "Opening…" flashed at the
 * note's top left corner). The previous note does not stay on screen meanwhile: its editor
 * could take keys meant for the next one. Give it `key` of what is opening, so the wait starts
 * again for each.
 */
export function Opening({ className }: { className: string }) {
  const [late, setLate] = useState(false);
  useEffect(() => {
    const t = setTimeout(() => setLate(true), OPENING_AFTER_MS);
    return () => clearTimeout(t);
  }, []);
  // The words are there from the start, hidden until the budget has passed: the place keeps its
  // height, so nothing below it moves when they show, and what waits for "Opening…" to go (the
  // sweep's settle) still sees the page as opening.
  return (
    <p className={late ? className : `${className} opening-wait`} role="status">
      Opening…
    </p>
  );
}
