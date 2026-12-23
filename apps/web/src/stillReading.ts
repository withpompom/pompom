// "Pompom is still reading your notes": said wherever a list comes from the index alone (the Files
// panel, search) while a first or whole reading goes on, when a note not read yet is missing there
// and would look lost (12 December 2026). One watch for the page, so a search begun in the
// middle says it at once.

import { useEffect, useSyncExternalStore } from "react";
import { indexProgress } from "./api.ts";

type Progress = { indexing: boolean; done: number; total: number };

/** A reading shorter than this says nothing: a line that comes and goes at once only distracts. */
export const QUIET_MS = 2500;
const LOOK_MS = 1000;
/** A whole reading that begins while the page is open tells it nothing until it ends: looked for. */
const IDLE_MS = 20_000;

const count = (n: number) => n.toLocaleString("en-GB");

/** The words, or none: nothing is being read, or the reading has not gone on long enough to say. */
export function stillReadingLine(p: Progress | undefined, going: number): string | undefined {
  // Done and total are the last reading's until the new one has counted.
  if (!p?.indexing || p.done >= p.total || going < QUIET_MS) return undefined;
  return `Pompom is still reading your notes (${count(p.done)} of ${count(p.total)}). Some may not show yet.`;
}

/** Asks how far the reading is while one goes on, and not at all otherwise. */
export function watchReading(
  ask: () => Promise<Progress | undefined>,
  told: (line: string | undefined) => void,
  now: () => number = () => performance.now(),
) {
  let since: number | undefined;
  let asking = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const look = async () => {
    if (asking) return;
    asking = true;
    clearTimeout(timer);
    timer = undefined;
    const p = await ask();
    asking = false;
    // Not answered (Pompom restarting) while a reading went on: asked again, the line away.
    if (p?.indexing) since ??= now();
    else if (p) since = undefined;
    told(stillReadingLine(p, since === undefined ? 0 : now() - since));
    if (since !== undefined) timer = setTimeout(() => void look(), LOOK_MS);
  };
  return look;
}

let line: string | undefined;
const heard = new Set<() => void>();
const look = watchReading(indexProgress, (next) => {
  if (next === line) return;
  line = next;
  for (const h of heard) h();
});
let idle: ReturnType<typeof setInterval> | undefined;
const subscribe = (h: () => void) => {
  heard.add(h);
  idle ??= setInterval(() => {
    if (!document.hidden) void look();
  }, IDLE_MS);
  return () => {
    heard.delete(h);
    if (heard.size) return;
    clearInterval(idle);
    idle = undefined;
  };
};

/** The line to show now, if any. `version`: the vault's changes, each a moment to look again. */
export function useStillReading(version: number): string | undefined {
  // biome-ignore lint/correctness/useExhaustiveDependencies: looked at again as the vault changes
  useEffect(() => void look(), [version]);
  return useSyncExternalStore(subscribe, () => line);
}
