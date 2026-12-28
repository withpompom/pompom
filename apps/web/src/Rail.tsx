// The side rail beside a note, and how it folds when the page is too narrow for it and the note at
// its full measure together (docs/layout-reveal-plan.md, step 1; the measure 80ch since 25 November
// 2026). The note's text keeps at least 580 px: below the room for both, the rail folds into a
// strip at the card's edge, and the strip opens it as a drawer over the note, with no reflow of the
// text. On a phone the strip is a row under the note. The rail
// comes back beside the note by itself as the page widens.
import {
  type ReactNode,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { countMark } from "./countSource.ts";
import { imeEvent } from "./live/ime.ts";
import { closePreview } from "./route.ts";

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
  preview,
  children,
}: {
  /** What the rail holds, in plain words: the strip's label and the drawer's title. */
  label: string;
  /** A number worth seeing on the strip, such as the backlinks. */
  count?: number | undefined;
  /**
   * A note previewed in the rail: what was asked for (the note, and the place in it). Folded, the rail opens as its drawer to show it, the focus and the caret staying
   * where they are; the drawer shut, the preview is closed with it, so it can be asked for again
   * (17 December 2026: it opened out of sight in the folded rail).
   */
  preview?: string | undefined;
  children: ReactNode;
}) {
  const id = useId();
  const aside = useRef<HTMLElement>(null);
  const strip = useRef<HTMLButtonElement>(null);
  const [fold, setFold] = useState<Fold>(pageFold);
  const [open, setOpen] = useState(false);
  /** The drawer was opened by a preview: the focus stayed where it was. */
  const forPreview = useRef(false);
  const isOpen = useRef(open);
  isOpen.current = open;
  /** What had the focus as a preview opened the drawer: Escape there closes the preview too. */
  const askedFrom = useRef<Element | null>(null);
  const previewed = useRef(false);
  previewed.current = preview !== undefined;
  /** Shuts the drawer, and the preview in it. `toStrip`: by a key or its button, not a click away. */
  const shutDrawer = useCallback((toStrip: boolean) => {
    const at = document.activeElement;
    if (toStrip && (!forPreview.current || aside.current?.contains(at)))
      strip.current?.focus({ preventScroll: true });
    forPreview.current = false;
    setOpen(false);
    if (previewed.current) closePreview();
  }, []);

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
    if (fold) return;
    setOpen(false);
    forPreview.current = false;
  }, [fold]);

  // A preview asked for is seen at once, and stays seen as the window narrows. Read from the page's
  // own fold too, as the first one measured is not drawn yet; and after the effect above, which
  // would shut it again.
  useEffect(() => {
    if (preview === undefined) {
      // Closed by its own button: a drawer opened only for it goes too.
      if (forPreview.current) setOpen(false);
      forPreview.current = false;
    } else if ((fold || pageFold) && !isOpen.current) {
      forPreview.current = true;
      askedFrom.current = document.activeElement;
      setOpen(true);
    } else if (forPreview.current) {
      // Another asked for with the drawer still open: Escape works where this one was asked.
      askedFrom.current = document.activeElement;
    }
  }, [preview, fold]);
  // In a drawer already open and scrolled down, the preview is brought into sight.
  useEffect(() => {
    if (open && preview !== undefined)
      aside.current?.querySelector(".peek")?.scrollIntoView({ block: "nearest" });
  }, [open, preview]);

  // Open: the focus goes in, unless it opened for a preview, read beside the words being written.
  // Escape or a click outside closes it, and the focus returns to the strip.
  useEffect(() => {
    if (!open) return;
    if (!forPreview.current)
      aside.current?.querySelector<HTMLElement>(".rail-close")?.focus({ preventScroll: true });
    const key = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented || imeEvent(e)) return;
      // In the drawer, or nowhere (a click on its plain words leaves the focus on the page).
      const at = document.activeElement;
      if (at && at !== document.body && !aside.current?.contains(at)) return;
      e.preventDefault();
      shutDrawer(true);
    };
    // Opened for a preview, with the focus still in the note, writing or come to rest since, or on
    // the row it was asked from: Escape closes the preview first, and the next one is the note's
    // own. A suggestion list open there has its Escape before that.
    const keyInNote = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || imeEvent(e) || !forPreview.current) return;
      const at = e.target as Element | null;
      const inNote = at?.closest?.(".note-card .cm-content") || at?.matches?.(".note-card");
      if (at !== askedFrom.current && !inNote) return;
      if (document.querySelector(".cm-tooltip-autocomplete")) return;
      e.preventDefault();
      e.stopPropagation();
      shutDrawer(true);
    };
    const away = (e: MouseEvent) => {
      const t = e.target as Node;
      if (!aside.current?.contains(t) && !strip.current?.contains(t)) shutDrawer(false);
    };
    window.addEventListener("keydown", key);
    window.addEventListener("keydown", keyInNote, { capture: true });
    window.addEventListener("mousedown", away);
    return () => {
      window.removeEventListener("keydown", key);
      window.removeEventListener("keydown", keyInNote, { capture: true });
      window.removeEventListener("mousedown", away);
    };
  }, [open, shutDrawer]);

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
          onClick={() => (open ? shutDrawer(true) : setOpen(true))}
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
        className={`rail${fold ? " folded" : ""}${open ? " open" : ""}${preview ? " previewing" : ""}`}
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
              onClick={() => shutDrawer(true)}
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
