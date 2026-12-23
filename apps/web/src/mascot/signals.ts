// What the pages tell the mascot: the screen, the note on it, typing, saves. A tiny store the top
// bar reads; nothing here leaves the browser.
import { useSyncExternalStore } from "react";
import type { Signals } from "./mood.ts";

let state: Signals = { screen: "other" };
const listeners = new Set<() => void>();

export function signal(patch: Partial<Signals>) {
  const next = { ...state, ...patch };
  if (Object.keys(next).every((k) => next[k as keyof Signals] === state[k as keyof Signals]))
    return;
  state = next;
  for (const f of listeners) f();
}

const subscribe = (f: () => void) => {
  listeners.add(f);
  return () => listeners.delete(f);
};

export const useSignals = () => useSyncExternalStore(subscribe, () => state);

/** Typing: the time now and then, and the text at most twice a second. */
let lastText = 0;
let trailing: ReturnType<typeof setTimeout> | undefined;
export function typed(text: () => string) {
  const now = Date.now();
  clearTimeout(trailing);
  if (now - lastText > 500) {
    lastText = now;
    signal({ typedAt: now, text: text() });
  } else {
    signal({ typedAt: now });
    trailing = setTimeout(() => {
      lastText = Date.now();
      signal({ text: text() });
    }, 500);
  }
}
