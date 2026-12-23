// A page left over from before an update loads afresh on its next move (docs/stale-page-plan.md):
// the rules of it that need nothing of the browser, kept apart from route.ts and api.ts so each is
// tested on its own. Which moves count (2), what the user's next act does to a load on its way
// (7), and one load per version (8).

import type { Route } from "./route.ts";

/** A note's path compared as the reload record compares it (reloadKeep.ts, takeReloaded). */
const samePath = (p: string) => p.normalize("NFC").toLowerCase();

/**
 * The screen an address shows, as one word: two addresses with the same screen differ only in what
 * changes in place (a place in the note, highlights, a peek, search words, the Graph's chosen note,
 * Settings' row). Today and the page of today's date are the same screen.
 */
export function screenOf(route: Route, today: string): string {
  switch (route.screen) {
    case "home":
      return `day:${today}`;
    case "day":
      return `day:${route.date}`;
    case "note":
      return `note:${samePath(route.path)}`;
    case "opened":
      return `opened:${route.grant}/${route.file}`;
    case "folder":
      return `folder:${route.path}`;
    default:
      // new, search, graph, settings: one screen each, whatever the rest of the address says.
      return route.screen;
  }
}

/** Whether a move from one address to another changes the screen, so a page behind loads afresh. */
export const moveCounts = (from: Route, to: Route, today: string): boolean =>
  screenOf(from, today) !== screenOf(to, today);

/**
 * The build a page behind is loading for (the target), and the one it already loaded for and is
 * still behind (tried): never a second load on a move for the same build (8). `target` undefined
 * is not known yet (a restart or a protocol change heard before a check answered).
 */
export interface Targets {
  target?: string;
  tried?: string;
  /** The target the reload this page started from was loading for, until the first check reads it. */
  startedFor?: string;
}

/** The record's own fields: what the page started from, kept from the old page. */
export function startTargets(record: { target?: unknown; tried?: unknown } | undefined): Targets {
  const t: Targets = {};
  if (typeof record?.tried === "string") t.tried = record.tried;
  if (typeof record?.target === "string") t.startedFor = record.target;
  return t;
}

/**
 * A check answered: `served` the entry Pompom serves now (null when it names none), `own` the
 * page's. The first check after a reload marks the served entry tried: the page is still behind it
 * (and the reload was for it, or did not know what it was for), or it is the page's own and the
 * reason may still stand (a protocol).
 */
export function heardServed(t: Targets, served: string | null, own: string | null): Targets {
  const behind = !!served && !!own && served !== own;
  const next: Targets = { ...t };
  if (t.startedFor !== undefined) {
    if (behind && (t.startedFor === served || t.startedFor === "unknown"))
      next.tried = served as string;
    // A page that loaded and is now on the entry served: that entry is tried all the same, so a
    // reason that survives the load (a protocol the server still says is higher, with no new
    // build) never loads on every move (Codex review). A newer build served later is a new
    // target, and loads.
    else if (!behind) next.tried = served ?? own ?? "unknown";
    delete next.startedFor;
  }
  if (behind) next.target = served as string;
  else delete next.target;
  return next;
}

/**
 * Whether a move may load now. A known target loads unless tried; an unknown one only when nothing
 * was tried in this tab yet, or before the first check has read where the page started from.
 */
export function mayLoadFor(t: Targets): boolean {
  if (t.startedFor !== undefined) return false;
  if (t.target === undefined) return t.tried === undefined;
  return t.target !== t.tried;
}

/** Keys that never give a load back pressed alone. */
const MODIFIERS = new Set(["Shift", "Meta", "Control", "Alt", "AltGraph", "CapsLock", "Fn", "OS"]);
/** A second press on the same link within this long is a double-click, not a new act. */
export const DOUBLE_PRESS_MS = 300;

/** What an act after a move-load started does to it (7). */
export type GiveBack = "ignore" | "drop" | "in place";

export interface Act {
  type: string;
  key?: string;
  code?: string;
  repeat?: boolean;
  /** A press: inside the note being left. */
  inNote?: boolean;
  /** A press: on the same link as the one before it, and how long after it. */
  sameLink?: boolean;
  sinceLastPress?: number;
  /** A key: one held down since before the load started (the key that made the move). */
  heldSinceStart?: boolean;
  /** The tab shown again. */
  shown?: boolean;
}

/**
 * The user's next act after a move started a load: writing on (a key, a paste, a composition, a
 * press in the note left) drops the move; a press elsewhere, or the tab shown again, draws the new
 * screen in place; a repeat, the starting key still held, a modifier alone and the second press of
 * a double-click change nothing.
 */
export function giveBackOf(a: Act): GiveBack {
  switch (a.type) {
    case "keydown":
      if (a.repeat || a.heldSinceStart || (a.key !== undefined && MODIFIERS.has(a.key)))
        return "ignore";
      return "drop";
    case "beforeinput":
    case "paste":
    case "compositionstart":
      return "drop";
    case "pointerdown":
      if (a.sameLink && (a.sinceLastPress ?? Number.POSITIVE_INFINITY) < DOUBLE_PRESS_MS)
        return "ignore";
      return a.inNote ? "drop" : "in place";
    case "visibilitychange":
      return a.shown ? "in place" : "ignore";
    default:
      return "ignore";
  }
}
