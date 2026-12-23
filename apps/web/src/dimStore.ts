// "Dim the rest" as the page knows it (docs/keyboard-plan.md, section 5). The setting is a line in
// the vault's pompom.yaml (`dim_the_rest: on`), read and written through the settings commands, the
// same way for the settings page, the note's "…" menu and the block menu's Note ›. This module only
// keeps the value this page last saw, so the editor can read it without asking, and tells whoever
// listens when it changes.
import { call, onChange } from "./api.ts";

let on = false;
const listeners = new Set<() => void>();

const set = (to: boolean) => {
  if (to === on) return;
  on = to;
  for (const l of [...listeners]) l();
};

/** Whether Dim the rest is on, as last read or chosen. */
export const dimOn = () => on;

/** Listening to the vault while anyone listens here: a change to pompom.yaml (another tab, the terminal, a hand edit) is read again. */
let stopWatching: (() => void) | undefined;

/** Told whenever the value changes; the returned function stops it. */
export function onDim(listener: () => void): () => void {
  listeners.add(listener);
  if (!stopWatching)
    stopWatching = onChange((c) => {
      if (c.type === "changed" && (c.all || !c.paths || c.paths.includes("pompom.yaml")))
        void loadDim();
    });
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0) {
      stopWatching?.();
      stopWatching = undefined;
    }
  };
}

/** The value the vault last confirmed, by a read or a save: what a failed save goes back to. */
let confirmed = false;
/** Bumped by every save and every read: an answer to an older one is out of date and dropped. */
let generation = 0;
/** Saves not yet answered, and the line they wait in, one at a time and in order. */
let unanswered = 0;
let queue: Promise<void> = Promise.resolve();

/** Read the setting from the vault; a server that cannot answer leaves it as it was. */
export async function loadDim(): Promise<void> {
  const mine = ++generation;
  await queue;
  if (mine !== generation) return;
  try {
    const r = await call<{ settings: { dim_the_rest?: unknown } }>("settings show", {});
    // A save or a newer read began meanwhile: this answer may be older than what it would undo.
    if (mine !== generation) return;
    const v = r.settings.dim_the_rest;
    if (v === "on" || v === "off") {
      confirmed = v === "on";
      set(confirmed);
    }
  } catch {}
}

/**
 * Choose it: shown at once, kept in pompom.yaml, and put back to the last confirmed value if the
 * vault would not keep it. Saves go one at a time in the order chosen, so two in flight cannot
 * answer out of turn.
 */
export function setDim(to: boolean): Promise<void> {
  generation++;
  unanswered++;
  set(to);
  const save = queue.then(() =>
    call("settings set", { name: "dim_the_rest", value: to ? "on" : "off" }).then(
      () => {
        confirmed = to;
        return true;
      },
      () => false,
    ),
  );
  queue = save.then((ok) => {
    unanswered--;
    // Only the last save still waiting decides what is shown.
    if (!ok && unanswered === 0) set(confirmed);
  });
  return queue;
}
