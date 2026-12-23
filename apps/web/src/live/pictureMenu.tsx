// A picture's own menu in a note's text (16 November 2026, through Desk: right-click menus,
// place 2): Open full size, Copy the picture, Show in Finder, Copy link, Caption for a picture alone on its line, and
// the other notes it is used in. Each is something Pompom already does elsewhere (Open large, the
// note's files, Show the source), so nothing here is reachable only by a right-click (rule 12).
// The picture asks for its menu with an event; the editor answers with this, drawn as the Files
// panel's menu is, so every menu in Pompom looks and works alike. With the pictures piece on, these
// actions are on the picture's hover toolbar instead and a right-click opens that toolbar (18
// November 2026: one toolbar, never a second menu); this menu stays for the piece off, and its
// Used in list opens under the toolbar's Used in button.
import { useEffect, useState } from "react";
import { call } from "../api.ts";
import { copyPicture } from "../copyPicture.ts";
import { FilesMenu, type MenuItem, usedInItems } from "../FilesMenu.tsx";
import { revealOrSay, showInLabel } from "../fileActions.ts";

/** What a picture sends when its menu is asked for (livePreview.ts). */
export interface PictureMenuAsk {
  /** The picture's path in the vault. */
  path: string;
  x: number;
  y: number;
  /** Open it full size, with the note's other pictures beside it. */
  open: () => void;
  /** The address it is drawn from, for Copy the picture. */
  src?: string;
  /** Its description's words selected in its source; only a picture alone on its line has one. */
  caption?: () => void;
}
export const PICTURE_MENU = "pompom-picture-menu";

/**
 * One of the menu's actions asked from a picture's hover toolbar (18 November 2026: the menu's
 * actions on the toolbar, a right-click opening it): Used in lists the other notes under the
 * button, Copy link copies the link this note would write. Show in Finder and Caption need no list.
 */
export interface PictureAct {
  /** Used in, Copy link, or Copy the picture itself. */
  kind: "used" | "copy" | "picture";
  path: string;
  /** Copy the picture: the address it is drawn from. */
  src?: string;
  /** Where Used in's list opens: under its button. */
  x: number;
  y: number;
  /** Pressed from the keyboard: Used in's list takes the focus, so the arrow keys reach it. */
  keyboard?: boolean;
}
export const PICTURE_ACT = "pompom-picture-act";

/** Words copied from inside a click whose words are still on their way. */
function copyLater(words: Promise<string>): Promise<void> {
  if (typeof ClipboardItem === "function" && navigator.clipboard?.write)
    return navigator.clipboard.write([
      new ClipboardItem({
        "text/plain": words.then((w) => new Blob([w], { type: "text/plain" })),
      }),
    ]);
  return words.then((w) => navigator.clipboard.writeText(w));
}

/** Used in's list: the other notes, or that there are none, or that the index has not said yet. */
function usedList(file: NoteFile | undefined): MenuItem[] {
  const list = file ? usedInItems(file.others, file.usedIn, "Only in this note").slice(1) : [];
  return list.length ? list : [{ label: "Not known yet", note: true }];
}

interface NoteFile {
  path: string;
  link: string;
  others: number;
  usedIn?: { path: string; title: string }[];
}

/**
 * The menu for the editor at `host`, writing note `note`; `outside` for a file opened from outside
 * the vault, whose pictures have no vault path to show in Finder or link from another note.
 */
export function usePictureMenu(
  host: { current: HTMLElement | null },
  note: string,
  outside: boolean,
) {
  const [menu, setMenu] = useState<{ ask: PictureMenuAsk; file?: NoteFile } | undefined>();
  const [used, setUsed] = useState<{ ask: PictureAct; file?: NoteFile } | undefined>();
  const [said, setSaid] = useState("");
  // Another note: a list of this one's pictures does not stay open over it.
  // biome-ignore lint/correctness/useExhaustiveDependencies: closes when the note changes
  useEffect(() => setUsed(undefined), [note]);
  useEffect(() => {
    const el = host.current;
    if (!el) return;
    let asked = 0;
    const on = (e: Event) => {
      const ask = (e as CustomEvent<PictureMenuAsk>).detail;
      const mine = ++asked;
      if (outside) return setMenu({ ask });
      // The note's own list says how to link the picture and where else it is used; the menu waits
      // for it (one read of the index), and opens without them if it cannot be had.
      void call<{ files: NoteFile[] }>("note files", { path: note }).then(
        (r) => {
          if (mine === asked) setMenu({ ask, file: r.files.find((f) => f.path === ask.path) });
        },
        () => {
          if (mine === asked) setMenu({ ask });
        },
      );
    };
    // Anything done while the list is on its way (a click elsewhere, a key) means the user has
    // moved on: the menu does not open late, at a place they have left.
    const moved = () => {
      asked++;
    };
    const act = (e: Event) => {
      const ask = (e as CustomEvent<PictureAct>).detail;
      const mine = ++asked;
      const name = ask.path.slice(ask.path.lastIndexOf("/") + 1);
      if (ask.kind === "picture") {
        // Asked for at once, inside the click (copyPicture.ts); no list to read first.
        if (!ask.src) return setSaid("Could not copy this picture");
        void copyPicture(ask.src).then(
          () => setSaid(`${name} copied`),
          () => setSaid("Could not copy this picture"),
        );
        return;
      }
      const files = call<{ files: NoteFile[] }>("note files", { path: note }).then((r) =>
        r.files.find((f) => f.path === ask.path),
      );
      if (ask.kind === "copy") {
        // The clipboard is written within the click, its words to come: Safari refuses a write
        // made after the click has ended, once the note's files have been read.
        const link = files.then((file) => {
          if (!file) throw new Error("no link");
          return file.link;
        });
        void copyLater(link).then(
          () => setSaid(`Link to ${name} copied`),
          () => setSaid("Could not copy the link"),
        );
        return;
      }
      void files.then(
        (file) => {
          if (mine === asked) setUsed({ ask, file });
        },
        () => {
          if (mine === asked) setUsed({ ask });
        },
      );
    };
    // A file from outside the vault has no vault path to show in Finder, link to, or find in other
    // notes: those buttons are not drawn (styles.css).
    el.toggleAttribute("data-outside", outside);
    el.addEventListener(PICTURE_MENU, on);
    el.addEventListener(PICTURE_ACT, act);
    window.addEventListener("mousedown", moved, true);
    window.addEventListener("keydown", moved, true);
    return () => {
      el.removeEventListener(PICTURE_MENU, on);
      el.removeEventListener(PICTURE_ACT, act);
      window.removeEventListener("mousedown", moved, true);
      window.removeEventListener("keydown", moved, true);
    };
  }, [host, note, outside]);
  useEffect(() => {
    if (!said) return;
    const t = setTimeout(() => setSaid(""), 1600);
    return () => clearTimeout(t);
  }, [said]);

  const items = (ask: PictureMenuAsk, file: NoteFile | undefined): MenuItem[] => {
    const name = ask.path.slice(ask.path.lastIndexOf("/") + 1);
    const out: MenuItem[] = [{ label: "Open full size", run: ask.open }];
    if (ask.src) {
      const src = ask.src;
      out.push({
        label: "Copy the picture",
        run: () =>
          void copyPicture(src).then(
            () => setSaid(`${name} copied`),
            () => setSaid("Could not copy this picture"),
          ),
      });
    }
    if (!outside) out.push({ label: showInLabel, run: () => revealOrSay(ask.path) });
    if (file)
      out.push({
        label: "Copy link",
        run: () =>
          void navigator.clipboard.writeText(file.link).then(
            () => setSaid(`Link to ${name} copied`),
            () => setSaid("Could not copy the link"),
          ),
      });
    if (ask.caption) out.push({ label: "Caption", run: ask.caption });
    if (file?.usedIn) out.push(...usedInItems(file.others, file.usedIn, "Only in this note"));
    return out;
  };

  return (
    <>
      {menu ? (
        <FilesMenu
          x={menu.ask.x}
          y={menu.ask.y}
          label="Picture"
          focus={false}
          items={items(menu.ask, menu.file)}
          onClose={() => setMenu(undefined)}
        />
      ) : null}
      {used ? (
        <FilesMenu
          x={used.ask.x}
          y={used.ask.y}
          label="Used in"
          focus={!!used.ask.keyboard}
          items={usedList(used.file)}
          onClose={() => setUsed(undefined)}
        />
      ) : null}
      {said ? (
        <p className="edit-notice" aria-live="polite">
          {said}
        </p>
      ) : null}
    </>
  );
}
