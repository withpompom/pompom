// Filing what the user accepted (docs/night-filing-plan.md, section 8): every accepted suggestion
// compiled into one change, one write per file, checked against each file's hash. An answer covers
// what was shown, this passage at these words into this owned section of this note; if any of them
// changed, the answer lapses and the suggestion comes back as new. Nothing is written while a tab
// has unsaved typing in a file the batch would write: it waits, and stays one change.

import { CommandError } from "../commands/registry.ts";
import { parseNote, titleOf } from "../markdown/parse.ts";
import { propertiesAt } from "../markdown/properties-at.ts";
import { classifyNote } from "../privacy/classify.ts";
import { dayOfPath } from "../tasks/tasks.ts";
import { inPrivateFolder } from "../vault/private.ts";
import type { ChangeOp } from "../write/journal.ts";
import { sha256 } from "../write/records.ts";
import { savedAsUtf8 } from "../write/saved-as-utf8.ts";
import { guardOf, WriteConflict } from "../write/writer.ts";
import { placeAnchor } from "./anchors.ts";
import { LOOK_BACK_DAYS } from "./feature.ts";
import { passagesOf } from "./passages.ts";
import { type Chosen, destKey, type FilingDeps, planFiling, type Suggestion } from "./plan.ts";
import {
  LAST_ENDINGS,
  OWNER_PROPERTY,
  sectionOf,
  withEntries,
  withOwnerProperty,
} from "./section.ts";
import { passageKey, type Shown, shapeOf } from "./store.ts";
import { settleUnsettled } from "./undo.ts";

export type Lapse =
  | "not utf-8"
  | "not shown"
  | "changed"
  | "moved"
  | "privacy"
  | "section"
  | "reads differently";

export interface Filed {
  id: string;
  from: string;
  to: string;
  anchor: string;
  /** The entry's line in `to` (1-based), so a link can open the note at it. */
  line?: number | undefined;
}

export interface AcceptResult {
  filed: Filed[];
  lapsed: Array<{ id: string; why: Lapse }>;
  /** Files a tab has unsaved typing in: nothing was written, and the batch waits for them. */
  waiting: string[];
  change?: number;
  durable?: boolean;
}

export interface AcceptDeps extends FilingDeps {
  today: string;
  now: number;
  author: string;
  /** Files among these a tab has unsaved typing in (the server knows; a terminal alone has none). */
  typingIn?: (paths: string[]) => string[];
}

const WHY_WORDS: Record<Lapse, string> = {
  "not utf-8":
    "its day or its note is not saved as UTF-8, so writing there would damage its letters",
  "not shown": "it was not among the suggestions shown",
  changed: "its words or its note changed since it was shown",
  moved: "the passage moved or changed in its day",
  privacy: "its day is private now and the note it would go into is not",
  section: "the Echoes from your daily notes section changed",
  "reads differently": "the note would read differently",
};
export const lapseWords = (why: Lapse) => WHY_WORDS[why];

/** File the shown suggestions named, or every one a run showed. */
export function acceptFiling(
  d: AcceptDeps,
  ids: string[] | { run: string },
  /** A note the user named for one passage, offered and shown just now (`file to`). */
  chosen?: Chosen,
): AcceptResult {
  const { store, writer, index, policy } = d;
  const lapsed: AcceptResult["lapsed"] = [];
  const asked: Shown[] = [];
  for (const id of Array.isArray(ids) ? ids : store.allShown(ids.run).map((s) => s.id)) {
    const s = store.shown(id);
    if (s) asked.push(s);
    else lapsed.push({ id, why: "not shown" });
  }
  // What each day would suggest now: an answer holds only for a suggestion still the same.
  const now = new Map<string, { s: Suggestion; shown: Shown }>();
  for (const day of new Set(asked.map((s) => s.day))) {
    const date = dayOfPath(day);
    if (!date) continue;
    const p = planFiling(d, {
      today: d.today,
      now: d.now,
      lookBack: LOOK_BACK_DAYS,
      day: date,
      allMaybes: true,
      ...(chosen && chosen.from === day ? { chosen } : {}),
    });
    for (const x of p.offers) now.set(x.s.id, { s: x.s, shown: x.shown });
  }
  const bound: Array<{ shown: Shown; s: Suggestion }> = [];
  // Found by its day, place and note: a passage given its anchor by another answer since keeps its
  // binding, which is to these words at this place into this note's section.
  const offerOf = (shown: Shown) =>
    [...now.values()].find(
      (x) => x.s.from === shown.day && x.s.pos === shown.pos && x.s.to === shown.dest,
    );
  for (const shown of asked) {
    const cur = offerOf(shown);
    // The same words, at the same place, into the same note: by its identity, not its path alone.
    if (
      !cur ||
      cur.shown.passageHash !== shown.passageHash ||
      cur.s.to !== shown.dest ||
      cur.shown.destId !== shown.destId ||
      cur.shown.pos !== shown.pos ||
      // A Maybe is bound to its evidence as shown: the note's line and the words quoted from it.
      // One whose evidence was cleared (records.ts) has nothing to be bound to, whatever is offered.
      cur.shown.evidence !== shown.evidence ||
      (shown.byMeaning && shown.evidence === undefined)
    ) {
      lapsed.push({ id: shown.id, why: "changed" });
      continue;
    }
    if (cur.shown.sectionHash !== shown.sectionHash) {
      lapsed.push({ id: shown.id, why: "section" });
      continue;
    }
    bound.push({ shown, s: cur.s });
  }

  const paths = [...new Set(bound.flatMap((b) => [b.s.from, b.s.to]))];
  const waiting = d.typingIn?.(paths) ?? [];
  if (waiting.length) return { filed: [], lapsed, waiting };

  // The days first: each passage's anchor, placed on the text as it is now and read back.
  const original = new Map<string, Buffer>();
  const texts = new Map<string, string>();
  const readOnce = (path: string) => {
    if (!original.has(path)) {
      const bytes = writer.read(path);
      if (!bytes) return undefined;
      original.set(path, bytes);
      texts.set(path, bytes.toString("utf8"));
    }
    return texts.get(path);
  };
  const placed: Array<{ b: (typeof bound)[number]; id: string; added: boolean }> = [];
  for (const b of [...bound].sort((x, y) => x.s.pos - y.s.pos)) {
    const dayText = readOnce(b.s.from);
    const destText = readOnce(b.s.to);
    if (dayText === undefined || destText === undefined) {
      lapsed.push({ id: b.shown.id, why: "changed" });
      continue;
    }
    // The whole batch would be refused for this one (VaultWriter's net).
    if (!savedAsUtf8(original.get(b.s.to) as Buffer)) {
      lapsed.push({ id: b.shown.id, why: "not utf-8" });
      continue;
    }
    // Privacy judged again on the files as they are: a private day's words never into a note
    // that is not known to be private.
    const dayPrivate =
      inPrivateFolder(b.s.from) ||
      classifyNote(b.s.from, dayText, policy) !== "public" ||
      index.privacyOf(b.s.from) !== "public";
    const destPrivate =
      classifyNote(b.s.to, destText, policy) === "private" &&
      (index.privacyOf(b.s.to) ?? "unknown") === "private";
    if (dayPrivate && !destPrivate) {
      lapsed.push({ id: b.shown.id, why: "privacy" });
      continue;
    }
    const passage = passagesOf(parseNote(b.s.from, dayText), dayText).passages[b.s.pos];
    if (!passage || passage.hash !== b.shown.passageHash) {
      lapsed.push({ id: b.shown.id, why: "moved" });
      continue;
    }
    const r = placeAnchor(b.s.from, dayText, passage, b.s.anchor.id);
    if (!r.ok) {
      lapsed.push({ id: b.shown.id, why: r.why === "moved" ? "moved" : "reads differently" });
      continue;
    }
    // A day whose passage has its id already is only read.
    if (r.added && !savedAsUtf8(original.get(b.s.from) as Buffer)) {
      lapsed.push({ id: b.shown.id, why: "not utf-8" });
      continue;
    }
    texts.set(b.s.from, r.text);
    placed.push({ b, id: r.id, added: r.added });
  }

  // Then each note's entries, all of a note's at once, into its own section.
  const byDest = new Map<string, typeof placed>();
  for (const p of placed) byDest.set(p.b.s.to, [...(byDest.get(p.b.s.to) ?? []), p]);
  const filedHere: typeof placed = [];
  for (const [dest, list] of byDest) {
    const text = texts.get(dest) as string;
    const next = withEntries(
      dest,
      text,
      list.map((p) => ({
        day: p.b.s.day,
        line: `![[${p.b.s.from.replace(/\.md$/i, "")}#^${p.id}]]`,
      })),
    );
    const check = next === undefined ? undefined : sectionOf(dest, next);
    const holds =
      next !== undefined &&
      check?.kind === "owned" &&
      list.every((p) => check.entries.includes(`${p.b.s.from.replace(/\.md$/i, "")}#^${p.id}`)) &&
      // The note's own words before the section, and its properties, are as they were.
      wordsBefore(dest, next) === wordsBefore(dest, text) &&
      sameProperties(dest, text, next) &&
      // A first section: the note as it was, its record added in front, then the section.
      (sectionOf(dest, text).kind !== "none" ||
        next.startsWith(withOwnerProperty(text).replace(LAST_ENDINGS, "")));
    if (!holds) {
      for (const p of list) lapsed.push({ id: p.b.shown.id, why: "section" });
      continue;
    }
    texts.set(dest, next);
    filedHere.push(...list);
  }
  // A day whose every passage lapsed in a note keeps its text: only anchors with an entry are
  // written. Placed again from the original, so a lapsed one's anchor is not left behind.
  const keepDay = new Map<string, Array<(typeof placed)[number]>>();
  for (const p of filedHere) keepDay.set(p.b.s.from, [...(keepDay.get(p.b.s.from) ?? []), p]);
  for (const [day] of new Map([...placed].map((p) => [p.b.s.from, p]))) {
    const want = keepDay.get(day) ?? [];
    let text = (original.get(day) as Buffer).toString("utf8");
    for (const p of [...want].sort((x, y) => x.b.s.pos - y.b.s.pos)) {
      const passage = passagesOf(parseNote(day, text), text).passages[p.b.s.pos];
      const r = passage ? placeAnchor(day, text, passage, p.id) : undefined;
      if (!r?.ok)
        throw new CommandError(
          "failed",
          "Pompom could not find where those passages are now. Look again.",
        );
      text = r.text;
    }
    texts.set(day, text);
  }

  const ops: ChangeOp[] = [];
  for (const [path, bytes] of original) {
    const text = texts.get(path) as string;
    if (text !== bytes.toString("utf8"))
      ops.push({ op: "write", path, content: text, expected: sha256(bytes) });
  }
  if (ops.length === 0 || filedHere.length === 0) return { filed: [], lapsed, waiting: [] };

  const notes = new Set(filedHere.map((p) => p.b.s.to)).size;
  const n = filedHere.length;
  // History's words: "Echoed", never "Filed"; "librarian" and "no model" never show (history
  // props plan, section 4 items 3 and 6).
  const reason = `Echoed ${n} passage${n === 1 ? "" : "s"} from your days into ${notes} note${notes === 1 ? "" : "s"}, suggested by Pompom, accepted by you`;
  // Each pairing is recorded as being filed before the change, so a crash part way is found and
  // settled from the journal rather than forgotten.
  for (const p of filedHere)
    store.setPair({
      day: p.b.s.from,
      passage: `^${p.id}`,
      dest: destKey(index, p.b.s.to),
      state: "filing",
      at: d.now,
      shape: shapeOf(p.b.s.text),
      added: p.added,
    });
  let result: { id: number; durable: boolean };
  try {
    // Judged under these private tags: if they change before a stop is finished, it waits for the user.
    result = writer.change({
      kind: "filing",
      author: d.author,
      reason,
      ops,
      guard: guardOf(policy),
    });
  } catch (error) {
    // Taken back only if the change never began or was put back; one held for the user stays held.
    settleUnsettled({ index, writer, store });
    if (error instanceof WriteConflict)
      throw new CommandError("conflict", "A note changed just now; nothing was filed. Try again.");
    throw error;
  }
  const sectionAfter = new Map<string, string>();
  for (const dest of byDest.keys())
    sectionAfter.set(dest, sectionOf(dest, texts.get(dest) as string).hash);
  for (const p of filedHere) {
    const key = passageKey({ pos: p.b.s.pos, hash: p.b.shown.passageHash });
    store.rename(p.b.s.from, key, `^${p.id}`);
    store.setPair({
      day: p.b.s.from,
      passage: `^${p.id}`,
      dest: destKey(index, p.b.s.to),
      state: "filed",
      at: d.now,
      change: result.id,
      shape: shapeOf(p.b.s.text),
      added: p.added,
    });
  }
  store.forget(filedHere.map((p) => p.b.shown.id));
  // Other suggestions shown for the same notes stay bound: the section changed only by this.
  for (const [dest, after] of sectionAfter) {
    const before = bound.find((b) => b.s.to === dest)?.shown.sectionHash;
    if (before) store.rebindSection(dest, before, after);
  }
  return {
    filed: filedHere.map((p) => ({
      id: p.b.shown.id,
      from: p.b.s.from,
      to: p.b.s.to,
      anchor: p.id,
      line: entryLine(texts.get(p.b.s.to) as string, p.b.s.from, p.id),
    })),
    lapsed,
    waiting: [],
    change: result.id,
    durable: result.durable,
  };
}

/** The line (1-based) of a passage's entry in the note it was shown in, or undefined if not found. */
export function entryLine(text: string, day: string, id: string): number | undefined {
  const entry = `${day.replace(/\.md$/i, "")}#^${id}`;
  const lines = text.replace(/\r\n?/g, "\n").split("\n");
  // Ended by the link's close or alias, so f-abcd never finds f-abcd2 (Claude's review).
  const at = lines.findIndex((l) => l.includes(`${entry}]]`) || l.includes(`${entry}|`));
  return at < 0 ? undefined : at + 1;
}

/** The note's words before its days section, or all of them when it has none, without properties. */
function wordsBefore(path: string, text: string): string {
  const parsed = text.normalize("NFC").replace(/\r\n?/g, "\n");
  const s = sectionOf(path, text);
  const body = s.kind === "owned" ? parsed.slice(0, s.start) : parsed;
  // Without the properties, a byte order mark before them, and the blank line Pompom puts after a
  // block it adds.
  const at = propertiesAt(body);
  return body
    .slice(at.kind === "block" ? at.end : at.start)
    .replace(/^\n+/, "")
    .trimEnd();
}

/** The properties are the same, but for Pompom's own record of the section. */
function sameProperties(path: string, before: string, after: string): boolean {
  const a = { ...parseNote(path, before).properties };
  const b = { ...parseNote(path, after).properties };
  delete a[OWNER_PROPERTY];
  delete b[OWNER_PROPERTY];
  return JSON.stringify(a) === JSON.stringify(b);
}

export const filedWords = (r: AcceptResult) => {
  const notes = new Set(r.filed.map((f) => f.to));
  if (r.waiting.length)
    return `${r.waiting.map(titleOf).join(" and ")} ${r.waiting.length === 1 ? "is" : "are"} open with unsaved typing; echoed when you leave ${r.waiting.length === 1 ? "it" : "them"}.`;
  if (r.filed.length === 0) return "Nothing was echoed.";
  return `Echoed ${r.filed.length} passage${r.filed.length === 1 ? "" : "s"} into ${notes.size} note${notes.size === 1 ? "" : "s"}.`;
};
