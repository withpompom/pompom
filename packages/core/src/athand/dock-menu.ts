// The Dock menu's places (docs/dock-steps4-6-plan.md, 5.1): New note and Today, then up to eight
// notes and Markdown files opened from outside the vault, by time of last use, most recent first,
// from At hand's record of what you open. Never a Private one: a Private one is left out, not shown
// untitled. A note is judged by core as window titles are (`windowTitle`); an outside file by its
// own judge, which fails closed (`dockMenuTitle`). With At hand's switch off, or nothing kept, the
// places are none and the menu is New note and Today.

import { closeSync, constants, fstatSync, openSync, readSync } from "node:fs";
import type { Context } from "../commands/context.ts";
import { featuresAtStart, type Piece } from "../features.ts";
import { grantById } from "../opened/grants.ts";
import { ownPlaces, vaultIdOf } from "../opened/open.ts";
import { isGuarded } from "../opened/places.ts";
import { readPolicy } from "../privacy/classify.ts";
import { DOCK_MENU_READ_MOST, dockMenuTitle, menuTitle } from "../privacy/dock-menu-title.ts";
import { WINDOW_TITLE, windowTitle } from "../privacy/window-title.ts";
import { TRASH } from "../write/writer.ts";
import { NoteLookup } from "./notes.ts";
import { remembering } from "./sources.ts";

/** Places the menu shows at most, after New note and Today. */
export const DOCK_MENU_PLACES = 8;

/** A place in the menu: a note by its path now, or an outside file by its grant's id. */
export interface DockPlace {
  kind: "note" | "outside";
  target: string;
  title: string;
}

const pieceOn = (ctx: Context, piece: Piece) =>
  ((ctx.options.features ?? featuresAtStart()) as Record<Piece, boolean>)[piece] === true;
const inTrash = (path: string) => path === TRASH || path.startsWith(`${TRASH}/`);

/** The menu's places now, most recently used first; none when At hand remembers nothing. */
export function dockMenuPlaces(ctx: Context, most = DOCK_MENU_PLACES): DockPlace[] {
  const vault = ctx.vault();
  if (!remembering(vault)) return [];
  const now = ctx.now ?? Date.now();
  const kept = ctx.writer().heldOpenRecord()?.kept(now) ?? [];
  const opens = kept
    .filter((o) => o.kind === "note" || o.kind === "outside")
    .slice()
    .sort((a, b) => b.at - a.at || b.seq - a.seq);
  if (opens.length === 0) return [];
  const idx = ctx.index();
  const notes = new NoteLookup(idx.db);
  const outsideOn = pieceOn(ctx, "opened-files");
  const policy = outsideOn ? readPolicy(vault) : undefined;
  const home = outsideOn ? ownPlaces(ctx).home : "";
  const out: DockPlace[] = [];
  const seen = new Set<string>();
  for (const o of opens) {
    if (out.length >= most) break;
    const key = `${o.kind}\0${o.path}\0${o.noteId ?? ""}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const place = o.kind === "note" ? noteOf(o.path, o.noteId) : outsideOf(o.path);
    if (!place || out.some((p) => p.kind === place.kind && p.target === place.target)) continue;
    out.push(place);
  }
  return out;

  function noteOf(path: string, noteId: string | null): DockPlace | undefined {
    const n = notes.find(path, noteId);
    if (!n || inTrash(n.path) || n.private || n.madeFrom) return undefined;
    // Judged again from the file now, as a window's title is: the index may lag a change.
    const judged = windowTitle(vault, n.path, idx);
    if (judged === WINDOW_TITLE) return undefined;
    const title = menuTitle(judged);
    return title ? { kind: "note", target: n.path, title } : undefined;
  }

  function outsideOf(id: string): DockPlace | undefined {
    if (!policy) return undefined;
    let grant: ReturnType<typeof grantById>;
    try {
      grant = grantById(vaultIdOf(ctx), id);
    } catch {
      return undefined;
    }
    if (!grant || grant.kind !== "file") return undefined;
    const path = grant.path;
    const title = dockMenuTitle({
      path,
      policy,
      guarded: isGuarded(path, home),
      read: () => readOutside(path),
    });
    return title ? { kind: "outside", target: id, title } : undefined;
  }
}

/**
 * An outside file's words for its judge, never blocking the server (Codex's review of step 5): a
 * regular file only, opened without following a link and without waiting (a FIFO put in its place
 * is refused, never read), checked again by the descriptor opened, at most DOCK_MENU_READ_MOST
 * bytes. Anything else throws, and the judge leaves the file out.
 */
export function readOutside(path: string): string {
  const fd = openSync(
    path,
    constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0),
  );
  try {
    const st = fstatSync(fd);
    if (!st.isFile()) throw new Error("Not a regular file.");
    if (st.size > DOCK_MENU_READ_MOST) throw new Error("Too large to read.");
    // One byte past its size: a file still growing as it is read is left out, never half judged.
    const buf = Buffer.alloc(st.size + 1);
    let n = 0;
    for (;;) {
      const got = readSync(fd, buf, n, buf.length - n, n);
      if (got === 0) break;
      n += got;
      if (n > st.size) throw new Error("Changed while read.");
    }
    // Shorter than it was, or touched while read: left out, never judged on half its words.
    const after = fstatSync(fd);
    if (n !== st.size || after.size !== st.size || after.mtimeMs !== st.mtimeMs)
      throw new Error("Changed while read.");
    return buf.subarray(0, n).toString("utf8");
  } finally {
    closeSync(fd);
  }
}
