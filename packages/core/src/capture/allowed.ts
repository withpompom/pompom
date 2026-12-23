// The privacy states' one gate in core (docs/capture-plan.md section 5; docs/capture-step2-plan.md
// part C): what each state allows a capture in the queue, asked through this function alone, so no
// later step (naming by a model, notifications) can reach a capture's words another way.
import type { Row } from "./queue.ts";

export type Use = "show" | "keep-public" | "local-model" | "cloud-model" | "notify";

/** A notification about a capture says only this, whatever its state: a name can be private. */
export const NOTIFY_WORDS = "Capture ready";

/** Whether some part of the capture could not be read: it then cannot be made public. */
export function unread(row: Pick<Row, "reasons">): boolean {
  try {
    const reasons = JSON.parse(row.reasons) as unknown;
    return (
      !Array.isArray(reasons) ||
      reasons.some((r) => typeof r === "string" && r.startsWith("unread:"))
    );
  } catch {
    return true;
  }
}

/**
 * Whether a capture may be put to a use now. Shown on Pompom's own screens always; kept outside
 * Private only when clear, or private and said public for its current revision with nothing left
 * unread; a local model once checked; a notification, only ever with NOTIFY_WORDS. A cloud model
 * never sees a capture in the queue: after Keep it is a note, and the vault's rules decide.
 */
export function allowed(
  row: Pick<Row, "privacy" | "reasons" | "revision" | "public_rev">,
  use: Use,
): boolean {
  switch (use) {
    case "show":
    case "notify":
      return true;
    case "local-model":
      return row.privacy !== "checking";
    case "cloud-model":
      return false;
    case "keep-public":
      if (row.privacy === "clear") return !unread(row);
      return row.privacy === "private" && row.public_rev === row.revision && !unread(row);
  }
}
