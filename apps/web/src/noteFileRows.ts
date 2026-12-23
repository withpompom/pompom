// A note's file actions, said the same way in its "…" menu and on its row in Files (25 November
// 2026): Move to…, Make private | Copy link, Copy path, Show in Finder, Show in Graph | Icon…, Pin |
// Move to the trash. One list of names, keys and order, which both menus read and a test holds
// them to, so the two menus never drift apart.
//
// Copy path and Show in Finder have keys of their own: on a Mac Shift-Opt-Cmd-C and Shift-Opt-Cmd-R,
// since Chrome and Edge take Opt-Cmd-C for their Inspect tool and Safari Opt-Cmd-R for Reload from
// origin (26 November 2026: "b"); on Linux and Windows, VS Code's Shift-Alt-C and Shift-Alt-R,
// since a Ctrl-Alt chord is AltGr on many keyboards there.

import { call } from "./api.ts";
import { graphHref } from "./route.ts";
import { NAMES } from "./systemNames.ts";

export type NoteFileRow =
  | "move"
  | "private"
  | "copy-link"
  | "copy-path"
  | "show-in"
  | "show-in-graph"
  | "icon"
  | "pin"
  | "trash";

/** The rows in their order, in their groups: both menus keep this order for the rows they show. */
export const NOTE_FILE_GROUPS: readonly (readonly NoteFileRow[])[] = [
  ["move", "private"],
  ["copy-link", "copy-path", "show-in", "show-in-graph"],
  ["icon", "pin"],
  ["trash"],
];

const mac = NAMES.here === "mac";

/** The keys, as the menus show them. */
export const COPY_PATH_KEY = mac ? "Shift-Opt-Cmd-C" : "Shift-Alt-C";
export const SHOW_IN_KEY = mac ? "Shift-Opt-Cmd-R" : "Shift-Alt-R";

/** Each row's name, and its key where it has one. Pin's name depends on the pin, so it is not here. */
export const NOTE_FILE_LABELS: Record<Exclude<NoteFileRow, "pin">, string> = {
  move: "Move to…",
  private: "Make private",
  "copy-link": "Copy link",
  "copy-path": "Copy path",
  "show-in": NAMES.showIn,
  "show-in-graph": "Show in Graph",
  icon: "Icon…",
  trash: "Move to the trash",
};

export const NOTE_FILE_KEYS: Partial<Record<NoteFileRow, string>> = {
  "copy-path": COPY_PATH_KEY,
  "show-in": SHOW_IN_KEY,
};

/**
 * The row a key chooses. On a Mac by the key's place on the keyboard (`code`), since Option changes
 * the letter typed (Shift-Opt-C types "Ç"); elsewhere by the letter itself, so on Dvorak or AZERTY
 * the key is the one marked C or R, as the menu says, and by place only when the key gives no plain
 * letter. Undefined for any other key.
 */
export function noteFileKey(e: {
  key: string;
  code: string;
  altKey: boolean;
  metaKey: boolean;
  ctrlKey: boolean;
  shiftKey: boolean;
}): "copy-path" | "show-in" | undefined {
  const chord = mac
    ? e.altKey && e.metaKey && e.shiftKey && !e.ctrlKey
    : e.altKey && e.shiftKey && !e.ctrlKey && !e.metaKey;
  if (!chord) return undefined;
  const letter = !mac && /^[a-z]$/i.test(e.key) ? e.key.toUpperCase() : e.code.replace(/^Key/, "");
  return letter === "C" ? "copy-path" : letter === "R" ? "show-in" : undefined;
}

const nameOf = (path: string) => path.slice(path.lastIndexOf("/") + 1).replace(/\.md$/i, "");

/**
 * Put what the server answers on the clipboard. Asked for at once with the clipboard, so the press
 * still counts as the user's own when the answer comes back: a browser lets only a page someone
 * just used write to the clipboard. True when copied; else the server's reason, when it gave one
 * (the note moved or deleted meanwhile), or "" for a clipboard that refused.
 */
export async function copyAnswer(text: Promise<string>): Promise<true | string> {
  // Read below whichever way it ends, so a failed answer is never an unhandled rejection when the
  // clipboard turns the item down without reading it (Stream E's review, 4 December 2026).
  const reason = text.then(
    () => "",
    (e: unknown) => (e instanceof Error ? e.message : ""),
  );
  const blob = text.then((t) => new Blob([t], { type: "text/plain" }));
  blob.catch(() => {});
  try {
    const item = new ClipboardItem({ "text/plain": blob });
    await navigator.clipboard.write([item]);
    return true;
  } catch {
    try {
      await navigator.clipboard.writeText(await text);
      return true;
    } catch {
      return await reason;
    }
  }
}

/** The words after a copy that failed: the server's reason after the plain line, when there is one. */
const failed = (what: string, reason: string) =>
  reason
    ? `Could not copy the ${what}: ${reason.replace(/\.$/, "")}`
    : `Could not copy the ${what}`;

const pathOf = (path: string) => call<{ onDisk: string; link?: string }>("file path", { path });

/**
 * Copy a note's link; the words to say after. The link names as much of the note's path as notes
 * of the same name make needed (links/file-link.ts), as an embed's does.
 */
export async function copyNoteLink(path: string): Promise<string> {
  const ok = await copyAnswer(pathOf(path).then((r) => r.link ?? `[[${nameOf(path)}]]`));
  return ok === true ? `Link to ${nameOf(path)} copied` : failed("link", ok);
}

/** Copy a note's or folder's full path on this computer; the words to say after. */
export async function copyPathOnDisk(path: string): Promise<string> {
  const ok = await copyAnswer(pathOf(path).then((r) => r.onDisk));
  return ok === true ? `Path of ${nameOf(path) || "the vault"} copied` : failed("path", ok);
}

/** The note on the Graph, selected. */
export function showInGraph(path: string) {
  location.hash = graphHref(path);
}
