// Key names as this computer's keyboard prints them (Windows check, 8 December 2026: the
// bar said "Cmd K" on Windows). Pompom's words name keys the Mac way, Cmd and Option; elsewhere
// the same keys are Ctrl and Alt, as CodeMirror's "Mod" and the page's own handlers take them.

/** Whether this computer names its keys the Mac way. */
export const macKeys = (platform = typeof navigator === "undefined" ? "" : navigator.platform) =>
  /Mac|iP(hone|ad|od)/.test(platform);

/** The words with Cmd and Option as this computer names them: Ctrl and Alt off a Mac. */
export const keysHere = (words: string, mac = macKeys()) =>
  mac ? words : words.replace(/\bCmd\b/g, "Ctrl").replace(/\bOption\b/g, "Alt");

/**
 * Whether the bar names Ctrl-T as Add task's key: on a Mac only. Elsewhere the browser keeps Ctrl-T
 * for a new tab, so the page never gets it (19 December 2026); the button adds the task there.
 */
export const addTaskKeyShown = (mac = macKeys()) => mac;
