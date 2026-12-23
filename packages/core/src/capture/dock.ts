// What a file dropped on the Dock app may become (docs/dock-steps4-6-plan.md, 4.3): a capture when
// its bytes are a PDF, a picture or plain text, by capture's own classification (`sniff`), as a
// drop on the page would be. A Markdown file is opened in the window, never captured: the copy
// never stages one, and one that arrives anyway is refused here. Anything else is refused.
import { sniff } from "./check-worker.ts";

/** Why a file from the Dock was not made a capture, as the copy is told it. */
export type DockRefusal = "markdown" | "kind" | "name";

const MARKDOWN = /\.(md|markdown|mdown|mkd)$/i;
// biome-ignore lint/suspicious/noControlCharactersInRegex: control characters are refused
const NOT_A_NAME = /[/\\\u0000-\u001f]/;

/** Whether the Dock's file may be captured; its refusal if not. */
export function dockAdmission(bytes: Uint8Array, name: string): DockRefusal | undefined {
  if (name.length < 1 || name.length > 255 || NOT_A_NAME.test(name)) return "name";
  if (MARKDOWN.test(name)) return "markdown";
  const kind = sniff(bytes);
  return kind === "pdf" || kind === "picture" || kind === "text" ? undefined : "kind";
}

export { DOCK_LINE_REASONS, type DockLineReason, dockLineReason } from "./dock-words.ts";
