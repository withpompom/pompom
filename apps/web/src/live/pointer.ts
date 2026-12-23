// Where the pointer last was, for everything that reads "the pointer moved". The browser sends a
// mouse move at the pointer's place when the page changes under it (the margin's facts arriving, a
// card closing), and the first in a page's life has no place to compare with; neither is the
// pointer moving, and neither may hide the block cursor. One listener, added when this file loads,
// so it hears every move and its verdict is the same for every reader.
let last: { x: number; y: number } | null = null;
const verdicts = new WeakMap<Event, boolean>();

if (typeof document !== "undefined") {
  document.addEventListener(
    "mousemove",
    (e) => {
      // With no place to compare, the first move is a baseline unless the browser says it moved.
      const real = last
        ? Math.abs(e.clientX - last.x) >= 2 || Math.abs(e.clientY - last.y) >= 2
        : !!(e.movementX || e.movementY);
      last = { x: e.clientX, y: e.clientY };
      verdicts.set(e, real);
    },
    { capture: true, passive: true },
  );
}

/** Whether a mouse move is the pointer really moving (two pixels or more, or the first with movement). */
export const pointerMoved = (e: MouseEvent) => verdicts.get(e) ?? true;
