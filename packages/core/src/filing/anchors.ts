// The anchor a filed passage needs in its daily note (docs/night-filing-plan.md, section 7): an
// Obsidian block id, placed from the parsed note and mapped back to the file's own text, never by
// counting lines. An id already there is used; a new one never repeats one in the note. Placing it
// is a change to the day, so it is part of what the user answers, and it is read back before it is kept:
// if the note would read as anything but the same passage with this id, nothing is placed.
import { createHash } from "node:crypto";
import { offsetMap } from "../files/move.ts";
import { parseNote } from "../markdown/parse.ts";
import { type Passage, passagesOf } from "./passages.ts";

/** Ids Obsidian accepts: letters, digits and dashes. */
export const BLOCK_ID = /^[A-Za-z0-9-]+$/;

/** A new id for a passage, from its words, so the same suggestion names the same id each time. */
export function newBlockId(text: string, taken: Iterable<string>): string {
  const used = new Set([...taken].map((t) => t.toLowerCase()));
  const digest = createHash("sha256").update(text).digest();
  // Base 36 from the digest: four characters first, longer only if those are taken.
  let n = digest.readBigUInt64BE(0);
  let tail = "";
  for (let i = 0; i < 12; i++) {
    tail += (n % 36n).toString(36);
    n /= 36n;
    const id = `f-${tail}`;
    if (tail.length >= 4 && !used.has(id)) return id;
  }
  for (let k = 2; ; k++) if (!used.has(`f-${tail}${k}`)) return `f-${tail}${k}`;
}

export type Placed =
  | { ok: true; text: string; id: string; added: boolean }
  | { ok: false; why: "not composed" | "moved" | "reads differently" | "duplicate id" };

/**
 * The daily note's text with the passage's block id in place: unchanged if it has one. `passage`
 * is as read from this very text; `id` the new one to give it.
 */
export function placeAnchor(path: string, original: string, passage: Passage, id: string): Placed {
  const parsed = parseNote(path, original);
  const day = passagesOf(parsed, original);
  const now = day.passages.find((p) => p.pos === passage.pos);
  if (!now || now.hash !== passage.hash || now.anchorAt !== passage.anchorAt)
    return { ok: false, why: "moved" };
  if (now.blockId) {
    if (day.duplicateIds.includes(now.blockId)) return { ok: false, why: "duplicate id" };
    return { ok: true, text: original, id: now.blockId, added: false };
  }
  if (!BLOCK_ID.test(id) || parsed.blockIds.some((b) => b.toLowerCase() === id.toLowerCase()))
    return { ok: false, why: "duplicate id" };
  const map = offsetMap(original);
  if (!map) return { ok: false, why: "not composed" };
  const at = map.original(now.anchorAt);
  const text = `${original.slice(0, at)} ^${id}${original.slice(at)}`;
  // Read back: the same passages, in the same order and words, this one now with its id, and no
  // other block's id changed.
  const after = passagesOf(parseNote(path, text), text);
  const same =
    after.passages.length === day.passages.length &&
    after.passages.every((p, i) => {
      const before = day.passages[i] as Passage;
      return (
        p.hash === before.hash && (i === now.pos ? p.blockId === id : p.blockId === before.blockId)
      );
    }) &&
    after.duplicateIds.length === day.duplicateIds.length;
  return same ? { ok: true, text, id, added: true } : { ok: false, why: "reads differently" };
}

/**
 * The daily note's text with an anchor this filing added taken out again, if it is still exactly
 * where and as it was put; otherwise the text unchanged.
 */
export function removeAnchor(path: string, original: string, id: string): string {
  const parsed = parseNote(path, original);
  const day = passagesOf(parsed, original);
  const p = day.passages.find((x) => x.blockId === id);
  if (!p || day.duplicateIds.includes(id)) return original;
  const map = offsetMap(original);
  if (!map) return original;
  const end = map.original(p.anchorAt);
  const mark = ` ^${id}`;
  // The id sits at the end of the paragraph's text, with any spaces after it that the line had.
  const head = original.slice(0, end);
  const trimmed = head.replace(/[ \t]+$/, "");
  if (!trimmed.endsWith(mark)) return original;
  const text = `${trimmed.slice(0, -mark.length)}${head.slice(trimmed.length)}${original.slice(end)}`;
  const after = passagesOf(parseNote(path, text), text);
  const same =
    after.passages.length === day.passages.length &&
    after.passages.every((q, i) => {
      const before = day.passages[i] as Passage;
      return (
        q.hash === before.hash &&
        (before.blockId === id ? !q.blockId : q.blockId === before.blockId)
      );
    });
  return same ? text : original;
}
