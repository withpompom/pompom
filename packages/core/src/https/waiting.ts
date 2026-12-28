// What a server waits for before it can serve, in the words the terminal says.

/**
 * An HTTPS key that is lost or wrong (`key`: doctor --fix makes a new one), or a secrets store that
 * is locked or does not answer (`unanswered`: doctor --fix makes no new key while it is so).
 */
export type KeyWait = "key" | "unanswered";

/** Said when the server waits for an HTTPS key it cannot read: it never serves until fixed. */
export const KEY_WAIT =
  "Pompom is waiting for its HTTPS key, which cannot be read. Run pompom doctor --fix at the terminal.";

/** Said when the server waits for the secrets store itself: it serves by itself once it answers. */
export const STORE_WAIT =
  "Pompom is waiting for this computer's keyring, which is locked or does not answer. Unlock it, or sign in at the computer itself; Pompom tries again each minute.";

export const keyWaitWords = (wait: KeyWait): string =>
  wait === "unanswered" ? STORE_WAIT : KEY_WAIT;
