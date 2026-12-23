// Showing a place in Pompom's own tab (docs/markdown-reader-step3-plan.md, "Showing"): the server
// alone does it, for the terminal and for Open, through the control socket's `show` and `open`.
import type { DockLineReason } from "../capture/dock.ts";
import type { SignInAnswer } from "../platform/open-sign-in.ts";
import type { PlaceReason } from "./places.ts";

/** What is shown: an opened file or folder by its grant, or a note. */
export type Place = { grant: string; file?: string } | { note: string };

/**
 * How showing went: sent to an open tab, or a new tab opened signed in (no tab open, the last one
 * hidden, or a browser named), or not, with why, and the reason in fixed words.
 */
export type Shown =
  | {
      shown: "tab" | "new tab";
      /** Pompom installed as an app: its own window was brought forward, not a browser tab. */
      app?: true;
      /** Pompom's window came forward, but its page never connected to take the place (3.1). */
      placed?: false;
    }
  | { shown: false; why: string; reason: (SignInAnswer & { opened: false })["reason"] };

/** Where a show with no place lands: Today, or a new note made only once the user types (5.3). */
export type Landing = "today" | "new";

/**
 * The server's showing: `place` left out shows Pompom itself, or `land` there; `name` is the file's
 * name for the line a tab offers while the user writes; `browser` (a name from this computer's own list)
 * opens a new tab there.
 */
export type Show = (
  place?: Place,
  o?: { name?: string; browser?: string; land?: Landing },
) => Promise<Shown>;

/**
 * Something the tab the user used last is told in a quiet line, by kind alone: the page has the words.
 * "refused": a request from another program to open a file was refused past the panel limits;
 * "left out": Open was given more files at once than Pompom opens, and how many were left;
 * "why": a file or folder the user sent from Finder was refused, and the reason, from the fixed list;
 * "captured": files the user dropped on the Dock app went to Captures, how many (docs/dock-steps4-6-plan.md,
 * 4.4); "not captured": one of them was refused, and why, from the fixed list.
 */
export type TabNotice =
  | { kind: "refused" }
  | { kind: "left out"; count: number }
  | { kind: "why"; reason: PlaceReason }
  | { kind: "captured"; count: number }
  | { kind: "not captured"; reason: DockLineReason };
/**
 * Tell the tab the user used last, or the Dock app's window when the last show brought it forward; false
 * when no tab is open to tell. A notice with `next` is kept instead for the first tab opened from
 * now on that speaks (one of each kind, for a minute): the tab Pompom is about to open. One told
 * without `next` takes the place of one of its kind kept.
 */
export type Tell = (notice: TabNotice, o?: { next?: boolean }) => boolean;
