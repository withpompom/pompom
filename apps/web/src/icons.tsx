// Pompom's few icons: thin ink strokes, drawn on a 20-unit square, sized by the text around them.
// Each says what it does in its button's label and tooltip, never by the drawing alone.
import type { ReactNode } from "react";
import type { FileKind } from "./fileKind.ts";

function Icon({ children }: { children: ReactNode }) {
  return (
    <svg
      className="icon"
      viewBox="0 0 20 20"
      width="20"
      height="20"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      {children}
    </svg>
  );
}

export const ChevronLeft = () => (
  <Icon>
    <path d="M12.5 4.5 7 10l5.5 5.5" />
  </Icon>
);

export const ChevronRight = () => (
  <Icon>
    <path d="M7.5 4.5 13 10l-5.5 5.5" />
  </Icon>
);

export const ChevronDown = () => (
  <Icon>
    <path d="M5.5 8 10 12.5 14.5 8" />
  </Icon>
);

/** Dark mode: a crescent moon. */
export const Moon = () => (
  <Icon>
    <path d="M16 12.2A6.5 6.5 0 0 1 7.8 4a6.5 6.5 0 1 0 8.2 8.2Z" />
  </Icon>
);

/** Light mode: a sun. */
export const Sun = () => (
  <Icon>
    <circle cx="10" cy="10" r="3.2" />
    <path d="M10 2.5v1.8M10 15.7v1.8M2.5 10h1.8M15.7 10h1.8M4.7 4.7l1.3 1.3M14 14l1.3 1.3M4.7 15.3 6 14M14 6l1.3-1.3" />
  </Icon>
);

export const ZoomIn = () => (
  <Icon>
    <circle cx="9" cy="9" r="5.5" />
    <path d="m13 13 3.5 3.5M9 6.5v5M6.5 9h5" />
  </Icon>
);

export const ZoomOut = () => (
  <Icon>
    <circle cx="9" cy="9" r="5.5" />
    <path d="m13 13 3.5 3.5M6.5 9h5" />
  </Icon>
);

/** Fit to the window: four corners. */
export const Fit = () => (
  <Icon>
    <path d="M3.5 7.5v-4h4M12.5 3.5h4v4M16.5 12.5v4h-4M7.5 16.5h-4v-4" />
  </Icon>
);

/** Actual size: a square marked 1:1. */
export const ActualSize = () => (
  <Icon>
    <rect x="3.5" y="3.5" width="13" height="13" rx="2" />
    <path d="M7.5 8v4.5M12.5 8v4.5M10 9v.01M10 11.5v.01" />
  </Icon>
);

export const Rotate = () => (
  <Icon>
    <path d="M15.5 10a5.5 5.5 0 1 1-1.6-3.9" />
    <path d="M15.5 3.5v3.5H12" />
  </Icon>
);

export const Copy = () => (
  <Icon>
    <rect x="7" y="7" width="9.5" height="9.5" rx="1.5" />
    <path d="M13 7V5a1.5 1.5 0 0 0-1.5-1.5h-6A1.5 1.5 0 0 0 4 5v6.5A1.5 1.5 0 0 0 5.5 13H7" />
  </Icon>
);

/** Open in a new tab: a box with an arrow leaving it. */
export const External = () => (
  <Icon>
    <path d="M11 3.5h5.5V9M16.5 3.5 9.5 10.5" />
    <path d="M14 11.5v3.5a1.5 1.5 0 0 1-1.5 1.5h-7A1.5 1.5 0 0 1 4 15V8a1.5 1.5 0 0 1 1.5-1.5H9" />
  </Icon>
);

export const Close = () => (
  <Icon>
    <path d="m5 5 10 10M15 5 5 15" />
  </Icon>
);

/** Open a picture large: two arrows apart. */
export const Expand = () => (
  <Icon>
    <path d="M11.5 3.5h5v5M16.5 3.5 11 9M8.5 16.5h-5v-5M3.5 16.5 9 11" />
  </Icon>
);

/** Settings: a gear. */
export const Gear = () => (
  <Icon>
    <path d="M15.49 8.89 L17.35 9.11 L17.35 10.89 L15.49 11.11 L14.67 13.09 L15.82 14.57 L14.57 15.82 L13.09 14.67 L11.11 15.49 L10.89 17.35 L9.11 17.35 L8.89 15.49 L6.91 14.67 L5.43 15.82 L4.18 14.57 L5.33 13.09 L4.51 11.11 L2.65 10.89 L2.65 9.11 L4.51 8.89 L5.33 6.91 L4.18 5.43 L5.43 4.18 L6.91 5.33 L8.89 4.51 L9.11 2.65 L10.89 2.65 L11.11 4.51 L13.09 5.33 L14.57 4.18 L15.82 5.43 L14.67 6.91Z" />
    <circle cx="10" cy="10" r="2.4" />
  </Icon>
);

/** Move to trash: a bin with a lid. */
export const Bin = () => (
  <Icon>
    <path d="M3.5 5.5h13M8 5.5V4a1 1 0 0 1 1-1h2a1 1 0 0 1 1 1v1.5" />
    <path d="M5 5.5l.8 10.6a1.5 1.5 0 0 0 1.5 1.4h5.4a1.5 1.5 0 0 0 1.5-1.4L15 5.5" />
    <path d="M8.3 8.5v6M11.7 8.5v6" />
  </Icon>
);

/**
 * Pin to Desk: a pushpin tilted as if pressed in, in the same thin rounded strokes as the pencil
 * and the bin beside it, filled while the note is pinned (13 November 2026; its tilted shape
 * from the user's own reference, 14 November 2026). Drawn upright, then turned 45 degrees about the
 * square's middle and moved so the whole pin sits centred.
 */
const PIN_BODY =
  "M8 4.5h-.8a1 1 0 0 1 0-2h5.6a1 1 0 0 1 0 2H12v4.2a1.5 1.5 0 0 0 .6 1.2l1.8 1.4a1.2 1.2 0 0 1 .6 1V13H5v-.7a1.2 1.2 0 0 1 .6-1l1.8-1.4a1.5 1.5 0 0 0 .6-1.2Z";
export const Pin = ({ pinned = false }: { pinned?: boolean }) => (
  <Icon>
    <g transform="translate(-1.3 1.1) rotate(45 10 10.2)">
      {/* .pin-fill marks the filled state for the browser test. */}
      <path
        className={pinned ? "pin-fill" : undefined}
        d={PIN_BODY}
        fill={pinned ? "currentColor" : "none"}
      />
      <path d="M10 13v5" />
    </g>
  </Icon>
);

/** Reading: an open book. */
export const Book = () => (
  <Icon>
    <path d="M10 5.5C8.4 4.4 6.2 4 3.5 4.2v10.6c2.7-.2 4.9.2 6.5 1.3 1.6-1.1 3.8-1.5 6.5-1.3V4.2C13.8 4 11.6 4.4 10 5.5Z" />
    <path d="M10 5.5v10.6" />
  </Icon>
);

/** Edit: a pencil. */
export const Pencil = () => (
  <Icon>
    <path d="m12.8 4.2 3 3-8.6 8.6-3.7.7.7-3.7 8.6-8.6Z" />
    <path d="m11.3 5.7 3 3" />
  </Icon>
);

/** More: three dots, for the note's menu. */
export const Dots = () => (
  <Icon>
    <circle cx="4.5" cy="10" r="0.6" fill="currentColor" />
    <circle cx="10" cy="10" r="0.6" fill="currentColor" />
    <circle cx="15.5" cy="10" r="0.6" fill="currentColor" />
  </Icon>
);

/** The left column: a page with its side drawn, the side filled while the column is open (13 November 2026, option A: the icon itself says open or closed, no fill behind it), in the
 *  button's own grey, softened in styles.css (13 November 2026: the back arrow's grey). The
 *  fill is solid and runs under the lines to their middle, its corners the page's, so no seam of
 *  the bar shows where fill and line meet (14 November 2026: "it looks dotted on the real
 *  screen too, make it solid"); in the outline's own grey, no tint, 19 November 2026). */
export const SidePanel = ({ open = false }: { open?: boolean }) => (
  <Icon>
    {open && (
      <path
        className="side-panel-fill"
        d="M8 4V16H5A2 2 0 0 1 3 14V6A2 2 0 0 1 5 4Z"
        stroke="none"
      />
    )}
    <rect x="3" y="4" width="14" height="12" rx="2" />
    <path d="M8 4v12" />
  </Icon>
);

/** Choose a day: a calendar page with its two rings and a day marked. */
export const Calendar = () => (
  <Icon>
    <rect x="3.5" y="4.5" width="13" height="12" rx="2" />
    <path d="M3.5 8.5h13M7 3v3M13 3v3" />
    <rect x="11.5" y="11.5" width="2.5" height="2.5" rx="0.5" />
  </Icon>
);

/** Search: a magnifying glass. */
export const Magnifier = () => (
  <Icon>
    <circle cx="8.5" cy="8.5" r="5" />
    <path d="M12.3 12.3L17 17" />
  </Icon>
);

/** Open a file from this computer: an open folder, its front tilted (9 December 2026: a page
 * with an arrow leaving it read as export). */
export const OpenOutside = () => (
  <Icon>
    <path d="M4.6 16 A1.5 1.5 0 0 1 3.1 14.5V5.5A1.5 1.5 0 0 1 4.6 4H8l1.7 2h5a1.5 1.5 0 0 1 1.5 1.5v1.4" />
    <path d="M4.6 16 6.4 9.9A1.4 1.4 0 0 1 7.7 8.9H16.9A1 1 0 0 1 17.9 10.2L16.5 14.9A1.5 1.5 0 0 1 15 16Z" />
  </Icon>
);

/** New note: a page with its corner turned and a small plus. */
export const NewNote = () => (
  <Icon>
    <path d="M11 3H6a1.5 1.5 0 0 0-1.5 1.5v11A1.5 1.5 0 0 0 6 17h8a1.5 1.5 0 0 0 1.5-1.5V7.5Z" />
    <path d="M11 3v4.5h4.5M10 10v4M8 12h4" />
  </Icon>
);

/** A note: a page with its corner folded and two lines of words (the Echoes card's recent rows). */
export const NoteDrawing = () => (
  <Icon>
    <path d="M11 3H6a1.5 1.5 0 0 0-1.5 1.5v11A1.5 1.5 0 0 0 6 17h8a1.5 1.5 0 0 0 1.5-1.5V7.5Z" />
    <path d="M11 3v4.5h4.5M7.5 11h5M7.5 13.75h3.5" />
  </Icon>
);

/** New folder: a folder with a small plus. */
export const NewFolder = () => (
  <Icon>
    <path d="M2.8 6V14.5A1.5 1.5 0 0 0 4.3 16h11.4a1.5 1.5 0 0 0 1.5-1.5V8a1.5 1.5 0 0 0-1.5-1.5h-5.6L8.5 4.5H4.3A1.5 1.5 0 0 0 2.8 6Z" />
    <path d="M10 9.2v4.2M7.9 11.3h4.2" />
  </Icon>
);

/** Move to a folder: a folder with an arrow going into it (the note header's Move, 30 November 2026). */
export const MoveToFolder = () => (
  <Icon>
    <path d="M2.8 6V14.5A1.5 1.5 0 0 0 4.3 16h11.4a1.5 1.5 0 0 0 1.5-1.5V8a1.5 1.5 0 0 0-1.5-1.5h-5.6L8.5 4.5H4.3A1.5 1.5 0 0 0 2.8 6Z" />
    <path d="M7 11.3h5.6M10.4 9.1l2.2 2.2-2.2 2.2" />
  </Icon>
);

/** Sort: lines of falling length beside an arrow pointing down. */
export const Sort = () => (
  <Icon>
    <path d="M3 5.5h8M3 10h6M3 14.5h4M14.5 4.5v11M12 13l2.5 2.5L17 13" />
  </Icon>
);

/** Collapse all: two chevrons pointing in. */
export const CollapseAll = () => (
  <Icon>
    <path d="m6 3.5 4 4 4-4M6 16.5l4-4 4 4" />
  </Icon>
);

/** Back: a chevron pointing left. */
export const Back = () => (
  <Icon>
    <path d="M12 4.5 6.5 10l5.5 5.5" />
  </Icon>
);

/** Forward: a chevron pointing right. */
export const Forward = () => (
  <Icon>
    <path d="m8 4.5 5.5 5.5L8 15.5" />
  </Icon>
);

/**
 * A file's kind, drawn before its name in a row (docs/icons-plan.md, section 5): picture, PDF,
 * audio, video or any other file, as five small line drawings on a 16-unit square, in the row's
 * quiet colour. The row says what the file is in words too (its name, or "PDF", "Picture").
 */
export function FileDrawing({ kind, className }: { kind: FileKind; className: string }) {
  return (
    <svg
      className={className}
      data-kind={kind}
      viewBox="0 0 16 16"
      width="16"
      height="16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.3"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      {FILE_DRAWINGS[kind]}
    </svg>
  );
}

const FILE_DRAWINGS: Record<FileKind, ReactNode> = {
  // A framed picture: hills and a sun.
  picture: (
    <>
      <rect x="2.5" y="3" width="11" height="10" rx="1.5" />
      <path d="M3 11.5l3.2-3.2 2.3 2.3 1.5-1.5 2.5 2.4" />
      <circle cx="10.5" cy="6" r="1" />
    </>
  ),
  // A page with its corner folded and a label across it, as a PDF's document is drawn.
  pdf: (
    <>
      <path d="M5 2.5h4.5L12 5v8.5H5z" />
      <path d="M9.5 2.5V5H12" />
      <rect x="2.5" y="8" width="7" height="3.5" rx="0.8" />
    </>
  ),
  // Two notes joined by a beam.
  audio: (
    <>
      <path d="M6.5 11.5V4l6-1.5V10" />
      <circle cx="5" cy="11.5" r="1.5" />
      <circle cx="11" cy="10" r="1.5" />
    </>
  ),
  // A screen with a play mark.
  video: (
    <>
      <rect x="2.5" y="3.5" width="11" height="9" rx="1.5" />
      <path d="M6.8 6.2v3.6L9.8 8z" />
    </>
  ),
  // A page with its corner folded, and nothing on it.
  other: (
    <>
      <path d="M4 2.5h5.5L12 5v8.5H4z" />
      <path d="M9.5 2.5V5H12" />
    </>
  ),
};
