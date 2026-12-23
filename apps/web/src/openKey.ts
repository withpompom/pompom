// The keys for "Open a file or folder…" (docs/markdown-reader-step3-plan.md, part 3). Cmd-O where
// the browser leaves it to the page, and on a Mac Cmd-Option-O too, which every browser leaves to
// the page: Safari keeps Cmd-O for its own Open File (check, 12 November 2026, finding 8). Off
// a Mac, Ctrl-O reaches the page in every browser, and Ctrl-Alt is AltGr there, which types letters
// (ó on a Polish keyboard), so nothing more is taken.

/** The key event's parts that decide it, as KeyboardEvent has them. */
export interface KeyParts {
  key: string;
  code: string;
  metaKey: boolean;
  ctrlKey: boolean;
  altKey: boolean;
  shiftKey: boolean;
  isComposing?: boolean;
}

/** Whether this key opens the panel. */
export function isOpenKey(e: KeyParts, mac: boolean): boolean {
  // Never while an input method composes, nor mid dead key: the panel would take the focus
  // mid-word (rule 15).
  if (e.isComposing || e.key === "Process" || e.key === "Dead") return false;
  // Cmd-Shift-O stays the heading jump.
  if (e.shiftKey) return false;
  const mod = mac ? e.metaKey && !e.ctrlKey : e.ctrlKey && !e.metaKey;
  if (!mod) return false;
  const letter = e.key.toLowerCase();
  // By its place too, for keyboards whose O is another letter (as the heading jump does).
  const o = letter === "o" || (!/^[a-z]$/.test(letter) && e.code === "KeyO");
  if (!e.altKey) return o;
  if (!mac) return false;
  // Option changes the letter: ø on most Mac layouts, wherever the layout puts O (Dvorak's O is at
  // the S key). The key's place decides only for a letter outside the Latin ones, so on Dvorak the
  // R key at O's place (®) is never taken. Cmd held means nothing is being typed.
  if (letter === "o" || letter === "ø") return true;
  return e.code === "KeyO" && !/^[\x20-\x7e\u00a0-\u024f]$/.test(e.key);
}

/** The key to name beside the action: the one that works in every browser on this system. */
export const openKeyName = (mac: boolean) => (mac ? "Cmd-Option-O" : "Ctrl-O");
