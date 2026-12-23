// The Files panel's right-click menu, and the folder picker behind "Move to…". Neither takes the
// focus from the editor unless it was already in the panel: the menu is for the mouse as much as
// the keys, and every item in it is also a key or a command. Both are drawn on the page itself (a
// portal), so no column or card can cover or cut them (Close 2's label was cut by the note's card).
import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { pathIn } from "./filesGroup.ts";
import { Bin } from "./icons.tsx";
import {
  type FolderRow,
  FolderRows,
  folderRows,
  pickable,
  typedFolder,
  useFolders,
} from "./Move.tsx";
import { COPY_PATH_KEY, noteFileKey, SHOW_IN_KEY } from "./noteFileRows.ts";
import { noteHref } from "./route.ts";

export interface MenuItem {
  label: string;
  /** The key that does the same, shown quietly. */
  key?: string;
  run?: () => void;
  /** A line of explanation instead of an action, such as why a folder cannot be renamed. */
  note?: boolean;
  /** A second line under the action in small type, read without a hover: why it will not apply. */
  why?: string;
  separator?: boolean;
  /** Shown greyed, with its `why`: nothing it would act on can take it. */
  off?: boolean;
  /** Move to the trash: red, with a bin before it, as the note menu's own row. */
  danger?: boolean;
}

/**
 * A file's Used in, at the foot of its menu: the notes that use it by name, each opening it, and how
 * many more; `none` when no note does ("Not in a note" for a folder's file, "Only in this note" for
 * a note's own). Nothing when the count is not known (a reader who may not be told).
 */
export function usedInItems(
  count: number | undefined,
  names: { path: string; title: string }[] | undefined,
  none: string,
): MenuItem[] {
  if (count === undefined) return [];
  const out: MenuItem[] = [{ label: "", separator: true }];
  if (count === 0) return [...out, { label: none, note: true }];
  out.push({ label: "Used in", note: true });
  for (const n of names ?? [])
    out.push({ label: n.title, run: () => (location.hash = noteHref(n.path)) });
  const rest = count - (names?.length ?? 0);
  if (rest > 0) out.push({ label: `and ${rest} more`, note: true });
  return out;
}

function place(x: number, y: number, w: number, h: number) {
  return {
    left: Math.max(4, Math.min(x, window.innerWidth - w - 8)),
    top: Math.max(4, Math.min(y, window.innerHeight - h - 8)),
  };
}

export function FilesMenu({
  x,
  y,
  items,
  label,
  focus,
  onClose,
}: {
  x: number;
  y: number;
  items: MenuItem[];
  label: string;
  /** The focus was in the panel: it moves into the menu, so the arrow keys work. */
  focus: boolean;
  onClose: () => void;
}) {
  const box = useRef<HTMLDivElement>(null);
  const [at, setAt] = useState(0);
  const acts = items.map((it, i) => ({ it, i })).filter(({ it }) => it.run && !it.note);
  const [pos, setPos] = useState({ left: x, top: y });
  const itemsNow = useRef(items);
  itemsNow.current = items;
  // biome-ignore lint/correctness/useExhaustiveDependencies: placed once, when it opens
  useEffect(() => {
    const r = box.current?.getBoundingClientRect();
    if (r) setPos(place(x, y, r.width, r.height));
    if (focus) box.current?.focus({ preventScroll: true });
  }, []);
  useEffect(() => {
    const away = (e: MouseEvent) => {
      if (!box.current?.contains(e.target as Node)) onClose();
    };
    const key = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        onClose();
        return;
      }
      // A row's key, shown beside it, does what the row does: Copy path and Show in Finder act on
      // the row this menu was opened for (Codex review, 26 November 2026), whatever holds the
      // focus. Opened by the pointer while writing, the caret stays in the note, so the key is
      // answered here, before the note's own listener could act on the note on screen (Stream E's
      // review, 4 December 2026).
      if (e.repeat || e.isComposing || e.keyCode === 229) return;
      const chord = noteFileKey(e);
      if (!chord) return;
      const shown = chord === "copy-path" ? COPY_PATH_KEY : SHOW_IN_KEY;
      const it = itemsNow.current.find((i) => i.key === shown && !i.off && i.run);
      e.preventDefault();
      e.stopPropagation();
      if (!it) return;
      onClose();
      it.run?.();
    };
    window.addEventListener("mousedown", away, true);
    window.addEventListener("keydown", key, true);
    window.addEventListener("blur", onClose);
    return () => {
      window.removeEventListener("mousedown", away, true);
      window.removeEventListener("keydown", key, true);
      window.removeEventListener("blur", onClose);
    };
  }, [onClose]);
  const act = acts[at];
  return createPortal(
    <div
      ref={box}
      className="files-menu"
      role="menu"
      aria-label={label}
      tabIndex={-1}
      style={pos}
      onMouseDown={(e) => e.preventDefault()}
      onContextMenu={(e) => e.preventDefault()}
      onKeyDown={(e) => {
        // Copy path and Show in Finder's keys are answered by the window listener above.
        if (e.key === "ArrowDown" || e.key === "ArrowUp") {
          e.preventDefault();
          setAt((a) => (a + (e.key === "ArrowDown" ? 1 : acts.length - 1)) % acts.length);
        } else if (e.key === "Home" || e.key === "End") {
          e.preventDefault();
          setAt(e.key === "Home" ? 0 : acts.length - 1);
        } else if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          const run = act?.it.run;
          onClose();
          run?.();
        }
      }}
    >
      {items.map((it, i) =>
        it.separator ? (
          // biome-ignore lint/suspicious/noArrayIndexKey: a fixed list
          <hr key={i} className="files-menu-sep" />
        ) : it.note ? (
          // biome-ignore lint/suspicious/noArrayIndexKey: a fixed list
          <p key={i} className="files-menu-note">
            {it.label}
          </p>
        ) : (
          <button
            // biome-ignore lint/suspicious/noArrayIndexKey: a fixed list
            key={i}
            type="button"
            role="menuitem"
            tabIndex={-1}
            {...(it.off ? { "aria-disabled": true } : {})}
            className={
              [it.off ? "off" : act?.i === i ? "active" : "", it.danger && !it.off ? "danger" : ""]
                .filter(Boolean)
                .join(" ") || undefined
            }
            // The pointer's choice only when the pointer moves: a menu opened by the keys under a
            // resting pointer gets a mouseover from the browser alone, which took the item the
            // arrows had reached back to the one under the pointer (Desk's Outside the vault test,
            // 54 cloud runs; Stream C, 20 November 2026).
            onMouseMove={() => !it.off && setAt(acts.findIndex((a) => a.i === i))}
            onClick={() => {
              if (it.off) return;
              onClose();
              it.run?.();
            }}
          >
            {it.why ? (
              <span className="files-menu-two">
                <ItemLabel it={it} />
                <small className="files-menu-why">{it.why}</small>
              </span>
            ) : (
              <ItemLabel it={it} />
            )}
            {it.key ? <kbd>{it.key}</kbd> : null}
          </button>
        ),
      )}
    </div>,
    document.body,
  );
}

/** An item's name; Move to the trash red with a bin before it, as in the note menu. */
function ItemLabel({ it }: { it: MenuItem }) {
  if (!it.danger || it.off) return <span>{it.label}</span>;
  return (
    <span className="files-menu-label">
      <span className="files-menu-bin" aria-hidden="true">
        <Bin />
      </span>
      {it.label}
    </span>
  );
}

/** The rows without `not` and the folders under them, and without a heading left with nothing under it. */
function withoutFolders(rows: FolderRow[], not: string[]): FolderRow[] {
  if (not.length === 0) return rows;
  const kept = rows.filter((r) => r.kind === "section" || !not.some((n) => pathIn(r.path, n)));
  return kept.filter(
    (r, i) =>
      r.kind !== "section" || (kept[i + 1] !== undefined && kept[i + 1]?.kind !== "section"),
  );
}

/** "Move to…": the folders to pick from, with a field to narrow them; Enter moves to the highlighted one. */
export function FolderPicker({
  x,
  y,
  note,
  here,
  not = [],
  onPick,
  onClose,
}: {
  x: number;
  y: number;
  note: string;
  here: string;
  /** Folders being moved: neither they nor anything under them is offered (one cannot go into itself). */
  not?: string[];
  onPick: (folder: string) => void;
  onClose: () => void;
}) {
  const [typed, setTyped] = useState("");
  const [active, setActive] = useState(0);
  const data = useFolders(note, true);
  const rows = withoutFolders(folderRows(data, typed, here), not);
  const picks = pickable(rows);
  const box = useRef<HTMLDivElement>(null);
  const field = useRef<HTMLInputElement>(null);
  const [pos, setPos] = useState({ left: x, top: y });
  // biome-ignore lint/correctness/useExhaustiveDependencies: placed once, when it opens
  useEffect(() => {
    const r = box.current?.getBoundingClientRect();
    if (r) setPos(place(x, y, r.width, 360));
    field.current?.focus({ preventScroll: true });
  }, []);
  useEffect(() => {
    const away = (e: MouseEvent) => {
      if (!box.current?.contains(e.target as Node)) onClose();
    };
    window.addEventListener("mousedown", away, true);
    return () => window.removeEventListener("mousedown", away, true);
  }, [onClose]);
  const pick = picks[Math.min(active, picks.length - 1)];
  return createPortal(
    <div ref={box} className="files-picker" role="dialog" aria-label="Move to a folder" style={pos}>
      <input
        ref={field}
        className="files-picker-field"
        aria-label="Folder to move to"
        placeholder="Move to a folder"
        spellCheck={false}
        value={typed}
        onChange={(e) => {
          setTyped(e.target.value);
          setActive(0);
        }}
        onKeyDown={(e) => {
          if (e.key === "Escape") {
            e.preventDefault();
            e.stopPropagation();
            onClose();
          } else if (e.key === "ArrowDown" || e.key === "ArrowUp") {
            e.preventDefault();
            setActive((a) =>
              Math.max(0, Math.min(picks.length - 1, a + (e.key === "ArrowDown" ? 1 : -1))),
            );
          } else if (e.key === "Enter" && !e.nativeEvent.isComposing) {
            e.preventDefault();
            if (pick) onPick(pick.kind === "new" ? typedFolder(typed) : pick.path);
          }
        }}
      />
      <FolderRows
        rows={rows}
        active={Math.min(active, picks.length - 1)}
        onHover={setActive}
        onPick={onPick}
      />
    </div>,
    document.body,
  );
}
