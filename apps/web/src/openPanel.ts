// The open panel from the page (docs/markdown-reader-step3-plan.md, "The open panel"): Cmd-O and
// "Open a file or folder…", a Markdown file dropped on the window, a link in an opened file leading
// outside what was opened, and "Show pictures from this folder". The page asks the server, which
// shows macOS's own window through Open; the page never sends a path, only a grant's id and a link
// from it, or a dropped file's name. What is chosen opens here.
import { call, pieceOn } from "./api.ts";
import { leaveTo, noteHref, openedHref } from "./route.ts";

/** What the page asks the panel for. */
export interface PanelAsk {
  /** Start inside this opened file's or folder's place. */
  grant?: string;
  /** Start at this link, from the grant's place. */
  link?: string;
  /** A file dropped on the page: the panel asks for it by name, where it was last. */
  dropped?: string;
  /** A row found On this Mac, by the id the server gave the page. */
  found?: string;
  /** With `found`: the folder holding it instead. */
  foundFolder?: boolean;
  /** Off a Mac, a file or a folder: the system's dialog picks one kind. */
  kind?: "file" | "folder";
}

/** What the quiet line shows while a panel is asked for (ShowLine.tsx). */
export type PanelState = { kind: "waiting" } | { kind: "failed"; words: string } | undefined;

export const PANEL_EVENT = "pompom-panel";
/** The line's words while a panel is open: a panel behind another window is no mystery. */
export const PANEL_WAITING = "Choose a file in the window that opened";

const say = (state: PanelState) =>
  window.dispatchEvent(new CustomEvent<PanelState>(PANEL_EVENT, { detail: state }));

let asking = false;

/** Whether a panel is being asked for now: a second ask waits for it rather than queueing one. */
export const panelOpen = () => asking;

/**
 * Show the panel and open what is chosen: a vault file as its note, anything else as the grant
 * made, at the file asked about when what was chosen reaches it. Cancel opens nothing.
 */
export async function choosePanel(ask: PanelAsk = {}): Promise<void> {
  if (asking) {
    say({ kind: "waiting" });
    return;
  }
  asking = true;
  // A file found On this Mac outside the guarded places opens with no window (26 November
  // 2026): the line waits a moment, so it never flashes "Choose a file" when nothing is to choose.
  const later =
    ask.found !== undefined ? setTimeout(() => say({ kind: "waiting" }), 400) : undefined;
  if (later === undefined) say({ kind: "waiting" });
  try {
    const r = await call<{ opened: boolean; grant?: string; note?: string; file?: string }>(
      "opened choose",
      { ...ask },
    );
    clearTimeout(later);
    say(undefined);
    if (!r.opened) return;
    if (r.note) void leaveTo(noteHref(r.note));
    else if (r.grant) void leaveTo(openedHref(r.grant, r.file ?? ""));
  } catch (e) {
    clearTimeout(later);
    // The server's own fixed words: no app for Finder on this Mac yet, another system, switched off.
    say({
      kind: "failed",
      words: e instanceof Error ? e.message : "The open window could not be shown.",
    });
  } finally {
    asking = false;
  }
}

const MARKDOWN = /\.(md|markdown|mdown|mkd)$/i;

/** Whether a file's name is a Markdown file's. */
export const isMarkdownName = (name: string) => MARKDOWN.test(name);

/** The first Markdown file among those dragged in, by name; undefined if there is none. */
export function droppedMarkdown(data: DataTransfer | null | undefined): string | undefined {
  for (const f of Array.from(data?.files ?? [])) if (MARKDOWN.test(f.name)) return f.name;
  return undefined;
}

/**
 * A Markdown file dropped anywhere on the window that nothing else takes (a note's text, a folder
 * in Files): the panel, asking for it by name, since a browser is never told where it was.
 */
export function dropOnWindow(e: DragEvent): void {
  if (e.defaultPrevented) return;
  const name = droppedMarkdown(e.dataTransfer);
  if (name === undefined) return;
  e.preventDefault();
  void pieceOn("opened-files").then((on) => {
    if (on) void choosePanel({ dropped: name });
  });
}
