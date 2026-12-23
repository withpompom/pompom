// The Dock app's window titles (docs/dock-step3-plan.md, 3.3, decision 5): macOS shows a window's
// title in the Dock menu, the Window menu and Mission Control, so it is a way out of Pompom's own
// screens for a note's name. A window is titled with the note it shows only when core judges that
// note not Private now, by the boundary's own effective check (a Private folder, a private tag,
// inherited or unknown all count as Private); anything else is "Pompom". The page only names a
// path: a lying page can show another note's title that is not Private, never a Private one.

import { titleOf } from "../markdown/parse.ts";
import type { SearchIndex } from "../search/store.ts";
import type { Vault } from "../vault/vault.ts";
import { privacyNow } from "./boundary.ts";

/** The title every window has unless its note is judged not Private. */
export const WINDOW_TITLE = "Pompom";

/** The longest path a page may name, and the longest title shown. */
export const WINDOW_TITLE_PATH_MOST = 1024;
const TITLE_MOST = 200;

/**
 * The title for a window showing `path`: the note's own title when it is a note in the vault that
 * is public now, else "Pompom". Never throws: a path refused by the vault's path policy, a file
 * gone or unreadable, or a judge that fails all give "Pompom".
 */
export function windowTitle(vault: Vault, path: unknown, index?: SearchIndex): string {
  if (typeof path !== "string" || path === "" || path.length > WINDOW_TITLE_PATH_MOST)
    return WINDOW_TITLE;
  if (!path.toLowerCase().endsWith(".md")) return WINDOW_TITLE;
  try {
    if (!vault.stat(path)) return WINDOW_TITLE;
    const text = vault.read(path);
    if (privacyNow(vault, path, text, index) !== "public") return WINDOW_TITLE;
  } catch {
    return WINDOW_TITLE;
  }
  // A file's name holds no control characters on a Mac, but nothing past here trusts that.
  const title = titleOf(path)
    .replace(/[\p{Cc}\u2028\u2029]/gu, " ")
    .trim();
  if (title === "") return WINDOW_TITLE;
  return [...title].slice(0, TITLE_MOST).join("");
}
