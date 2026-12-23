// What the Captures tray and the card share: a capture as `capture list` gives it, and its
// privacy in words; its kind's words come from core (`@pompom/core/capture-kind`).
import { noteWords } from "./route.ts";

/** One capture as `capture list` gives it. */
export interface Listed {
  id: string;
  kind: string;
  route: string;
  sourceName: string | null;
  title: string;
  privacy: "checking" | "clear" | "private" | "unread";
  reasons: string[];
  state: string;
  received: number;
  firstSeen: number | null;
  decided: number | null;
  notePath?: string;
  revision: number;
  picture: { width: number; height: number } | null;
  words: boolean;
  changeId?: number;
  pending: boolean;
  back?: "failed" | "changed" | "expired";
  asking?: {
    name?: string;
    fullAddress?: boolean;
    requested: string;
    destination: "Private's Inbox";
  };
  /** Private, but "It is public" was said for this revision: Keep puts it outside Private. */
  saidPublic?: true;
  /** A pasted answer: which chatbot the user said it came from (Keep as an answer). */
  said?: Said;
  /**
   * While checking: its first file part starts as a picture, by its first bytes (core's
   * `firstPicture`, given by `capture list` and `capture show`), known before the check ends.
   */
  firstPicture?: boolean;
}
export interface Listing {
  captures: Listed[];
  hidden: number;
  used: number;
  limit: number;
  goTomorrow: number;
  full: boolean;
}

/** The words for a reason the check gave, never the thing it found. */
const REASON_WORDS: Record<string, string> = {
  card: "a card number",
  account: "a bank account number",
  key: "a key or token",
  password: "a password",
  code: "a sign-in or verification code",
  identity: "an identity number",
  "link-key": "a link that can hold a private key",
};

/** Its privacy in a few words, when it is not clear. */
export function privacyWords(c: Pick<Listed, "privacy" | "reasons" | "saidPublic">): string | null {
  if (c.privacy === "clear" || c.privacy === "checking") return null;
  if (c.saidPublic) return "You said it is not private";
  if (c.privacy === "unread") return "Some of it could not be read, so it is kept as private";
  const found = c.reasons.find((r) => r in REASON_WORDS);
  if (found) return `Private: it looks like it has ${REASON_WORDS[found]}`;
  if (c.reasons.includes("chosen")) return "Private: you kept it privately";
  if (c.reasons.includes("marked")) return "Private: it was sent as private";
  return "Private";
}

/** The chatbots a pasted answer may come from, in the menu's order, as core names them. */
export const SAID_NAMES = {
  chatgpt: "ChatGPT",
  claude: "Claude",
  gemini: "Gemini",
  copilot: "Copilot",
  other: "another AI",
} as const;

/** The chatbots in the menu's order, as core's fixed list (`capture/said.ts`). */
export const SAID = ["chatgpt", "claude", "gemini", "copilot", "other"] as const;
export type Said = (typeof SAID)[number];

/** A capture still deciding (checking or waiting) is shown in the list of those waiting. */
export const waiting = (c: Pick<Listed, "state" | "pending">) =>
  !c.pending && (c.state === "ready" || c.state === "checking");

/**
 * A recorded save not yet carried out (a Save given while checking): out of the waiting list, but
 * still in the tray, with its Undo, until it is carried out (capture fixes I1).
 */
export const saving = (c: Pick<Listed, "state" | "pending">) =>
  c.pending && (c.state === "ready" || c.state === "checking");

/**
 * A picture-shaped frame from the first paint, never the file icon, only for a capture whose part
 * starts as a picture (docs/capture-fixes-plan.md, C): its size is known once checked; while it is
 * checked, a screen capture always is one, and another file when the server says so by its first
 * bytes. Any other file has its icon from the first paint, never a frame that then jumps (rule 17).
 */
export const pictureFrame = (
  c: Pick<Listed, "picture" | "kind" | "privacy" | "route" | "firstPicture">,
) =>
  !!c.picture ||
  (c.kind === "file" &&
    c.privacy === "checking" &&
    (c.route === "screen" || c.firstPicture === true));

/**
 * Its words may be copied: once checked when it has words, and while checked a text or a link, whose
 * words are what was sent (Copy is the user's own act, open before the check: the plan's C).
 */
export const textCopyable = (c: Pick<Listed, "words" | "privacy" | "kind">) =>
  c.words || (c.privacy === "checking" && (c.kind === "text" || c.kind === "link"));

/** A recorded answer returned to the tray, with the ordinary choices available again. */
export function backWords(back: Listed["back"]): string | null {
  if (back === "failed") return "Pompom couldn't save this. It's still here.";
  if (back === "changed") return "This capture changed before it was saved. Choose again.";
  if (back === "expired") return "This waited too long to save. Choose again.";
  return null;
}

/** A folder as the tray names it: the vault's own top has no name of its own. */
const placeWords = (folder: string) => folder || "the top of the vault";

/** The same reason words as the card, without quoting the private passage. */
export function askingWords(c: Pick<Listed, "asking" | "privacy" | "reasons">): string | null {
  if (!c.asking) return null;
  const found = c.reasons.find((r) => r in REASON_WORDS);
  const why =
    c.privacy === "unread"
      ? "Some of it could not be read"
      : found
        ? `It looks like it has ${REASON_WORDS[found]}`
        : c.reasons.includes("chosen")
          ? "You kept it privately"
          : c.reasons.includes("marked")
            ? "It was sent as private"
            : "It looks private";
  return `${why}, so it would go to ${c.asking.destination}, not ${placeWords(c.asking.requested)}. Save it there?`;
}

/**
 * Decision 36, and its line (decided 5 December 2026): a capture that
 * asked because its check turned it private, checked again by Try again and found clear, has the first answer carried out. Said for a moment where it was asked: "Saved to <folder> after a second
 * check". Given the capture as the list now gives it: the words only once the list says it is saved
 * (state "kept"), naming where the note is, never where it was first asked, since another page may
 * have saved it elsewhere; null once it went another way (still asking, undone, discarded, come
 * back, stopped part way, or gone from the list, which is no proof of a save), undefined while the
 * check, the recorded save or the write itself still runs.
 */
export function secondCheckSaved(
  now: Pick<Listed, "privacy" | "pending" | "state" | "notePath"> | undefined,
): string | null | undefined {
  if (!now) return null;
  if (now.state === "kept") {
    if (now.notePath === undefined) return null;
    const where = /^Daily\/\d{4}-\d{2}-\d{2}\.md$/.test(now.notePath)
      ? noteWords(now.notePath)
      : placeWords(now.notePath.split("/").slice(0, -1).join("/"));
    return `Saved to ${where} after a second check`;
  }
  if (now.privacy === "checking" || now.pending || now.state === "keeping") return undefined;
  return null;
}

/** A capture already going to Private: Keep private is not offered beside Keep. */
/**
 * Where a capture goes: private once read as private or not read, and already while checking when
 * it was sent as private or kept privately, which no check can undo (queue.ts HELD_PRIVATE). The
 * row shows while the check runs behind (capture fixes part C), so it must not say Today first.
 */
export const goesPrivate = (c: Pick<Listed, "privacy" | "saidPublic" | "reasons">) =>
  (c.privacy === "private" ||
    c.privacy === "unread" ||
    (c.privacy === "checking" && (c.reasons.includes("marked") || c.reasons.includes("chosen")))) &&
  !c.saidPublic;
