// The window's words for a drop on the Dock (docs/dock-steps4-6-plan.md, 4.4), on their own so the
// page's tests can read them without capture's workers.

/**
 * Why a file dropped on the Dock was not captured, as the window says it (4.4): the page holds the
 * words for each. Every refusal word the copy or the server gives comes down to one of these.
 */
export const DOCK_LINE_REASONS = [
  "too-large",
  "in-icloud",
  "kind",
  "name",
  "switched-off",
  "busy",
  "unreadable",
  "failed",
] as const;
export type DockLineReason = (typeof DOCK_LINE_REASONS)[number];

/** A refusal's word, the copy's or the server's, as one of the window's reasons; any other is "failed". */
export function dockLineReason(word: string): DockLineReason {
  switch (word) {
    case "too-large":
    case "in-icloud":
    case "kind":
    case "name":
    case "switched-off":
    case "busy":
      return word;
    // A Markdown file is opened, never staged; one that came anyway is not a kind captured.
    case "markdown":
      return "kind";
    // Not a plain file, or one that changed or grew while it was read.
    case "not-a-file":
    case "unreadable":
    case "grew":
    case "changed":
      return "unreadable";
    default:
      return "failed";
  }
}
