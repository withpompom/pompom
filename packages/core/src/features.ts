// The preview's optional pieces, and which are on (docs/preview-additions-plan.md, "The switch" and
// appendix B). A piece the build marks cut is off whatever this machine says; otherwise this
// machine's own `features` entry in its config.json, set by `pompom features on|off`; otherwise the
// build's default. Never a vault file: a synced vault must not turn a friend's pieces on (rule 2).
// Read when Pompom starts: a change takes effect on the next start.
import { readMachineConfig } from "./commands/config.ts";

/** The pieces, by the names `pompom features` takes. */
export const PIECES = [
  "code-and-pictures",
  "emoji",
  "spelling",
  "clipper",
  "capture",
  "night-filing",
  "related-notes",
  "tables",
  "repeating-tasks",
  "ask-followups",
  "trash",
  "opened-files",
  "at-hand",
  "chatbot-bridge",
  "link-titles",
  "search-meaning",
  "list-writing",
  "links-drawn",
  "graph-print",
  "filing-meaning",
  "drop-folder",
  "note-files",
  "dock-app",
  "find-replace",
  "examples",
  "examples-remove",
] as const;
export type Piece = (typeof PIECES)[number];

export interface PieceInfo {
  /** What it is, in plain words. */
  label: string;
  /** On in this build unless this machine says otherwise. */
  default: boolean;
  /** Taken out of this build: off whatever this machine says. */
  cut: boolean;
}

/**
 * This build's pieces, every one on by default: the user makes and uploads a friends' package only once
 * its new pieces have passed his try (25 October 2026), so the upload is the gate. A piece found
 * wanting is cut here, or its default turned off, before that package is made. Spell check is in 0.1
 * unconditionally (24 October 2026), never cut, its switch only a way to turn it off quickly.
 */
export const BUILD: Record<Piece, PieceInfo> = {
  "code-and-pictures": { label: "Code, pictures and maths", default: true, cut: false },
  emoji: { label: "Emoji", default: true, cut: false },
  spelling: { label: "Spell check and word completion", default: true, cut: false },
  clipper: { label: "Clip this page, with its private check", default: true, cut: false },
  capture: { label: "Captures waiting for you to keep or let go", default: true, cut: false },
  "night-filing": { label: "Echoes", default: true, cut: false },
  "related-notes": { label: "Related notes", default: true, cut: false },
  tables: { label: "Table editing", default: true, cut: false },
  "repeating-tasks": { label: "Repeating tasks", default: true, cut: false },
  "ask-followups": { label: "Follow-up questions in Ask Pompom", default: true, cut: false },
  trash: { label: "The trash's search and preview", default: true, cut: false },
  "opened-files": { label: "Any Markdown file, opened where it is", default: true, cut: false },
  "at-hand": { label: "At hand: what you are likely to want next", default: true, cut: false },
  "link-titles": { label: "Page titles and site icons for links", default: true, cut: false },
  // Its own piece, independent of Related notes (docs/search-by-meaning-plan.md, section 4).
  "search-meaning": { label: "Search by meaning", default: true, cut: false },
  // Print this view: the Graph on paper, every name showing (docs/graph-print-plan.md).
  "graph-print": { label: "Print the graph, every name on the page", default: true, cut: false },
  // Filing by meaning's Maybes (docs/filing-meaning-plan.md): on by default from alpha.30 (24
  // November 2026, through Desk: "yes, build alpha.30 with it on", for friends' early feedback; the user's
  // own check runs alongside); the meaning reader embeds a day's passages only while it is on.
  "filing-meaning": {
    label: "Filing suggestions by meaning, marked Maybe",
    default: true,
    cut: false,
  },
  "chatbot-bridge": {
    label: "Your other AI tools: copy for and save from",
    default: true,
    cut: false,
  },
  "list-writing": { label: "Writing in lists", default: true, cut: false },
  // Links stay drawn while writing (docs/links-drawn-plan.md, card X: a setting, on by default).
  "links-drawn": { label: "Links stay drawn while writing", default: true, cut: false },
  // Captures from a phone through a synced folder (docs/drop-folder-plan.md): after 0.1, with the
  // phone's app (14 November 2026, through Desk: "a, drop it, step 1 behind a switch"). Step 1
  // (choosing the folder) is built; with this off its commands are in no shell and doctor says
  // nothing of it.
  "drop-folder": {
    label: "Captures from a phone, through a synced folder",
    default: false,
    cut: false,
  },
  // A note's own files, in the line under its title (docs/note-files-plan.md).
  "note-files": { label: "A note's own files, under its title", default: true, cut: false },
  // Pompom's own window (docs/dock-app-plan.md, card 11: 0.1 behind a switch, on by default): Pompom
  // installed as an app in Chrome or Edge, on the Mac, Linux and Windows, with files opened from the
  // system going to that window rather than a browser tab (step 7). The Mac's Dock app window stays
  // off in 0.1 behind its own constants (26 November 2026, 4a: the label names no Dock).
  "dock-app": {
    label: "Pompom's own window: installed as an app in Chrome or Edge",
    default: true,
    cut: false,
  },
  // Off: the find bar finds as typed, with no Replace or switches, and `note replace` is in no
  // shell; `note find` stays (docs/find-replace-plan.md, "Switches for new features").
  "find-replace": { label: "Replace in the find bar, and its switches", default: true, cut: false },
  // The example notes a new vault gets (docs/examples-day0-plan.md, option 3a): on from 0.1.1. Off,
  // init writes none.
  examples: { label: "Example notes in a new vault", default: true, cut: false },
  // Remove the examples: the command, Today's card and Settings' row (24 December 2026: off in 0.1.1
  // while what it keeps is made surer; the Examples folder is deleted in Files, as any folder is).
  "examples-remove": { label: "Remove the examples in one step", default: false, cut: false },
};

export const isPiece = (name: string): name is Piece =>
  (PIECES as readonly string[]).includes(name);

export type Source = "cut" | "machine" | "build";

/** Whether a piece is on, and what decided it. */
export function pieceState(
  piece: Piece,
  machine: Partial<Record<string, boolean>> = readMachineConfig().features ?? {},
  build: Record<Piece, PieceInfo> = BUILD,
): { on: boolean; source: Source } {
  const b = build[piece];
  if (b.cut) return { on: false, source: "cut" };
  const own = machine[piece];
  if (typeof own === "boolean") return { on: own, source: "machine" };
  return { on: b.default, source: "build" };
}

/** Every piece's effective value, as it is now in this machine's settings. */
export function readFeatures(
  machine: Partial<Record<string, boolean>> = readMachineConfig().features ?? {},
  build: Record<Piece, PieceInfo> = BUILD,
): Record<Piece, boolean> {
  return Object.fromEntries(PIECES.map((p) => [p, pieceState(p, machine, build).on])) as Record<
    Piece,
    boolean
  >;
}

let atStart: Record<Piece, boolean> | undefined;

/** The pieces as they were when this process started: what it runs with until it restarts. */
export function featuresAtStart(): Record<Piece, boolean> {
  atStart ??= readFeatures();
  return atStart;
}

/** For tests: read the pieces again, as a new start would. */
export function resetFeatures(): void {
  atStart = undefined;
}
