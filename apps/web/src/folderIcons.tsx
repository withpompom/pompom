// Folder icons on the screens (docs/icons-plan.md, sections 5 and 6): every folder's emoji, read
// once from `folder icon` and again when the icons file changes, and the mark drawn before a
// folder's name wherever it is drawn as a row: its emoji, or the drawn folder. Only while the emoji
// piece is on; off, nothing is asked and every folder keeps its drawing.
import { useEffect, useState } from "react";
import { call, pieceOn } from "./api.ts";
import { openEmojiPicker } from "./live/emojiPicker.ts";
import { drawnIcon } from "./RowIcon.tsx";

/** The file core keeps them in: a change to it is what makes the screens ask again. */
const FILE = "private/folder-icons.yaml";

const key = (path: string) => path.normalize("NFC").toLowerCase();

let icons = new Map<string, string>();
let version = 0;
const told = new Set<() => void>();
let asking: Promise<void> | undefined;
let asked = 0;

function settle(next: Map<string, string>) {
  const same = next.size === icons.size && [...next].every(([k, v]) => icons.get(k) === v);
  if (same) return;
  icons = next;
  version++;
  for (const f of told) f();
}

/** Ask for every folder's icon again; the latest question's answer is the one kept. */
export function loadFolderIcons(): Promise<void> {
  const mine = ++asked;
  const ask = (async () => {
    if (!(await pieceOn("emoji"))) return mine === asked ? settle(new Map()) : undefined;
    try {
      const out = await call<{ folders?: { path: string; icon: string }[] }>("folder icon", {});
      // An earlier question answering late never undoes a later one's answer.
      if (mine !== asked) return;
      settle(new Map((out.folders ?? []).map((f) => [key(f.path), f.icon])));
    } catch {
      // Unreadable or refused: the drawn folders stay.
    }
  })();
  asking = ask;
  return ask;
}

/** Whether a vault change can have changed the icons: the file itself, or everything at once. */
export const touchesFolderIcons = (c: { all?: boolean; paths?: string[] }) =>
  c.all === true || (c.paths ?? []).some((p) => key(p) === FILE);

/** A folder's icon now, if it has one. */
export const folderIconOf = (path: string): string | undefined => icons.get(key(path));

/** Redraw when the icons change; asks for them the first time anything shows a folder. */
export function useFolderIcons(): number {
  const [, setSeen] = useState(version);
  useEffect(() => {
    const f = () => setSeen(version);
    told.add(f);
    if (!asking) void loadFolderIcons();
    return () => {
      told.delete(f);
    };
  }, []);
  return version;
}

/**
 * The mark before a folder's name: its emoji in the emoji fonts, or the drawn folder. `label`: on
 * rows with no fold arrow (Desk, the bar's At hand), a folder with an icon says Folder to screen
 * readers, since nothing else on the row does.
 */
export function FolderMark({ path, label }: { path: string; label?: boolean }) {
  useFolderIcons();
  const icon = folderIconOf(path);
  if (!icon) return <span className="files-folder" aria-hidden="true" />;
  return label ? (
    <span className="folder-icon pp-emoji" role="img" aria-label="Folder" title="Folder">
      {drawnIcon(icon)}
    </span>
  ) : (
    <span className="folder-icon pp-emoji" aria-hidden="true">
      {drawnIcon(icon)}
    </span>
  );
}

/**
 * The picker for a folder's icon, from its menu: a choice sets it, and with one set, Remove icon at
 * the card's top takes it away. The focus goes back to `back` when the card closes.
 */
export function pickFolderIcon(
  path: string,
  anchor: HTMLElement,
  back: HTMLElement | undefined,
  said: (words: string) => void,
) {
  const set = async (icon: string | null) => {
    try {
      await call(
        "folder icon",
        icon === null ? { folder: path, clear: true } : { folder: path, set: icon },
      );
      await loadFolderIcons();
    } catch (e) {
      said(e instanceof Error ? e.message : String(e));
    }
  };
  void openEmojiPicker({
    anchor,
    ...(back ? { back } : {}),
    choose: (e) => void set(e),
    ...(folderIconOf(path) ? { remove: { label: "Remove icon", run: () => void set(null) } } : {}),
  });
}

/**
 * What Files asks of the open note's editor for a note's Icon… (18 November 2026): the note
 * open answers by opening its own picker, so its icon is set through the editor and one Cmd-Z
 * undoes it. `handled` says an editor took it.
 */
export interface NoteIconAsk {
  path: string;
  anchor: HTMLElement;
  back?: HTMLElement;
  handled?: boolean;
}
export const NOTE_ICON_ASK = "pompom-note-icon";

/**
 * The picker for a note's icon, from its menu in Files: the note open takes it in its editor;
 * otherwise a choice is written through `note icon`, which changes only the icon's line, and with
 * one set, Remove icon at the card's top takes it away.
 */
export function pickNoteIcon(
  path: string,
  icon: string | undefined,
  anchor: HTMLElement,
  back: HTMLElement | undefined,
  said: (words: string) => void,
) {
  const ask: NoteIconAsk = { path, anchor, ...(back ? { back } : {}) };
  window.dispatchEvent(new CustomEvent(NOTE_ICON_ASK, { detail: ask }));
  if (ask.handled) return;
  const set = async (to: string | null) => {
    try {
      await call("note icon", to === null ? { note: path, clear: true } : { note: path, set: to });
    } catch (e) {
      said(e instanceof Error ? e.message : String(e));
    }
  };
  // The icon as the file has it now: the row's may be a moment behind the index (Claude review).
  void call<{ icon: string | null }>("note icon", { note: path })
    .then(
      (r) => r.icon ?? undefined,
      () => icon,
    )
    .then((now) => {
      if (!anchor.isConnected) return;
      void openEmojiPicker({
        anchor,
        ...(back ? { back } : {}),
        choose: (e) => void set(e),
        ...(now ? { remove: { label: "Remove icon", run: () => void set(null) } } : {}),
      });
    });
}

/** In a list of folders by name (the Move box and the lists built like it): the emoji, if any. */
export function FolderIconBefore({ path }: { path: string }) {
  useFolderIcons();
  const icon = path ? folderIconOf(path) : undefined;
  return icon ? (
    <span className="row-icon pp-emoji" aria-hidden="true">
      {drawnIcon(icon)}
    </span>
  ) : null;
}
