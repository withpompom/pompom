// The left column: Desk, Files and Contents behind tabs; on the Graph, Desk, Files and View, which
// holds the map's own controls, and no Contents (29 November 2026) (docs/graph-column-plan.md, docs/at-hand-tab-plan.md section 5). Beside the note in a wide window, 260 px
// and resizable by its edge; over the page in a narrow one, closing when a note opens. Nothing here
// takes the focus from the editor except the column's own keys.

import {
  type CSSProperties,
  type DragEvent,
  type UIEvent,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { AT_HAND_DRAG, AtHandTab } from "./AtHandTab.tsx";
import { pieceKnown, pieceOn } from "./api.ts";
import { addPin, isPinnedNow, movePin, startTab } from "./atHandTab.ts";
import { setContentsSlot, setMapSlot } from "./contentsSlot.ts";
import { type Current, FilesPanel } from "./FilesPanel.tsx";
import { focusPage } from "./focusEditor.ts";
import { sheetOpen } from "./handover.ts";
import {
  clampWidth,
  MIN_WIDTH,
  maxWidth,
  modName,
  pressTabKey,
  setAtHandPiece,
  setOpen,
  setResizing,
  setTab,
  setWidth,
  TAB_KEYS,
  type Tab,
  tabForKey,
  useLeft,
} from "./leftColumn.ts";

/** The column's keys, heard anywhere on a screen that has the column. */
export function LeftKeys() {
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      const tab = tabForKey(e);
      // Not under Copy for another AI's sheet, nor in Settings' field for a new key: their keys are
      // their own.
      if (!tab || sheetOpen() || document.activeElement?.matches(".capture-key-field")) return;
      e.preventDefault();
      e.stopPropagation();
      // Hidden by its key on the Graph: the focus goes back to the map.
      const at = document.activeElement as HTMLElement | null;
      const where = at?.closest(".files-tree")
        ? "files"
        : at?.closest(".left-col")
          ? "column"
          : null;
      if (pressTabKey(tab, where) === "hidden") focusPage();
    };
    window.addEventListener("keydown", key, true);
    return () => window.removeEventListener("keydown", key, true);
  }, []);
  return null;
}

// Desk first, then Files (17 November 2026: "a"); with Desk's piece off, Files is first.
const TABS: { tab: Tab; label: string }[] = [
  { tab: "at-hand", label: "Desk" },
  { tab: "files", label: "Files" },
  { tab: "contents", label: "Contents" },
  // The Graph's controls; named View, since the top bar already says Graph (29 November 2026).
  { tab: "map", label: "View" },
];

const NOTE_DRAG = "application/x-pompom-note";

/** The View tab's scroll bar shows while it scrolls, and for a moment after (29 November 2026). */
const scrollQuiet = new WeakMap<HTMLElement, number>();
function showScrolling(e: UIEvent<HTMLElement>) {
  const el = e.currentTarget;
  el.dataset.scrolling = "";
  clearTimeout(scrollQuiet.get(el));
  scrollQuiet.set(
    el,
    window.setTimeout(() => delete el.dataset.scrolling, 800),
  );
}
const FOLDER_DRAG = "application/x-pompom-folder";
const FILE_DRAG = "application/x-pompom-file";
/** A drag from Files held this long over the At hand tab's button switches to the tab. */
const DRAG_HOLD_MS = 500;

export function LeftColumn({
  current,
  changes,
}: {
  current: Current;
  changes: {
    version: number;
    last?: { all?: boolean; paths?: string[] } | undefined;
  };
}) {
  const left = useLeft();
  const col = useRef<HTMLElement>(null);
  const mod = modName();
  // Whether At hand is on, undefined until the server has said: a stored At hand tab then shows
  // nothing for that moment rather than Files, so Files is never drawn first and swapped out.
  const [hand, setHand] = useState<boolean | undefined>(() => pieceKnown("at-hand"));
  useEffect(() => {
    let live = true;
    pieceOn("at-hand").then(
      (on) => live && setHand(on),
      () => live && setHand(false),
    );
    return () => {
      live = false;
    };
  }, []);
  const handOn = hand === true;
  useLayoutEffect(() => {
    if (hand === undefined) return;
    setAtHandPiece(hand);
    if (hand) startTab();
  }, [hand]);
  // A drag from Files over the At hand tab's button: held half a second, the column switches to At
  // hand, so the drop lands where it is let go in Pinned; dropped on the button at once, it pins at
  // the top (docs/at-hand-tab-plan.md, section 2).
  const dragHold = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  // A pin dragged from the tab itself carries a note's meanings too: it is not one from Files.
  const fromFiles = (e: DragEvent) =>
    !e.dataTransfer.types.includes(AT_HAND_DRAG) &&
    [NOTE_DRAG, FOLDER_DRAG, FILE_DRAG].some((t) => e.dataTransfer.types.includes(t));
  const dragOverTab = (e: DragEvent) => {
    if (!fromFiles(e)) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = "copy";
    if (dragHold.current === undefined)
      dragHold.current = setTimeout(() => setTab("at-hand"), DRAG_HOLD_MS);
  };
  const dragLeaveTab = () => {
    clearTimeout(dragHold.current);
    dragHold.current = undefined;
  };
  const dropOnTab = (e: DragEvent) => {
    dragLeaveTab();
    if (!fromFiles(e)) return;
    const kind = e.dataTransfer.getData(NOTE_DRAG)
      ? "note"
      : e.dataTransfer.getData(FOLDER_DRAG)
        ? "folder"
        : e.dataTransfer.getData(FILE_DRAG)
          ? "file"
          : undefined;
    if (!kind) return;
    e.preventDefault();
    let from: { path?: string; title?: string; name?: string } = {};
    try {
      from = JSON.parse(
        e.dataTransfer.getData(
          kind === "note" ? NOTE_DRAG : kind === "folder" ? FOLDER_DRAG : FILE_DRAG,
        ),
      );
    } catch {
      return;
    }
    if (!from.path) return;
    const path = from.path;
    setTab("at-hand");
    // Already pinned: to the top of its run, as a new pin would go.
    if (isPinnedNow(path)) void movePin(path, null);
    else void addPin({ path, kind, title: from.title ?? from.name ?? path.replace(/^.*\//, "") });
  };

  // Over the page: Escape closes the column when the focus is in it.
  useEffect(() => {
    if (!left.open || left.wide) return;
    const key = (e: KeyboardEvent) => {
      if (e.key === "Escape" && col.current?.contains(document.activeElement)) {
        setOpen(false);
        focusPage();
      }
    };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, [left.open, left.wide]);

  // Over the page, a click on the page closes it.
  useEffect(() => {
    if (!left.open || left.wide) return;
    const away = (e: MouseEvent) => {
      const t = e.target as Element;
      if (!col.current?.contains(t) && !t.closest(".left-toggle, .files-menu, .files-picker"))
        setOpen(false);
    };
    window.addEventListener("mousedown", away);
    return () => window.removeEventListener("mousedown", away);
  }, [left.open, left.wide]);

  // Escape in the Contents tab, or the Graph's Map tab, hands the focus back to the editor, or on
  // the Graph to the map (Files has its own). Listened to on the window: both are drawn into the
  // column by their page, so React's own bubbling does not pass here.
  useEffect(() => {
    if (!left.open || left.tab === "files") return;
    // The At hand tab: Escape hands the focus back, after a drag too.
    const key = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented || e.isComposing) return;
      if (!col.current?.contains(document.activeElement)) return;
      e.preventDefault();
      if (!left.wide) setOpen(false);
      focusPage();
    };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, [left.open, left.tab, left.wide]);

  // Its key with the Contents tab: the focus goes to the outline.
  const entered = useRef(left.enter);
  // Laid out, not after paint: the column opened by its key is focused before the next key comes.
  useLayoutEffect(() => {
    if (left.enter === entered.current) return;
    entered.current = left.enter;
    if (!left.open) return;
    // The Map tab: its first control, so the keys go on from there.
    if (left.tab === "map") {
      const first = () =>
        col.current?.querySelector<HTMLElement>(
          ".left-map button, .left-map input, .left-map select",
        );
      const f = first();
      if (f) f.focus({ preventScroll: true });
      else {
        col.current?.focus({ preventScroll: true });
        requestAnimationFrame(() => first()?.focus({ preventScroll: true }));
      }
      return;
    }
    if (left.tab === "at-hand") {
      // The row of the note in front, or the first row; the tab holds the focus until drawn.
      const first = () =>
        col.current?.querySelector<HTMLElement>(
          '.hand-tab [aria-current="page"], .hand-tab [tabindex="0"]',
        );
      const f = first();
      if (f) f.focus({ preventScroll: true });
      else {
        col.current?.focus({ preventScroll: true });
        requestAnimationFrame(() => first()?.focus({ preventScroll: true }));
      }
      return;
    }
    if (left.tab !== "contents") return;
    // At once when the outline is already there, so a key pressed straight after (/ for the
    // filter) reaches it and is never typed into the note; on the next frame when it is only now
    // being drawn.
    const focusList = () => {
      const list = col.current?.querySelector<HTMLElement>(".contents a.current, .contents a");
      list?.focus({ preventScroll: true });
      return !!list;
    };
    if (focusList()) return;
    // Still being drawn: the column holds the focus meanwhile, so a key pressed in between is
    // never typed into the note.
    col.current?.focus({ preventScroll: true });
    requestAnimationFrame(focusList);
  }, [left.enter, left.tab, left.open]);

  // The shell's grid takes the column's width from here, so a drag of the edge draws the column
  // alone and not the page beside it.
  useLayoutEffect(() => {
    col.current?.parentElement?.style.setProperty("--col-w", `${left.width}px`);
  });

  if (!left.open) return null;

  const resize = (e: React.PointerEvent<HTMLDivElement>) => {
    const box = col.current?.getBoundingClientRect();
    if (!box) return;
    e.preventDefault();
    const target = e.currentTarget;
    target.setPointerCapture(e.pointerId);
    const move = (m: PointerEvent) => setWidth(m.clientX - box.left);
    const up = () => {
      target.removeEventListener("pointermove", move);
      target.removeEventListener("pointerup", up);
      target.removeEventListener("pointercancel", up);
      setResizing(false);
    };
    setResizing(true);
    target.addEventListener("pointermove", move);
    target.addEventListener("pointerup", up);
    target.addEventListener("pointercancel", up);
  };

  return (
    <aside
      ref={col}
      tabIndex={-1}
      className={`left-col ${left.wide ? "beside" : "over"}`}
      aria-label={
        left.settings
          ? "Settings contents"
          : left.graph
            ? "Desk, files and view"
            : "Desk, files and contents"
      }
      style={{ "--col-w": `${left.width}px` } as CSSProperties}
    >
      <div className="left-head">
        <div className="left-tabs" role="tablist" aria-label="Left column">
          {TABS.filter((t) =>
            left.settings
              ? t.tab === "contents"
              : (left.graph ? t.tab !== "contents" : t.tab !== "map") &&
                (handOn || t.tab !== "at-hand" || (hand === undefined && left.tab === "at-hand")),
          ).map(({ tab, label }) => (
            <button
              key={tab}
              type="button"
              role="tab"
              id={`left-tab-${tab}`}
              aria-selected={left.tab === tab}
              aria-controls="left-panel"
              className={left.tab === tab ? "on" : undefined}
              title={
                tab === "map"
                  ? "View: what the graph shows, and how"
                  : tab === "at-hand"
                    ? left.graph
                      ? "What you pinned, what comes next and what you opened lately"
                      : `Desk (${mod} ${TAB_KEYS.files.label}; again for Files)`
                    : tab === "files" && handOn && !left.graph
                      ? `Files (${mod} ${TAB_KEYS.files.label} twice: Desk, then Files)`
                      : `${label} (${mod} ${TAB_KEYS[tab].label})`
              }
              // The editor keeps the focus.
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => setTab(tab)}
              {...(tab === "at-hand"
                ? { onDragOver: dragOverTab, onDragLeave: dragLeaveTab, onDrop: dropOnTab }
                : {})}
            >
              {label}
            </button>
          ))}
        </div>
      </div>
      <div
        id="left-panel"
        className="left-body"
        role="tabpanel"
        aria-labelledby={`left-tab-${left.tab}`}
      >
        {left.tab === "files" && !left.settings ? (
          <FilesPanel current={current} changes={changes} graph={left.graph} />
        ) : left.tab === "at-hand" && !left.settings ? (
          handOn ? (
            <AtHandTab graph={left.graph} />
          ) : null
        ) : left.tab === "map" ? (
          <div className="left-map" ref={setMapSlot} onScroll={showScrolling} />
        ) : (
          <div className="left-contents" ref={setContentsSlot} />
        )}
      </div>
      {/* biome-ignore lint/a11y/useSemanticElements: a draggable edge is a separator with a value */}
      <div
        className="left-resize"
        role="separator"
        aria-orientation="vertical"
        aria-label="Column width"
        aria-valuemin={MIN_WIDTH}
        aria-valuemax={maxWidth()}
        aria-valuenow={left.width}
        tabIndex={0}
        title="Drag to resize"
        onPointerDown={resize}
        onKeyDown={(e) => {
          if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
            e.preventDefault();
            setWidth(clampWidth(left.width + (e.key === "ArrowRight" ? 16 : -16), maxWidth()));
          }
        }}
      />
    </aside>
  );
}
