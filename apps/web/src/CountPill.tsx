import { useState } from "react";

/**
 * A count in the top bar (Captures and the bell; 29 November 2026, through Desk: "a soft count
 * pill"): a small rounded pill on a quiet tint, a little smaller than the bar's words, its figures
 * tabular and its width kept for two of them, so 9 becoming 10 moves nothing. Hidden at zero. When
 * the count goes up it fades in softly once (none with reduced motion). `n` is undefined until the
 * count is first known, so the page's first count, loaded rather than arrived, does not fade. The
 * button around it says the count in its own name, so the pill is not read aloud a second time.
 */
export function CountPill({ n, className }: { n: number | undefined; className?: string }) {
  // The count last drawn, kept in state and changed while drawing (React's pattern for what
  // depends on the previous render), so an arriving count is drawn once, already fading in.
  const [drawn, setDrawn] = useState(n);
  const [arrivals, setArrivals] = useState(0);
  if (n !== drawn) {
    setDrawn(n);
    if (drawn !== undefined && n !== undefined && n > drawn) setArrivals(arrivals + 1);
  }
  if (n === undefined || n <= 0) return null;
  return (
    <span
      key={arrivals}
      className={`count-pill${arrivals ? " is-new" : ""}${className ? ` ${className}` : ""}`}
      aria-hidden="true"
      data-count={n}
    >
      {n}
    </span>
  );
}
