// Pompom's own key for capturing the screen (docs/capture-step5-plan.md, part C item 2, and section
// 9 item 14): written as people read it ("Cmd-Shift-7"), kept as this Mac's setting (the key belongs
// to this Mac's keyboard, never the vault), and held by Pompom Capture as Carbon's numbers.

/** The default (24 November 2026: "ok, keep Cmd-Shift-7"), off Cmd-Shift-2 to 6. */
export const DEFAULT_KEY = "Cmd-Shift-7";

/** Carbon's modifier bits (cmdKey, shiftKey, optionKey, controlKey), in the order a key is written. */
const MODIFIERS = [
  { name: "Cmd", bit: 256 },
  { name: "Ctrl", bit: 4096 },
  { name: "Option", bit: 2048 },
  { name: "Shift", bit: 512 },
] as const;

const ALIASES: Record<string, (typeof MODIFIERS)[number]["name"]> = {
  cmd: "Cmd",
  command: "Cmd",
  "⌘": "Cmd",
  ctrl: "Ctrl",
  control: "Ctrl",
  "⌃": "Ctrl",
  option: "Option",
  opt: "Option",
  alt: "Option",
  "⌥": "Option",
  shift: "Shift",
  "⇧": "Shift",
};

/** The keys it may be, by their virtual key codes (kVK_ANSI_* and kVK_F*): letters, digits, F1-F20. */
export const KEY_CODES: Record<string, number> = {
  A: 0,
  S: 1,
  D: 2,
  F: 3,
  H: 4,
  G: 5,
  Z: 6,
  X: 7,
  C: 8,
  V: 9,
  B: 11,
  Q: 12,
  W: 13,
  E: 14,
  R: 15,
  Y: 16,
  T: 17,
  "1": 18,
  "2": 19,
  "3": 20,
  "4": 21,
  "6": 22,
  "5": 23,
  "9": 25,
  "7": 26,
  "8": 28,
  "0": 29,
  O: 31,
  U: 32,
  I: 34,
  P: 35,
  L: 37,
  J: 38,
  K: 40,
  N: 45,
  M: 46,
  F1: 122,
  F2: 120,
  F3: 99,
  F4: 118,
  F5: 96,
  F6: 97,
  F7: 98,
  F8: 100,
  F9: 101,
  F10: 109,
  F11: 103,
  F12: 111,
  F13: 105,
  F14: 107,
  F15: 113,
  F16: 106,
  F17: 64,
  F18: 79,
  F19: 80,
  F20: 90,
};

/** A key as Pompom Capture holds it. */
export interface HeldKey {
  /** As people read it, in one order: "Cmd-Shift-7". */
  name: string;
  code: number;
  mods: number;
}

/**
 * macOS's own screenshot keys (Cmd-Shift-3, 4 and 5, and with Ctrl, which copies), never taken:
 * Pompom would answer them as well as macOS.
 */
const MACOS_OWN = new Set(
  ["3", "4", "5"].flatMap((k) => [`Cmd-Shift-${k}`, `Cmd-Ctrl-Shift-${k}`]),
);

/**
 * A key as typed ("cmd-shift-7", "⌘⇧7", "Command Shift 7"), checked: at least two modifiers, one of
 * them Cmd or Ctrl, so it never takes a key people type; never one of macOS's own screenshot keys.
 * Answers the key, or the words saying why not.
 */
export function parseKey(typed: string): HeldKey | { refused: string } {
  const parts = typed
    .trim()
    .replace(/([⌘⌃⌥⇧])/g, " $1 ")
    .split(/[\s+-]+/)
    .filter(Boolean);
  const last = parts.pop();
  const key = last?.toUpperCase();
  if (!key || KEY_CODES[key] === undefined)
    return { refused: "Use a letter, a digit or F1 to F20, with modifiers: Cmd-Shift-7, say." };
  const names = new Set<string>();
  for (const p of parts) {
    const m = ALIASES[p.toLowerCase()];
    if (!m) return { refused: `${p} is not a modifier: use Cmd, Ctrl, Option and Shift.` };
    names.add(m);
  }
  const mods = MODIFIERS.filter((m) => names.has(m.name));
  if (mods.length < 2 || !mods.some((m) => m.name === "Cmd" || m.name === "Ctrl"))
    return {
      refused:
        "Use at least two modifiers, one of them Cmd or Ctrl, so the key never takes one you type.",
    };
  const name = [...mods.map((m) => m.name), key].join("-");
  if (MACOS_OWN.has(name)) return { refused: `${name} is macOS's own screenshot key.` };
  return { name, code: KEY_CODES[key] as number, mods: mods.reduce((a, m) => a | m.bit, 0) };
}

/**
 * Settings' words for the key (part C item 4), the same in the terminal: what it does, how to
 * change it, and what Pompom cannot know.
 */
export const KEY_WORDS = {
  /** macOS does not say when another app holds the same key (the spike, item 3): said plainly. */
  clash:
    "If another app uses the same key, both answer it and Pompom cannot tell: if the crosshair does not come, choose another key.",
  /** Turning Screen Recording off in System Settings stops it only once Capture quits (item 2). */
  switchOff:
    "Turning Pompom off in Screen Recording takes effect once it quits: choose Quit & Reopen when macOS asks.",
  /** The key works while Pompom runs: it starts at login as a service. */
  running: "The key works while Pompom is running.",
  // No Dock menu here: the Dock app is not switched on in 0.1 (CLAUDE.md rule 3; first-hour review, 4 Dec 2026).
  off: "No key: capture the screen from the Captures tray, the search box or the terminal (pompom capture screen).",
} as const;
