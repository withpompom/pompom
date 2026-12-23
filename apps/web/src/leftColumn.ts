// The left column's own state: which tab shows, whether the column is open, and its width. The last
// tab, the width and whether it is open beside the page are remembered in the browser; a column slid
// over a narrow window starts closed each time. The Graph keeps its own tab (Desk, Files or Map,
// whose tab is named View) and its own open or closed choice, apart from the Note's
// (docs/graph-column-plan.md); it has no Contents tab (29 November 2026), so a Contents
// remembered there reads as Map and Cmd-' does nothing on the Graph. Settings
// shows Contents alone, with an open choice of its own, leaving the Note's as it was
// (docs/settings-plan.md, section 2). With the At hand piece on, a fourth tab, At hand, sits between
// Files and Contents on the Note, Today and the Graph (docs/at-hand-tab-plan.md, section 5); a stored
// At hand tab reads as Files while the piece is off.
import { useSyncExternalStore } from "react";

export type Tab = "files" | "at-hand" | "contents" | "map";
/** The tabs with a key of their own; Map has none in 0.1. */
export type KeyTab = "files" | "contents";

/** The keys that open each tab: Cmd on a Mac, Ctrl elsewhere (chosen in docs/files-panel-plan.md). */
export const TAB_KEYS: Record<KeyTab, { key: string; label: string }> = {
  files: { key: "\\", label: "\\" },
  contents: { key: "'", label: "'" },
};

/**
 * The narrowest the column is, everywhere. On the Graph its three tabs (Desk, Files, View) take
 * about 135 px in IBM Plex at 500 with the column's padding of 28, so the last stays clear of the
 * resize edge at this width too: the Graph's own floor of 248 px, for four tabs (Stream C, Linux,
 * 11 November 2026), went with Contents there (29 November 2026). A browser check holds it.
 */
export const MIN_WIDTH = 200;
export const MAX_WIDTH = 480;
export const DEFAULT_WIDTH = 260;
/** On the Graph and Settings, at this window width and wider the column sits beside; narrower over. */
export const WIDE = 1280;
/**
 * Beside a note, the column sits beside while the page keeps this much: the note's card at the
 * narrowest that leaves its text 580 px (712), the side rail folded to its strip (44) with its gap
 * (16), the page's own margins (48), and a scrollbar where one takes room (16) (docs/layout-reveal-plan.md, step 1). The column narrows
 * first, to its least, then slides over the note; it comes back by itself as the window widens.
 */
export const PAGE_ROOM = 712 + 16 + 44 + 48 + 16;
/**
 * Wide enough for the column beside the note at its full measure: here the column opens by itself
 * until the user chooses otherwise (14 October 2026). Narrower, it waits to be asked, so the note is
 * never squeezed. Since the note's measure became 80ch (25 November 2026), the side rail at this
 * width folds to its strip while the column is open (RAIL_ROOM in Rail.tsx); kept at 1440 rather
 * than raised to about 1664, so the column still opens by itself on a 1440 to 1600 window
 * (decided 26 November 2026).
 */
export const ROOMY = 1440;
/**
 * On the Graph the column leaves the map at least this wide with a note's panel open: the window
 * less the panel (320), the gutters (50) and this.
 */
export const GRAPH_MAP_MIN = 560;
const GRAPH_TAKEN = 320 + 50 + GRAPH_MAP_MIN;

const KEY = {
  tab: "pompom.left.tab",
  open: "pompom.left.open",
  width: "pompom.left.width",
  graphTab: "pompom.left.graph.tab",
  graphOpen: "pompom.left.graph.open",
  settingsOpen: "pompom.left.settings.open",
  /** Set once Desk first has been shown after the update that made it first. */
  deskFirst: "pompom.left.desk-first",
};

function stored(name: string): string | null {
  try {
    return localStorage.getItem(name);
  } catch {
    return null;
  }
}
function keep(name: string, value: string) {
  try {
    localStorage.setItem(name, value);
  } catch {
    // No storage: the choice lasts until the page is closed.
  }
}

export const clampWidth = (w: number, max = MAX_WIDTH) =>
  Math.max(MIN_WIDTH, Math.min(max, Math.round(w)));

/** Where the column is: beside a note (Today, Note, a folder), on the Graph, or on Settings. */
export type Place = "page" | "graph" | "settings";

export interface LeftState {
  place: Place;
  /** The Note's tab, and the Graph's. */
  pageTab: Exclude<Tab, "map">;
  graphTab: Tab;
  /** Open beside the page, for a wide window: the Note's choice and the Graph's. */
  openWide: boolean;
  graphOpenWide: boolean;
  /** Settings' own choice: open by itself from 1,440 px until chosen otherwise. */
  settingsOpenWide: boolean;
  /** Open over the page, for a narrow one. */
  openOver: boolean;
  width: number;
  /** Beside the page (true) or over it (false), from the window's width and the place. */
  wide: boolean;
  /** The window's width. */
  innerW: number;
  /** The widest the column may be on the Graph in this window. */
  graphMax: number;
  /** Asked to take the focus into the column on the next render, by its key. */
  enter: number;
  /**
   * Whether the At hand piece is on: off, its tab is not there and a stored one reads as Files;
   * undefined until the server has said, when a stored At hand is kept (never Files drawn first).
   */
  atHand: boolean | undefined;
}

const innerNow = () => (typeof innerWidth === "number" ? innerWidth : 1440);
/** Whether the column sits beside here: by the room left for the note, or on the Graph and Settings by 1,280 px. */
const wideOf = (s: { place: Place; innerW: number }) =>
  s.place === "page" ? s.innerW >= MIN_WIDTH + PAGE_ROOM : s.innerW >= WIDE;
const graphMaxNow = () =>
  typeof innerWidth === "number" ? clampWidth(innerWidth - GRAPH_TAKEN) : MAX_WIDTH;
const placeOf = (hash: string): Place =>
  /^#?\/graph(?:\?|$)/.test(hash)
    ? "graph"
    : /^#?\/settings(?:\/|\?|$)/.test(hash)
      ? "settings"
      : "page";

const storedTab = stored(KEY.graphTab);
// Desk first, once (17 November 2026: "b"): on the first load after Desk became the first tab,
// the column opens on Desk whatever tab was remembered; from then on the tab chosen is remembered.
const deskFirstShown = stored(KEY.deskFirst) === "1";
if (!deskFirstShown) {
  keep(KEY.deskFirst, "1");
  // Desk stays until another tab is chosen, so the next load does not go back on its own.
  if (stored(KEY.tab) !== null) keep(KEY.tab, "at-hand");
}
const storedPageTab = deskFirstShown ? stored(KEY.tab) : null;
let state: LeftState = {
  place: typeof location === "undefined" ? "page" : placeOf(location.hash),
  // Someone who never chose a tab opens on Desk (17 November 2026); a remembered tab stays,
  // after Desk first was shown once.
  pageTab:
    storedPageTab === "contents" || storedPageTab === "files" || storedPageTab === "at-hand"
      ? storedPageTab
      : "at-hand",
  graphTab: storedTab === "files" || storedTab === "at-hand" ? storedTab : "map",
  // The user's own choice, once made, is kept; until then, open where there is room for it.
  openWide:
    stored(KEY.open) === "1" ||
    (stored(KEY.open) !== "0" &&
      (typeof matchMedia === "function" ? matchMedia(`(min-width: ${ROOMY}px)`).matches : true)),
  // On the Graph, open on Map at every width from 1,280 px the first time (18 October 2026).
  graphOpenWide: stored(KEY.graphOpen) !== "0",
  settingsOpenWide:
    stored(KEY.settingsOpen) === "1" ||
    (stored(KEY.settingsOpen) !== "0" &&
      (typeof matchMedia === "function" ? matchMedia(`(min-width: ${ROOMY}px)`).matches : true)),
  openOver: false,
  width: clampWidth(Number(stored(KEY.width)) || DEFAULT_WIDTH),
  wide: true,
  innerW: innerNow(),
  graphMax: graphMaxNow(),
  enter: 0,
  atHand: undefined,
};
const listeners = new Set<() => void>();
state.wide = wideOf(state);
function set(next: Partial<LeftState>) {
  const merged = { ...state, ...next };
  state = { ...merged, wide: wideOf(merged) };
  for (const l of listeners) l();
}
if (typeof window !== "undefined")
  window.addEventListener("resize", () => {
    const innerW = innerNow();
    const graphMax = graphMaxNow();
    // Only a width that changes where the column sits, or how wide it may be, draws again.
    const fit = (w: number) =>
      `${wideOf({ place: "page", innerW: w })} ${w >= WIDE} ${clampWidth(w - PAGE_ROOM)}`;
    if (fit(innerW) !== fit(state.innerW) || graphMax !== state.graphMax) set({ innerW, graphMax });
  });

const onGraph = (s: LeftState = state) => s.place === "graph";
const onSettings = (s: LeftState = state) => s.place === "settings";
export const tabOf = (s: LeftState = state): Tab => {
  const tab = onSettings(s)
    ? "contents"
    : onGraph(s)
      ? s.graphTab === "contents"
        ? "map"
        : s.graphTab
      : s.pageTab;
  return tab === "at-hand" && s.atHand === false ? "files" : tab;
};
export const isOpen = (s: LeftState = state) =>
  s.wide
    ? onGraph(s)
      ? s.graphOpenWide
      : onSettings(s)
        ? s.settingsOpenWide
        : s.openWide
    : s.openOver;
/**
 * The widest the column may be here: on the Graph by its map; beside a note, by the room the note
 * needs, so the column narrows before it slides over.
 */
export const maxWidth = (s: LeftState = state) =>
  onGraph(s) ? s.graphMax : s.place === "page" ? clampWidth(s.innerW - PAGE_ROOM) : MAX_WIDTH;
const widthOf = (s: LeftState) => Math.max(MIN_WIDTH, Math.min(s.width, maxWidth(s)));

export interface Left extends LeftState {
  /** The tab showing here. */
  tab: Tab;
  open: boolean;
  /** The width shown here: the Graph's cap may make it narrower than the one kept. */
  width: number;
  graph: boolean;
  settings: boolean;
}

const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => listeners.delete(l);
};
const view = (s: LeftState): Left => ({
  ...s,
  tab: tabOf(s),
  open: isOpen(s),
  width: widthOf(s),
  graph: onGraph(s),
  settings: onSettings(s),
});

/** The column as it is now, outside React (tests). */
export const leftNow = (): Left => view(state);

export function useLeft(): Left {
  return view(useSyncExternalStore(subscribe, () => state));
}

/**
 * One value of the column's state, such as whether it is open: the component draws again only
 * when that value changes, never for each step of a drag of the column's edge. The value must be
 * a string, a number or a boolean.
 */
export function useLeftFor<T extends string | number | boolean>(pick: (l: Left) => T): T {
  return useSyncExternalStore(subscribe, () => pick(view(state)));
}

/** Say whether the At hand piece is on, so its tab shows (docs/at-hand-tab-plan.md, section 5). */
export function setAtHandPiece(on: boolean) {
  if (state.atHand !== on) set({ atHand: on });
}

/** Say which screen the column is on; the Graph keeps its own tab and open choice. */
export function setPlace(place: Place) {
  if (state.place !== place) set({ place });
}

/**
 * The Graph reached from the top bar opens on Map, its own controls, whatever tab was last shown
 * there (19 October 2026); reached another way (Back, an address, a folder shown on the map),
 * it keeps the tab it had. Its open choice is kept either way.
 */
export function arriveOnGraph() {
  keep(KEY.graphTab, "map");
  set({ graphTab: "map" });
}

export function setOpen(open: boolean) {
  if (!state.wide) set({ openOver: open });
  else if (onSettings()) {
    keep(KEY.settingsOpen, open ? "1" : "0");
    set({ settingsOpenWide: open });
  } else if (onGraph()) {
    keep(KEY.graphOpen, open ? "1" : "0");
    set({ graphOpenWide: open });
  } else {
    keep(KEY.open, open ? "1" : "0");
    set({ openWide: open });
  }
}

function tabFields(tab: Tab): Partial<LeftState> {
  // Settings has Contents alone, and leaves the Note's tab as it was.
  if (onSettings()) return {};
  if (onGraph()) {
    // The Graph has no Contents tab.
    if (tab === "contents") return {};
    keep(KEY.graphTab, tab);
    return { graphTab: tab };
  }
  // Map is the Graph's own: the Note's column never shows it.
  if (tab === "map") return {};
  keep(KEY.tab, tab);
  return { pageTab: tab };
}

export function setTab(tab: Tab) {
  set(tabFields(tab));
}

/** Show one tab, opening the column if it is closed; `enter` also takes the focus into it. */
export function showTab(tab: Tab, enter = false) {
  const fields = tabFields(tab);
  if (state.wide) keep(onGraph() ? KEY.graphOpen : onSettings() ? KEY.settingsOpen : KEY.open, "1");
  set({
    ...fields,
    ...(state.wide
      ? onGraph()
        ? { graphOpenWide: true }
        : onSettings()
          ? { settingsOpenWide: true }
          : { openWide: true }
      : { openOver: true }),
    ...(enter ? { enter: state.enter + 1 } : {}),
  });
}

export function setWidth(width: number) {
  const max = maxWidth();
  const w = clampWidth(width, max);
  // At the Graph's cap, a width kept above it (the Note's) stays: only a narrower one is a choice.
  if (w === max && max < MAX_WIDTH && state.width >= max) return;
  keep(KEY.width, String(w));
  set({ width: w });
}

/** A drag of the column's edge under way: the Graph waits for its end to fit the map again. */
let resizing = false;
export const isResizing = () => resizing;
export const COLUMN_RESIZED = "pompom-column-resized";
export function setResizing(on: boolean) {
  resizing = on;
  if (!on && typeof window !== "undefined") window.dispatchEvent(new Event(COLUMN_RESIZED));
}

/** A narrow window's column closes when a note opens. */
export function closeOver() {
  if (!state.wide && state.openOver) set({ openOver: false });
}

/** Whether a key event is one of the column's own keys, and which tab it names. */
export function tabForKey(e: KeyboardEvent): KeyTab | undefined {
  if (!(e.metaKey || e.ctrlKey) || e.altKey || e.shiftKey || e.isComposing) return undefined;
  if (e.metaKey && e.ctrlKey) return undefined;
  if (e.key === TAB_KEYS.files.key) return "files";
  if (e.key === TAB_KEYS.contents.key) return "contents";
  return undefined;
}

/**
 * What a column key does here. On the Note, each key shows its tab and takes the focus in. With the
 * Desk piece on, Cmd-\ lands on Desk first and the next press goes on to Files, the one after back
 * to Desk; from the editor with Files showing it takes the focus into the tree (17 November
 * 2026; docs/at-hand-tab-plan.md, section 5). With the piece off it is Files' key alone. On the Graph, Cmd-\ shows or hides the
 * column at the Graph's own tab, and Cmd-' does nothing, since the Graph has no Contents
 * (docs/graph-column-plan.md).
 */
export function pressTabKey(
  tab: KeyTab,
  /** Where the focus is: in Files' tree, elsewhere in the column, or outside it (the editor). */
  focusIn: "files" | "column" | null,
): "shown" | "hidden" | "none" {
  // Settings has no Files: Cmd-\ shows or hides its Contents, Cmd-' goes into it.
  if (onSettings() && tab === "files") {
    if (isOpen()) {
      setOpen(false);
      return "hidden";
    }
    showTab("contents", true);
    return "shown";
  }
  if (onGraph() && tab === "contents") return "none";
  if (onGraph() && tab === "files") {
    if (isOpen()) {
      setOpen(false);
      return "hidden";
    }
    showTab(state.graphTab, true);
    return "shown";
  }
  // Desk first, then Files (17 November 2026). The key shows Desk and takes the focus in;
  // pressed with the focus in Desk it goes on to Files, and in Files' tree back to Desk. With Files
  // or Desk already showing, from the editor it takes the focus into the one showing, as it always
  // did for Files. With Desk's piece off it is Files' key alone, as before.
  if (tab === "files" && state.atHand !== false) {
    const showing = isOpen() ? tabOf() : null;
    // In the column with Desk showing (a row, or the column itself while Desk is empty or drawing)
    // counts as in Desk, so the next press always reaches Files.
    const next =
      focusIn === "files"
        ? "at-hand"
        : focusIn === "column" && showing === "at-hand"
          ? "files"
          : showing === "files"
            ? "files"
            : "at-hand";
    showTab(next, true);
    return "shown";
  }
  showTab(tab, true);
  return "shown";
}

/** The modifier's name on this system, for tooltips. */
export const modName = () =>
  typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform) ? "Cmd" : "Ctrl";

/** Whether this tab is showing now, the column open. */
export const tabInView = (tab: Tab) => isOpen() && tabOf() === tab;
