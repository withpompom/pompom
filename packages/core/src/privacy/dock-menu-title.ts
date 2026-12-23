// The Dock menu's title for a Markdown file opened from outside the vault (docs/dock-steps4-6-plan.md,
// 5.1). macOS shows the Dock menu over every app, so it is a way out of Pompom's own screens for a
// file's name. `windowTitle` gives every outside path the plain "Pompom" and does not judge these;
// this judge fails closed: the file is left out (no title) unless the parser's whole tag
// classification, front matter and inline tags alike, has read it in full and found no private tag,
// and its place is not a guarded one by an explicit check of the place itself. Unreadable, gone,
// too large to read in full, or a parse that did not finish: left out, never shown untitled.

import { basename } from "node:path";
import { classifyTags, noteFacts, type PrivacyPolicy } from "./classify.ts";

/** The largest outside file read for its tags; a larger one is left out of the menu. */
export const DOCK_MENU_READ_MOST = 4 * 1024 * 1024;
/** The longest title the menu shows (the frame's own limit, 5.2). */
export const DOCK_MENU_TITLE_MOST = 120;

/** A title as the menu shows it: control characters gone, trimmed, at most 120 characters. */
export function menuTitle(title: string): string | undefined {
  const plain = title.replace(/[\p{Cc}\u2028\u2029]/gu, " ").trim();
  if (plain === "") return undefined;
  return [...plain].slice(0, DOCK_MENU_TITLE_MOST).join("");
}

/**
 * The menu's title for the outside file at `path`, or undefined to leave it out. `read` gives its
 * text, or throws (gone, unreadable, too large); `guarded` is the place's own check.
 */
export function dockMenuTitle(o: {
  path: string;
  read: () => string;
  policy: PrivacyPolicy;
  guarded: boolean;
}): string | undefined {
  if (o.guarded) return undefined;
  if (!o.path.toLowerCase().endsWith(".md")) return undefined;
  // A folder named Private anywhere above it: failing closed, as the vault's Private folder does.
  if (
    o.path
      .split(/[\\/]/)
      .slice(0, -1)
      .some((part) => part.toLowerCase() === "private")
  )
    return undefined;
  const name = basename(o.path);
  try {
    const text = o.read();
    if (typeof text !== "string" || Buffer.byteLength(text) > DOCK_MENU_READ_MOST) return undefined;
    const { tags } = noteFacts(name, text);
    if (classifyTags(name, tags, o.policy) !== "public") return undefined;
  } catch {
    return undefined;
  }
  return menuTitle(name.slice(0, -3));
}
