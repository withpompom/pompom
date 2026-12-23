// The note's menu, where the switch to Reading was (docs/one-page-plan.md, decision 4): Find in
// this note, Print, and Done writing while you write, each with its letter and its chord, so no key
// is the only way (the letters are the block menu's Note ›, live/menuLetters.ts). Dim the rest is
// here too, shown as on or off, and kept in pompom.yaml (dimStore.ts). With the At hand piece on,
// "Pin to Desk" or "Unpin" (docs/at-hand-tab-plan.md, section 2). With the chatbot bridge on,
// "Copy for another AI" (docs/chatbot-bridge-plan.md, 4.1). The note's file actions, in the order and
// words of its row in Files (noteFileRows.ts; 25 November 2026): Move to…, Make private, Copy
// link, Copy path, Show in Finder and Show in Graph, the last two with their keys, which work on
// the note on screen.
import {
  type CSSProperties,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { createPortal } from "react-dom";
import { isPinnedNow } from "./atHandTab.ts";
import { dimOn, loadDim, onDim, setDim } from "./dimStore.ts";
import { revealOnDisk } from "./fileActions.ts";
import { GUIDELINES_STAYS, isGuidelines } from "./guidelines.ts";
import { Bin, Dots } from "./icons.tsx";
import { keysHere } from "./keysHere.ts";
import { imeEvent } from "./live/ime.ts";
import { letterOf, rowFor } from "./live/menuLetters.ts";
import {
  COPY_PATH_KEY,
  copyNoteLink,
  copyPathOnDisk,
  NOTE_FILE_LABELS,
  noteFileKey,
  SHOW_IN_KEY,
  showInGraph,
} from "./noteFileRows.ts";
import { pinNoteFromPage, sayPinLine } from "./pinNotice.ts";
import { NAMES } from "./systemNames.ts";
import { usePiece } from "./usePiece.ts";

export interface NoteMenuActions {
  find(): void;
  /** Check the note's spelling, from the top (docs/spelling-plan.md). */
  checkSpelling(): void;
  print(): void;
  doneWriting(): void;
  /** Whether the note is being written in now: Done writing shows only then. */
  writing(): boolean;
  /**
   * Copy for another AI, from this note (docs/chatbot-bridge-plan.md, 4.1): the menu's button to
   * go back to, and whether the note was being written in when the menu opened.
   */
  copyForAI?(back: HTMLElement | undefined, writing: boolean): void;
  /**
   * Edit properties (N), or Add a property on a note with none: the raw properties open in place,
   * and choosing it again closes them; the row shows which (20 November 2026).
   */
  properties?: { count(): number; shown(): boolean; toggle(): void };
  /** Icon…: the picker for the note's icon under the menu's button (docs/emoji-plan.md, section 6). */
  pickIcon?(button: HTMLElement): void;
  /**
   * Move to the trash, the menu's last row (14 November 2026, header option A): the same flow as
   * the bin was, at once with Undo on the line, asking only where the note's bin asked.
   */
  trash?(): void;
  /** Move to…: the folder box under the title opens. */
  move?(): void;
  /** Make private: moved into the Private folder; undefined where it is private already. */
  makePrivate?(): void;
}

/** Copy link, Copy path, Show in Finder and Show in Graph, for the note at `path`. */
async function fileAction(
  row: "copy-link" | "copy-path" | "show-in" | "show-in-graph",
  path: string,
) {
  if (row === "show-in-graph") return showInGraph(path);
  if (row === "show-in") {
    try {
      await revealOnDisk(path);
    } catch (e) {
      sayPinLine({ words: (e as Error).message, problem: true });
    }
    return;
  }
  const words = row === "copy-link" ? await copyNoteLink(path) : await copyPathOnDisk(path);
  sayPinLine({ words, ...(words.startsWith("Could not") ? { problem: true } : {}) });
}

export function NoteMenu({
  actions,
  path,
  title,
}: {
  actions: NoteMenuActions;
  /** The note's path and title, for Pin to At hand. */
  path?: string;
  title?: string;
}) {
  const spellOn = usePiece("spelling");
  const handOn = usePiece("at-hand");
  const bridgeOn = usePiece("chatbot-bridge");
  const emojiOn = usePiece("emoji");
  const [pinned, setPinned] = useState(false);
  const [open, setOpen] = useState(false);
  const [writing, setWriting] = useState(false);
  /** The properties' count and whether they are open, read as the menu opens. */
  const [propsCount, setPropsCount] = useState(0);
  const [propsShown, setPropsShown] = useState(false);
  const readNow = () => {
    setWriting(actions.writing());
    setPropsCount(actions.properties?.count() ?? 0);
    setPropsShown(actions.properties?.shown() ?? false);
  };
  const dim = useSyncExternalStore(onDim, dimOn);
  const box = useRef<HTMLSpanElement>(null);
  const list = useRef<HTMLSpanElement>(null);
  // In the page's body and placed against the window, so the note's card (which clips what is in
  // it, `contain: paint`) cannot cut it off; a window too short for it
  // scrolls the list (9 November 2026).
  const [place, setPlace] = useState<CSSProperties>();
  useLayoutEffect(() => {
    if (!open) return;
    const set = () => {
      const r = box.current?.querySelector(".note-menu-button")?.getBoundingClientRect();
      if (!r) return;
      // Under its button, and always in sight: with Dim the rest on, the page goes back to the
      // caret as the menu opens from a note scrolled to its middle, taking the button above the
      // top, and a menu that followed it there could not be reached (Stream D, 15 November 2026).
      const top = Math.max(8, Math.min(r.bottom + 6, window.innerHeight - 132));
      setPlace({
        top,
        right: Math.max(8, document.documentElement.clientWidth - r.right),
        maxHeight: Math.max(
          Math.min(120, window.innerHeight - top - 8),
          window.innerHeight - top - 12,
        ),
      });
    };
    set();
    window.addEventListener("resize", set);
    window.addEventListener("scroll", set, true);
    return () => {
      window.removeEventListener("resize", set);
      window.removeEventListener("scroll", set, true);
    };
  }, [open]);
  useEffect(() => {
    if (!open) return;
    const away = (e: MouseEvent) => {
      const at = e.target as Node;
      if (!box.current?.contains(at) && !list.current?.contains(at)) setOpen(false);
    };
    const key = (e: KeyboardEvent) => {
      // An input method's key is its own.
      if (imeEvent(e)) return;
      if (e.key === "Escape") {
        e.stopPropagation();
        setOpen(false);
        box.current?.querySelector<HTMLButtonElement>(".note-menu-button")?.focus();
        return;
      }
      // A letter chooses its row, the same letters as the block menu's Note › (menuLetters.ts).
      if (e.altKey || e.metaKey || e.ctrlKey) return;
      // Only with the focus in the menu: opened by a click, the editor may still hold the caret,
      // and what is typed there is words, not letters for rows.
      const focus = document.activeElement;
      if (!box.current?.contains(focus) && !list.current?.contains(focus)) return;
      const row = rowFor("note", e);
      if (!row) return;
      const el = list.current?.querySelector<HTMLButtonElement>(`[data-row="${row}"]`);
      if (!el) return;
      e.preventDefault();
      e.stopPropagation();
      el.click();
    };
    document.addEventListener("mousedown", away);
    document.addEventListener("keydown", key, true);
    void loadDim();
    if (path) setPinned(isPinnedNow(path) === true);
    list.current?.querySelector<HTMLButtonElement>("[role=menuitem]")?.focus();
    return () => {
      document.removeEventListener("mousedown", away);
      document.removeEventListener("keydown", key, true);
    };
  }, [open, path]);
  // Copy path and Show in Finder by their keys, for the note on screen; the Files panel answers them
  // first for its own row when the focus is there (it marks the key as taken).
  useEffect(() => {
    if (!path) return;
    const key = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.repeat || imeEvent(e)) return;
      const row = noteFileKey(e);
      if (!row) return;
      // Not from another field (the command bar, the folder box, a rename): it acts on the note,
      // so only from the note's own words or from nowhere in particular (the Files tree answers for
      // its own rows).
      const at = e.target as HTMLElement | null;
      // Its own "…" menu open, the key does what the menu's row says, and the menu closes.
      const own = at?.closest?.(".note-menu-list") != null;
      if (
        !own &&
        at?.closest?.(
          "input, textarea, select, [contenteditable=true], [role=tree], [role=menu], [role=dialog]",
        ) &&
        !at.closest(".live-editor")
      )
        return;
      e.preventDefault();
      if (own) setOpen(false);
      void fileAction(row, path);
    };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, [path]);
  const pin = () => {
    if (path) pinNoteFromPage(path, title, pinned);
  };
  const item = (row: string, label: string, keys: string, run: () => void, why?: string) => (
    <button
      type="button"
      role="menuitem"
      className="note-menu-item"
      data-row={row}
      aria-keyshortcuts={letterOf("note", row)}
      onClick={() => {
        setOpen(false);
        run();
      }}
    >
      <kbd className="note-menu-letter">{letterOf("note", row)}</kbd>
      <span className="note-menu-label">
        {why ? (
          <span className="files-menu-two">
            <span>{label}</span>
            <small className="files-menu-why">{why}</small>
          </span>
        ) : (
          label
        )}
      </span>
      {keys ? <kbd>{keys}</kbd> : null}
    </button>
  );
  return (
    <span className="note-menu" ref={box}>
      <button
        type="button"
        className="icon-button note-menu-button"
        aria-label="The note's menu"
        aria-haspopup="menu"
        aria-expanded={open}
        title={`Find, check spelling, print, dim the rest, done writing, move, copy the link or path, show in ${NAMES.fileManager} or Graph${bridgeOn ? ", copy for another AI" : ""}${actions.trash ? ", move to the trash" : ""}`}
        // The press keeps the cursor where it is, so Done writing knows the note was being written.
        onMouseDown={(e) => {
          e.preventDefault();
          readNow();
        }}
        onClick={() => {
          if (!open) readNow();
          setOpen(!open);
        }}
      >
        <Dots />
      </button>
      {open
        ? createPortal(
            <span
              className="note-menu-list"
              ref={list}
              role="menu"
              aria-label="The note's menu"
              style={place}
            >
              {item("find", "Find in this note", keysHere("Cmd-F"), actions.find)}
              {spellOn
                ? item("check-spelling", "Check spelling", keysHere("Cmd-;"), actions.checkSpelling)
                : null}
              {actions.properties ? (
                <button
                  type="button"
                  role="menuitemcheckbox"
                  aria-checked={propsShown}
                  className="note-menu-item"
                  data-row="properties"
                  aria-keyshortcuts={letterOf("note", "properties")}
                  onClick={() => {
                    setOpen(false);
                    actions.properties?.toggle();
                  }}
                >
                  <kbd className="note-menu-letter">{letterOf("note", "properties")}</kbd>
                  <span className="note-menu-label">
                    {propsCount ? `Edit properties (${propsCount})` : "Add a property"}
                  </span>
                  {propsShown ? <span className="note-menu-state">Open</span> : null}
                </button>
              ) : null}
              {item("print", "Print", "", actions.print)}
              {item(
                "dim-the-rest",
                `Dim the rest: ${dim ? "on" : "off"}`,
                "",
                () => void setDim(!dim),
              )}
              {writing ? item("done-writing", "Done writing", "Esc", actions.doneWriting) : null}
              {path && (actions.move || actions.makePrivate) ? (
                <hr className="note-menu-sep" />
              ) : null}
              {path && actions.move
                ? // The AGENTS note says why it stays under Move to…, as its Files row does.
                  item(
                    "move",
                    NOTE_FILE_LABELS.move,
                    "",
                    actions.move,
                    isGuidelines(path) ? GUIDELINES_STAYS : undefined,
                  )
                : null}
              {path && actions.makePrivate
                ? item("private", NOTE_FILE_LABELS.private, "", actions.makePrivate)
                : null}
              {path ? <hr className="note-menu-sep" /> : null}
              {path
                ? item("copy-link", NOTE_FILE_LABELS["copy-link"], "", () =>
                    fileAction("copy-link", path),
                  )
                : null}
              {path
                ? item("copy-path", NOTE_FILE_LABELS["copy-path"], COPY_PATH_KEY, () =>
                    fileAction("copy-path", path),
                  )
                : null}
              {path
                ? item("show-in", NOTE_FILE_LABELS["show-in"], SHOW_IN_KEY, () =>
                    fileAction("show-in", path),
                  )
                : null}
              {path
                ? item("show-in-graph", NOTE_FILE_LABELS["show-in-graph"], "", () =>
                    fileAction("show-in-graph", path),
                  )
                : null}
              {bridgeOn && actions.copyForAI
                ? item("copy-ai", "Copy for another AI…", "", () =>
                    actions.copyForAI?.(
                      box.current?.querySelector<HTMLButtonElement>(".note-menu-button") ??
                        undefined,
                      writing,
                    ),
                  )
                : null}
              {(emojiOn && actions.pickIcon) || (handOn && path) ? (
                <hr className="note-menu-sep" />
              ) : null}
              {emojiOn && actions.pickIcon
                ? item("icon", "Icon…", "", () => {
                    const b = box.current?.querySelector<HTMLButtonElement>(".note-menu-button");
                    if (b) actions.pickIcon?.(b);
                  })
                : null}
              {handOn && path ? item("pin", pinned ? "Unpin" : "Pin to Desk", "", pin) : null}
              {actions.trash ? <hr className="note-menu-sep" /> : null}
              {actions.trash ? (
                <button
                  type="button"
                  role="menuitem"
                  className="note-menu-item danger"
                  data-row="trash"
                  onClick={() => {
                    setOpen(false);
                    actions.trash?.();
                  }}
                >
                  {/* No letter: a single key never throws a note away. A bin in the letters'
                      place instead, in the row's red (14 November 2026). */}
                  <span className="note-menu-letter note-menu-bin" aria-hidden="true">
                    <Bin />
                  </span>
                  <span className="note-menu-label">Move to the trash</span>
                </button>
              ) : null}
            </span>,
            document.body,
          )
        : null}
    </span>
  );
}
