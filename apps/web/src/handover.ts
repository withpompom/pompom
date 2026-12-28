// Copy for another AI (docs/chatbot-bridge-plan.md, 4.1): where the sheet is opened from. The note's
// menu, the selection bar's copy menu, the command bar's row and Ask's Continue in another AI each
// say what to start from; the one sheet (HandoverSheet.tsx) builds the text in core, shows it
// exactly, and copies it after core's check. Behind the `chatbot-bridge` piece.

/** What the sheet starts from, as `handover` takes it. */
export type HandoverStart =
  | { note: string }
  /** Offsets into the note's text with `\n` line endings, and the words as shown. */
  | { selection: { path: string; from: number; to: number; selected: string } }
  | { topic: string }
  | { ask: string };

/** The sizes the sheet steps through, as core's `HANDOVER_SIZES`; 12,000 to start. */
export const SIZES = [4_000, 12_000, 40_000] as const;
export const FIRST_SIZE = 12_000;

/** The next size up or down, or undefined at either end. */
export function stepSize(size: number, by: 1 | -1): number | undefined {
  const at = (SIZES as readonly number[]).indexOf(size);
  if (at < 0) return FIRST_SIZE;
  return SIZES[at + by];
}

/** The input `handover` takes for a start. */
export function inputOf(start: HandoverStart): Record<string, unknown> {
  if ("note" in start) return { note: start.note };
  if ("topic" in start) return { topic: start.topic };
  if ("ask" in start) return { ask: start.ask };
  const s = start.selection;
  return { selection: `${s.path}#${s.from}-${s.to}`, selected: s.selected };
}

/** The note a start is about, whose unsaved typing is saved before the text is built. */
export function noteOf(start: HandoverStart): string | undefined {
  if ("note" in start) return start.note;
  if ("selection" in start) return start.selection.path;
  return undefined;
}

/**
 * A file name for Download: the note's or topic's name, with the characters no file system takes
 * made spaces, kept short, never empty or hidden.
 */
export function fileNameOf(name: string): string {
  const clean = name
    // biome-ignore lint/suspicious/noControlCharactersInRegex: control characters are not for names
    .replace(/[\u0000-\u001f\u007f/\\:*?"<>|]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/^\.+/, "")
    .trim();
  const short = [...clean].slice(0, 100).join("").trim();
  return `${short || "Pompom"}.md`;
}

/** The chatbots offered once the text is copied: each new chat, opened by the user's click. */
export const CHATBOTS = [
  { name: "ChatGPT", href: "https://chatgpt.com/" },
  { name: "Claude", href: "https://claude.ai/new" },
  { name: "Gemini", href: "https://gemini.google.com/app" },
  { name: "Copilot", href: "https://copilot.microsoft.com/" },
] as const;

/** What the sheet is opened with: where to start, and where the focus goes back to on close. */
export interface HandoverOpen {
  start: HandoverStart;
  /** Where the focus was, when what held it (a menu's row) is about to go. */
  back?: HTMLElement;
}

/** Open the sheet. */
export function openHandover(start: HandoverStart, back?: HTMLElement): void {
  const detail: HandoverOpen = { start, ...(back ? { back } : {}) };
  window.dispatchEvent(new CustomEvent<HandoverOpen>("pompom-handover", { detail }));
}

/**
 * Whether the sheet is open: what is under it (the command bar, the note's own keys) leaves its
 * keys and presses alone, wherever the focus is.
 */
export function sheetOpen(): boolean {
  return document.querySelector(".handover-backdrop") !== null;
}

/**
 * Each open editor's save, so a sheet built from its note reads what was typed. By a function for
 * the path, since a note renamed while open carries on at its new path.
 */
const savers = new Set<{ path: () => string; save: () => Promise<SaveOutcome> }>();

/** How an editor's save now ended: saved, held by a clash to settle, or failed. */
export type SaveOutcome = "saved" | "conflict" | "failed";

/** Register how to save an editor's unsaved typing now; returns how to take it back. */
export function saverFor(path: () => string, save: () => Promise<SaveOutcome>): () => void {
  const entry = { path, save };
  savers.add(entry);
  return () => void savers.delete(entry);
}

/** Save the note's typing now in every editor showing it; true when nothing is left unsaved. */
export async function saveFirst(path: string | undefined): Promise<boolean> {
  if (!path) return true;
  const saves = [...savers].filter((s) => s.path() === path).map((s) => s.save());
  return (await Promise.all(saves)).every((o) => o === "saved");
}

/**
 * Save the typing in every open editor of this tab now: "saved" when nothing is left unsaved,
 * "conflict" when an open note has a clash to settle first (trying again will not help), "failed"
 * otherwise. Before a command that judges the vault's notes as saved (Remove the examples: a link
 * just typed keeps what it links), so it never judges words still on their way.
 */
export async function saveAllFirst(): Promise<SaveOutcome> {
  const all = await Promise.all([...savers].map((s) => s.save()));
  if (all.includes("conflict")) return "conflict";
  return all.every((o) => o === "saved") ? "saved" : "failed";
}
