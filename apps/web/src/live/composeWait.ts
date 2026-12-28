// A half-typed word of an input method is not the writer's text yet (13 December 2026): a save
// Pompom makes by itself waits until the word is confirmed or cancelled, so "shi" never reaches the
// file, other apps or a checkpoint. A save somebody asks for (Cmd-S) never waits;
// leaving the note waits too, as long at most, then saves what is there.
// Kept apart from LiveEditor, with nothing of the browser in it, so the rule is tested on its own.

/** How often a waiting save looks again. */
export const COMPOSE_LOOK_MS = 100;
/** The longest one word holds a save: Safari can forget to say that a composition ended. */
export const COMPOSE_WAIT_MS = 10_000;

export function composeWait(composing: () => boolean, now: () => number = () => performance.now()) {
  /** When the first save this word held back was due. */
  let since: number | undefined;
  return {
    /** An input method begins a word: it has a wait of its own. */
    began(): void {
      since = undefined;
    },
    /** Whether a save made by itself waits now. */
    waits(): boolean {
      if (!composing()) {
        since = undefined;
        return false;
      }
      const at = now();
      since ??= at;
      return at - since < COMPOSE_WAIT_MS;
    },
  };
}
