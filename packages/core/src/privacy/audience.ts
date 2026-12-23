// Who receives what, as AGENTS.md's rule 8 and decisions 10 and 11 say. Eligibility is
// separate from content: an audience first, then what it may hold. Anything not listed is closed.
import type { Privacy } from "./classify.ts";

export type Audience =
  /** Pompom's own screens in the browser, signed in. */
  | { kind: "browser" }
  /** The CLI in your terminal: private and unknown only with a grant (decision 11). */
  | { kind: "cli"; granted: boolean }
  /**
   * An outside client (step 14), by the id the server found from its token: private and unknown
   * only with a grant to it. `granted` here can only narrow: `send` reads the client's own record.
   */
  | { kind: "client"; id: string; granted: boolean }
  /**
   * What Pompom adds by itself to a handover, Copy for another AI (docs/chatbot-bridge-plan.md,
   * 4.1 and 5): passages from a note's links and backlinks or a topic, for the owner's browser and
   * the terminal alike. Never granted, whoever asks: the user did not choose them, and the text is
   * pasted into another company's chatbot.
   */
  | { kind: "handover" }
  /** Pompom's own cloud model calls. */
  | { kind: "cloud-model" }
  /** A model on this Mac: closed until Phase 2a decides. */
  | { kind: "local-model" }
  | { kind: "notification" }
  | { kind: "reminders" }
  /** Encrypted copies of Pompom's records. */
  | { kind: "backup"; encrypted: boolean }
  /** Diagnostics only: never note text. */
  | { kind: "log" };

/** Whether text of this privacy may go to this audience. */
export function mayReceive(audience: Audience, privacy: Privacy): boolean {
  switch (audience.kind) {
    case "browser":
      return true;
    case "backup":
      return audience.encrypted;
    case "cli":
    case "client":
      return privacy === "public" || audience.granted;
    case "handover":
    case "cloud-model":
    case "notification":
    case "reminders":
      return privacy === "public";
    case "local-model":
    case "log":
      return false;
    default:
      return false;
  }
}

/** Whether an audience sees everything, so nothing need be left out for it. */
export const seesEverything = (audience: Audience) =>
  audience.kind === "browser" ||
  (audience.kind === "backup" && audience.encrypted) ||
  ((audience.kind === "cli" || audience.kind === "client") && audience.granted);
