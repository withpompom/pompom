// Which key a key event is, for the keys of a note at rest (docs/keyboard-plan.md, sections 2 and 3).
// Pure, so a test can hold the page's table of keys against it.

export type Move = "down" | "up" | "left" | "right" | "home" | "end";

/** What a key at rest is, by the key's meaning, not its place (but `.` and `/` by their place). */
export type RestKey =
  | Move
  | "pageup"
  | "pagedown"
  | "enter"
  | "escape"
  | "space"
  | "j"
  | "k"
  | "g"
  | "dot"
  | "slash"
  /** N opens the reminders: a page key that is not ours, left alone unless someone is typing. */
  | "page"
  /** Any other character: someone typing. */
  | "type";

const NAMED: Record<string, RestKey> = {
  ArrowDown: "down",
  ArrowUp: "up",
  ArrowLeft: "left",
  ArrowRight: "right",
  Home: "home",
  End: "end",
  PageUp: "pageup",
  PageDown: "pagedown",
  Enter: "enter",
  Escape: "escape",
};

const LATIN = /^[A-Za-z]$/;

/**
 * Which key this is. Letters are matched by the character when it is a Latin letter (so Dvorak,
 * Colemak and AZERTY hands press the letter they see), else by the key's position (a Cyrillic or
 * Greek layout). `.` and `/` are matched by position only: macOS Pinyin in Chinese mode delivers
 * `.` as the key `。` with the code Period (runs, 18 October 2026). Null for a key that is not
 * a character (Shift, F5, a dead key): not ours and not typing.
 */
export function restKey(e: { key?: string; code?: string; shiftKey: boolean }): RestKey | null {
  // An event with no key at all (Chrome's autofill sends one) is not a key press.
  if (typeof e.key !== "string") return null;
  const k = { key: e.key, code: e.code ?? "", shiftKey: e.shiftKey };
  return keyOf(k);
}

function keyOf(e: { key: string; code: string; shiftKey: boolean }): RestKey | null {
  const named = NAMED[e.key];
  if (named) return named;
  if (e.key === " " || e.code === "Space") return "space";
  // A key that is not a character: Shift, F5, Dead, Unidentified.
  if (e.key.length > 1 || e.key === "") return null;
  if (!e.shiftKey && e.code === "Period") return "dot";
  if (!e.shiftKey && e.code === "Slash") return "slash";
  let letter = "";
  if (LATIN.test(e.key)) letter = e.key.toLowerCase();
  else if (e.code.startsWith("Key")) letter = e.code.slice(3).toLowerCase();
  if (letter === "j" || letter === "k" || letter === "g") return letter;
  // N the reminders, C the captures: the page's own, unless a word is being typed.
  if (letter === "n" || letter === "c") return "page";
  return "type";
}
