// What an update reload keeps (docs/update-reload-plan.md): when Pompom moves to a new version
// under an open page, the page reloads while its tab is hidden, and the note being written in comes
// back with its undo history, as Back brings a note back. One record in this tab's sessionStorage,
// written in the tick that reloads and read and deleted as the new page starts, whatever it shows.
// Private notes too: the page's own storage in this browser counts as Pompom's own screen (2 November 2026), as unsaved drafts already do. Back's list comes
// over as well, each entry still checked against the note's privacy and file when it is taken.
import { type Kept, keepable, keepState, keptEntries, now } from "./kept.ts";

const KEY = "pompom.reload";

/** A note's editor as the reload left it. */
export interface ReloadEntry {
  path: string;
  kept: Kept;
  /** The page's route then: only the editor of the same route takes it as its own. */
  route?: string;
}

/**
 * What a record says beside the editors (docs/stale-page-plan.md, 4, 8 and 11): the build the reload
 * was loading for ("unknown" when not known yet), the one this tab already loaded for and is still
 * behind, whether the move that loaded came back to a place (Back, Forward), and whether the page
 * was left by navigation rather than reloaded by Pompom.
 */
export interface ReloadMeta {
  target?: string;
  tried?: string;
  back?: boolean;
  nav?: boolean;
}

/** Only what Back would keep, of the right shape: anything else is dropped. */
function isKept(k: unknown): k is Kept {
  const o = k as Partial<Kept> | null;
  if (!o || typeof o !== "object") return false;
  const p = o.place as Record<string, unknown> | null | undefined;
  const placeOk =
    p === null ||
    (!!p &&
      typeof p === "object" &&
      ["from", "to", "line", "offset"].every((n) => Number.isFinite(p[n])));
  return (
    !!o.json &&
    typeof o.json === "object" &&
    typeof o.text === "string" &&
    typeof o.hash === "string" &&
    typeof o.writing === "boolean" &&
    typeof o.private === "boolean" &&
    placeOk
  );
}

/**
 * Write the record for a reload: Back's list (oldest first, so the new page keeps its order) and the
 * editors open now, each with its route. If that does not fit (the tab's storage holds about 5 MB),
 * the open editors alone. False if even that could not be written: the reload then waits, since a
 * failed write never costs the open note its undo.
 */
export function writeReload(open: ReloadEntry[], meta: ReloadMeta = {}): boolean {
  const back = keptEntries().map(([path, kept]) => ({ path, kept }));
  // Back's oldest notes left out one by one while it does not fit: they come back with their cursor
  // and place (resume.ts) but not their undo.
  for (let from = 0; from <= back.length; from++)
    try {
      sessionStorage.setItem(
        KEY,
        JSON.stringify({ v: 1, ...meta, entries: [...back.slice(from), ...open] }),
      );
      written = true;
      return true;
    } catch {
      dropReload();
    }
  return false;
}

/** Where an offset in `was` lands in `now`: kept before and after the changed stretch, else its edge. */
export function mapOffset(was: string, now: string, pos: number): number {
  let start = 0;
  const most = Math.min(was.length, now.length);
  while (start < most && was.charCodeAt(start) === now.charCodeAt(start)) start++;
  let end = 0;
  while (
    end < most - start &&
    was.charCodeAt(was.length - 1 - end) === now.charCodeAt(now.length - 1 - end)
  )
    end++;
  if (pos <= start) return Math.min(pos, now.length);
  if (pos >= was.length - end)
    return Math.max(0, Math.min(now.length, pos + now.length - was.length));
  // Inside what changed: its start in the new text.
  return start;
}

/**
 * A kept editor carried onto the file as it is now: the same selection and place where the text
 * around them is unchanged, and no state to resume (its text and hash stay the old ones, so the
 * undo history, made for the old text, is never laid over the new).
 */
export function carriedOnto(k: Kept, now: string): Kept {
  const at = (n: unknown) =>
    typeof n === "number" && Number.isFinite(n) ? mapOffset(k.text, now, n) : 0;
  const sel = (
    k.json as { selection?: { ranges?: { anchor?: unknown; head?: unknown }[]; main?: unknown } }
  ).selection;
  const ranges = Array.isArray(sel?.ranges)
    ? sel.ranges.map((r) => ({ anchor: at(r?.anchor), head: at(r?.head) }))
    : [{ anchor: 0, head: 0 }];
  const main = typeof sel?.main === "number" && sel.main < ranges.length ? sel.main : 0;
  return {
    ...k,
    json: { selection: { ranges, main } },
    place: k.place ? { ...k.place, from: at(k.place.from), to: at(k.place.to) } : null,
  };
}

/** A record was written in this page's life and not dropped: a `pagehide` never replaces it. */
let written = false;

/** The record, gone: the reload did not happen after all. */
export function dropReload() {
  written = false;
  try {
    sessionStorage.removeItem(KEY);
  } catch {
    // Nothing kept there to drop.
  }
}

/** The open editor's entry, taken by the first editor of its route and path. */
let open: ReloadEntry | undefined;
/** Whether this page started from an update reload that kept anything. */
let reloaded = false;
/** What the record this page started from said beside its editors. */
let startedMeta: ReloadMeta | undefined;

/** Read once as the page starts: the open note waits for its editor, any other goes to Back's list. */
export function takeReloadRecord(route: string = location.hash) {
  let raw: string | null = null;
  try {
    raw = sessionStorage.getItem(KEY);
    sessionStorage.removeItem(KEY);
  } catch {
    return;
  }
  if (!raw) return;
  let said: unknown;
  try {
    said = JSON.parse(raw);
  } catch {
    return;
  }
  const record = said as { v?: unknown; entries?: unknown } | null;
  if (!record || typeof record !== "object" || record.v !== 1 || !Array.isArray(record.entries))
    return;
  const r = record as Record<string, unknown>;
  startedMeta = {
    ...(typeof r.target === "string" ? { target: r.target } : {}),
    ...(typeof r.tried === "string" ? { tried: r.tried } : {}),
    // Left by navigation (a Back that loaded a whole document, say): come back to when the browser
    // says it moved through its history. A move-load says so itself.
    ...(r.back === true || (r.nav === true && navigatedBack()) ? { back: true } : {}),
  };
  const entries = record.entries;
  for (const e of entries as Partial<ReloadEntry>[]) {
    if (!e || typeof e.path !== "string" || !isKept(e.kept)) continue;
    reloaded = true;
    // Come back to by Back or Forward, the page's editors take what Back keeps, not the reload's
    // own entry: the note open as the page was left goes to Back's list too (Codex recheck).
    if (typeof e.route === "string" && e.route === route && startedMeta.back !== true)
      open = e as ReloadEntry;
    else keepState(e.path, e.kept, now());
  }
}

/** The kept editor for the note this page opened on after an update reload, taken once. */
export function takeReloaded(path: string, route: string = location.hash): Kept | undefined {
  const e = open;
  if (!e) return undefined;
  // Asked once, by the first editor to open: if that is not its note (the day turned over, say),
  // it goes to Back's list rather than waiting for a later visit to surprise.
  open = undefined;
  const same = (p: string) => p.normalize("NFC").toLowerCase();
  if (e.route === route && same(e.path) === same(path)) return e.kept;
  keepState(e.path, e.kept, now());
  return undefined;
}

/**
 * The open editor's entry to Back's list: the page went back to another place before it had drawn
 * the one it was left on, so no editor of this screen takes it, and Forward to it finds it there.
 */
export function openToBack() {
  if (!open) return;
  keepState(open.path, open.kept, now());
  open = undefined;
}

/** Whether this page came from an update reload. */
export const cameFromReload = () => reloaded;

/** What the record this page started from said beside its editors; undefined if none. */
export const startedFrom = (): ReloadMeta | undefined => startedMeta;

/** This page was reached by Back or Forward, as the browser tells it. */
function navigatedBack(): boolean {
  try {
    const nav = performance.getEntriesByType("navigation")[0] as
      | PerformanceNavigationTiming
      | undefined;
    return nav?.type === "back_forward";
  } catch {
    return false;
  }
}

/**
 * A page left by navigation keeps Back's list for the page that follows, in case the browser loads
 * that one as a whole document (a Back across a reload does, docs/stale-page-plan.md, 11): written through the
 * same writer as a reload, and never over a record a reload of this unload has written (a move-load
 * fires `pagehide` too), which already holds Back's list. `meta` gives what this page knows of its
 * build, so the next page keeps it.
 */
export function keepOnLeave(meta: () => ReloadMeta, when: () => boolean) {
  window.addEventListener("pagehide", (e) => {
    // Kept whole by the browser (its back-forward cache): it comes back as it was, with nothing to
    // take, so nothing is written. Only a page that came from a reload or waits for one: a Back
    // across a reload loads the whole page, and nothing else needs the record.
    if (e.persisted || written || !when()) return;
    // The editors open now too, as they would be kept on leaving them (a document unloading never
    // closes them), so Forward to this note across the documents brings its undo back (Codex review).
    // Each checked as closing it checks: nothing of a note renamed, moved or binned since its
    // editor opened (Codex recheck).
    const open = [...leaving.values()].flatMap((f) => {
      const left = f();
      return left && keepable(left.entry.path, left.openedAt) ? [left.entry] : [];
    });
    if (keptEntries().length === 0 && open.length === 0) return;
    writeReload(open, { ...meta(), nav: true });
  });
}

/**
 * Each open editor's entry as Back would keep it, with when that editor opened (`now`), or
 * undefined while it would keep none.
 */
type Leaving = () => { entry: ReloadEntry; openedAt: number } | undefined;
const leaving = new Map<string, Leaving>();
/** An editor joins the record of a page left by navigation as it opens, and leaves it as it closes. */
export function keepOpenOnLeave(editor: string, entry: Leaving | undefined) {
  if (entry) leaving.set(editor, entry);
  else leaving.delete(editor);
}

if (typeof window !== "undefined" && typeof sessionStorage !== "undefined") takeReloadRecord();
