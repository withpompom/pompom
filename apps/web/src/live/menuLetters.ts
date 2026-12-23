// The letters of the block menu and its submenus, in one table (docs/keyboard-plan.md, section 3).
// The menu draws them, its footer and the note's "…" menu read them, the keys choose by them, and
// a test holds the table against collisions, so a letter cannot go to two rows.
//
// Pure: no editor, no page.

export type MenuName = "block" | "turn" | "note" | "earlier" | "every";

/** A row's id, and the letter that chooses it. Move up, down, to top and to bottom have none. */
export const MENU_LETTERS: Record<MenuName, Record<string, string>> = {
  block: {
    copy: "C",
    turn: "T",
    duplicate: "D",
    link: "L",
    fold: "F",
    below: "N",
    ask: "A",
    "to-note": "M",
    delete: "X",
    story: "H",
    note: "O",
    remind: "R",
    earlier: "E",
    skip: "S",
    "change-repeat": "G",
    indent: "I",
    outdent: "U",
    // Show the source of a list (docs/list-writing-plan.md, section 3.9): V, free here and
    // among the page's own keys (none is V: docs/keyboard-plan.md).
    source: "V",
    // Add emoji (docs/emoji-plan.md, section 4): Y, free; not J (the at-rest Down key and a jump
    // label's home-row letter) and not Z, which reads as undo.
    emoji: "Y",
  },
  // Remind earlier: a reminder before the task (docs/task-reminder-offer-plan.md, part B).
  earlier: {
    day: "D",
    hour: "H",
    week: "W",
    words: "T",
    every: "E",
  },
  // Remind earlier on a repeating task, every one: a notice kept in its suffix (A4).
  every: {
    day: "D",
    hour: "H",
    week: "W",
    none: "N",
  },
  // Turn into: the letter leads, the markdown mark it writes stays after the label as a hint.
  turn: {
    text: "P",
    h1: "1",
    h2: "2",
    h3: "3",
    bullet: "B",
    number: "N",
    task: "X",
    quote: "Q",
    callout: "A",
    code: "`",
  },
  // The note's "…" menu.
  note: {
    find: "F",
    print: "P",
    "done-writing": "W",
    "dim-the-rest": "R",
    "check-spelling": "S",
    pin: "D",
    "copy-ai": "C",
    // Icon… (docs/emoji-plan.md, section 6): I, free here.
    icon: "I",
    // Edit properties (20 November 2026): E, free here.
    properties: "E",
    // The note's file actions (noteFileRows.ts, 25 November 2026): Move, locK (private), Link,
    // paTh, fiNder, Graph; each free here.
    move: "M",
    private: "K",
    "copy-link": "L",
    "copy-path": "T",
    "show-in": "N",
    "show-in-graph": "G",
  },
};

/** The letter of a row, or undefined. */
export const letterOf = (menu: MenuName, row: string): string | undefined =>
  MENU_LETTERS[menu][row];

/** Letters that two rows of one menu share, as "menu: X (a, b)". Empty when the table is sound. */
export function collisions(table: Record<string, Record<string, string>> = MENU_LETTERS): string[] {
  const out: string[] = [];
  for (const [menu, rows] of Object.entries(table)) {
    const seen = new Map<string, string[]>();
    for (const [row, letter] of Object.entries(rows)) {
      const key = letter.toUpperCase();
      seen.set(key, [...(seen.get(key) ?? []), row]);
    }
    for (const [letter, rowsWith] of seen)
      if (rowsWith.length > 1) out.push(`${menu}: ${letter} (${rowsWith.join(", ")})`);
  }
  return out;
}

/** What a key event is, as far as a letter goes. */
export interface LetterEvent {
  key: string;
  code: string;
}

/**
 * The letter a key types for the menu: the character when it is a Latin letter or a digit (so
 * AZERTY, Dvorak and Colemak hands press the letter they see), else the key's position when the key
 * types a letter of another script (a Cyrillic or Greek layout). The backtick is by its character, or
 * by its place. A key that is not a character ("Process", "Dead", Shift) is none: an input method's
 * key is never read as a letter. Upper case, so it compares with the table.
 */
export function typedLetter(e: LetterEvent): string | null {
  // Not a character: Shift, F5, Dead, Process, Unidentified.
  if (e.key.length !== 1 && [...e.key].length !== 1) return null;
  if (/^[A-Za-z0-9]$/.test(e.key)) return e.key.toUpperCase();
  if (e.key === "`") return "`";
  // Some other character: by the key's place.
  // Only for a key that types a letter of some script (Cyrillic, Greek): a punctuation mark on a
  // letter's place (Dvorak's ' on Q, AZERTY's , on M) is not that letter.
  const k = /^Key([A-Z])$/.exec(e.code);
  if (k && /\p{L}/u.test(e.key)) return k[1] as string;
  const d = /^Digit([0-9])$/.exec(e.code);
  if (d) return d[1] as string;
  if (e.code === "Backquote") return "`";
  return null;
}

/** The row of a menu that a key chooses, by letter, or undefined. */
export function rowFor(menu: MenuName, e: LetterEvent): string | undefined {
  const letter = typedLetter(e);
  if (!letter) return undefined;
  return Object.entries(MENU_LETTERS[menu]).find(([, l]) => l.toUpperCase() === letter)?.[0];
}
