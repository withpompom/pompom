// biome-ignore-all lint/a11y/noStaticElementInteractions: the rows' tree roles come from a spread; their keys are the tree's own
// biome-ignore-all lint/a11y/useAriaPropsSupportedByRole: aria-expanded is set only on the rows that open
// The Files tab: the vault as a tree beside the note. Everything it shows comes from `files list`,
// one folder at a time, and only the rows on screen are drawn. It never takes the focus: clicks,
// drags and live updates leave the cursor where it was; only the panel's key or Tab enters the
// tree, and Escape gives the focus back to the editor at the same place.

import {
  type DragEvent,
  type KeyboardEvent as ReactKey,
  type MouseEvent as ReactMouse,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { fileEmbed } from "../../../packages/core/src/links/file-link.ts";
import { call, fileHref } from "./api.ts";
import { addPin, pinAbove } from "./atHandTab.ts";
import { countMark } from "./countSource.ts";
import { FilesMenu, FolderPicker, type MenuItem } from "./FilesMenu.tsx";
import {
  dropFiles,
  folderChange,
  groupChange,
  message,
  moveNotes,
  type Notice,
  newFolder,
  notice,
  pinNotice,
  readDrop,
  renameNote,
  revealOnDisk,
  showInLabel,
  trashNote,
} from "./fileActions.ts";
import { fileKind } from "./fileKind.ts";
import {
  distinct,
  type GroupAction,
  groupName,
  inPrivate,
  type Picked,
  PRIVATE_FOLDER,
  pathIn,
  pickedGroup,
} from "./filesGroup.ts";
import {
  filterRows,
  flatten,
  focusable,
  folderOf,
  hasInside,
  jump,
  nameOfPath,
  openPanelLabel,
  parentOf,
  stemOf,
  step,
  todayKey,
  topFilesText,
  type Vis,
} from "./filesModel.ts";
import { FilesStore } from "./filesStore.ts";
import { focusEditor, focusPage } from "./focusEditor.ts";
import { FolderMark, pickFolderIcon, pickNoteIcon } from "./folderIcons.tsx";
import { pickOnGraph } from "./graphPick.ts";
import { GUIDELINES_FIXED, GUIDELINES_STAYS, isGuidelines } from "./guidelines.ts";
import { showPictures } from "./ImageViewer.tsx";
import { Bin, CollapseAll, FileDrawing, NewFolder, NewNote, OpenOutside, Sort } from "./icons.tsx";
import { showTab, useLeft } from "./leftColumn.ts";
import { useMinute } from "./minute.ts";
import {
  COPY_PATH_KEY,
  copyNoteLink,
  copyPathOnDisk,
  NOTE_FILE_LABELS,
  noteFileKey,
  SHOW_IN_KEY,
  showInGraph,
} from "./noteFileRows.ts";
import { openKeyName } from "./openKey.ts";
import { choosePanel } from "./openPanel.ts";
import { showPin } from "./pinNotice.ts";
import { RowIcon } from "./RowIcon.tsx";
import { noteHref, previewHref } from "./route.ts";
import { useStillReading } from "./stillReading.ts";
import { usePiece } from "./usePiece.ts";
import { writeIn } from "./writeNext.ts";

export const store = new FilesStore();

/**
 * Show in Files, from the At hand tab (docs/at-hand-tab-plan.md, section 5): the column switches to
 * Files, the folders above the row open, and the row is brought into view as the active one.
 */
let spot: string | undefined;
const spotters = new Set<() => void>();
export function showInFiles(row: { kind: "note" | "folder" | "file"; path: string }) {
  spot = `${row.kind === "note" ? "n" : row.kind === "folder" ? "f" : "i"}:${row.path}`;
  store.reveal(row.path);
  showTab("files");
  for (const l of spotters) l();
}
/** The last press of the panel's key that was answered, so a tab shown by it takes the focus once. */
let handledEnter = 0;
let started = false;
/** The version of the vault's changes the store last took in, kept while the panel is away. */
let seenVersion: number | undefined;

const pickable = (v: Vis) => focusable(v);
/** The folder every row of a group is in, marked as where they are; none when they are in several. */
const sameFolder = (rows: Picked[]) => {
  const first = folderOf(rows[0]?.path ?? "");
  return rows.every((r) => folderOf(r.path) === first) ? first : "\u0000";
};
/** The toolbar's icon, named as its row is on Desk, without the row's three dots. */
const openToolLabel = openPanelLabel().replace("…", "");
/** Its tip names the key too, so the shortcut can be found (rule 12). */
const openToolTip = `${openToolLabel} (${openKeyName(/Mac|iPhone|iPad/.test(typeof navigator === "undefined" ? "" : navigator.platform))})`;

/** What the page shows: a note, a folder, or an opened file (`<grant>/<file>`, plan's Folders). */
export type Current =
  | { kind: "note" | "folder" | "opened"; path: string }
  | { kind: "none"; path: "" };

const ROW = 30;
const OVER = 8;
const NOTE_DRAG = "application/x-pompom-note";
const FOLDER_DRAG = "application/x-pompom-folder";
const FILE_DRAG = "application/x-pompom-file";
/** Several picked rows dragged together, notes and folders (docs/files-many-plan.md, Dragging). */
const GROUP_DRAG = "application/x-pompom-group";

/** The id the DOM gives a row, for the tree's aria-activedescendant. */
const domId = (id: string) => `ft-${[...id].map((c) => c.charCodeAt(0).toString(36)).join("")}`;

function levels(rows: Vis[]): { level: number; pos: number; size: number }[] {
  const out: { level: number; pos: number; size: number }[] = rows.map(() => ({
    level: 1,
    pos: 1,
    size: 1,
  }));
  // Siblings are the rows at one depth between two rows of a lesser depth.
  const stack: { depth: number; members: number[] }[] = [];
  const flush = () => {
    for (const done of stack)
      for (const [k, m] of done.members.entries())
        out[m] = {
          level: (out[m] as { level: number }).level,
          pos: k + 1,
          size: done.members.length,
        };
    stack.length = 0;
  };
  rows.forEach((r, i) => {
    if (!("depth" in r)) {
      flush();
      return;
    }
    // The top's files row and the Trash are a set of their own after the vault's rows, as they were
    // under their own heading before it went (Claude review, 29 November 2026).
    if ((r.kind === "top-files" || r.kind === "trash") && rows[i - 1]?.kind !== "top-files")
      flush();
    while (stack.length && (stack[stack.length - 1] as { depth: number }).depth > r.depth) {
      const done = stack.pop() as { members: number[] };
      for (const [k, m] of done.members.entries())
        out[m] = {
          level: (out[m] as { level: number }).level,
          pos: k + 1,
          size: done.members.length,
        };
    }
    let top = stack[stack.length - 1];
    if (!top || top.depth < r.depth) {
      top = { depth: r.depth, members: [] };
      stack.push(top);
    }
    top.members.push(i);
    out[i] = { level: r.depth + 1, pos: 1, size: 1 };
  });
  flush();
  return out;
}

interface Pointer {
  x: number;
  y: number;
}

export function FilesPanel({
  current,
  changes,
  graph = false,
}: {
  current: Current;
  changes: {
    version: number;
    last?: { all?: boolean; paths?: string[] } | undefined;
  };
  /** On the Graph: a click shows a note on the map, or a folder's notes; a double-click opens it. */
  graph?: boolean;
}) {
  const snap = useSyncExternalStore(store.subscribe, store.get);
  const left = useLeft();
  const stillReading = useStillReading(changes.version);
  const minute = useMinute();
  const openedOn = usePiece("opened-files");
  // With the At hand piece on, pins live in its tab alone: no Pinned group here, and the menus'
  // item reads "Pin to At hand" (docs/at-hand-tab-plan.md, decision 1).
  const handOn = usePiece("at-hand");
  const emojiOn = usePiece("emoji");
  // biome-ignore lint/correctness/useExhaustiveDependencies: the day changes with the minute
  const today = useMemo(() => todayKey(), [minute]);
  const [activeId, setActiveId] = useState<string | undefined>();
  const [view, setView] = useState({ top: 0, h: 600 });
  const [notice_, setNotice] = useState<Notice | undefined>();
  // A question about a folder shows beside that folder's row, where the drop was (19 October 2026).
  const [askAt, setAskAt] = useState<{ top: number; left: number; width: number }>();
  const askBox = useRef<HTMLDivElement>(null);
  // The toolbar's tooltips fitted to the row as the column changes width (fitTips).
  const toolsRow = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const tools = toolsRow.current;
    const row = tools?.parentElement;
    if (!tools || !row || typeof ResizeObserver === "undefined") return;
    const seen = new ResizeObserver(() => fitTips(tools));
    seen.observe(row);
    return () => seen.disconnect();
  }, []);
  useLayoutEffect(() => {
    const near = notice_?.question ? notice_.near : undefined;
    if (near === undefined) return setAskAt(undefined);
    const row = document.querySelector(
      near === ""
        ? ".files-group"
        : `.files-row[data-kind="folder"][data-path="${CSS.escape(near)}"]`,
    );
    const r = row?.getBoundingClientRect();
    if (!r || r.bottom < 0 || r.top > window.innerHeight) return setAskAt(undefined);
    // Wide enough for its question to read as a sentence, never a word to a line (20 November
    // 2026): the row's width, at least 280 px, kept on the screen.
    const width = Math.min(Math.max(r.width, 280), window.innerWidth - 16);
    setAskAt({
      top: Math.min(r.bottom + 4, window.innerHeight - 200),
      left: Math.max(8, Math.min(r.left, window.innerWidth - width - 8)),
      width,
    });
  }, [notice_]);
  useEffect(() => {
    if (askAt) askBox.current?.querySelector<HTMLButtonElement>(".primary")?.focus();
  }, [askAt]);
  const [menu, setMenu] = useState<{
    at: Pointer;
    items: MenuItem[];
    label: string;
    focus: boolean;
  }>();
  const [mover, setMover] = useState<{
    at: Pointer;
    path: string;
    title: string;
    folder?: boolean;
    /** Several notes and folders picked, moved together as one change. */
    many?: Picked[];
    /** What stays and why, said again in the notice. */
    stays?: string[];
  }>();
  // Rows picked with Shift or Cmd; the active row is the one the keys move.
  const [picked, setPicked] = useState<string[]>([]);
  const anchorId = useRef<string | undefined>(undefined);
  const [renaming, setRenaming] = useState<{
    id: string;
    path: string;
    title: string;
    value: string;
    folder?: boolean;
  }>();
  const [creating, setCreating] = useState<{ folder: string; value: string; isFolder?: boolean }>();
  const [dropOn, setDropOn] = useState<string | undefined>();
  const [filterText, setFilterText] = useState("");
  const scroller = useRef<HTMLDivElement>(null);
  const tree = useRef<HTMLDivElement>(null);
  const filterField = useRef<HTMLInputElement>(null);
  const typed = useRef({ text: "", at: 0 });
  const returnTo = useRef<HTMLElement | null>(null);
  const expand = useRef<{ id: string; timer: ReturnType<typeof setTimeout> } | undefined>(
    undefined,
  );

  // Starts once: the top of the vault and the folders left open.
  useEffect(() => {
    if (started) return;
    started = true;
    void store.start();
  }, []);

  // Changes from outside and from here: batched by the store, never on the typing path. The last
  // change seen is kept beside the store, which outlives the panel: changes made while the panel was
  // not showing (Contents open, the column closed) are taken in when it shows again, the tree read
  // again whole, since only the latest change's paths are known (26 October 2026: a connected
  // app's new Agents folder did not show).
  useEffect(() => {
    if (seenVersion === undefined) seenVersion = changes.version;
    if (seenVersion === changes.version) return;
    const missed = changes.version - seenVersion > 1;
    seenVersion = changes.version;
    if (missed) store.changed(undefined, true);
    else store.changed(changes.last?.paths, changes.last?.all);
  }, [changes.version, changes.last]);

  /** The open note, being trashed from here: the page that follows it leaves the tree where it is. */
  const leaving = useRef<string | undefined>(undefined);
  const trashPlace = useRef<{ ids: Set<string>; top: number } | undefined>(undefined);
  // The tree opens at the current note's folder, that note marked.
  useEffect(() => {
    if (current.kind === "none") return;
    if (leaving.current !== undefined && current.path !== leaving.current) return;
    store.reveal(current.path);
    if (current.kind === "folder") store.setOpen(current.path, true);
  }, [current.kind, current.path]);

  const filtering = filterText.trim() !== "";
  const creatingFolder = creating?.folder;
  const rows = useMemo<Vis[]>(() => {
    const base = filtering
      ? filterRows(snap.matches, {
          loading: snap.matchesLoading,
          has: snap.matchesNext !== undefined,
        })
      : flatten({
          listings: snap.listings,
          open: snap.open,
          toggled: snap.toggled,
          pins: handOn ? [] : snap.pins,
          today,
        });
    if (creatingFolder === undefined || filtering) return base;
    // The line for a new note's name goes under its folder.
    const at =
      creatingFolder === ""
        ? base.findIndex((r) => r.id === "g:vault")
        : base.findIndex((r) => r.id === `f:${creatingFolder}`);
    if (at < 0) return base;
    const above = base[at] as Vis;
    const depth = creatingFolder === "" ? 0 : "depth" in above ? above.depth + 1 : 0;
    return [
      ...base.slice(0, at + 1),
      { id: `new:${creatingFolder}`, kind: "new" as const, depth, folder: creatingFolder },
      ...base.slice(at + 1),
    ];
  }, [snap, today, filtering, creatingFolder, handOn]);
  const shape = useMemo(() => levels(rows), [rows]);

  const currentId =
    current.kind === "note"
      ? `n:${current.path}`
      : current.kind === "folder"
        ? `f:${current.path}`
        : undefined;
  const indexOfId = (id: string | undefined) => (id ? rows.findIndex((r) => r.id === id) : -1);
  const activeIndex = (() => {
    const a = indexOfId(activeId);
    if (a >= 0) return a;
    const c = indexOfId(currentId);
    if (c >= 0) return c;
    // With nothing chosen, the first row a pick could take: a bare Return on a tree just focused
    // never shows the open panel by surprise; Home still reaches that row.
    const p = rows.findIndex(pickable);
    return p >= 0 ? p : rows.findIndex(focusable);
  })();
  const active = rows[activeIndex];

  // The first page of a folder or a filter that came up short; a "more" row on screen reads the next page.
  const first = Math.max(0, Math.floor(view.top / ROW) - OVER);
  const last = Math.min(rows.length, Math.ceil((view.top + view.h) / ROW) + OVER);
  useEffect(() => {
    for (let i = first; i < last; i++) {
      const r = rows[i];
      if (r?.kind !== "more" || r.loading) continue;
      if (r.id === "m:filter") void store.findMore();
      else void store.more(r.folder);
    }
  }, [first, last, rows]);

  // The view's size and place.
  useLayoutEffect(() => {
    const el = scroller.current;
    if (!el) return;
    const read = () => setView({ top: el.scrollTop, h: el.clientHeight });
    read();
    const ro = new ResizeObserver(read);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // Keep the place: rows that arrive above what is on screen never move it. The anchor is the
  // active row while it is on screen, else the first row in view, and is taken again at each scroll.
  const anchor = useRef<{ id: string; offset: number } | undefined>(undefined);
  const rowsNow = useRef<Vis[]>(rows);
  rowsNow.current = rows;
  const activeNow = useRef<string | undefined>(undefined);
  activeNow.current = active?.id;
  const takeAnchor = useCallback(() => {
    const el = scroller.current;
    if (!el) return;
    const list = rowsNow.current;
    const at = list.findIndex((r) => r.id === activeNow.current);
    const visible =
      at >= 0 && at * ROW >= el.scrollTop - ROW && at * ROW <= el.scrollTop + el.clientHeight;
    const i = visible ? at : Math.max(0, Math.min(list.length - 1, Math.round(el.scrollTop / ROW)));
    const r = list[i];
    anchor.current = r ? { id: r.id, offset: i * ROW - el.scrollTop } : undefined;
  }, []);
  useLayoutEffect(() => {
    const el = scroller.current;
    if (!el) return;
    const kept = trashPlace.current;
    const a = anchor.current;
    if (kept) {
      // Refreshes before the row disappears must not anchor the following row in its old place.
      el.scrollTop = kept.top;
      if (!rows.some((r) => kept.ids.has(r.id))) trashPlace.current = undefined;
    } else if (a) {
      const i = rows.findIndex((r) => r.id === a.id);
      if (i >= 0) {
        const want = i * ROW - a.offset;
        if (Math.abs(el.scrollTop - want) >= 1) el.scrollTop = want;
      }
    }
    takeAnchor();
  }, [rows, takeAnchor]);

  // The current note comes into view once, when it first has a row.
  const scrolledTo = useRef<string | undefined>(undefined);
  useEffect(() => {
    // The open note was trashed here (22 October 2026: the list jumped to Today): the row
    // below took its place under the pointer, and the list stays put.
    if (leaving.current !== undefined && currentId !== `n:${leaving.current}`) {
      leaving.current = undefined;
      scrolledTo.current = currentId;
      return;
    }
    const el = scroller.current;
    if (!el || !currentId || scrolledTo.current === currentId) return;
    const i = rows.findIndex((r) => r.id === currentId);
    if (i < 0) return;
    scrolledTo.current = currentId;
    // A new note's or folder's name being written keeps its place in view (below).
    if (creatingFolder !== undefined) return;
    const top = i * ROW;
    if (top < el.scrollTop || top + ROW > el.scrollTop + el.clientHeight) {
      el.scrollTop = Math.max(0, top - el.clientHeight / 2);
      takeAnchor();
    }
  }, [rows, currentId, takeAnchor, creatingFolder]);

  // The line for a new note's or folder's name comes into view once, when it first has a row: the
  // filter it was asked from is cleared, so the folder may be far below what was on screen, and a
  // row out of view is not drawn (its field would lose the focus and close at once).
  const newShown = useRef<string | undefined>(undefined);
  useLayoutEffect(() => {
    if (creatingFolder === undefined) {
      newShown.current = undefined;
      return;
    }
    const el = scroller.current;
    const id = `new:${creatingFolder}`;
    if (!el || newShown.current === id) return;
    const i = rows.findIndex((r) => r.id === id);
    if (i < 0) return;
    newShown.current = id;
    const top = i * ROW;
    if (top < el.scrollTop || top + ROW > el.scrollTop + el.clientHeight) {
      el.scrollTop = Math.max(0, top - el.clientHeight / 2);
      takeAnchor();
    }
  }, [rows, creatingFolder, takeAnchor]);

  // Its key (or Tab) takes the focus into the tree; the key again gives it back.
  useEffect(() => {
    if (left.enter === handledEnter) return;
    handledEnter = left.enter;
    if (left.tab !== "files") return;
    if (document.activeElement === tree.current) {
      // Back to the editor, or on the Graph to the map.
      if (!focusPage()) (document.activeElement as HTMLElement | null)?.blur();
      return;
    }
    if (activeId === undefined && currentId) setActiveId(currentId);
    tree.current?.focus({ preventScroll: true });
  }, [left.enter, left.tab, activeId, currentId]);

  // The active row stays in view as the keys move it.
  const reveal = (i: number) => {
    const el = scroller.current;
    if (!el) return;
    const top = i * ROW;
    if (top < el.scrollTop) el.scrollTop = top;
    else if (top + ROW > el.scrollTop + el.clientHeight) el.scrollTop = top + ROW - el.clientHeight;
    takeAnchor();
  };
  const moveTo = (i: number) => {
    const r = rows[i];
    if (!r) return;
    setActiveId(r.id);
    reveal(i);
  };

  // Show in Files from the At hand tab: once the row is in the tree, it is the active row, in view,
  // with the focus in the tree.
  const [spotAsked, setSpotAsked] = useState(0);
  useEffect(() => {
    const asked = () => setSpotAsked((n) => n + 1);
    spotters.add(asked);
    return () => {
      spotters.delete(asked);
    };
  }, []);
  // biome-ignore lint/correctness/useExhaustiveDependencies: asked again by spotAsked
  useEffect(() => {
    if (spot === undefined) return;
    const i = rows.findIndex((r) => r.id === spot);
    if (i < 0) {
      // Past the first page of its folder (a folder is read a page at a time): the next page,
      // until the row comes; rows change, and this asks again.
      const folder = folderOf(spot.slice(2));
      const l = snap.listings.get(folder);
      if (l?.next && !l.loading) void store.more(folder);
      return;
    }
    spot = undefined;
    moveTo(i);
    // Not when you have gone on meanwhile (back to the editor, typing): the row is shown, the focus
    // stays where you put it.
    const now = document.activeElement;
    if (!now || now === document.body || now.closest(".left-col"))
      tree.current?.focus({ preventScroll: true });
  }, [rows, spotAsked]);

  const say = useCallback((n: Notice | undefined) => setNotice(n), []);
  const attempt = async (run: () => Promise<Notice | undefined>, from: string[]) => {
    try {
      const n = await run();
      say(n);
      await store.refresh(from);
    } catch (e) {
      say(notice({ text: message(e), problem: true }));
      await store.refresh(from);
    }
  };

  const back = () => {
    const r = returnTo.current;
    returnTo.current = null;
    if (r?.isConnected && r !== document.body && !r.closest(".live-editor"))
      return void r.focus({ preventScroll: true });
    // The editor, or on the Graph the map.
    if (!focusPage()) (document.activeElement as HTMLElement | null)?.blur();
  };

  // --- Acting on a row.
  /** On the Graph, what a click or Enter shows on the map: a note, or a folder's notes. */
  const onMap = (v: Vis): { kind: "note" | "folder"; path: string } | undefined => {
    if (!graph) return undefined;
    if (v.kind === "note") return { kind: "note", path: v.row.path };
    if (v.kind === "folder" || v.kind === "match-folder") return { kind: "folder", path: v.path };
    if (v.kind === "pin" && !v.pin.gone && (v.pin.kind === "note" || v.pin.kind === "folder"))
      return { kind: v.pin.kind, path: v.pin.path };
    return undefined;
  };
  const open = (v: Vis) => {
    const pick = onMap(v);
    if (!pick) return go(v);
    if (v.kind === "pin") store.reveal(pick.path);
    // A folder opens in the tree as well, so its notes are there to pick.
    if (v.kind === "folder" && !v.open) toggleFolder(v, true);
    pickOnGraph(pick);
  };
  /** Open the row's note, folder or file itself, leaving the Graph when on it. */
  const go = (v: Vis) => {
    switch (v.kind) {
      case "note":
        location.hash = noteHref(v.row.path);
        break;
      case "folder":
      case "match-folder":
        // A click on the folder already shown closes or opens it in the tree, as in Finder and
        // Obsidian; on another folder it shows that folder and opens it (15 October 2026).
        if (
          v.kind === "folder" &&
          current.kind === "folder" &&
          current.path.normalize("NFC") === v.path.normalize("NFC")
        )
          toggleFolder(v);
        else location.hash = `#/folder/${v.path.split("/").map(encodeURIComponent).join("/")}`;
        break;
      case "pin":
        if (v.pin.gone) break;
        if (v.pin.kind === "note") {
          store.reveal(v.pin.path);
          location.hash = noteHref(v.pin.path);
        } else if (v.pin.kind === "folder") {
          store.reveal(v.pin.path);
          location.hash = `#/folder/${v.pin.path.split("/").map(encodeURIComponent).join("/")}`;
        } else void openFile(v.pin.path, v.pin.title);
        break;
      case "embed":
        void openFile(v.embed.path, v.embed.name, v.embed.type);
        break;
      case "own":
        location.hash = v.path.endsWith(".md") ? noteHref(v.path) : "#/settings";
        break;
      case "top-files":
        // Already there with the grid folded, the click does nothing new: the grid's own control
        // opens it (the address asks only on arriving).
        // The top's page with its files shown: the tree never lists files.
        location.hash = "#/folder?files";
        break;
      case "trash":
        window.dispatchEvent(new CustomEvent("pompom-open-trash"));
        break;
      case "span":
        store.toggle(v.id);
        break;
      case "more":
        break;
      default:
        break;
    }
  };

  const toggleFolder = (v: Vis, want?: boolean) => {
    // The folder's own row is the anchor, so it stays where it is under the pointer while the rows
    // below it come or go; the first row in view may be one of those that go (15 October 2026).
    const el = scroller.current;
    const at = rowsNow.current.findIndex((r) => r.id === v.id);
    if (el && at >= 0) anchor.current = { id: v.id, offset: at * ROW - el.scrollTop };
    if (v.kind === "folder") store.setOpen(v.path, want ?? !v.open);
    else if (v.kind === "span") {
      if (want === undefined || want !== v.open) store.toggle(v.id);
    } else if (v.kind === "note" && v.hasEmbeds) {
      if (want === undefined || want !== v.open) store.toggle(`e:${v.row.path}`);
    }
  };

  const pinnedPath = (v: Vis): string | undefined =>
    v.kind === "note"
      ? v.row.path
      : v.kind === "folder"
        ? v.path
        : v.kind === "pin"
          ? v.pin.path
          : undefined;
  const pinLabel = handOn ? "Pin to Desk" : "Pin to the top";
  const isPinned = (v: Vis) =>
    v.kind === "pin" ||
    (v.kind === "note" && snap.pins.some((p) => p.path === v.row.path)) ||
    (v.kind === "folder" && snap.pins.some((p) => p.path === v.path));

  /** Why the AGENTS note stays where it is, said on the line under the tree. */
  const stays = (id: string) => say(notice({ text: GUIDELINES_FIXED, problem: true, near: id }));
  const startRename = (v: Vis, focusIn: boolean) => {
    if (v.kind !== "note" && !(v.kind === "folder" && !v.row.madeByPompom)) return;
    if (v.kind === "note" && isGuidelines(v.row.path)) return stays(v.id);
    returnTo.current =
      (focusIn ? tree.current : (document.activeElement as HTMLElement | null)) ?? null;
    renameDone.current = false;
    if (v.kind === "folder")
      setRenaming({ id: v.id, path: v.path, title: v.name, value: v.name, folder: true });
    else setRenaming({ id: v.id, path: v.row.path, title: v.row.title, value: v.row.title });
  };
  const startCreate = (folder: string, isFolder = false) => {
    returnTo.current = (document.activeElement as HTMLElement | null) ?? null;
    setFilterText("");
    void store.find("");
    if (folder !== "") store.setOpen(folder, true);
    setCreating({ folder, value: "", ...(isFolder ? { isFolder } : {}) });
  };
  /** A rename that was answered (Enter or Escape): the field losing the focus after it asks nothing. */
  const renameDone = useRef(true);
  const commitRename = async (value: string) => {
    const r = renaming;
    if (!r || renameDone.current) return;
    renameDone.current = true;
    setRenaming(undefined);
    back();
    const next = value.replace(/\s+/g, " ").trim();
    if (r.folder) {
      if (next === "" || next === r.title) return;
      await attempt(
        () => folderChange("folder rename", { name: next }, r.path, "Rename", "Rename", r.path),
        [],
      );
      return;
    }
    await attempt(() => renameNote(r.path, value, r.title), [folderOf(r.path)]);
  };
  const commitCreate = async (value: string) => {
    const c = creating;
    if (!c) return;
    setCreating(undefined);
    const name = value.replace(/\s+/g, " ").trim();
    if (!name) return back();
    try {
      if (c.isFolder) {
        const made = await newFolder(c.folder ? `${c.folder}/${name}` : name);
        say(made.notice);
        writeIn(made.first);
        location.hash = noteHref(made.first);
        await store.refresh([c.folder, c.folder ? `${c.folder}/${name}` : name]);
        return;
      }
      const r = await call<{ path: string }>("note new", { name, folder: c.folder });
      say(
        notice({
          text: `Made ${name} in ${c.folder ? nameOfPath(c.folder) : "the top of the vault"}`,
        }),
      );
      writeIn(r.path);
      location.hash = noteHref(r.path);
      await store.refresh([c.folder]);
    } catch (e) {
      say(notice({ text: message(e), problem: true }));
      back();
    }
  };
  /** Marks the open note as leaving when it is among the notes about to go to the trash. */
  const goingFrom = (paths: string[]) => {
    if (current.kind !== "note") return;
    const open = current.path.toLowerCase();
    if (paths.some((p) => p.toLowerCase() === open)) {
      leaving.current = current.path;
      const el = scroller.current;
      if (el) trashPlace.current = { ids: new Set(paths.map((p) => `n:${p}`)), top: el.scrollTop };
    }
  };
  /**
   * A trash that came back as the AGENTS note's question moved nothing: the open note is not
   * leaving, so the place kept for it is let go, and taken again only if the answer is yes
   * (Claude review, 10 November 2026).
   */
  const askedFirst = (n: Notice | undefined, paths: string[]): Notice | undefined => {
    const q = n?.question;
    if (!n || !q) return n;
    leaving.current = undefined;
    trashPlace.current = undefined;
    return {
      ...n,
      question: {
        ...q,
        run: () => {
          goingFrom(paths);
          return q.run();
        },
      },
    };
  };
  const trash = (v: Vis) => {
    if (v.kind === "folder" && !v.row.madeByPompom)
      return void attempt(
        () =>
          // Asked beside the folder's row, not on the line under a long tree (22 October 2026).
          folderChange(
            "folder trash",
            {},
            v.path,
            "Move to the trash",
            "Move to the trash",
            v.path,
          ),
        [],
      );
    if (v.kind !== "note") return;
    const next = rows[step(rows, rows.indexOf(v), 1)];
    if (next && next !== v) setActiveId(next.id);
    goingFrom([v.row.path]);
    void attempt(async () => {
      try {
        return askedFirst({ ...(await trashNote(v.row.path, v.row.title)), near: v.id }, [
          v.row.path,
        ]);
      } catch (e) {
        leaving.current = undefined;
        trashPlace.current = undefined;
        throw e;
      }
    }, [folderOf(v.row.path)]);
  };
  const revealFile = (path: string) =>
    void attempt(async () => {
      await revealOnDisk(path);
      return undefined;
    }, []);
  /** Copy link and Copy path, said on the panel's line. */
  const copyLinkOf = (path: string) =>
    void copyNoteLink(path).then((text) =>
      say(notice({ text, ...(text.startsWith("Could not") ? { problem: true } : {}) })),
    );
  const copyPathOf = (path: string) =>
    void copyPathOnDisk(path).then((text) =>
      say(notice({ text, ...(text.startsWith("Could not") ? { problem: true } : {}) })),
    );
  /** The picker for a folder's icon, under its row; the focus goes back to the tree. */
  const iconFor = (path: string) => {
    const row = tree.current?.querySelector<HTMLElement>(
      `.files-row[data-path="${CSS.escape(path)}"]`,
    );
    if (!row) return;
    pickFolderIcon(path, row, tree.current ?? undefined, (text) =>
      say(notice({ text, problem: true })),
    );
  };
  /** The picker for a note's icon, under its row: in the note's editor when it is open. */
  const noteIconFor = (path: string, icon: string | undefined) => {
    const row = tree.current?.querySelector<HTMLElement>(
      `.files-row[data-path="${CSS.escape(path)}"]`,
    );
    if (!row) return;
    pickNoteIcon(path, icon, row, tree.current ?? undefined, (text) =>
      say(notice({ text, problem: true })),
    );
  };
  const pin = (v: Vis) => {
    const path = pinnedPath(v);
    if (!path) return;
    const title =
      v.kind === "note" ? v.row.title : v.kind === "pin" ? v.pin.title : nameOfPath(path);
    const kind = v.kind === "folder" ? "folder" : v.kind === "pin" ? v.pin.kind : "note";
    // With At hand on, a new pin is said with Show, which opens the tab with the pin marked, so a
    // pin made from Files is never invisible (rule 12).
    if (handOn && !isPinned(v))
      return void attempt(async () => {
        const problem = await addPin({ path, kind, title });
        if (problem) throw new Error(problem);
        return notice({ text: "Pinned to Desk", show: () => showPin(path) });
      }, []);
    // Undo of an unpin pins it again below the pin it sat under, so it goes back where it was.
    void attempt(() => pinNotice(path, title, isPinned(v), pinAbove(snap.pins, path)), []);
  };
  const moveItem = (m: NonNullable<typeof mover>, folder: string) => {
    setMover(undefined);
    back();
    if (m.folder)
      return void attempt(
        () => folderChange("folder move", { to: folder }, m.path, "Move", "Move", folder),
        [],
      );
    if (m.many) return groupDo(m.many, folder, { stays: m.stays ?? [] });
    const items = [{ path: m.path, title: m.title }];
    void attempt(() => moveNotes(items, folder), [...items.map((i) => folderOf(i.path)), folder]);
  };

  // --- Several rows picked with Shift (a run) or Cmd (one more).
  /** A row as one of a group: a note, the AGENTS note or a real folder; nothing else acts in one. */
  const asPicked = (r: Vis): Picked | undefined =>
    r.kind === "note"
      ? { path: r.row.path, folder: false, title: r.row.title }
      : r.kind === "own" && r.guidelines
        ? { path: r.path, folder: false, title: r.name }
        : r.kind === "folder"
          ? {
              path: r.path,
              folder: true,
              title: r.name,
              ...(r.row.madeByPompom ? { own: true } : {}),
              ...(r.row.locked ? { locked: true } : {}),
            }
          : undefined;
  /** The picked rows that can act together, in the tree's order. */
  const pickedRows = (): Picked[] =>
    rows.flatMap((r) => {
      const p = picked.includes(r.id) ? asPicked(r) : undefined;
      return p ? [p] : [];
    });
  /** The group an action takes of the picked rows (docs/files-many-plan.md, "The group"). */
  const groupFor = (action: GroupAction) => {
    const g = pickedGroup(pickedRows(), action);
    // Picked rows that never act in a group (a pin, a file under a note, a Daily year, Pompom's own
    // files) are said too, so nothing is left out without a word (Claude review).
    const others = rows.filter((r) => picked.includes(r.id) && !asPicked(r)).length;
    if (others)
      g.stays.push(
        `${others === 1 ? "1 other row stays" : `${others} other rows stay`}: only notes and folders go together.`,
      );
    return g;
  };
  /**
   * After a group's action the picks clear and the active row is the first row after where the
   * group was. The focus stays where it was: a menu opened from the tree gives it back to the tree
   * as it closes, and a drag or a click never takes it from the note.
   */
  const afterGroup = () => {
    const last = rows.reduce((n, r, i) => (picked.includes(r.id) ? i : n), -1);
    const next = rows.slice(last + 1).find((r) => focusable(r) && !picked.includes(r.id));
    setPicked([]);
    anchorId.current = undefined;
    if (next) setActiveId(next.id);
  };
  /** The group's move or trash, as one change with one Undo (`files move`). */
  const groupDo = (
    roots: Picked[],
    to: string | null,
    o: { stays: string[]; makePrivate?: { already: number }; cleared?: boolean },
  ) => {
    if (roots.length === 0) return;
    const paths = roots.map((r) => r.path);
    // The open note among them, or inside a folder among them: the list keeps its place, asked
    // first or not (Claude review: the question's yes marked only the picked paths).
    const open = current.kind === "note" ? current.path : undefined;
    const going =
      open && roots.some((r) => r.folder && pathIn(open, r.path)) ? [...paths, open] : paths;
    if (to === null) goingFrom(going);
    if (!o.cleared) afterGroup();
    void attempt(async () => {
      try {
        const n = await groupChange(paths, to, {
          stays: o.stays,
          ...(o.makePrivate ? { makePrivate: o.makePrivate } : {}),
        });
        return to === null ? askedFirst(n, going) : n;
      } catch (e) {
        leaving.current = undefined;
        trashPlace.current = undefined;
        throw e;
      }
    }, [...paths.map(folderOf), ...(to !== null ? [to] : [])]);
  };
  /**
   * Make private for a group: moved into Private. A note private already by a tag stays where it
   * is, found from the preview (it would not become private), and the notice counts it.
   */
  const groupPrivate = (roots: Picked[], stays: string[], already: number) => {
    if (roots.length === 0) return;
    // The picks clear now, before anything is awaited, so picks made meanwhile are kept.
    afterGroup();
    void (async () => {
      let take = roots;
      let more = already;
      try {
        const p = await call<{ becomesPrivate: string[]; blocked: string | null }>("files move", {
          from: roots.map((r) => r.path),
          to: PRIVATE_FOLDER,
          preview: true,
        });
        if (!p.blocked) {
          const becomes = new Set(p.becomesPrivate.map((x) => x.normalize("NFC").toLowerCase()));
          // Listed by where they are now: a note not listed is private already (by a tag).
          take = roots.filter(
            (r) => r.folder || becomes.has(r.path.normalize("NFC").toLowerCase()),
          );
          more += roots.length - take.length;
        }
      } catch {
        // The change itself says what is wrong.
      }
      if (take.length === 0)
        return say(
          notice({
            text: `Nothing to make private: ${more === 1 ? "it was" : "they were"} private already.`,
          }),
        );
      // The notice counts what was private already itself; the other lines say what stayed.
      const extra = stays.filter((l) => !/private already\.$/.test(l));
      groupDo(take, PRIVATE_FOLDER, {
        stays: extra,
        makePrivate: { already: more },
        cleared: true,
      });
    })();
  };
  const pick = (v: Vis, how: "run" | "toggle") => {
    if (!pickable(v)) return;
    if (how === "toggle") {
      const base = picked.length === 0 ? (active && pickable(active) ? [active.id] : []) : picked;
      setPicked(base.includes(v.id) ? base.filter((x) => x !== v.id) : [...base, v.id]);
      anchorId.current = v.id;
    } else {
      const from = rows.findIndex((r) => r.id === (anchorId.current ?? active?.id ?? v.id));
      const to = rows.findIndex((r) => r.id === v.id);
      const [a, b] = from <= to ? [from, to] : [to, from];
      setPicked(
        rows
          .slice(Math.max(a, 0), b + 1)
          .filter(pickable)
          .map((r) => r.id),
      );
      anchorId.current ??= rows[Math.max(a, 0)]?.id;
    }
    setActiveId(v.id);
  };
  /** The picked rows to the trash: one action, one deletion, one Undo. */
  const trashPicked = () => {
    const g = groupFor("trash");
    if (g.roots.length === 0) return;
    groupDo(g.roots, null, { stays: g.stays });
  };
  const undo = async () => {
    const n = notice_;
    if (!n?.undo) return;
    try {
      const asked = await n.undo();
      say(asked ?? notice({ text: `Undone: ${n.text}.` }));
    } catch (e) {
      say(notice({ text: message(e), problem: true }));
    }
    await store.refresh([]);
    store.reset();
  };

  /**
   * The menu for several picked rows: Move to…, Make private and Move to the trash, each naming
   * what it takes, with a greyed line under it saying what stays and why. Nothing one row does
   * alone (Open, Preview, Rename, Icon…, New note here, Show in Finder, Pin).
   */
  const groupMenu = (at: Pointer): { items: MenuItem[]; label: string } => {
    const move = groupFor("move");
    const priv = groupFor("private");
    const bin = groupFor("trash");
    const why = (g: ReturnType<typeof groupFor>) =>
      g.stays.length ? { why: g.stays.join(" ") } : {};
    const items: MenuItem[] = [
      move.roots.length
        ? {
            label: `Move ${move.name} to…`,
            ...why(move),
            run: () => setMover({ at, path: "", title: "", many: move.roots, stays: move.stays }),
          }
        : { label: "Move to…", off: true, ...why(move) },
    ];
    // Offered unless every row that could move is private already.
    if (priv.roots.length || priv.already === 0)
      items.push(
        priv.roots.length
          ? {
              label: `Make ${priv.name} private`,
              ...why(priv),
              run: () => groupPrivate(priv.roots, priv.stays, priv.already),
            }
          : { label: "Make private", off: true, ...why(priv) },
      );
    items.push(
      { separator: true, label: "" },
      bin.roots.length
        ? {
            label: `Move ${bin.name} to the trash`,
            key: "Delete",
            danger: true,
            ...why(bin),
            run: trashPicked,
          }
        : { label: "Move to the trash", off: true, ...why(bin) },
    );
    // A screen reader hears picked rows one by one: the menu's name says what it acts on.
    return { items, label: `Actions for ${groupName(distinct(pickedRows()))}` };
  };

  const menuFor = (v: Vis, at: Pointer, focusIn: boolean) => {
    const items: MenuItem[] = [];
    // A right-click on a row not picked: the picks go, and that row's own menu shows (Finder's way).
    const inGroup = picked.includes(v.id);
    if (!inGroup && picked.length > 0) {
      setPicked([]);
      anchorId.current = v.id;
    }
    // The group's menu when the row is picked and the group, staying rows included, is two or more.
    const several = inGroup && distinct(pickedRows()).length > 1 ? groupMenu(at) : undefined;
    if (several) {
      setActiveId(v.id);
      setMenu({ at, items: several.items, label: several.label, focus: focusIn });
      return;
    }
    if (v.kind === "note") {
      const folder = folderOf(v.row.path);
      const beside = previewHref(v.row.path);
      items.push(
        ...(graph
          ? [
              { label: "Show on the graph", key: "Enter", run: () => open(v) },
              { label: "Open the note", run: () => go(v) },
            ]
          : [{ label: "Open", key: "Enter", run: () => open(v) }]),
        // Beside the note open, or on Today's side rail; not where no preview can show.
        ...(beside ? [{ label: "Preview", run: () => (location.hash = beside) }] : []),
        { label: "New note here", run: () => startCreate(folder) },
        // The note's file actions, in the order and words of its "…" menu (noteFileRows.ts).
        { separator: true, label: "" },
        ...(isGuidelines(v.row.path)
          ? // The AGENTS note stays where AI tools look: both say why, in the menu itself.
            [
              { label: "Rename", why: GUIDELINES_STAYS, run: () => stays(v.id) },
              { label: "Move to…", why: GUIDELINES_STAYS, run: () => stays(v.id) },
            ]
          : [
              { label: "Rename", key: "F2", run: () => startRename(v, focusIn) },
              {
                label: NOTE_FILE_LABELS.move,
                run: () => setMover({ at, path: v.row.path, title: v.row.title }),
              },
              ...(inPrivate(v.row.path)
                ? []
                : [
                    {
                      label: NOTE_FILE_LABELS.private,
                      run: () =>
                        moveItem({ at, path: v.row.path, title: v.row.title }, PRIVATE_FOLDER),
                    },
                  ]),
            ]),
        { separator: true, label: "" },
        { label: NOTE_FILE_LABELS["copy-link"], run: () => copyLinkOf(v.row.path) },
        {
          label: NOTE_FILE_LABELS["copy-path"],
          key: COPY_PATH_KEY,
          run: () => copyPathOf(v.row.path),
        },
        { label: NOTE_FILE_LABELS["show-in"], key: SHOW_IN_KEY, run: () => revealFile(v.row.path) },
        // On the Graph, its first row already shows it there.
        ...(graph
          ? []
          : [{ label: NOTE_FILE_LABELS["show-in-graph"], run: () => showInGraph(v.row.path) }]),
        { separator: true, label: "" },
        // A note's icon, as a folder's (18 November 2026): the same picker.
        ...(emojiOn
          ? [
              {
                label: NOTE_FILE_LABELS.icon,
                run: () => noteIconFor(v.row.path, v.row.icon ?? undefined),
              },
            ]
          : []),
        { label: isPinned(v) ? "Unpin" : pinLabel, run: () => pin(v) },
        { separator: true, label: "" },
        { label: NOTE_FILE_LABELS.trash, key: "Delete", danger: true, run: () => trash(v) },
      );
    } else if (v.kind === "folder" || v.kind === "match-folder") {
      const real = v.kind === "folder" ? v : undefined;
      items.push(
        ...(graph
          ? [
              { label: "Show its notes on the graph", key: "Enter", run: () => open(v) },
              { label: "Open the folder", run: () => go(v) },
            ]
          : [{ label: "Open the folder", key: "Enter", run: () => open(v) }]),
        { label: "New note here", run: () => startCreate(v.path) },
        { label: "New folder here", run: () => startCreate(v.path, true) },
        ...(real && !real.row.madeByPompom
          ? [
              { label: "Rename", key: "F2", run: () => startRename(v, focusIn) },
              {
                label: "Move to…",
                run: () => setMover({ at, path: v.path, title: v.name, folder: true }),
              },
              ...(real.row.locked || inPrivate(v.path)
                ? []
                : [
                    {
                      label: "Make private",
                      run: () =>
                        moveItem({ at, path: v.path, title: v.name, folder: true }, PRIVATE_FOLDER),
                    },
                  ]),
            ]
          : []),
        { separator: true, label: "" },
        { label: NOTE_FILE_LABELS["copy-path"], key: COPY_PATH_KEY, run: () => copyPathOf(v.path) },
        { label: NOTE_FILE_LABELS["show-in"], key: SHOW_IN_KEY, run: () => revealFile(v.path) },
        ...(real ? [{ separator: true, label: "" }] : []),
        // A folder's icon (docs/icons-plan.md, section 6): on Pompom's own folders too, since an
        // icon changes neither their name nor their place.
        ...(real && emojiOn ? [{ label: "Icon…", run: () => iconFor(v.path) }] : []),
        ...(real ? [{ label: isPinned(v) ? "Unpin" : pinLabel, run: () => pin(v) }] : []),
        ...(real && !real.row.madeByPompom
          ? [
              { separator: true, label: "" },
              { label: "Move to the trash", key: "Delete", danger: true, run: () => trash(v) },
            ]
          : []),
        ...(real?.row.madeByPompom
          ? [{ label: "Pompom uses this folder, so it can't be renamed.", note: true }]
          : []),
      );
    } else if (v.kind === "pin") {
      items.push(
        ...(onMap(v)
          ? v.pin.kind === "folder"
            ? [
                { label: "Show its notes on the graph", key: "Enter", run: () => open(v) },
                { label: "Open the folder", run: () => go(v) },
              ]
            : [
                { label: "Show on the graph", key: "Enter", run: () => open(v) },
                { label: "Open the note", run: () => go(v) },
              ]
          : [{ label: "Open", key: "Enter", run: () => open(v) }]),
        { label: "Unpin", run: () => pin(v) },
      );
    } else if (v.kind === "span") {
      // Daily's year and month rows (18 November 2026): open or close it, and what it is; it
      // is no folder, so nothing that renames, moves or shows one on disk.
      items.push(
        { label: v.open ? "Close" : "Open", key: "Enter", run: () => toggleFolder(v) },
        { label: "Groups Daily's notes by date; not a folder on disk.", note: true },
      );
    } else if (v.kind === "embed") {
      const path = v.embed.path;
      items.push(
        { label: "Open the file", key: "Enter", run: () => open(v) },
        { label: showInLabel, run: () => revealFile(path) },
      );
    } else return;
    setActiveId(v.id);
    setMenu({ at, items, label: "Actions", focus: focusIn });
  };

  // --- Keys, with the focus in the tree.
  const onKey = (e: ReactKey<HTMLDivElement>) => {
    if (e.nativeEvent.isComposing) return;
    const row = active;
    const i = activeIndex;
    const mod = e.metaKey || e.ctrlKey;
    if (e.key === "Escape") {
      e.preventDefault();
      if (menu) return setMenu(undefined);
      if (picked.length > 0) return setPicked([]);
      back();
      return;
    }
    if (mod && !e.shiftKey && !e.altKey && e.key.toLowerCase() === "z") {
      e.preventDefault();
      void undo();
      return;
    }
    if (mod && !e.shiftKey && !e.altKey && e.key === "Backspace") {
      e.preventDefault();
      if (row && picked.length > 1) trashPicked();
      else if (row) trash(row);
      return;
    }
    // Copy path and Show in Finder by their keys, for the row the focus is on: a note, a folder or a
    // file under a note. Marked as taken, so the note on screen does not answer them too.
    const fileKey = noteFileKey(e);
    if (fileKey && row) {
      const path =
        row.kind === "note"
          ? row.row.path
          : row.kind === "folder" || row.kind === "match-folder"
            ? row.path
            : row.kind === "embed"
              ? row.embed.path
              : undefined;
      if (path !== undefined) {
        e.preventDefault();
        if (fileKey === "copy-path") copyPathOf(path);
        else revealFile(path);
        return;
      }
    }
    if (mod || e.altKey) return;
    // Any key but a letter ends the name being typed.
    if (e.key.length > 1) typed.current = { text: "", at: 0 };
    // A space typed while a name is being typed is part of the name, not "open".
    const typing =
      e.key === " " && typed.current.text !== "" && Date.now() - typed.current.at < 700;
    switch (typing ? "" : e.key) {
      case "ArrowDown":
      case "ArrowUp": {
        e.preventDefault();
        const at = step(rows, i, e.key === "ArrowDown" ? 1 : -1);
        if (e.shiftKey) {
          const target = rows[at];
          if (target) pick(target, "run");
          return moveTo(at);
        }
        setPicked([]);
        return moveTo(at);
      }
      case "Home":
        e.preventDefault();
        return moveTo(rows.findIndex(focusable));
      case "End": {
        e.preventDefault();
        for (let k = rows.length - 1; k >= 0; k--) if (focusable(rows[k] as Vis)) return moveTo(k);
        return;
      }
      case "ArrowRight": {
        e.preventDefault();
        if (!row) return;
        const canOpen =
          ((row.kind === "folder" && hasInside(row)) ||
            row.kind === "span" ||
            (row.kind === "note" && row.hasEmbeds)) &&
          !("open" in row && row.open);
        if (canOpen) return toggleFolder(row, true);
        const next = rows[i + 1];
        if (next && "depth" in next && "depth" in row && next.depth > row.depth) moveTo(i + 1);
        return;
      }
      case "ArrowLeft": {
        e.preventDefault();
        // Shift-Left: Collapse all, as the toolbar's button does; the row stays chosen where it can.
        if (e.shiftKey) {
          store.collapseAll();
          return;
        }
        if (!row) return;
        if ("open" in row && row.open) return toggleFolder(row, false);
        const p = parentOf(rows, i);
        if (p >= 0) moveTo(p);
        return;
      }
      case "Enter":
        e.preventDefault();
        if (row) open(row);
        return;
      case " ":
        e.preventDefault();
        if (row && "open" in row) toggleFolder(row);
        else if (row) open(row);
        return;
      case "F2":
        e.preventDefault();
        if (row) startRename(row, true);
        return;
      case "Delete":
        e.preventDefault();
        if (row && picked.length > 1) trashPicked();
        else if (row) trash(row);
        return;
      case "Backspace":
        return;
      case "ContextMenu":
        e.preventDefault();
        if (row) {
          const r = tree.current?.getBoundingClientRect();
          menuFor(
            row,
            {
              x: (r?.left ?? 0) + 40,
              y: (r?.top ?? 0) + (i * ROW - (scroller.current?.scrollTop ?? 0)) + 50,
            },
            true,
          );
        }
        return;
      default:
    }
    if (e.key === "F10" && e.shiftKey) {
      e.preventDefault();
      if (row) menuFor(row, { x: 80, y: 120 }, true);
      return;
    }
    // Typing jumps to the next row that starts with it.
    if (e.key.length === 1 && !e.ctrlKey && !e.metaKey) {
      const now = Date.now();
      typed.current = {
        text: now - typed.current.at > 700 ? e.key : typed.current.text + e.key,
        at: now,
      };
      const at = jump(rows, typed.current.text, i);
      if (at >= 0) moveTo(at);
      e.preventDefault();
    }
  };

  // The tree is focusable again once a press on a draggable row is over (its timer clears `pressing`).
  // Not during the press: a render then (a right-click's menu, a hover) must not make the tree the
  // place the press focuses, or the words lose the caret (note-file-menus, Stream A, 9 December 2026).
  const pressing = useRef<{ from: Element | null } | undefined>(undefined);
  useEffect(() => {
    const t = tree.current;
    if (t && !pressing.current && !t.hasAttribute("tabindex")) t.setAttribute("tabindex", "0");
  });

  // Rows are never focused: a click keeps the focus where it was (the filter field and a rename
  // field excepted, which are for typing).
  const keepFocus = (e: ReactMouse) => {
    const target = e.target as HTMLElement;
    if (target.closest("input")) return;
    // A folder's arrow is never where a drag starts: its press keeps the focus where it is, with
    // no moment in between (folder rows became draggable with the folder commands).
    if (target.closest(".files-chev")) return void e.preventDefault();
    // A row that can be dragged must not have its mouse-down cancelled, or the drag never starts;
    // so for that moment the tree is not focusable at all, and the click focuses nothing.
    if (target.closest('[draggable="true"]') && !target.closest("button")) {
      tree.current?.removeAttribute("tabindex");
      // Pressing on text that cannot take the focus blurs what had it; the focus goes straight back.
      const was = document.activeElement as HTMLElement | null;
      // Only a right-click's press holds the tree unfocusable until it is over: its menu renders
      // during the press and must not make the tree the place the press focuses, or the words lose
      // the caret (note-file-menus). A left-click's press lets the tree take the focus as before, so
      // keys straight after picking rows (Delete, Cmd-\) act on the tree (Files panel browser tests).
      if (e.button === 2) pressing.current = { from: was };
      setTimeout(() => {
        pressing.current = undefined;
        tree.current?.setAttribute("tabindex", "0");
        // Not when the tree has the focus: a left-click's press gives it, and a key since may have
        // put it there on purpose (its key, Cmd-\).
        if (
          was &&
          was !== document.body &&
          document.activeElement !== was &&
          document.activeElement !== tree.current &&
          // A menu opened from the tree takes the focus for its arrow keys.
          !document.activeElement?.closest(".files-menu")
        ) {
          if (was.closest(".live-editor")) focusEditor();
          else was.focus({ preventScroll: true });
        }
      }, 0);
      return;
    }
    e.preventDefault();
  };

  // Drags: a note onto a folder moves it, files from Finder onto a folder store them there.
  const accepts = (e: DragEvent) =>
    e.dataTransfer.types.includes(GROUP_DRAG) ||
    e.dataTransfer.types.includes(NOTE_DRAG) ||
    e.dataTransfer.types.includes(FOLDER_DRAG) ||
    e.dataTransfer.types.includes("Files");
  const overFolder = (e: DragEvent, id: string, path: string, v?: Vis) => {
    if (!accepts(e)) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = e.dataTransfer.types.includes("Files") ? "copy" : "move";
    if (dropOn !== id) setDropOn(id);
    // Held over a closed folder, it opens, so a folder deeper down can be reached.
    if (v?.kind === "folder" && !v.open && expand.current?.id !== id) {
      clearTimeout(expand.current?.timer);
      expand.current = { id, timer: setTimeout(() => store.setOpen(path, true), 700) };
    }
  };
  const endDrag = () => {
    setDropOn(undefined);
    clearTimeout(expand.current?.timer);
    expand.current = undefined;
  };
  /**
   * A row inside a folder takes a drop for that folder, its row lit as the drop's place (19 October 2026: a folder let go over the notes of the folder it was meant for did nothing).
   * Only where the folder's own row is in the tree, so the light shows where it goes.
   */
  const inFolderDrop = (path: string) => {
    const folder = folderOf(path);
    const id = folder === "" ? "g:vault" : `f:${folder}`;
    if (!rows.some((r) => r.id === id)) return {};
    return {
      onDragOver: (e: DragEvent) => overFolder(e, id, folder),
      onDragLeave: () => dropOn === id && setDropOn(undefined),
      onDrop: (e: DragEvent) => dropOnto(e, folder),
    };
  };
  const dropOnto = (e: DragEvent, folder: string) => {
    e.preventDefault();
    endDrag();
    // Several picked rows dragged together: the group's Move to… with this folder.
    const group = e.dataTransfer.getData(GROUP_DRAG);
    if (group) {
      try {
        const roots = (JSON.parse(group) as { roots: Picked[] }).roots;
        // Onto one of the picked folders, or into one: refused, as a folder let go on itself is.
        if (roots.some((r) => r.folder && pathIn(folder, r.path))) return;
        const g = pickedGroup(roots, "move");
        // Nothing that can move: said, as one AGENTS note let go on a folder says why it stays.
        if (g.roots.length === 0) return say(notice({ text: g.stays.join(" "), problem: true }));
        if (g.roots.every((r) => folderOf(r.path) === folder)) return;
        groupDo(g.roots, folder, { stays: g.stays });
      } catch {
        // Not one of ours.
      }
      return;
    }
    const dragged = e.dataTransfer.getData(FOLDER_DRAG);
    if (dragged) {
      try {
        const f = JSON.parse(dragged) as { path: string };
        // Let go where it already is, or over its own notes: nothing to do.
        if (folderOf(f.path) !== folder && folder !== f.path && !folder.startsWith(`${f.path}/`))
          void attempt(
            () => folderChange("folder move", { to: folder }, f.path, "Move", "Move", folder),
            [],
          );
      } catch {
        // Not one of ours.
      }
      return;
    }
    const raw = e.dataTransfer.getData(NOTE_DRAG);
    if (raw) {
      try {
        const item = JSON.parse(raw) as {
          path: string;
          title: string;
          items?: { path: string; title: string }[];
        };
        const moving = (item.items ?? [item]).filter((m) => folderOf(m.path) !== folder);
        if (moving.length === 0) return;
        setPicked([]);
        void attempt(
          () => moveNotes(moving, folder),
          [...moving.map((m) => folderOf(m.path)), folder],
        );
      } catch {
        // Not one of ours.
      }
      return;
    }
    // The drop's entries are only readable now, so read them before anything is awaited.
    const drop = readDrop(e.dataTransfer);
    void attempt(() => dropFiles(folder, drop), [folder]);
  };

  const dragStart = (e: DragEvent, v: Vis) => {
    // A drag that starts on a picked row carries the whole group, notes and folders; let go in a
    // note's text, only the row dragged becomes a link, as before.
    const group = picked.includes(v.id) ? distinct(pickedRows()) : [];
    if (group.length > 1) e.dataTransfer.setData(GROUP_DRAG, JSON.stringify({ roots: group }));
    // The AGENTS note may be dragged into a note as a link; dropped on a folder, it stays and the
    // notice says why, alone or among several picked (moveNotes; Claude review, 10 November 2026).
    if (v.kind === "note") {
      e.dataTransfer.setData(NOTE_DRAG, JSON.stringify({ path: v.row.path, title: v.row.title }));
      e.dataTransfer.setData("text/plain", `[[${stemOf(nameOfPath(v.row.path))}]]`);
      e.dataTransfer.effectAllowed = "copyMove";
    } else if (v.kind === "folder") {
      e.dataTransfer.setData(FOLDER_DRAG, JSON.stringify({ path: v.path, name: v.name }));
      e.dataTransfer.effectAllowed = "move";
    } else if (v.kind === "embed") {
      const row = v.embed;
      const path = row.path;
      const link = row.link ?? fileEmbed(path);
      e.dataTransfer.setData(FILE_DRAG, JSON.stringify({ path, link }));
      e.dataTransfer.setData("text/plain", link);
      e.dataTransfer.effectAllowed = "copy";
    } else if (v.kind === "pin" && v.pin.kind === "note") {
      e.dataTransfer.setData(NOTE_DRAG, JSON.stringify({ path: v.pin.path, title: v.pin.title }));
      e.dataTransfer.setData("text/plain", `[[${stemOf(nameOfPath(v.pin.path))}]]`);
      e.dataTransfer.effectAllowed = "copyMove";
    } else e.preventDefault();
  };

  // --- Drawing a row.
  const row = (v: Vis, i: number) => {
    const sh = shape[i] as { level: number; pos: number; size: number };
    const style = { top: i * ROW, height: ROW } as const;
    if (v.kind === "group") {
      const folder = v.id === "g:vault" ? "" : undefined;
      return (
        <div
          key={v.id}
          className={`files-group${folder !== undefined && dropOn === v.id ? " drop" : ""}`}
          style={style}
          role="presentation"
          onDragOver={folder !== undefined ? (e) => overFolder(e, v.id, "") : undefined}
          onDragLeave={
            folder !== undefined ? () => dropOn === v.id && setDropOn(undefined) : undefined
          }
          onDrop={folder !== undefined ? (e) => dropOnto(e, "") : undefined}
        >
          {v.label}
        </div>
      );
    }
    if (v.kind === "hint")
      return (
        <div
          key={v.id}
          className="files-row quiet hint"
          style={{ ...style, paddingLeft: 28 + v.depth * 16 }}
          role="presentation"
        >
          {v.text}
        </div>
      );
    if (v.kind === "new")
      return (
        <div
          key={v.id}
          className="files-row"
          style={{ ...style, paddingLeft: 28 + v.depth * 16 }}
          role="presentation"
        >
          <input
            // biome-ignore lint/a11y/noAutofocus: asked for by New note here
            autoFocus
            className="files-edit"
            aria-label={creating?.isFolder ? "Name of the new folder" : "Name of the new note"}
            placeholder={creating?.isFolder ? "Name of the new folder" : "Name of the new note"}
            spellCheck={false}
            value={creating?.value ?? ""}
            onChange={(e) => setCreating((c) => (c ? { ...c, value: e.target.value } : c))}
            onKeyDown={(e) => {
              e.stopPropagation();
              if (e.nativeEvent.isComposing) return;
              if (e.key === "Enter") {
                e.preventDefault();
                void commitCreate(e.currentTarget.value);
              } else if (e.key === "Escape") {
                e.preventDefault();
                setCreating(undefined);
                back();
              }
            }}
            onBlur={() => {
              setCreating(undefined);
            }}
          />
        </div>
      );
    const id = domId(v.id);
    const isActive = active?.id === v.id;
    const isCurrent =
      v.id === currentId ||
      (v.kind === "pin" && v.pin.path === current.path && current.kind !== "none");
    const expandable =
      (v.kind === "folder" && (hasInside(v) || v.open)) ||
      v.kind === "span" ||
      (v.kind === "note" && v.hasEmbeds);
    const opened = "open" in v ? v.open : undefined;
    const common = {
      id,
      role: "treeitem" as const,
      "aria-level": sh.level,
      "aria-posinset": sh.pos,
      "aria-setsize": sh.size,
      ...(expandable ? { "aria-expanded": !!opened } : {}),
      "aria-selected": isActive || picked.includes(v.id),
      ...(isCurrent ? { "aria-current": "page" as const } : {}),
      "data-id": v.id,
      "data-kind": v.kind,
      style: { ...style, paddingLeft: 6 + v.depth * 16 },
      onClick: (e: ReactMouse) => {
        // Shift picks a run, Cmd (Ctrl) one more; neither opens anything.
        if (e.shiftKey || e.metaKey || e.ctrlKey) {
          e.preventDefault();
          return pick(v, e.shiftKey ? "run" : "toggle");
        }
        // The second click of a double-click on the Graph: the first showed it on the map, and
        // the double-click opens it, so the map is not moved twice.
        if (e.detail > 1 && onMap(v)) return;
        if (picked.length > 0) setPicked([]);
        anchorId.current = v.id;
        setActiveId(v.id);
        open(v);
      },
      // On the Graph a click shows the row on the map; a double-click opens it.
      onDoubleClick: (e: ReactMouse) => {
        if (!onMap(v) || e.shiftKey || e.metaKey || e.ctrlKey) return;
        e.preventDefault();
        go(v);
      },
      onContextMenu: (e: ReactMouse) => {
        e.preventDefault();
        // Opened by a press: where the focus was before it, not where the press may have put it.
        const from = pressing.current ? pressing.current.from : document.activeElement;
        menuFor(v, { x: e.clientX, y: e.clientY }, from === tree.current);
      },
    };
    // Rename (where the row can be renamed) and More, shown on hover: neither opens nor closes the row.
    const hover = (title: string) => (
      <span className="files-hover">
        {v.kind === "note" || (v.kind === "folder" && !v.row.madeByPompom) ? (
          <button
            type="button"
            tabIndex={-1}
            aria-label={`Rename ${title}`}
            title="Rename (F2)"
            onClick={(e) => {
              e.stopPropagation();
              startRename(v, false);
            }}
          >
            ✎
          </button>
        ) : null}
        <button
          type="button"
          tabIndex={-1}
          aria-label={`More actions for ${title}`}
          title="More"
          onClick={(e) => {
            e.stopPropagation();
            const b = e.currentTarget.getBoundingClientRect();
            menuFor(v, { x: b.left, y: b.bottom + 2 }, false);
          }}
        >
          ⋯
        </button>
      </span>
    );
    const chev = (
      <span
        className="files-chev"
        aria-hidden="true"
        onClick={(e) => {
          if (!expandable) return;
          e.stopPropagation();
          setActiveId(v.id);
          toggleFolder(v);
        }}
      >
        {expandable ? (
          // The editor's own fold chevron, turned a quarter while closed (15 October 2026: the
          // little triangles were too small to see and to hit).
          <svg viewBox="0 0 16 16" aria-hidden="true" className={opened ? "open" : undefined}>
            <path
              d="M3.5 6 8 10.5 12.5 6"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          </svg>
        ) : v.kind === "note" ? (
          // A note's icon stands where a folder has its chevron, so names start at one x with or
          // without one (9 December 2026: an icon pushed its row's name aside).
          <RowIcon icon={v.row.icon} />
        ) : null}
      </span>
    );
    const cls = (extra = "") =>
      `files-row${extra}${picked.includes(v.id) ? " picked" : ""}${isActive && tree.current === document.activeElement ? " kbd" : ""}${isCurrent ? " cur" : ""}`;
    if (v.kind === "match-folder")
      return (
        <div
          key={v.id}
          {...common}
          data-path={v.path}
          className={cls(" folder")}
          aria-expanded={true}
          onDragOver={(e) => overFolder(e, v.id, v.path)}
          onDragLeave={() => dropOn === v.id && setDropOn(undefined)}
          onDrop={(e) => dropOnto(e, v.path)}
        >
          <span className="files-chev" />
          <FolderMark path={v.path} />
          <span className="files-name">{v.name}</span>
        </div>
      );
    if (v.kind === "folder") {
      const f = v.row;
      return (
        <div
          key={v.id}
          {...common}
          data-path={v.path}
          className={cls(` folder${dropOn === v.id ? " drop" : ""}`)}
          draggable={!f.madeByPompom && renaming?.id !== v.id}
          onDragStart={(e) => dragStart(e, v)}
          onDragEnd={endDrag}
          onDragOver={(e) => overFolder(e, v.id, v.path, v)}
          onDragLeave={() => dropOn === v.id && setDropOn(undefined)}
          onDrop={(e) => dropOnto(e, v.path)}
          title={f.madeByPompom ? `${v.name}: made by Pompom, which uses it` : v.path}
        >
          {chev}
          <FolderMark path={v.path} />
          {renaming?.id === v.id ? (
            <input
              // biome-ignore lint/a11y/noAutofocus: asked for by Rename
              autoFocus
              className="files-edit"
              aria-label={`Rename ${v.name}`}
              spellCheck={false}
              value={renaming.value}
              onFocus={(e) => e.currentTarget.select()}
              onClick={(e) => e.stopPropagation()}
              onChange={(e) => setRenaming((r) => (r ? { ...r, value: e.target.value } : r))}
              onKeyDown={(e) => {
                e.stopPropagation();
                if (e.nativeEvent.isComposing) return;
                if (e.key === "Enter") {
                  e.preventDefault();
                  void commitRename(e.currentTarget.value);
                } else if (e.key === "Escape") {
                  e.preventDefault();
                  renameDone.current = true;
                  setRenaming(undefined);
                  back();
                }
              }}
              onBlur={() => {
                renameDone.current = true;
                setRenaming(undefined);
              }}
            />
          ) : (
            <span className="files-name">{v.name}</span>
          )}
          {/* No open-task count and no changed dot (28 November 2026: "a for both"): every
              open task has its place in To do, Not dated included. */}
          {f.inbox ? (
            <span className="files-meta" {...countMark("inbox")}>
              {f.inbox} new
            </span>
          ) : null}
          {f.locked ? (
            <span className="files-lock" role="img" aria-label="Private" title="Private" />
          ) : null}
          {f.madeByPompom ? (
            <span className="files-made" title="Pompom uses this folder, so it can't be renamed">
              Pompom
            </span>
          ) : null}
          {f.pinned ? <span className="files-pinmark" aria-hidden="true" /> : null}
          {renaming?.id === v.id ? null : hover(v.name)}
        </div>
      );
    }
    if (v.kind === "span")
      return (
        <div key={v.id} {...common} className={cls(" span")}>
          {chev}
          <span className="files-name">{v.name}</span>
        </div>
      );
    if (v.kind === "note") {
      const n = v.row;
      const editing = renaming?.id === v.id;
      return (
        <div
          key={v.id}
          {...common}
          data-path={n.path}
          className={cls(`${n.agentMade ? " agent" : ""}${v.today ? " today" : ""}`)}
          draggable={!editing}
          onDragStart={(e) => dragStart(e, v)}
          onDragEnd={endDrag}
          {...inFolderDrop(n.path)}
          title={[
            n.fileName,
            ...(n.aliases.length ? [`Also called ${n.aliases.join(", ")}`] : []),
            ...(n.agentMade ? ["Written by an agent: it becomes yours once you edit it"] : []),
          ].join("\n")}
        >
          {chev}
          {editing ? (
            <input
              // biome-ignore lint/a11y/noAutofocus: asked for by Rename
              autoFocus
              className="files-edit"
              aria-label={`Rename ${n.title}`}
              spellCheck={false}
              value={renaming?.value ?? ""}
              onFocus={(e) => e.currentTarget.select()}
              onClick={(e) => e.stopPropagation()}
              onChange={(e) => setRenaming((r) => (r ? { ...r, value: e.target.value } : r))}
              onKeyDown={(e) => {
                e.stopPropagation();
                if (e.nativeEvent.isComposing) return;
                if (e.key === "Enter") {
                  e.preventDefault();
                  void commitRename(e.currentTarget.value);
                } else if (e.key === "Escape") {
                  e.preventDefault();
                  renameDone.current = true;
                  setRenaming(undefined);
                  back();
                }
              }}
              onBlur={(e) => {
                if (renameDone.current) return;
                const value = e.currentTarget.value;
                if (renaming && value.trim() !== "" && value.trim() !== renaming.title)
                  void commitRename(value);
                else {
                  renameDone.current = true;
                  setRenaming(undefined);
                }
              }}
            />
          ) : (
            <span className="files-name">{v.today ? "Today" : n.title}</span>
          )}
          {!editing ? hover(n.title) : null}
        </div>
      );
    }
    if (v.kind === "embed") {
      const f = { name: v.embed.name, path: v.embed.path, shared: v.embed.shared };
      return (
        <div
          key={v.id}
          {...common}
          data-path={f.path}
          className={cls(" file")}
          draggable
          onDragStart={(e) => dragStart(e, v)}
          onDragEnd={endDrag}
          title={f.path}
        >
          <span className="files-chev" />
          <FileDrawing kind={fileKind(f.path)} className="files-kind" />
          <span className="files-name">{f.name}</span>
          {f.shared ? (
            <span className="files-meta" title="Another note uses this file too">
              shared
            </span>
          ) : null}
          {hover(f.name)}
        </div>
      );
    }
    if (v.kind === "more")
      return (
        <div
          key={v.id}
          className="files-row quiet hint"
          style={{ ...style, paddingLeft: 28 + v.depth * 16 }}
          role="presentation"
        >
          {v.loading ? "Loading…" : "More"}
        </div>
      );
    if (v.kind === "pin")
      return (
        <div
          key={v.id}
          {...common}
          data-path={v.pin.path}
          className={cls(`${v.pin.gone ? " gone" : ""}`)}
          draggable={v.pin.kind === "note" && !v.pin.gone}
          onDragStart={(e) => dragStart(e, v)}
          onDragEnd={endDrag}
        >
          <span className="files-chev">
            {v.pin.kind === "note" ? <RowIcon icon={v.pin.icon} /> : null}
          </span>
          {v.pin.kind === "folder" ? <FolderMark path={v.pin.path} /> : null}
          {v.pin.kind === "file" ? (
            <FileDrawing kind={fileKind(v.pin.path)} className="files-kind" />
          ) : null}
          <span className="files-name">{v.pin.title}</span>
          {v.pin.private ? (
            <span className="files-lock" role="img" aria-label="Private" title="Private" />
          ) : null}
          <span className="files-hover">
            <button
              type="button"
              tabIndex={-1}
              aria-label={`Unpin ${v.pin.title}`}
              title="Unpin"
              onClick={(e) => {
                e.stopPropagation();
                pin(v);
              }}
            >
              ×
            </button>
          </span>
        </div>
      );
    if (v.kind === "own")
      return (
        <div key={v.id} {...common} className={cls(v.guidelines ? " guidelines" : " quiet")}>
          <span className="files-chev" />
          <span className="files-name">{v.name}</span>
        </div>
      );
    if (v.kind === "top-files")
      return (
        <div key={v.id} {...common} className={cls(" quiet")}>
          <span className="files-chev" />
          <span className="files-name">{topFilesText(v.count)}</span>
        </div>
      );
    // The Trash: one quiet row at the very bottom, its bin and how much it holds, under no heading.
    if (v.kind === "trash")
      return (
        <div key={v.id} {...common} className={cls(" quiet trash")}>
          <span className="files-bin" aria-hidden="true">
            <Bin />
          </span>
          <span className="files-name">Trash</span>
          {v.count ? (
            <span className="files-meta" {...countMark("trash")}>
              {v.count}
            </span>
          ) : null}
        </div>
      );
    return null;
  };

  const empty =
    !filtering &&
    snap.listings.get("") !== undefined &&
    snap.listings.get("")?.rows.length === 0 &&
    snap.listings.get("")?.otherFiles.count === 0;

  const drawn: Vis[] = [];
  const indexes: number[] = [];
  for (let i = first; i < last; i++) {
    drawn.push(rows[i] as Vis);
    indexes.push(i);
  }
  // The active row and a row being renamed stay drawn however far they have scrolled.
  for (const extra of [activeIndex, indexOfId(renaming?.id)])
    if (extra >= 0 && !indexes.includes(extra)) {
      indexes.push(extra);
      drawn.push(rows[extra] as Vis);
    }

  return (
    <div className="files-panel">
      <div className="files-filter-row">
        <input
          ref={filterField}
          className="files-filter"
          type="search"
          aria-label="Filter notes and folders"
          placeholder="Filter"
          spellCheck={false}
          value={filterText}
          onChange={(e) => {
            setFilterText(e.target.value);
            void store.find(e.target.value);
          }}
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing) return;
            if (e.key === "Escape") {
              e.preventDefault();
              if (filterText) {
                setFilterText("");
                void store.find("");
              } else back();
            } else if (e.key === "ArrowDown") {
              e.preventDefault();
              // Into At hand's rows first when they show, then on into the tree.
              const hand = filterField.current
                ?.closest(".files-panel")
                ?.querySelector<HTMLButtonElement>(".files-hand .hand-row");
              if (hand) hand.focus();
              else tree.current?.focus({ preventScroll: true });
            }
          }}
        />
        {/* The panel's toolbar (19 October 2026): new note, new folder, sort, collapse all,
            drawn as icons, each naming itself in its label and a quick tooltip. */}
        {/* Each tooltip keeps inside the panel's row: it may not run further left than the row's
            start, so a long one wraps instead of being cut off by the window's edge (15
            November 2026, through Desk: "cut off on the left"). */}
        <div
          ref={toolsRow}
          className="files-tools"
          role="toolbar"
          aria-label="Files"
          onPointerOver={tipRoom}
          onFocus={tipRoom}
        >
          <button
            type="button"
            className="files-tool"
            aria-label="New note at the top of the vault"
            data-tip="New note"
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => startCreate("")}
          >
            <NewNote />
          </button>
          <button
            type="button"
            className="files-tool"
            aria-label="New folder at the top of the vault"
            data-tip="New folder"
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => startCreate("", true)}
          >
            <NewFolder />
          </button>
          {openedOn ? (
            <button
              type="button"
              className="files-tool"
              aria-label={openToolLabel}
              data-tip={openToolTip}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => void choosePanel()}
            >
              <OpenOutside />
            </button>
          ) : null}
          <button
            type="button"
            className={`files-tool${snap.sort === "recent" ? " on" : ""}`}
            aria-pressed={snap.sort === "recent"}
            data-tip={snap.sort === "recent" ? "Sorted by recent" : "Sorted by name"}
            aria-label="Sort by recently edited"
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => store.setSort(snap.sort === "recent" ? "name" : "recent")}
          >
            <Sort />
          </button>
          <button
            type="button"
            className="files-tool"
            aria-label="Collapse all folders"
            data-tip="Collapse all"
            // Split the shortcut so gitleaks' generic rule does not mistake it for a secret.
            aria-keyshortcuts={["Shift", "ArrowLeft"].join("+")}
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => store.collapseAll()}
          >
            <CollapseAll />
          </button>
        </div>
      </div>
      <div
        ref={scroller}
        className="files-scroll"
        onScroll={(e) => {
          setView({ top: e.currentTarget.scrollTop, h: e.currentTarget.clientHeight });
          // The anchor follows the scroll, so rows arriving later (a folder's next page, a note
          // another app added) keep this place, not the one before the scroll (15 October 2026:
          // the tree sometimes jumped in a big folder).
          takeAnchor();
        }}
      >
        {empty ? (
          <div className="files-empty">
            <p>
              This vault is empty. Pompom keeps Daily, Inbox and Private here once they have notes.
            </p>
            <p>To add a folder, make a note with a path as its name, such as Projects/Kick-off.</p>
          </div>
        ) : null}
        <div
          ref={tree}
          className="files-tree"
          role="tree"
          aria-multiselectable="true"
          aria-label="Files"
          tabIndex={0}
          aria-activedescendant={active && focusable(active) ? domId(active.id) : undefined}
          style={{ height: rows.length * ROW }}
          onKeyDown={onKey}
          onMouseDown={keepFocus}
          onFocus={() => {
            if (activeId === undefined && currentId) setActiveId(currentId);
          }}
          onDragOver={(e) => {
            if (accepts(e)) e.preventDefault();
          }}
        >
          {drawn.map((v, k) => row(v, indexes[k] as number))}
        </div>
      </div>
      {/* Under the list, not in it: the rows stay where they are as it comes and goes. */}
      {stillReading ? <p className="files-reading still-reading">{stillReading}</p> : null}
      {notice_ ? (
        <div
          ref={askBox}
          className={`files-notice${notice_.problem ? " problem" : ""}${askAt ? " files-ask" : ""}`}
          role={askAt ? "alertdialog" : "status"}
          aria-live="polite"
          aria-label={askAt ? notice_.text : undefined}
          style={askAt}
          onKeyDown={
            askAt
              ? (e) => {
                  if (e.key !== "Escape") return;
                  e.preventDefault();
                  e.stopPropagation();
                  say(undefined);
                  tree.current?.focus({ preventScroll: true });
                }
              : undefined
          }
        >
          <span className="files-notice-text">{notice_.text}</span>
          {notice_.question ? (
            <button
              type="button"
              className="files-notice-button primary"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => {
                const q = notice_.question;
                if (!q) return;
                void q.run().then(
                  (n) => {
                    say(n);
                    return store.refresh([]);
                  },
                  (e: Error) => say(notice({ text: e.message, problem: true })),
                );
              }}
            >
              {notice_.question.answer}
            </button>
          ) : null}
          {notice_.question?.keep ? (
            <button
              type="button"
              className="files-notice-button"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => {
                say(undefined);
                tree.current?.focus({ preventScroll: true });
              }}
            >
              {notice_.question.keep}
            </button>
          ) : null}
          {askAt && notice_.question && !notice_.question.keep ? (
            // Beside a folder: a question with its two answers, the quiet one Cancel (Escape too).
            <button
              type="button"
              className="files-notice-button"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => {
                say(undefined);
                tree.current?.focus({ preventScroll: true });
              }}
            >
              Cancel
            </button>
          ) : null}
          {notice_.show ? (
            <button
              type="button"
              className="files-notice-button"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => {
                const show = notice_.show;
                say(undefined);
                show?.();
              }}
            >
              Show
            </button>
          ) : null}
          {notice_.undo ? (
            <button
              type="button"
              className="files-notice-button"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => void undo()}
            >
              Undo
            </button>
          ) : null}
          {askAt ? null : (
            <button
              type="button"
              className="files-notice-close"
              aria-label="Dismiss"
              title="Dismiss"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => say(undefined)}
            >
              ×
            </button>
          )}
        </div>
      ) : null}
      {menu ? (
        <FilesMenu
          x={menu.at.x}
          y={menu.at.y}
          items={menu.items}
          label={menu.label}
          focus={menu.focus}
          onClose={() => {
            setMenu(undefined);
            if (menu.focus) tree.current?.focus({ preventScroll: true });
          }}
        />
      ) : null}
      {mover ? (
        <FolderPicker
          x={mover.at.x}
          y={mover.at.y}
          note={mover.folder || mover.many ? "" : mover.path}
          here={mover.many ? sameFolder(mover.many) : folderOf(mover.path)}
          not={mover.many?.filter((r) => r.folder).map((r) => r.path) ?? []}
          onPick={(folder) => moveItem(mover, folder)}
          onClose={() => {
            setMover(undefined);
            back();
          }}
        />
      ) : null}
    </div>
  );
}

/**
 * The room each toolbar button's tooltip has, from its right edge back to where the row's content
 * starts (the Filter box's edge). Set again whenever the row changes size (the column resized), and
 * on hover or focus, so it is never stale.
 */
function tipRoom(e: { currentTarget: HTMLElement }) {
  fitTips(e.currentTarget);
}
function fitTips(tools: HTMLElement) {
  const row = tools.parentElement;
  if (!row) return;
  const start =
    row.getBoundingClientRect().left + (parseFloat(getComputedStyle(row).paddingLeft) || 0);
  for (const b of tools.querySelectorAll<HTMLElement>(".files-tool")) {
    const room = b.getBoundingClientRect().right - start;
    b.style.setProperty("--tip-room", `${Math.max(0, Math.floor(room))}px`);
  }
}

/** Open a file: a picture in the picture viewer, anything else in a new tab. */
export async function openFile(path: string, name: string, type?: string) {
  const href = await fileHref(path);
  if (type === "picture") showPictures([{ src: href, name }], 0);
  else {
    const a = document.createElement("a");
    a.href = href;
    a.target = "_blank";
    a.rel = "noopener";
    a.click();
  }
}
