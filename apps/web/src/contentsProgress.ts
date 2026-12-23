// The progress line beside Contents: how far through the page the window is. Shared by a note's
// Contents and Settings' (docs/settings-plan.md, section 2). Drawn straight on its element from the
// scroll event, outside React, so it costs no render.
import { type RefObject, useLayoutEffect } from "react";

/** Draw the line on `line`, measured against the element `page` names (".note-card"). */
export function useProgressLine(line: RefObject<HTMLElement | null>, page: string) {
  useLayoutEffect(() => {
    const el = line.current;
    if (!el) return;
    let frame = 0;
    const draw = () => {
      frame = 0;
      const note = document.querySelector<HTMLElement>(page);
      if (!note) return;
      const r = note.getBoundingClientRect();
      const total = r.height;
      const view = window.innerHeight;
      if (total <= view * 1.05) {
        el.style.visibility = "hidden";
        return;
      }
      const from = Math.min(1, Math.max(0, -r.top / total));
      const to = Math.min(1, Math.max(from, (view - r.top) / total));
      el.style.visibility = "visible";
      el.style.setProperty("--from", `${(from * 100).toFixed(2)}%`);
      el.style.setProperty("--span", `${Math.max(2, (to - from) * 100).toFixed(2)}%`);
    };
    const ask = () => {
      if (!frame) frame = requestAnimationFrame(draw);
    };
    draw();
    window.addEventListener("scroll", ask, { passive: true });
    window.addEventListener("resize", ask);
    const watch = typeof ResizeObserver === "function" ? new ResizeObserver(ask) : undefined;
    const card = document.querySelector(page);
    if (card) watch?.observe(card);
    return () => {
      window.removeEventListener("scroll", ask);
      window.removeEventListener("resize", ask);
      watch?.disconnect();
      if (frame) cancelAnimationFrame(frame);
    };
  }, [line, page]);
}
