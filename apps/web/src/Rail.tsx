// The side rail beside a note, and how it folds when the page is too narrow for it and the note at
// its full measure together (docs/layout-reveal-plan.md, step 1; the measure 80ch since 25 November
// 2026). The note's text keeps at least 580 px: below the room for both, the rail folds into a
// strip at the card's edge, and the strip opens it as a drawer over the note, with no reflow of the
// text. On a phone the strip is a row under the note. The rail
// comes back beside the note by itself as the page widens.
import { type ReactNode, useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { countMark } from "./countSource.ts";

/**
 * The note's card with its text at the full measure, 80ch of the note's 18 px type (816 px, 25 November 2026: "80ch everywhere it fits"; the card's margins 132 px), the gap, and the rail's
 * 352 px. Narrower, the rail folds to its strip so the text keeps its measure.
 */
export const TEXT_MEASURE = 816;
export const RAIL_ROOM = TEXT_MEASURE + 132 + 32 + 352;
/**
 * Narrower than this, the strip is a row under the note rather than a column beside it: the card at
 * its narrowest with the strip (44) and its gap (16) beside it.
 */
export const ROW_BELOW = 712 + 16 + 44;

/**
 * How much wider the page must be to unfold than to fold: more than a scrollbar, so a fold that
 * shortens the page and takes its scrollbar away cannot unfold it again, and back, every frame.
 */
const SPRING = 24;

/** Where the rail is: beside the note (""), folded to a strip beside it, or to a row under it. */
export type Fold = "" | "strip" | "row";
/** The fold for a page this wide, coming from `now`: it folds at once, and unfolds with room to spare. */
export const foldFor = (width: number, now: Fold = ""): Fold => {
  const beside = width >= RAIL_ROOM + (now === "" ? 0 : SPRING);
  if (beside) return "";
  return width >= ROW_BELOW + (now === "row" ? SPRING : 0) ? "strip" : "row";
};

/**
 * The page's last fold, kept across rails: a new page (the next day by the arrow, an empty day after
 * a written one, a link) starts from it, so inside the spring it folds as the page before did and
 * the card keeps its width (20 November 2026: an empty day's card was drawn narrower after a
 * written day whose window had been narrowed and widened a little, or had a scrollbar).
 */
let pageFold: Fold = "";

export function Rail({
  label,
  count,
  children,
}: {
  /** What the rail holds, in plain words: the strip's label and the drawer's title. */
  label: string;
  /** A number worth seeing on the strip, such as the backlinks. */
  count?: number | undefined;
  children: ReactNode;
}) {
  const id = useId();
  const aside = useRef<HTMLElement>(null);
  const strip = useRef<HTMLButtonElement>(null);
  const [fold, setFold] = useState<Fold>(pageFold);
  const [open, setOpen] = useState(false);

  // The page's own width decides, measured before paint so a narrow window never shows the rail
  // beside first. The layout carries the fold, so its columns follow (styles.css, "The side rail").
  useLayoutEffect(() => {
    const layout = aside.current?.parentElement;
    if (!layout) return;
    const measure = () => {
      const f = foldFor(layout.clientWidth, pageFold);
      pageFold = f;
      if (f) layout.dataset.fold = f;
      else delete layout.dataset.fold;
      setFold(f);
    };
    measure();
    const seen = new ResizeObserver(measure);
    seen.observe(layout);
    return () => {
      seen.disconnect();
      delete layout.dataset.fold;
    };
  }, []);

  // Back beside the note, the drawer has nothing to be.
  useEffect(() => {
    if (!fold) setOpen(false);
  }, [fold]);

  // Open: the focus goes in; Escape or a click outside closes it, and the focus returns to the strip.
  useEffect(() => {
    if (!open) return;
    aside.current?.querySelector<HTMLElement>(".rail-close")?.focus({ preventScroll: true });
    const key = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented || e.isComposing) return;
      // In the drawer, or nowhere (a click on its plain words leaves the focus on the page).
      const at = document.activeElement;
      if (at && at !== document.body && !aside.current?.contains(at)) return;
      e.preventDefault();
      setOpen(false);
      strip.current?.focus({ preventScroll: true });
    };
    const away = (e: MouseEvent) => {
      const t = e.target as Node;
      if (!aside.current?.contains(t) && !strip.current?.contains(t)) setOpen(false);
    };
    window.addEventListener("keydown", key);
    window.addEventListener("mousedown", away);
    return () => {
      window.removeEventListener("keydown", key);
      window.removeEventListener("mousedown", away);
    };
  }, [open]);

  const shut = fold !== "" && !open;
  return (
    <>
      {fold ? (
        <button
          ref={strip}
          type="button"
          className="rail-strip"
          aria-expanded={open}
          aria-controls={id}
          onClick={() => setOpen((o) => !o)}
        >
          <span className="rail-strip-label">{label}</span>
          {count ? (
            <span className="rail-strip-count" {...countMark("rail-backlinks")}>
              {count}
            </span>
          ) : null}
        </button>
      ) : null}
      <aside
        ref={aside}
        id={id}
        className={`rail${fold ? " folded" : ""}${open ? " open" : ""}`}
        aria-label={fold ? label : undefined}
        // Folded and shut, the rail keeps its state (history, related notes) but takes no focus.
        {...(shut ? { inert: true } : {})}
      >
        {fold ? (
          <div className="rail-drawer-head">
            <span className="rail-drawer-title">{label}</span>
            <button
              type="button"
              className="rail-close"
              aria-label="Close"
              onClick={() => {
                setOpen(false);
                strip.current?.focus({ preventScroll: true });
              }}
            >
              ×
            </button>
          </div>
        ) : null}
        {children}
      </aside>
    </>
  );
}
