import { useEffect, useState } from "react";
import { parseRow } from "./citedRow.ts";
import { todayKey } from "./filesModel.ts";
import { openToBack, startedFrom } from "./live/reloadKeep.ts";
import { capWords } from "./peekWords.ts";
import { moveCounts } from "./staleMove.ts";

export type Route =
  /** Today and a day's page: `peek` is a note previewed in the side rail (17 November 2026). */
  | {
      screen: "home";
      at?: string;
      hl?: string[];
      pic?: string;
      row?: string;
      peek?: string;
      words?: string;
    }
  | {
      screen: "day";
      date: string;
      at?: string;
      hl?: string[];
      pic?: string;
      row?: string;
      peek?: string;
      words?: string;
    }
  | {
      screen: "note";
      path: string;
      at?: string;
      peek?: string;
      /** An Ask citation's words, lit in the peek (docs/ask-signature-plan.md, part B). */
      words?: string;
      hl?: string[];
      pic?: string;
      /**
       * A table's row an Ask citation rests on, and its cells cited (citedRow.ts): found and lit
       * in the note, or in its peek (docs/ask-tables-plan.md, step 3).
       */
      row?: string;
    }
  /**
   * A file opened from outside the vault (docs/markdown-reader-plan.md): the Note screen for it.
   * `file` is its name inside the grant, "" for a file grant's own file or a folder itself; `q`
   * searches an opened folder.
   */
  | {
      screen: "opened";
      grant: string;
      file: string;
      /** A folder below an opened folder, by its names inside the grant: its own page. */
      folder?: string;
      at?: string;
      q?: string;
    }
  /** The Dock menu's New note: a note made only once it is named (NewNotePage.tsx). */
  | { screen: "new" }
  /** `files`: its files shown at once, as the Files panel's row for the top's files asks. */
  | { screen: "folder"; path: string; files?: true }
  | { screen: "search"; q: string }
  | { screen: "graph"; note?: string }
  | { screen: "settings"; target?: string };

/** A daily note's path: `Daily/2026-10-20.md`. */
const DAILY_NOTE = /^Daily\/(\d{4}-\d{2}-\d{2})\.md$/;

const DAY_WORDS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const MONTH_WORDS = [
  "Jan",
  "Feb",
  "Mar",
  "Apr",
  "May",
  "Jun",
  "Jul",
  "Aug",
  "Sep",
  "Oct",
  "Nov",
  "Dec",
];

/**
 * A daily note's name, as its day: "Wed 21 Oct", with the year when it is not this one. Undefined
 * for any other path, and for a day that does not exist (31 February), which reads as written.
 */
export function dayName(path: string | null | undefined, now = new Date()): string | undefined {
  const day = path ? DAILY_NOTE.exec(path)?.[1] : undefined;
  if (!day) return undefined;
  const [year, month, date] = day.split("-").map(Number) as [number, number, number];
  const t = new Date(Date.UTC(year, month - 1, date));
  if (t.getUTCMonth() !== month - 1 || t.getUTCDate() !== date) return undefined;
  const words = `${DAY_WORDS[t.getUTCDay()]} ${date} ${MONTH_WORDS[month - 1]}`;
  return year === now.getFullYear() ? words : `${words} ${year}`;
}

/**
 * The day a link's target names, bare as `2026-12-23` or by its note's place in Daily, with or
 * without a heading's part; undefined for any other name and for a day that does not exist, as core
 * reads a daily note's path (tasks.ts, `dayOfPath`).
 */
export function dayOfLink(target: string): string | undefined {
  const name = target.replace(/#.*$/, "").trim();
  const day = /^(?:Daily\/)?(\d{4}-\d{2}-\d{2})(?:\.md)?$/.exec(name)?.[1];
  if (!day) return undefined;
  const [y, m, d] = day.split("-").map(Number) as [number, number, number];
  const t = new Date(Date.UTC(y, m - 1, d));
  const real = t.getUTCFullYear() === y && t.getUTCMonth() === m - 1 && t.getUTCDate() === d;
  return real ? day : undefined;
}

/**
 * A note as a sentence names it (Desk's consistency sweep, 22 November 2026): "today's note",
 * another day's as "Fri 20 Nov's note" (as To do's Later list says), any other by its name; never
 * a daily note's file name such as 2026-11-21.
 */
export function noteWords(path: string, now = new Date()): string {
  const day = dayName(path, now);
  if (day === undefined) return path.slice(path.lastIndexOf("/") + 1).replace(/\.md$/i, "");
  return path === `Daily/${todayKey(now)}.md` ? "today's note" : `${day}'s note`;
}

/** A cited row in an address, kept only when it names one that could be (citedRow.ts). */
function rowOf(params: URLSearchParams): string | undefined {
  const row = params.get("row");
  return row && parseRow(row) ? row : undefined;
}

/** Routes live in the hash, so every screen has an address and the server serves one page. */
export function parseRoute(hash: string): Route {
  const h = hash.replace(/^#/, "");
  const [path = "", query = ""] = h.split("?");
  const params = new URLSearchParams(query);
  if (path.startsWith("/note/")) {
    const note = path.slice("/note/".length).split("/").map(decodeURIComponent).join("/");
    const at = params.get("at");
    const peek = params.get("peek");
    // An Ask citation's words belong to a peek, and only to one.
    const words = peek ? capWords(params.get("words") ?? "") : "";
    const hl = params.getAll("hl").filter(Boolean).slice(0, 20);
    const pic = params.get("pic");
    const row = rowOf(params);
    return {
      screen: "note",
      path: note,
      ...(at ? { at } : {}),
      ...(peek ? { peek } : {}),
      ...(words ? { words } : {}),
      ...(hl.length ? { hl } : {}),
      ...(pic ? { pic } : {}),
      ...(row ? { row } : {}),
    };
  }
  const opened = /^\/opened\/([A-Za-z0-9_-]+)(?:\/(.*))?$/.exec(path);
  if (opened) {
    let file = "";
    // A trailing `/` names a folder below the grant's own: its page (outside files plan, step 0).
    const raw = opened[2] ?? "";
    const isFolder = raw.endsWith("/") && raw.length > 1;
    try {
      file = (isFolder ? raw.slice(0, -1) : raw).split("/").map(decodeURIComponent).join("/");
    } catch {
      return { screen: "home" };
    }
    const at = params.get("at");
    const q = params.get("q");
    return {
      screen: "opened",
      grant: opened[1] as string,
      ...(isFolder ? { file: "", folder: file } : { file }),
      ...(at ? { at } : {}),
      ...(q !== null ? { q } : {}),
    };
  }
  if (path === "/folder" || path.startsWith("/folder/")) {
    const folder = path.slice("/folder/".length).split("/").map(decodeURIComponent).join("/");
    return {
      screen: "folder",
      path: path === "/folder" ? "" : folder,
      ...(params.has("files") ? { files: true as const } : {}),
    };
  }
  // The address the Live Preview trial had: the note, which now opens ready to write in.
  if (path.startsWith("/live/")) {
    const note = path.slice("/live/".length).split("/").map(decodeURIComponent).join("/");
    return { screen: "note", path: note };
  }
  if (path === "/new") return { screen: "new" };
  if (path === "/search") return { screen: "search", q: params.get("q") ?? "" };
  if (path === "/graph") {
    const note = params.get("note");
    return note ? { screen: "graph", note } : { screen: "graph" };
  }
  if (path === "/settings") return { screen: "settings" };
  // One section or row of Settings (docs/settings-plan.md, section 8): its catalogue id.
  const setting = /^\/settings\/([a-z][a-z0-9-]*)$/.exec(path);
  if (setting) return { screen: "settings", target: setting[1] as string };
  // A place in a daily note, or the words a search found in it, travel with its day.
  const at = params.get("at");
  const hl = params.getAll("hl").filter(Boolean).slice(0, 20);
  const pic = params.get("pic");
  const row = rowOf(params);
  const peek = params.get("peek");
  const words = peek ? capWords(params.get("words") ?? "") : "";
  const place = {
    ...(at ? { at } : {}),
    ...(hl.length ? { hl } : {}),
    ...(pic ? { pic } : {}),
    ...(row ? { row } : {}),
    ...(peek ? { peek } : {}),
    ...(words ? { words } : {}),
  };
  const day = /^\/day\/(\d{4}-\d{2}-\d{2})$/.exec(path);
  if (day) return { screen: "day", date: day[1] as string, ...place };
  return { screen: "home", ...(path === "" || path === "/" ? place : {}) };
}

/**
 * The open note's path, for an action on it. An address that is a title or an alias names no path:
 * the page puts the note's own there as it shows it, and until then the name could lead to another
 * note (Codex, 12 December 2026).
 */
export function openNotePath(hash: string): string | undefined {
  const r = parseRoute(hash);
  return r.screen === "note" && /\.md$/i.test(r.path) ? r.path : undefined;
}

/** The name in the address that the note page could not open, while that page says so. */
let notOpened: string | undefined;
/** Set by the page that could not; taken back, as it reads again or leaves, only for its own name. */
export function nameNotOpened(name: string | undefined, was?: string) {
  if (name !== undefined || was === notOpened) notOpened = name;
}

/**
 * Whether a note is being opened by its title or an alias, its own path not in the address yet. A
 * page that found no note of that name, or could not read it, is not opening one.
 */
export function noteStillOpening(hash: string): boolean {
  const r = parseRoute(hash);
  return r.screen === "note" && !/\.md$/i.test(r.path) && r.path !== notOpened;
}

export function noteHref(path: string, at?: string, hl?: string[], pic?: string, row?: string) {
  // A daily note opens as its day, as Today shows it, a place in it or a search's words too (20 October 2026: a link to it opened the plain note page, which was confusing; 6 November: a
  // search result in one opened the plain page, titled by its file name).
  const day = DAILY_NOTE.exec(path)?.[1];
  if (day) return dayHref(day, at, hl, pic, row);
  return notePageHref(path, at, hl, pic, row);
}

/**
 * The note page's own address, a daily note's too: for what must stay on that page (a peek over
 * it, a note followed through a move with its cursor and undo).
 */
export function notePageHref(path: string, at?: string, hl?: string[], pic?: string, row?: string) {
  const params = new URLSearchParams();
  if (at) params.set("at", at);
  for (const w of hl ?? []) params.append("hl", w);
  // A picture whose words a search found: outlined where they are once the note opens.
  if (pic) params.set("pic", pic);
  // A table's row an Ask citation rests on: in view, its cited cells lit once drawn.
  if (row) params.set("row", row);
  const query = params.toString();
  return `#/note/${path.split("/").map(encodeURIComponent).join("/")}${query ? `?${query}` : ""}`;
}

/** The address `hash` at another note: its place, preview and marks kept. */
export function atNote(path: string, hash: string) {
  const query = hash.indexOf("?");
  return notePageHref(path) + (query < 0 ? "" : hash.slice(query));
}

/**
 * A note read beside the one open: `reading`'s page with `path` in its peek, and an Ask citation's
 * words to light there (docs/ask-signature-plan.md, part B).
 */
export function peekHref(reading: string, path: string, words?: string, row?: string) {
  const params = new URLSearchParams({ peek: path });
  if (words) params.set("words", capWords(words));
  // A table's row: its cells lit by their place in the row (docs/ask-tables-plan.md, step 3).
  if (row) params.set("row", row);
  return `${notePageHref(reading)}?${params.toString()}`;
}

/**
 * Where Preview of note `to` goes from the page shown now: beside the note in the side rail on the
 * Note screen, and on Today and a day's page above the To do card (17 November 2026), the page's
 * own place and marks kept; undefined where no preview can show (the Graph, a folder, Settings),
 * and, unless `same`, for the note already open, the day's own among them.
 */
export function previewHref(
  to: string,
  hash: string = location.hash,
  /** A link's Shift-click peeks at the note open too, as it always has; a menu's Preview does not. */
  same = false,
  /** An Ask citation's words, or its table's row, to light in the preview. */
  cite: { words?: string | undefined; row?: string | undefined } = {},
): string | undefined {
  const route = parseRoute(hash);
  if (route.screen !== "note" && route.screen !== "home" && route.screen !== "day")
    return undefined;
  if (!same && route.screen === "note" && route.path === to) return undefined;
  if (!same && route.screen === "home" && noteHref(to) === "#/") return undefined;
  if (!same && route.screen === "day" && DAILY_NOTE.exec(to)?.[1] === route.date) return undefined;
  const [hashPath = "", query = ""] = hash.split("?");
  // A note's old address holds no preview: its own does.
  const where =
    hashPath === "" || hashPath === "#" ? "#/" : hashPath.replace(/^#\/live\//, "#/note/");
  const params = new URLSearchParams(query);
  params.set("peek", to);
  // An Ask citation's words belong to the peek they were asked for, not to this one.
  params.delete("words");
  if (cite.words) params.set("words", capWords(cite.words));
  // Nor is a row the page itself was opened at, or the preview before it was asked for.
  params.delete("row");
  if (cite.row) params.set("row", cite.row);
  return `${where}?${params.toString()}`;
}

/** An opened file's address: `file` is its name inside the grant, "" for the grant itself. */
export function openedHref(grant: string, file = "", at?: string) {
  const name = file ? `/${file.split("/").map(encodeURIComponent).join("/")}` : "";
  return `#/opened/${encodeURIComponent(grant)}${name}${at ? `?at=${encodeURIComponent(at)}` : ""}`;
}

/** A folder below an opened folder: its own page, at the grant's id and its names inside it. */
export function openedFolderHref(grant: string, folder: string) {
  if (!folder) return openedHref(grant);
  return `#/opened/${encodeURIComponent(grant)}/${folder.split("/").map(encodeURIComponent).join("/")}/`;
}

/** A day's page: Today's own address for today, `#/day/…` for any other. */
export function dayHref(day: string, at?: string, hl?: string[], pic?: string, row?: string) {
  const now = new Date();
  const p = (n: number) => String(n).padStart(2, "0");
  const today = `${now.getFullYear()}-${p(now.getMonth() + 1)}-${p(now.getDate())}`;
  const params = new URLSearchParams();
  if (at) params.set("at", at);
  for (const w of hl ?? []) params.append("hl", w);
  if (pic) params.set("pic", pic);
  if (row) params.set("row", row);
  const query = params.toString();
  return `${day === today ? "#/" : `#/day/${day}`}${query ? `?${query}` : ""}`;
}

/**
 * The address of the day before (-1) or after (1) the one shown, from Today or a day's page; none
 * elsewhere. The command bar's "The day before" and "The day after" (7 December 2026: [ and ]
 * work only at rest, so the bar steps a day while writing too).
 */
export function dayStepHref(hash: string, by: -1 | 1): string | undefined {
  const r = parseRoute(hash);
  if (r.screen !== "day" && r.screen !== "home") return undefined;
  const p = (n: number) => String(n).padStart(2, "0");
  const ymd = (t: Date) => `${t.getFullYear()}-${p(t.getMonth() + 1)}-${p(t.getDate())}`;
  const from = r.screen === "day" ? r.date : ymd(new Date());
  const [y, m, d] = from.split("-").map(Number) as [number, number, number];
  return dayHref(ymd(new Date(y, m - 1, d + by)));
}

/** The words a search result matched in its passage, to mark in the note it opens. */
export function hitWords(p: { text: string; highlights: [number, number][] }): string[] {
  const words = p.highlights.map(([a, b]) => p.text.slice(a, b).trim()).filter(Boolean);
  return [...new Set(words.map((w) => w.toLowerCase()))].slice(0, 20);
}

/**
 * Asked before the address leaves the open note (docs/one-page-plan.md, section 4): the note's
 * editor waits for its save, or for a clash to be settled, and says false to stay.
 */
/** Asked before the page leaves `from` (the address shown now) for `to`. */
type Leaving = (to: Route, from: Route) => boolean | Promise<boolean>;
let leaving: Leaving | null = null;
/**
 * A move of a note was answered, wherever the page is: sent before the page follows it or not, so
 * an editor still holding that note (its leaving waits for words typed during the move) saves them
 * where the note is now.
 */
export const MOVE_ANSWERED = "pompom-move-answered";

/** Leaves waiting on the guard (its words being saved): the page must not follow a move meanwhile. */
let waitingLeaves = 0;
/** Whether a leave of the open note is waiting for the guard, so a move answered now is not followed. */
export const leavePending = () => waitingLeaves > 0;
const waitFor = async (answer: Promise<boolean>) => {
  waitingLeaves++;
  try {
    return await answer;
  } finally {
    waitingLeaves--;
  }
};

/** An address the guard has already let through, by `leaveTo`: not asked about again. */
let approved: string | null = null;
/**
 * Whether this change of address is the one `leaveTo` already let through; used up either way, so
 * an approval is never left over for a later change to the same address.
 */
export function takeApproved(hash: string): boolean {
  const was = approved === hash;
  approved = null;
  return was;
}
/**
 * An address Pompom changes to by itself (following a note it moved, the way home after a delete, an
 * agent's show) or one whose screen reads something handed over in memory beside the address: drawn
 * in place, never loaded afresh by a page behind its server (docs/stale-page-plan.md, 3).
 */
let inPlaceHash: string | null = null;
/** Until when that mark counts: a change that never came (the same address) leaves no mark behind. */
let inPlaceHashUntil = 0;
/**
 * Mark the next change to `hash` as made in place. Call it just before changing the address; before
 * `leaveTo`, which may wait for a save first, pass it `inPlace` instead.
 */
export function moveInPlace(hash: string) {
  inPlaceHash = hash;
  inPlaceHashUntil = Date.now() + 2000;
}
/**
 * The page shown without its preview: its own place and marks kept, so nothing in it moves. Not a
 * table's row it was opened at: its light went with the first key or press, the preview's own among
 * them (LiveEditor), and the row again would choose the table and scroll to it.
 */
export function withoutPreview(hash: string = location.hash): string {
  const [path = "", query = ""] = hash.split("?");
  const params = new URLSearchParams(query);
  for (const k of ["peek", "words", "row"]) params.delete(k);
  const rest = params.toString();
  return `${path === "" || path === "#" ? "#/" : path}${rest ? `?${rest}` : ""}`;
}

/** The address a preview is being closed to, until the page is drawn there. */
let closingTo: string | null = null;
/** Places left where a preview was closed: the same page as the place before each, so Back from one
 *  goes on past that place, and never seems to do nothing. */
const closedPreviews = new Set<number>();
/** Whether a step from place `from` to `to`, both the same page, goes on: Back over a closed preview. */
const skipsClosed = (to: number, from: number) => to < from && closedPreviews.has(from);
/**
 * Close the preview shown beside the page: in its own place in the history, so Back never opens it
 * again. The browser's own Back is not used, as it would put the page back where it was scrolled
 * when the preview was asked for. Not while another page is on its way: the address is its, and so is
 * the preview named there.
 */
export function closePreview() {
  if (!addressShown()) return;
  const alone = withoutPreview();
  if (alone === location.hash) return;
  closingTo = alone;
  location.replace(alone);
}

/** Until when the next change of address, whatever it is, is made in place. */
let inPlaceUntil = 0;
/**
 * Something is handed over in memory for the screen the next change of address opens (a note made
 * to be written in, words put into a note, a capture's note): that change is drawn in place, so
 * what was handed over is not lost to a load (docs/stale-page-plan.md, 2). Counts for a moment only.
 */
export function nextMoveInPlace(ms = 2000) {
  inPlaceUntil = Date.now() + ms;
}

/** Asked as a move to another screen is about to be drawn: true if the page loads it afresh. */
type MoveLoader = (m: {
  shown: string;
  back: boolean;
  drop: () => void;
  inPlace: () => void;
}) => boolean;
let loader: MoveLoader | null = null;
/** The page's own move-load (api.ts, moveLoad): set once as the app starts. */
export function loadOnMove(f: MoveLoader | null) {
  loader = f;
}
/** Moves on with each change of address: a leave asked for before a newer one is dropped. */
let changes = 0;
/** The address of the screen shown now, once the page has drawn one (`useRoute`). */
let shownHash: string | null = null;
/** Mark the address whose screen is shown: `useRoute` calls it as each screen is drawn. */
export function markShown(hash: string) {
  shownHash = hash;
}
export function guardLeaving(f: Leaving): () => void {
  leaving = f;
  return () => {
    if (leaving === f) leaving = null;
  };
}

/**
 * Go to an address from inside the app (a link followed in a note), asking the guard first, so a
 * leave it refuses never makes a place in the browser's history (Codex review). False if refused.
 * `inPlace`: Pompom's own change of address (see moveInPlace), marked only once the guard has let the
 * page go, so a slow save never outlasts the mark, and a leave refused leaves none behind.
 */
export async function leaveTo(hash: string, how?: { inPlace?: boolean }): Promise<boolean> {
  // Each request counts, the same address again included, which changes nothing in the page.
  const asked = ++changes;
  // Asked from the screen shown, not from the address: while an earlier move waits for the guard,
  // the address is already that move's, and the editor still shown would be judged by it (Codex's
  // review of rail-leave-guard, 7 December 2026).
  const from = parseRoute(shownHash ?? location.hash);
  const answer = leaving && hash !== location.hash ? leaving(parseRoute(hash), from) : true;
  if (answer !== true && !(await waitFor(Promise.resolve(answer)))) return false;
  // The page went somewhere else meanwhile, or was asked to: that is where it stays.
  if (changes !== asked) return false;
  // The address already in the bar: no change of address follows to use an approval up, so none is
  // left (a later change to it would skip the guard once; agy's trial review, 8 December 2026).
  approved = hash === location.hash ? null : hash;
  if (how?.inPlace && approved !== null) moveInPlace(hash);
  location.hash = hash;
  return true;
}

/**
 * Each place in the browser's history is marked the first time it is shown, so coming to one again
 * (Back, Forward) is told from going somewhere new.
 */
let entries = Date.now();
/** A move-load that came back to a place (Back, Forward) says so to the page it loads. */
let returned = startedFrom()?.back === true;
/** The mark of the place this page started on, read before anything is drawn. */
const startId = typeof history === "undefined" ? undefined : placeMark();
/** The mark of the place in the browser's history shown now, if it has one. */
function placeMark(): number | undefined {
  return (history.state as { pompom?: number } | null)?.pompom;
}
/**
 * Whether the place first drawn was come back to. The page waits for its fonts before it draws, and
 * Back pressed meanwhile changes the address with nothing listening yet: told by the place's mark,
 * which is then another than the page started on. Without this the note came back with no undo.
 */
export function firstReturned(
  said: boolean,
  start: number | undefined,
  entry: { id: number; back: boolean },
): boolean {
  if (entry.back) return entry.id !== start || said;
  // A new place, followed to before the first drawing.
  return start === undefined && said;
}
/** Mark the place shown now: its mark, and whether it had one already (come back to). */
function markEntry(): { id: number; back: boolean } {
  const was = placeMark();
  if (was !== undefined) return { id: was, back: true };
  const id = ++entries;
  history.replaceState({ ...(history.state ?? {}), pompom: id }, "");
  return { id, back: false };
}
/**
 * Whether the address in the bar is the one drawn: not while Back or Forward, which change it at
 * once, wait for the note being left.
 */
export const addressShown = () => shownHash === null || shownHash === location.hash;
/** The route of the screen shown, which a leave still waiting keeps from being the address's. */
export const shownRoute = () => parseRoute(shownHash ?? location.hash);
/** The address shown now was come back to, by Back or Forward, not followed anew. */
export const cameBack = () => returned;

export function useRoute(): Route {
  const [first] = useState(() => {
    // Known before any screen is drawn: Settings asks as it draws.
    const entry = markEntry();
    returned = firstReturned(returned, startId, entry);
    if (returned) openToBack();
    return { hash: location.hash, route: parseRoute(location.hash), id: entry.id };
  });
  const [route, setRoute] = useState(first.route);
  useEffect(() => {
    let shown = first.hash;
    markShown(shown);
    let shownId = first.id;
    /** The address the browser showed last, drawn or not. */
    let bar = location.hash;
    const run = () => {
      changes++;
      const hash = location.hash;
      bar = hash;
      const entry = markEntry();
      if (closingTo === hash && !entry.back) closedPreviews.add(entry.id);
      closingTo = null;
      // Marked in place for this change only: any later change is asked about afresh.
      const inPlace =
        (inPlaceHash === hash && Date.now() < inPlaceHashUntil) || Date.now() < inPlaceUntil;
      inPlaceHash = null;
      inPlaceUntil = 0;
      // Back where the page is already (after a leave refused below): nothing to do.
      if (hash === shown && entry.id === shownId) return;
      const next = parseRoute(hash);
      // Staying on the note: the browser goes back to the place it left, so its history is as it
      // was. A place come back to (Back, Forward) is undone by one step the other way; a new one
      // by Back, and Forward reaches it again.
      const undoMove = () => {
        if (entry.back) history.go(entry.id < shownId ? 1 : -1);
        else history.back();
      };
      const go = (fresh: boolean) => {
        // A page behind its server goes to another screen by a full load, the guard having let the
        // note go (docs/stale-page-plan.md, 1): nothing of the old code draws the new screen.
        if (
          fresh &&
          !inPlace &&
          loader &&
          moveCounts(parseRoute(shown), next, todayKey()) &&
          loader({
            shown,
            back: entry.back,
            // Writing on in the note left: the move is dropped and the address put back (7).
            drop: () => {
              if (location.hash !== hash) return;
              moveInPlace(shown);
              undoMove();
            },
            // A press elsewhere: the new screen drawn in place, the guard asked again first.
            inPlace: () => {
              if (location.hash !== hash) return;
              settle(!leaving || hash === shown ? true : leaving(next, parseRoute(shown)), false);
            },
          })
        )
          return;
        shown = hash;
        markShown(shown);
        shownId = entry.id;
        returned = entry.back;
        setRoute(next);
      };
      const settle = (answer: boolean | Promise<boolean>, fresh: boolean) => {
        // Nothing to wait for: in the same turn, as before there was a guard.
        if (answer === true) return go(fresh);
        void waitFor(Promise.resolve(answer)).then((ok) => {
          // Moved on again meanwhile: that address is the one that counts.
          if (location.hash !== hash) return;
          if (ok) return go(fresh);
          undoMove();
        });
      };
      const answer =
        takeApproved(hash) || !leaving || hash === shown ? true : leaving(next, parseRoute(shown));
      settle(answer, true);
    };
    // Back from where a preview was closed lands on the same address under it, which is no change of
    // address to the browser: told here, and on to the page before. Not when a refused leave comes
    // back to that place from another page.
    const stepped = () => {
      const from = bar;
      bar = location.hash;
      const id = placeMark();
      if (id === undefined || id === shownId || bar !== from || bar !== shown) return;
      const on = skipsClosed(id, shownId);
      shownId = id;
      if (on) history.back();
    };
    window.addEventListener("popstate", stepped);
    window.addEventListener("hashchange", run);
    // The address changed between the first drawing and now: its change was missed.
    if (location.hash !== shown) run();
    return () => {
      window.removeEventListener("popstate", stepped);
      window.removeEventListener("hashchange", run);
    };
  }, [first]);
  return route;
}

/** The Graph with a note chosen and brought to the middle. */
export function graphHref(note?: string) {
  return note ? `#/graph?note=${encodeURIComponent(note)}` : "#/graph";
}

/** A folder's page, on the Note screen. */
export function folderHref(path: string) {
  return `#/folder/${path.split("/").map(encodeURIComponent).join("/")}`;
}
