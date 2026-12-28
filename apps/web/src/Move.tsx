// Moving a note, shared by the Move box above a note and `move` in the command bar: the folders to
// pick from, the questions the move command asks first, and the news that a note moved, which the
// note page shows with Undo. All through `pompom note move` and `pompom folders`.
import { useEffect, useState } from "react";
import { CommandFailed, call } from "./api.ts";
import { countMark } from "./countSource.ts";
import { FolderIconBefore } from "./folderIcons.tsx";
import { markFollowed } from "./graphPick.ts";
import { forgetKept } from "./live/kept.ts";
import { newRowsGone } from "./live/newRowWatch.ts";
import {
  atNote,
  graphHref,
  leavePending,
  MOVE_ANSWERED,
  moveInPlace,
  notePageHref,
  parseRoute,
} from "./route.ts";

export interface Folders {
  folders: { path: string; notes: number }[];
  recent: string[];
  related: string[];
}

/** What a move is to do: where, under what name, and the questions already answered. */
export interface MoveTarget {
  folder: string;
  name?: string;
  privacy?: "accept";
  /** The token the privacy question gave: the answer holds only for the note as it was asked about. */
  confirm?: string;
  daily?: "accept";
  /** The hash of the version on screen: nothing moves if the note changed since. */
  expected?: string;
}

/** A question the move command asked, and the button that answers it. */
export interface MoveQuestion {
  message: string;
  answer: string;
  /** The move again, with this question answered. */
  next: MoveTarget;
}

export interface Moved {
  from: string;
  to: string;
  change: number;
  links: number;
  /** The move made the note private (into Private: nothing asked, the notice says so). */
  becamePrivate?: boolean;
}

/** A folder as people read it: the top of the vault has no path. */
export const folderLabel = (path: string) => path || "Top of the vault";

/** The vault's folders, and the likeliest ones for this note; reloaded when asked again. */
export function useFolders(note: string | undefined, active: boolean): Folders | undefined {
  const [data, setData] = useState<Folders>();
  useEffect(() => {
    if (!active) return;
    let live = true;
    call<Folders>("folders", note ? { note } : {}).then(
      (r) => live && setData(r),
      () => {},
    );
    return () => {
      live = false;
    };
  }, [note, active]);
  return data;
}

/** The folder a person typed: no slashes at either end. */
export const typedFolder = (text: string) => text.trim().replace(/^\/+|\/+$/g, "");

export type FolderRow =
  | { kind: "section"; label: string }
  | { kind: "folder"; path: string; notes?: number; here: boolean }
  | { kind: "new"; path: string };

/**
 * The rows to pick from. Nothing typed: Recent, Related, then every folder with the top of the
 * vault first. Something typed: the folders containing it, those starting with it first, and a last
 * row making a new folder when none is exactly it.
 */
export function folderRows(data: Folders | undefined, typed: string, here: string): FolderRow[] {
  const all = data?.folders ?? [];
  const count = new Map(all.map((f) => [f.path, f.notes]));
  const row = (path: string): FolderRow => ({
    kind: "folder",
    path,
    notes: count.get(path),
    here: path === here,
  });
  const q = typedFolder(typed).toLowerCase();
  if (!q) {
    const rows: FolderRow[] = [];
    if (data?.recent.length)
      rows.push({ kind: "section", label: "Recent" }, ...data.recent.map(row));
    if (data?.related.length)
      rows.push({ kind: "section", label: "Related" }, ...data.related.map(row));
    if (rows.length) rows.push({ kind: "section", label: "All folders" });
    return rows.concat(all.map((f) => row(f.path)));
  }
  const matches = all
    .filter((f) => f.path.toLowerCase().includes(q) || (f.path === "" && "top".startsWith(q)))
    .sort(
      (a, b) =>
        Number(!a.path.toLowerCase().startsWith(q)) - Number(!b.path.toLowerCase().startsWith(q)) ||
        a.path.localeCompare(b.path),
    )
    .map((f) => row(f.path));
  const exact = all.some((f) => f.path.toLowerCase() === q);
  return exact ? matches : [...matches, { kind: "new", path: typedFolder(typed) }];
}

/** The rows that can be picked, in order: the keys move among these. */
export const pickable = (rows: FolderRow[]) =>
  rows.filter((r): r is Exclude<FolderRow, { kind: "section" }> => r.kind !== "section");

/** The list of folders, in ink: moving a note is your own action. */
export function FolderRows({
  rows,
  active,
  onPick,
  onHover,
}: {
  rows: FolderRow[];
  active: number;
  onPick: (path: string) => void;
  onHover: (i: number) => void;
}) {
  let n = -1;
  return (
    <div className="folder-list" role="listbox" aria-label="Folders">
      {rows.map((r) => {
        if (r.kind === "section")
          return (
            <p key={`s:${r.label}`} className="folder-section">
              {r.label}
            </p>
          );
        n++;
        const i = n;
        return (
          <div
            key={`${r.kind}:${r.path}:${i}`}
            role="option"
            aria-selected={i === active}
            tabIndex={-1}
            className={`folder-row${i === active ? " active" : ""}${r.kind === "new" ? " new" : ""}`}
            // The box keeps the focus, so typing carries on.
            onMouseDown={(e) => e.preventDefault()}
            onMouseMove={() => onHover(i)}
            onClick={() => onPick(r.path)}
            onKeyDown={() => {}}
          >
            {r.kind === "new" ? (
              <span className="folder-row-name">New folder: {r.path}</span>
            ) : (
              <>
                <span className="folder-row-name">
                  <FolderIconBefore path={r.path} />
                  {folderLabel(r.path)}
                  {r.here ? <span className="folder-row-here"> · here</span> : null}
                </span>
                {r.notes !== undefined && r.path ? (
                  <span className="folder-row-count" {...countMark("move-folder-notes")}>
                    {r.notes} note{r.notes === 1 ? "" : "s"}
                  </span>
                ) : null}
              </>
            )}
          </div>
        );
      })}
    </div>
  );
}

/** The question a refused move asks, with the move that answers it; undefined for other errors. */
export function questionOf(e: unknown, target: MoveTarget): MoveQuestion | undefined {
  if (!(e instanceof CommandFailed)) return undefined;
  if (e.code === "privacy_change")
    return {
      message: e.message,
      answer:
        e.data.becomes === "private"
          ? "Move, and make it private"
          : "Move, and it is no longer private",
      next: {
        ...target,
        privacy: "accept",
        ...(e.data.token ? { confirm: e.data.token } : {}),
      },
    };
  if (e.code === "daily_change")
    return {
      message: e.message,
      answer: "Move it out of Daily",
      next: { ...target, daily: "accept" },
    };
  if (e.code === "name_taken" && e.data.name)
    return {
      message: e.message,
      answer: `Move as ${e.data.name}`,
      next: { ...target, name: e.data.name },
    };
  return undefined;
}

/** Save what is typed first, and hold the note still, while a move runs. */
export interface MoveHold {
  /** Save what is typed in the editor first; false if it could not be. */
  beforeChange?: () => Promise<boolean>;
  /** The move is over without moving the note. */
  afterChange?: () => void;
  /** As beforeChange, for one move: the release of that very hold, or false. Preferred. */
  begin?: () => Promise<false | (() => void)>;
}

/** The open note's hold, so a move from the command bar saves what is typed first, as Move does. */
const holds = new Map<string, MoveHold>();
export function useMoveHold(path: string, hold: { current: MoveHold | undefined }) {
  useEffect(() => {
    const h: MoveHold = {
      beforeChange: () => hold.current?.beforeChange?.() ?? Promise.resolve(true),
      afterChange: () => hold.current?.afterChange?.(),
      // The hold as it is when the move begins; its release stays bound to that hold.
      begin: () =>
        hold.current?.begin?.() ??
        (hold.current?.beforeChange?.() ?? Promise.resolve(true)).then((ok) => {
          if (!ok) return false as const;
          const after = hold.current?.afterChange;
          return () => after?.();
        }),
    };
    holds.set(path, h);
    return () => {
      if (holds.get(path) === h) holds.delete(path);
    };
  }, [path, hold]);
}
export const holdFor = (path: string): MoveHold => holds.get(path) ?? {};

/**
 * Move a note: the move, or the question to answer first. Other errors are thrown. What is typed
 * in the note is saved first; the hold ends here unless the note moved, when the page following it
 * ends it.
 */
export async function moveNote(
  path: string,
  target: MoveTarget,
  hold: MoveHold = holdFor(path),
): Promise<{ moved: Moved; release: () => void } | { question: MoveQuestion }> {
  // The hold for this move, and the release bound to it: a move answered late releases its own
  // hold only, never one a newer move took since.
  let release: () => void = () => {};
  if (hold.begin) {
    const got = await hold.begin();
    if (!got) throw new Error("Your latest edits could not be saved, so the note was not moved.");
    release = got;
  } else {
    if (hold.beforeChange && !(await hold.beforeChange()))
      throw new Error("Your latest edits could not be saved, so the note was not moved.");
    const after = hold.afterChange;
    release = () => after?.();
  }
  let r: Awaited<ReturnType<typeof moveOnly>>;
  try {
    r = await moveOnly(path, target);
  } catch (e) {
    release();
    throw e;
  }
  if ("question" in r) {
    release();
    return r;
  }
  return { moved: r.moved, release };
}

async function moveOnly(
  path: string,
  target: MoveTarget,
): Promise<{ moved: Moved } | { question: MoveQuestion }> {
  try {
    const r = await call<{
      from: string;
      to: string;
      change: number;
      updated: { links: number }[];
      becamePrivate?: string[];
    }>("note move", { note: path, ...target });
    // What Back keeps of the note's editor is for the path it left.
    forgetKept(r.from);
    return {
      moved: {
        from: r.from,
        to: r.to,
        change: r.change,
        links: r.updated.reduce((n, u) => n + u.links, 0),
        ...(r.becamePrivate?.includes(r.from) ? { becamePrivate: true } : {}),
      },
    };
  } catch (e) {
    const question = questionOf(e, target);
    if (question) return { question };
    throw e;
  }
}

const MOVED = "pompom-moved";

/** A note path as the vault compares names: composed the same way, and in either case. */
const noteKey = (path: string) => path.normalize("NFC").toLowerCase();

/** The note page on screen: the route it was opened by and the note that route found. */
let shown: { route: string; note: string } | undefined;

/** The note page says which note it shows, for the route it was opened by; undefined on leaving. */
export function showingNote(route: string, note: string | undefined) {
  shown = note === undefined ? undefined : { route: noteKey(route), note: noteKey(note) };
}

/** Whether the note at this path is the one on screen, under the address it was opened by. */
function onScreen(path: string): boolean {
  const here = parseRoute(location.hash);
  if (here.screen !== "note") return false;
  // The address is this very note: the page is showing it or about to, however far its loading
  // has got (a rename begun a moment after the note was opened is followed as well).
  if (noteKey(here.path) === noteKey(path)) return true;
  return shown !== undefined && noteKey(here.path) === shown.route && shown.note === noteKey(path);
}

/** Whether Today, or another day's page, is showing the note at this path as its day's note. */
function dayOnScreen(path: string): boolean {
  const here = parseRoute(location.hash);
  if (here.screen !== "home" && here.screen !== "day") return false;
  return shown !== undefined && shown.note === noteKey(path);
}

/** A move of the note on screen, being followed: its editor is kept, and takes the new path. */
let following: { from: string; to: string } | undefined;

/** Whether the page is moving to this path because the note on screen was moved there. */
export const followingTo = (path: string) =>
  following !== undefined && following.to === noteKey(path);

/** Whether the page is leaving this path because the note was moved away from it, to follow it. */
export const followingFrom = (path: string) =>
  following !== undefined && following.from === noteKey(path);

/** The move has been followed, or the page went elsewhere. */
export function endFollow() {
  following = undefined;
}

/** Moves answered after their note was left: their Undo waits for the note to be opened again. */
const waiting = new Map<string, Moved>();

/** A move of this note answered after it was left, to offer its Undo now; taken once. */
export function takeWaitingMove(path: string): Moved | undefined {
  const m = waiting.get(noteKey(path));
  waiting.delete(noteKey(path));
  return m;
}

/**
 * The page follows the open note to its new path after a rename made here or an undone move: its
 * editor stays (cursor, selection, undo), and if it is held it learns where the note went first,
 * so words typed meanwhile are saved there and the leave never waits on itself.
 */
export function followNote(from: string, to: string) {
  window.dispatchEvent(new CustomEvent(MOVE_ANSWERED, { detail: { from, to } }));
  following = { from: noteKey(from), to: noteKey(to) };
  // Pompom following its own move: drawn in place (docs/stale-page-plan.md, 3).
  moveInPlace(notePageHref(to));
  location.hash = notePageHref(to);
}

/**
 * The page follows its note, moved in another tab or by a command: as after a move made here, its
 * editor stays, with the cursor, the selection and its undo; the address is replaced, so Back does
 * not lead to where the note no longer is. Only with every word on the page saved.
 */
export function followMovedElsewhere(from: string, to: string) {
  window.dispatchEvent(new CustomEvent(MOVE_ANSWERED, { detail: { from, to } }));
  following = { from: noteKey(from), to: noteKey(to) };
  // The preview beside it and the words it marks stay, as the address has them now.
  const on = atNote(to, location.hash);
  moveInPlace(on);
  location.replace(on);
}

/**
 * Say that a note moved, so its page offers Undo, and follow it to where it is now: only while it
 * is still the note on screen. A move is answered after a moment; if another note was opened
 * meanwhile, the page stays there instead of being taken back, that note's page is not told it
 * moved (it would offer to undo a move that was not its own), the move's hold ends, and the Undo
 * waits for the moved note to be opened.
 */
export function announceMoved(m: Moved, release: () => void) {
  window.dispatchEvent(new CustomEvent<Moved>(MOVE_ANSWERED, { detail: m }));
  followOnGraph(m.from, m.to);
  // Not followed while the page is leaving the note (waiting for words typed during the move to be
  // saved where it went): the page goes where it was asked to.
  if (onScreen(m.from) && !leavePending()) {
    window.dispatchEvent(new CustomEvent<Moved>(MOVED, { detail: m }));
    // The page follows the note to its new path: the editor stays, with its cursor and its undo.
    following = { from: noteKey(m.from), to: noteKey(m.to) };
    moveInPlace(notePageHref(m.to));
    location.hash = notePageHref(m.to);
    return;
  }
  // A daily note moved from Today (its "…" menu, or its row in Files): the day has no note any more,
  // so the page goes to the note where it is now and offers its Undo there, rather than leaving an
  // empty day that reads as words lost (Claude review, 26 November 2026).
  if (dayOnScreen(m.from) && !leavePending()) {
    waiting.set(noteKey(m.to), m);
    // The day has no note now: a question about a new row begun in it would keep the page on nothing.
    newRowsGone();
    location.hash = notePageHref(m.to);
    release();
    return;
  }
  release();
  // The moved note already on screen (opened before the answer came): its Undo shows now.
  if (onScreen(m.to)) {
    window.dispatchEvent(new CustomEvent<Moved>(MOVED, { detail: m }));
    return;
  }
  waiting.set(noteKey(m.to), m);
}

/**
 * A move or rename undone from elsewhere than the note's own page (the Files panel's line): the
 * page follows the note back while it is the note on screen, with its editor, as after a rename;
 * otherwise the hold ends here. No Undo is offered for the undo, and a waiting Undo of the move
 * goes with it.
 */
export function announceUndone(m: Moved, release: () => void) {
  const back = { from: m.to, to: m.from };
  waiting.delete(noteKey(m.to));
  window.dispatchEvent(new CustomEvent(MOVE_ANSWERED, { detail: back }));
  followOnGraph(back.from, back.to);
  if (onScreen(back.from) && !leavePending()) {
    following = { from: noteKey(back.from), to: noteKey(back.to) };
    moveInPlace(notePageHref(back.to));
    location.hash = notePageHref(back.to);
    return;
  }
  release();
}

/**
 * The note selected on the Graph was renamed, moved or trashed (`to` null): the selection and the
 * address follow it, or the panel closes, without a new place in the browser's history.
 */
export function followOnGraph(from: string, to: string | null) {
  const here = parseRoute(location.hash);
  if (here.screen !== "graph" || !here.note || noteKey(here.note) !== noteKey(from)) return;
  if (to !== null) markFollowed(to);
  moveInPlace(to === null ? "#/graph" : graphHref(to));
  location.replace(to === null ? "#/graph" : graphHref(to));
}

/** The same for every note under a folder renamed, moved or trashed. */
export function followFolderOnGraph(folder: string, to: string | null) {
  const here = parseRoute(location.hash);
  const f = noteKey(folder);
  if (here.screen !== "graph" || !here.note || !noteKey(here.note).startsWith(`${f}/`)) return;
  followOnGraph(here.note, to === null ? null : to + here.note.slice(folder.length));
}

/** Hear that a note moved, wherever it was moved from. */
export function useMoved(on: (m: Moved) => void) {
  useEffect(() => {
    const hear = (e: Event) => on((e as CustomEvent<Moved>).detail);
    window.addEventListener(MOVED, hear);
    return () => window.removeEventListener(MOVED, hear);
  }, [on]);
}
