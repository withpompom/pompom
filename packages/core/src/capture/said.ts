// Keep as an answer (docs/chatbot-bridge-plan.md, 4.3 and 5): which chatbot an answer the user
// pasted came from. Set only by the owner (the browser, or `capture submit --said` in the
// terminal), from this fixed list, and kept apart from `source_name`, the approved program's name,
// so a pasted answer can never pass as a program's capture.

/** The chatbots an answer may be said to come from, in the menu's order. */
export const SAID = ["chatgpt", "claude", "gemini", "copilot", "other"] as const;
export type Said = (typeof SAID)[number];

/** Each one's name as the card and the note's `from:` give it. */
export const SAID_NAMES: Record<Said, string> = {
  chatgpt: "ChatGPT",
  claude: "Claude",
  gemini: "Gemini",
  copilot: "Copilot",
  other: "another AI",
};

/** The routes a person pastes from: the browser and the terminal, never a program's or a clip's. */
export const SAID_ROUTES: ReadonlySet<string> = new Set(["browser", "terminal"]);

/** A stored value read back: one from the list, or nothing (an old row, or a damaged record). */
export function saidOf(value: unknown): Said | null {
  return typeof value === "string" && (SAID as readonly string[]).includes(value)
    ? (value as Said)
    : null;
}
