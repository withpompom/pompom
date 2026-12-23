// Words quoted in curly marks, as the bar shows what was typed (Ask's row, Copy for another AI).
// A full-width mark at the end of Chinese words (？。！) is drawn in the left of its square, so its
// blank right half sat between it and the closing mark: "宽带什么时候续？ ”" (24 November 2026).
// The marks at the end lose that blank, measured in the font the page draws them in (each system's
// own Chinese sans where the quote sits in the interface; Songti SC in a note): not every one has
// half-width forms (`halt`; Songti SC has none), so the font feature alone cannot do it.
import { useLayoutEffect, useRef } from "react";

/** Full-width marks drawn in the left of their square, at the end of the words. */
const TRAILING = /[，。、；：？！）」』》】〉]+$/u;

let canvas: CanvasRenderingContext2D | null | undefined;
/** The blank to the right of a mark's ink, in pixels, in the element's own font. */
function blankAfter(el: HTMLElement, mark: string): number {
  canvas ??= document.createElement("canvas").getContext("2d");
  if (!canvas) return 0;
  const s = getComputedStyle(el);
  canvas.font = `${s.fontStyle} ${s.fontWeight} ${s.fontSize} ${s.fontFamily}`;
  const m = canvas.measureText(mark);
  const size = Number.parseFloat(s.fontSize) || 16;
  // A tenth of the size is kept, so the closing mark never touches the ink.
  return Math.max(0, m.width - m.actualBoundingBoxRight - size * 0.1);
}

export function Quoted({ text }: { text: string }) {
  const words = text.trimEnd();
  const end = TRAILING.exec(words)?.[0] ?? "";
  const ref = useRef<HTMLSpanElement>(null);
  // Measured as it is drawn, and again when a font arrives (the page's fonts load after it opens).
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el || !end) return;
    const measure = () => {
      el.style.marginInlineEnd = `${-blankAfter(el, end.slice(-1))}px`;
    };
    measure();
    document.fonts?.addEventListener("loadingdone", measure);
    return () => document.fonts?.removeEventListener("loadingdone", measure);
  }, [end]);
  return (
    <>
      “{end ? words.slice(0, -end.length) : words}
      {end ? (
        <span ref={ref} className="quoted-end">
          {end}
        </span>
      ) : null}
      ”
    </>
  );
}
