// Put in a note into the note you have open (docs/ask-followups-plan.md, 4.5): the server checks
// and writes, and the editor makes exactly that version one step of its own history, so one Cmd-Z
// takes it back (rule 15), drawn as an agent's change. Only the version the accept says it wrote
// (by its hash), and only when it is the note as it was with the words shown added at its end, is
// taken so; anything else, another tab's identical words included, comes in as any outside change.

import { nextMoveInPlace } from "../route.ts";

const WAIT_MS = 30_000;
const expected = new Map<string, { text: string; hash: string; at: number }>();

/** The accept wrote `text` at the end of `path` as the version `hash`: the editor may take it. */
export function notePut(path: string, text: string, hash: string, now = Date.now()): void {
  expected.set(path, { text, hash, at: now });
  // Handed over in memory: the note it opens is drawn in place (docs/stale-page-plan.md, 2).
  nextMoveInPlace();
  globalThis.dispatchEvent?.(new CustomEvent("pompom-put", { detail: { path } }));
}

/** The words added, when `after` is `before` with exactly the expected put at its end. */
function added(before: string, after: string, text: string): string | undefined {
  const lf = (s: string) => s.replace(/\r\n/g, "\n");
  const head = lf(before).replace(/\s+$/, "");
  const tail = `\n\n${lf(text)}\n`;
  return lf(after) === head + tail ? tail : undefined;
}

/**
 * Whether the version `hash` taken in is the put the accept wrote for this note. Asked once per
 * version: a match ends the expectation, and so does its time running out.
 */
export function takePut(
  path: string,
  before: string,
  after: string,
  hash: string,
  now = Date.now(),
): boolean {
  const e = expected.get(path);
  if (!e) return false;
  if (now - e.at > WAIT_MS) {
    expected.delete(path);
    return false;
  }
  if (e.hash !== hash || added(before, after, e.text) === undefined) return false;
  expected.delete(path);
  return true;
}

/**
 * The editor took the version in before the accept said it wrote it: the words at the end of `doc`
 * that are the put, if `hash` is that version and the doc is it still. Then the editor makes them
 * its own step after all.
 */
export function putTakenAlready(
  path: string,
  doc: string,
  hash: string,
  now = Date.now(),
): string | undefined {
  const e = expected.get(path);
  if (!e || e.hash !== hash || now - e.at > WAIT_MS) return undefined;
  const lf = (s: string) => s.replace(/\r\n/g, "\n");
  const tail = `\n\n${lf(e.text)}\n`;
  if (!lf(doc).endsWith(tail)) return undefined;
  expected.delete(path);
  return tail;
}

// A capture added to the note you have open (docs/capture-step3-plan.md, section 3 C): the card
// names the version its Keep wrote, and the editor takes exactly that version in as one step of its
// own history, whose undo is the card's Undo (`capture unkeep`), so one Cmd-Z takes out the words
// and the attachments together. Matched by the version alone: the hold kept anything else from
// writing the note between the text the editor had and the Keep's.

const captures = new Map<string, { id: string; hash: string; at: number }>();

/** The Keep of capture `id` wrote `path` as the version `hash`: the editor may take it as its step. */
export function noteCaptureAdd(path: string, id: string, hash: string, now = Date.now()): void {
  captures.set(path, { id, hash, at: now });
  nextMoveInPlace();
}

/** The capture whose addition the version `hash` is, once: a match or its time ends it. */
export function takeCaptureAdd(path: string, hash: string, now = Date.now()): string | undefined {
  const e = captures.get(path);
  if (!e) return undefined;
  if (now - e.at > WAIT_MS || e.hash === hash) captures.delete(path);
  return e.hash === hash && now - e.at <= WAIT_MS ? e.id : undefined;
}

/** Cards waiting for an editor to hold a version. */
const waiting = new Set<(path: string, hash: string) => void>();

/** The editor holds the version `hash` of `path` now: whoever waits for it hears. */
export function tookVersion(path: string, hash: string): void {
  for (const w of [...waiting]) w(path, hash);
}

/** Resolves once an editor holds the version `hash` of `path`, or after `ms` without one. */
export function versionTaken(path: string, hash: string, ms = 3000): Promise<boolean> {
  return new Promise((resolve) => {
    const done = (ok: boolean) => {
      clearTimeout(timer);
      waiting.delete(on);
      resolve(ok);
    };
    const on = (p: string, h: string) => {
      if (p === path && h === hash) done(true);
    };
    const timer = setTimeout(() => done(false), ms);
    waiting.add(on);
  });
}
