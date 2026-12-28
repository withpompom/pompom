// Putting back what chosen changes removed or replaced in a note's properties
// (docs/history-props-plan.md, section 2). Pure: it is given the note's property steps, from the
// earliest chosen one to now, and the note as it is, and returns the note with the properties
// given back, each part with its outcome. The body is byte for byte.
//
// - "Unless set again since" is read from every step after the one that removed a value, chosen or
//   not; a step that cannot be read (a gap) leaves every property part as it is.
// - Chosen steps are worked newest first, each on the note as the later ones left it, so chosen
//   changes in a row compose (draft -> review -> done, both chosen, gives back draft).
// - A list value comes back in one click only where the list is as the change left it, right
//   after the value that was before it; otherwise at the end, shown first.
// - Values are cloned from their own nodes in the version they come from, so quoting and comments
//   stay; the other fields and items are untouched.

import { propertiesAt } from "../markdown/properties-at.ts";
import {
  Document,
  isAlias,
  isMap,
  isNode,
  isScalar,
  isSeq,
  type Node,
  Pair,
  parseDocument,
  type ToStringOptions,
  visit,
  YAMLMap,
} from "../yaml-quiet.ts";
import { propertiesOf, type YamlMap } from "./diff.ts";
import { valueWords } from "./property-words.ts";

export type PropertyMap = YamlMap;

/** One step of the note's story, oldest first. */
export interface PropStep {
  /** The properties before and after it; null where they could not be read (a gap). */
  before: PropertyMap | null;
  after: PropertyMap | null;
  /** One of the bursts chosen to put back. */
  chosen: boolean;
  /** For a chosen step: the burst's id, the text before and after it, and where the first comes from. */
  burst?: number;
  beforeText?: string;
  afterText?: string;
  source?: string;
}

export interface PropPart {
  /** The burst it comes from. */
  burst: number;
  field: string;
  /** The value given back: one value of a list, or the field's own value. */
  value: unknown;
  list: boolean;
  /**
   * back: comes back; there: in the note again already; left: cannot be placed (set again since,
   * a change of kind, history unread); choose: comes back only if you choose it (a look-alike
   * rename).
   */
  outcome: "back" | "there" | "left" | "choose";
  /** For a list value coming back: right after its old neighbour, or at the end. */
  place?: "exact" | "end";
  /** Why it is left, placed at the end, or waits for a choice, in plain words. */
  reason?: string;
  /** A comment goes with it, or does not come back: said in the preview, with its words. */
  loses?: string;
  /** Those comments' words. */
  lost?: string[];
  /** A single value given back over another: the value there now. */
  replaces?: unknown;
  /** The version the value comes from, for the Private rule. */
  source: string;
  /** Written by this put-back. */
  included: boolean;
}

export interface PropertyBack {
  /** The note with the properties given back (the note as it was when nothing comes back). */
  text: string;
  /** The same as one edit on the note now, before any body edit; null when nothing changes. */
  edit: Edit | null;
  parts: PropPart[];
  /** One click: something comes back, every part exactly, nothing left or to choose. */
  exact: boolean;
  /** What came back was partly a guess (values moved, or alike) or written whole: shown first. */
  unsure?: boolean;
}

const GAP_REASON =
  "Some of this note's history could not be read, so its properties are left as they are.";
const UNREAD_NOW = "The note's properties cannot be read just now, so they are left as they are.";

const referred = (f: string) =>
  `${f} is tied to another property by a YAML reference, so it is left as it is.`;

const keyOf = (v: unknown) => {
  try {
    return JSON.stringify(v) ?? "undefined";
  } catch {
    return String(v);
  }
};
const isList = (v: unknown): v is unknown[] => Array.isArray(v);
const has = (m: PropertyMap, f: string) => Object.hasOwn(m, f);

/** The three fields Pompom knows say their own word. */
const ITEM: Record<string, string> = { aliases: "alias", tags: "tag", cssclasses: "class" };

/** A value given back, in words: "the alias TCD", "the tag #travel", "Sam in people", "status draft". */
export function partWords(p: Pick<PropPart, "field" | "value" | "list" | "replaces">): string {
  if (p.list) {
    const item = ITEM[p.field];
    const v =
      p.field === "tags" ? `#${valueWords(p.value).replace(/^#/, "")}` : valueWords(p.value);
    return item ? `the ${item} ${v}` : `${v} in ${p.field}`;
  }
  const back = `${p.field} ${valueWords(p.value)}`;
  return p.replaces === undefined ? back : `${back}, now ${valueWords(p.replaces)}`;
}

/** The most pairs of values compared one by one: past it, values between are taken as moved. */
const MOST_PAIRS = 4_000_000;

/** Pairs of equal values, in order: which items of `a` are still in `b`, by their index in `b`. */
function align(a: unknown[], b: unknown[]): Map<number, number> {
  const ka = a.map(keyOf);
  const kb = b.map(keyOf);
  const out = new Map<number, number>();
  let i = 0;
  let j = 0;
  while (i < ka.length && j < kb.length && ka[i] === kb[j]) out.set(i++, j++);
  let n = ka.length;
  let m = kb.length;
  if ((n - i) * (m - j) > MOST_PAIRS) {
    while (n > i && m > j && ka[n - 1] === kb[m - 1]) out.set(--n, --m);
    if ((n - i) * (m - j) > MOST_PAIRS) return out;
  }
  const i0 = i;
  const j0 = j;
  const L: number[][] = Array.from({ length: n - i0 + 1 }, () =>
    new Array<number>(m - j0 + 1).fill(0),
  );
  const at = (p: number, q: number) => (L[p - i0] as number[])[q - j0] as number;
  for (let p = n - 1; p >= i0; p--)
    for (let q = m - 1; q >= j0; q--)
      (L[p - i0] as number[])[q - j0] =
        ka[p] === kb[q] ? at(p + 1, q + 1) + 1 : Math.max(at(p + 1, q), at(p, q + 1));
  while (i < n && j < m) {
    if (ka[i] === kb[j]) out.set(i++, j++);
    else if (at(i + 1, j) >= at(i, j + 1)) i++;
    else j++;
  }
  return out;
}

/** How many times each value stands in a list. */
function tally(l: unknown[]): Map<string, number> {
  const out = new Map<string, number>();
  for (const v of l) out.set(keyOf(v), (out.get(keyOf(v)) ?? 0) + 1);
  return out;
}

/**
 * The properties as the parser reads them, where values can be given back into them: null where
 * there are none, and where they are opened and never closed or hold a line ending that is not YAML's
 * (a lone carriage return: the line after it would go as part of the one before).
 */
function frontMatterAt(
  text: string,
): { from: number; to: number; end: number; eol: string } | null {
  const at = propertiesAt(text);
  return at.kind === "block" && !/\r(?!\n)/.test(text.slice(at.start, at.end)) ? at : null;
}

const yamlOf = (t: string) => {
  const at = frontMatterAt(t);
  return at ? t.slice(at.from, at.to) : "";
};
const docOf = (yaml: string) => parseDocument(yaml.trim() === "" ? "{}\n" : yaml);

/** A key as the properties read it: a number as its digits, an empty one as no letters. */
const keyText = (k: unknown) => (isScalar(k) ? String(k.value ?? "") : undefined);
const pairsOf = (doc: Document, field: string): Pair[] =>
  isMap(doc.contents) ? doc.contents.items.filter((x) => keyText(x.key) === field) : [];
/** A field and its value as written. */
const pairOf = (doc: Document, field: string): Pair | undefined => pairsOf(doc, field)[0];
/** The node a field had in a version, to clone. */
function nodeIn(doc: Document, field: string): Node | undefined {
  const n = pairOf(doc, field)?.value;
  return isNode(n) ? n : undefined;
}
/** Whether a value names itself for another property (`&a`) or stands for another's (`*a`). */
function tied(n: unknown): boolean {
  let found = false;
  if (isNode(n))
    visit(n, (_, x) => {
      if (isAlias(x) || (isNode(x) && (x as { anchor?: string }).anchor)) {
        found = true;
        return visit.BREAK;
      }
    });
  return found;
}
/** Why a field of the note now cannot be written: written twice, or tied to another property. */
const stuck = (doc: Document, field: string): string | undefined => {
  const [pair, second] = pairsOf(doc, field);
  // "1" and 1 read as one field: which of the two is meant cannot be told.
  if (second) return `${field} is written twice in the properties, so it is left as it is.`;
  return tied(pair?.key) || tied(pair?.value) ? referred(field) : undefined;
};
/** Whether two keys of a map in a value read as one (`1` and `"1"`): as plain values, one is lost. */
function collides(doc: Document, n: unknown, seen = new Set<unknown>()): boolean {
  let found = false;
  if (isNode(n) && !seen.has(n)) {
    seen.add(n);
    visit(n, {
      // What it stands for is copied too.
      Alias(_, x) {
        if (collides(doc, x.resolve(doc), seen)) {
          found = true;
          return visit.BREAK;
        }
      },
      Map(_, x) {
        const keys = x.items.map((p) => keyText(p.key) ?? String(p.key));
        if (new Set(keys).size < keys.length) {
          found = true;
          return visit.BREAK;
        }
      },
    });
  }
  return found;
}
/** Why a field cannot be given back from a version: what it was there, or just after, is two things. */
const unclear = (then: Document, after: Document, field: string): string | undefined => {
  if (pairsOf(then, field).length > 1 || pairsOf(after, field).length > 1)
    return `${field} was written twice in the properties then, so it is left as it is.`;
  const was = pairOf(then, field)?.value;
  return tied(was) && collides(then, was)
    ? `${field} cannot be put back as it was written, so it is left as it is.`
    : undefined;
};
/** A value as it was written; one tied to another property then, as plain values. */
const cloned = (doc: Document, n: unknown, value: unknown): Node =>
  n && !tied(n) && typeof (n as { clone?: unknown }).clone === "function"
    ? ((n as { clone: () => Node }).clone() as Node)
    : (doc.createNode(value, { aliasDuplicateObjects: false }) as Node);

/** Every comment in a value, its own among them, each with its place in it. */
function comments(n: unknown): string[] {
  const out: string[] = [];
  let at = 0;
  if (isNode(n))
    visit(n, (_, x) => {
      at++;
      if (!isNode(x)) return;
      if (x.commentBefore) out.push(`${at} above ${x.commentBefore}`);
      if (x.comment) out.push(`${at} beside ${x.comment}`);
    });
  return out;
}
/** Such a comment's own words. */
const commentWords = (c: string) => c.replace(/^\d+ (?:above|beside) /, "").trim();
/**
 * The comments a field holds now that it did not hold, at their place, just after the change: yours,
 * written since. The same words beside a second item are a second comment.
 */
function commentedSince(now: Pair | undefined, then: Pair | undefined, own: boolean): string[] {
  const fresh = (a: unknown, b: unknown) => {
    const had = new Set(comments(b));
    return comments(a).filter((c) => !had.has(c));
  };
  const beside = own ? undefined : (now?.value as Node | null | undefined)?.comment;
  return [...(own ? fresh(now?.key, then?.key) : []), ...fresh(now?.value, then?.value)]
    .filter((c) => !beside || c !== `1 beside ${beside}`)
    .map(commentWords);
}

/**
 * Put a value in place of the one there. The comment beside it stays if it was written, changed or
 * taken away since the change (`after` is the note just after it); else the old value's own comes
 * back with it. Returns the comments lost by it: the old one, or those inside the value now.
 */
function replaceValue(doc: Document, field: string, node: Node, after: Document): string[] {
  const pair = pairOf(doc, field);
  if (!pair) {
    doc.set(field, node);
    return [];
  }
  const then = pairOf(after, field);
  const now = (pair.value as Node | null)?.comment || undefined;
  const lost = commentedSince(pair, then, false);
  if (now !== ((then?.value as Node | null | undefined)?.comment || undefined)) {
    if (node.comment && node.comment !== now) lost.push(node.comment.trim());
    node.comment = now ?? null;
  }
  (pair as { value: unknown }).value = node;
  return lost;
}

/** Put a field back in the map, after the field that was before it then, or first. */
function insertPair(doc: Document, field: string, node: Node, order: string[]) {
  const map = doc.contents;
  if (!isMap(map)) return;
  const k = order.indexOf(field);
  let at = 0;
  for (let q = k - 1; q >= 0; q--) {
    const prev = order[q] as string;
    const idx = map.items.findIndex((p) => isScalar(p.key) && keyText(p.key) === prev);
    if (idx >= 0) {
      at = idx + 1;
      break;
    }
  }
  map.items.splice(at, 0, new Pair(doc.createNode(field), node));
}

/**
 * Give back what the chosen steps removed or replaced in the properties of `now`. `steps` run from
 * the earliest chosen step to now, oldest first; `also` names parts (by index in the result) to
 * put back though they wait for a choice.
 */
export function propertyBack(
  steps: PropStep[],
  now: string,
  also = new Set<number>(),
  /**
   * Undo this change (history plan 3.6): each field the chosen steps touched goes back whole to
   * what it was before them, added values taken out too, unless set again since.
   */
  all = false,
): PropertyBack {
  const parts: PropPart[] = [];
  /** A list's removal read by a guess (values moved, or alike), or a comment lost: never in one click. */
  let unsure = false;
  const k0 = steps.findIndex((s) => s.chosen);
  if (k0 < 0) return { text: now, edit: null, parts, exact: false };
  const gap = steps.slice(k0).some((s) => !s.before || !s.after);
  const nowMap = propertiesOf(now);
  const at = frontMatterAt(now);
  const doc = docOf(yamlOf(now));
  // Properties that are there and cannot be read: nothing is written above them, or what they say,
  // a private tag too, would turn into words (rule 8).
  const readable =
    (at !== null || propertiesAt(now).kind === "none") &&
    nowMap !== undefined &&
    doc.errors.length === 0 &&
    isMap(doc.contents);
  if (yamlOf(now).trim() === "" && isMap(doc.contents)) doc.contents.flow = false;
  const current = (): PropertyMap =>
    // Broken properties cannot be written out: every part is left then.
    !readable
      ? (nowMap ?? {})
      : (propertiesOf(`---\n${String(doc.toString({ lineWidth: 0 }))}---\n`) ?? {});

  // Worked newest first, each on the note as the later ones left it.
  for (let i = steps.length - 1; i >= k0; i--) {
    const step = steps[i] as PropStep;
    if (!step.chosen || !step.before || !step.after) continue;
    const B = step.before;
    const A = step.after;
    const burst = step.burst ?? 0;
    const source = step.source ?? "";
    const thenDoc = docOf(yamlOf(step.beforeText ?? ""));
    const afterDoc = docOf(yamlOf(step.afterText ?? ""));
    /** An old value to write; one tied to another then loses the comments it held. */
    const old = (n: unknown, value: unknown, p?: PropPart): Node => {
      const lost = tied(n) ? comments(n).map(commentWords) : [];
      if (lost.length > 0) unsure = true;
      if (p) lose(p, lost);
      return cloned(doc, n, value);
    };
    const later = steps.slice(i + 1);
    const held = (f: string) => stuck(doc, f) ?? unclear(thenDoc, afterDoc, f);
    const part = (p: Omit<PropPart, "burst" | "source" | "included">): PropPart => {
      const out: PropPart = { burst, source, included: false, ...p };
      parts.push(out);
      return out;
    };
    /** Comments lost with a part: never in one click, and said where the part is shown. */
    const lose = (p: PropPart, lost: string[]) => {
      if (lost.length === 0) return;
      unsure = true;
      const one = [...new Set([...(p.lost ?? []), ...lost])];
      p.lost = one;
      const said = one.map((c) => `“${c.replace(/\s+/g, " ")}”`);
      p.loses = `The comment${said.length > 1 ? "s" : ""} ${said.join(", ")} beside it will be gone.`;
    };
    // A field gone in this change while another came with the same value: maybe renamed.
    const lookAlike = (f: string) =>
      Object.keys(A).find((g) => g !== f && !has(B, g) && keyOf(A[g]) === keyOf(B[f]));
    const kindChangedLater = (f: string) =>
      later.some(
        (s) =>
          s.before &&
          s.after &&
          has(s.before, f) &&
          has(s.after, f) &&
          isList(s.before[f]) !== isList(s.after[f]),
      );

    if (all) {
      for (const f of [...new Set([...Object.keys(B), ...Object.keys(A)])]) {
        const had = has(B, f);
        const kept = has(A, f);
        if (had === kept && keyOf(B[f]) === keyOf(A[f])) continue;
        const cur = current();
        const p0 = { field: f, value: had ? B[f] : A[f], list: false } as const;
        const touchedLater = later.some(
          (s) =>
            s.before &&
            s.after &&
            !s.chosen &&
            (has(s.before, f) !== has(s.after, f) || keyOf(s.before[f]) !== keyOf(s.after[f])),
        );
        const asLeft = has(cur, f) === kept && (!kept || keyOf(cur[f]) === keyOf(A[f]));
        if (!readable) part({ ...p0, outcome: "left", reason: UNREAD_NOW });
        else if (gap) part({ ...p0, outcome: "left", reason: GAP_REASON });
        else if (touchedLater || !asLeft)
          part({ ...p0, outcome: "left", reason: `${f} was changed again since.` });
        else if (held(f)) part({ ...p0, outcome: "left", reason: held(f) as string });
        else {
          const made = part({ ...p0, outcome: "back" });
          made.included = true;
          if (!had) {
            const pair = pairOf(doc, f);
            lose(made, commentedSince(pair, pairOf(afterDoc, f), true));
            const map = doc.contents;
            if (isMap(map)) map.items = map.items.filter((x) => x !== pair);
          } else {
            const node = old(nodeIn(thenDoc, f), B[f], made);
            if (kept) {
              lose(made, replaceValue(doc, f, node, afterDoc));
            } else insertPair(doc, f, node, Object.keys(B));
          }
        }
      }
      continue;
    }

    for (const f of Object.keys(B)) {
      const was = B[f];
      const kept = has(A, f);
      const aft = A[f];
      if (kept && keyOf(was) === keyOf(aft)) continue;
      // A change of kind is never overwritten: Undo this change covers it.
      if (kept && isList(was) !== isList(aft)) {
        part({
          field: f,
          value: was,
          list: false,
          outcome: "left",
          reason: `${f} was changed to ${isList(aft) ? "a list" : "a single value"} in that change, so it is left as it is.`,
        });
        continue;
      }
      if (isList(was)) {
        const La = kept ? (aft as unknown[]) : [];
        const pairs = align(was, La);
        // Removed: as many of each value as the list has fewer of now, never a value only moved
        // (Codex review: [a, b] to [b, a] removed nothing).
        const inWas = tally(was);
        const inLa = tally(La);
        const left = new Map<string, number>();
        const removed: number[] = [];
        let guess = false;
        for (let p = 0; p < was.length; p++) {
          if (pairs.has(p)) continue;
          const k = keyOf(was[p]);
          const n = left.get(k) ?? Math.max(0, (inWas.get(k) ?? 0) - (inLa.get(k) ?? 0));
          if (n > 0) removed.push(p);
          // Moved within the list, or one of two alike: which one went is a guess, so shown.
          else guess = true;
          if (n > 0 && (inWas.get(k) ?? 0) > 1) guess = true;
          left.set(k, Math.max(0, n - 1));
        }
        if (removed.length === 0) continue;
        const cur = current();
        const curList = has(cur, f) ? cur[f] : undefined;
        const back: number[] = [];
        for (const p of removed) {
          const v = was[p];
          const vk = keyOf(v);
          const touched = later.filter((s) => {
            if (!s.before || !s.after) return false;
            const n = (m: PropertyMap) =>
              isList(m[f]) ? (m[f] as unknown[]).filter((x) => keyOf(x) === vk).length : 0;
            const added = n(s.after) > n(s.before);
            return added || (!s.chosen && n(s.after) !== n(s.before));
          });
          const p0 = { field: f, value: v, list: true } as const;
          if (!readable) part({ ...p0, outcome: "left", reason: UNREAD_NOW });
          else if (gap) part({ ...p0, outcome: "left", reason: GAP_REASON });
          else if (kindChangedLater(f) || (curList !== undefined && !isList(curList)))
            part({
              ...p0,
              outcome: "left",
              reason: `${f} was changed to a single value since, so it is left as it is.`,
            });
          else if (touched.length) {
            const inNow = isList(curList) && curList.some((x) => keyOf(x) === vk);
            const lastTouch = touched[touched.length - 1] as PropStep;
            const n = (m: PropertyMap | null) =>
              m && isList(m[f]) ? (m[f] as unknown[]).filter((x) => keyOf(x) === vk).length : 0;
            const removedAgain = n(lastTouch.after) < n(lastTouch.before);
            if (inNow && !removedAgain)
              part({ ...p0, outcome: "there", reason: `${partWords(p0)} is in the note again.` });
            else
              part({
                ...p0,
                outcome: "left",
                reason: `${partWords(p0)} was ${removedAgain ? "removed again" : "changed"} since.`,
              });
          } else if (held(f)) part({ ...p0, outcome: "left", reason: held(f) as string });
          else back.push(p);
        }
        if (!back.length || !readable) continue;
        // Placed right after its old neighbour where the list is as this change left it.
        const sameAsThen = isList(curList)
          ? keyOf(curList) === keyOf(La)
          : La.length === 0 && curList === undefined;
        const thenSeq = nodeIn(thenDoc, f);
        const thenItems = isSeq(thenSeq) ? thenSeq.items : [];
        const partOf = new Map<number, PropPart>();
        const clone = (p: number) => old(thenItems[p], was[p], partOf.get(p));
        const g = !kept ? lookAlike(f) : undefined;
        const chosenBack: number[] = [];
        for (const p of back) {
          const index = parts.length;
          const made = part({
            field: f,
            value: was[p],
            list: true,
            outcome: g ? "choose" : "back",
            place: sameAsThen ? "exact" : "end",
            ...(g
              ? { reason: `${g} was added with the same value in that change.` }
              : sameAsThen
                ? {}
                : { reason: `Placed at the end of the ${ITEM[f] ? f : `list ${f}`}.` }),
          });
          if (g && !also.has(index)) continue;
          made.included = true;
          partOf.set(p, made);
          chosenBack.push(p);
        }
        back.splice(0, back.length, ...chosenBack);
        if (!back.length) continue;
        if (guess) unsure = true;
        const curNode = nodeIn(doc, f);
        if (!isSeq(curNode)) {
          // The whole list was removed: it comes back as it was, where it was.
          const whole = back.length === was.length && isSeq(thenSeq);
          const seq = whole
            ? old(thenSeq, was, partOf.get(back[0] as number))
            : (doc.createNode(back.map((p) => was[p])) as Node);
          if (!whole && isSeq(seq) && isSeq(thenSeq)) {
            seq.items = back.map((p) => clone(p));
            seq.flow = thenSeq.flow === true;
          }
          if (curNode === undefined) insertPair(doc, f, seq, Object.keys(B));
          else doc.set(f, seq);
          continue;
        }
        const items = [...curNode.items];
        if (!sameAsThen) {
          curNode.items = [...items, ...back.map((p) => clone(p))];
          continue;
        }
        const restored = new Set(back);
        const out: unknown[] = [];
        let ia = 0;
        for (let p = 0; p < was.length; p++) {
          const pa = pairs.get(p);
          if (pa !== undefined) {
            while (ia <= pa) out.push(items[ia++]);
          } else if (restored.has(p)) out.push(clone(p));
        }
        while (ia < items.length) out.push(items[ia++]);
        curNode.items = out as typeof curNode.items;
        continue;
      }
      // A single value removed or replaced.
      const cur = current();
      const p0 = {
        field: f,
        value: was,
        list: false,
        ...(has(cur, f) && keyOf(cur[f]) !== keyOf(was) ? { replaces: cur[f] } : {}),
      } as const;
      const touchedLater = later.some(
        (s) =>
          s.before &&
          s.after &&
          !s.chosen &&
          (has(s.before, f) !== has(s.after, f) || keyOf(s.before[f]) !== keyOf(s.after[f])),
      );
      const asLeft = has(cur, f) === kept && (!kept || keyOf(cur[f]) === keyOf(aft));
      if (!readable) part({ ...p0, outcome: "left", reason: UNREAD_NOW });
      else if (gap) part({ ...p0, outcome: "left", reason: GAP_REASON });
      else if (has(cur, f) && keyOf(cur[f]) === keyOf(was))
        part({ ...p0, outcome: "there", reason: `${f} is ${valueWords(was)} again.` });
      else if (touchedLater || !asLeft)
        part({
          ...p0,
          outcome: "left",
          reason: has(cur, f)
            ? `${f} was set again since: ${f} is now ${valueWords(cur[f])}.`
            : `${f} was removed since.`,
        });
      else if (held(f)) part({ ...p0, outcome: "left", reason: held(f) as string });
      else {
        const g = !kept ? lookAlike(f) : undefined;
        const index = parts.length;
        const made = part({
          ...p0,
          outcome: g ? "choose" : "back",
          ...(g ? { reason: `${g} was added with the same value in that change.` } : {}),
        });
        if (g && !also.has(index)) continue;
        made.included = true;
        const node = old(nodeIn(thenDoc, f), was, made);
        if (has(cur, f)) {
          lose(made, replaceValue(doc, f, node, afterDoc));
        } else insertPair(doc, f, node, Object.keys(B));
      }
    }
  }

  const changed = parts.some((p) => p.included);
  if (!changed) return { text: now, edit: null, parts, exact: false };
  const eol = at?.eol ?? (now.includes("\r\n") ? "\r\n" : "\n");
  const touched = new Set(parts.filter((p) => p.included).map((p) => p.field));
  const out = written(doc, yamlOf(now), touched);
  // Written whole, the other fields may look different: shown first.
  if (out.whole) unsure = true;
  const said = commentsAmiss(yamlOf(now), out.yaml, steps, all, parts);
  const first = parts.find((p) => p.included);
  if (said !== undefined && first) {
    unsure = true;
    first.loses = [first.loses, said].filter(Boolean).join(" ");
  }
  let yaml = out.yaml;
  if (eol === "\r\n") yaml = yaml.replace(/\r?\n/g, "\r\n");
  const bom = now.startsWith("\uFEFF") ? "\uFEFF" : "";
  // One edit: inside the front matter, or a new block at the very start (after a byte order mark).
  let edit: Edit = at
    ? { from: at.from, to: at.to, insert: yaml }
    : { from: bom.length, to: bom.length, insert: `---${eol}${yaml}---${eol}` };
  if (at) edit = trimmed(now, edit);
  const text = now.slice(0, edit.from) + edit.insert + now.slice(edit.to);
  const exact = !unsure && parts.every((p) => p.outcome === "back" && p.place !== "end");
  return { text, edit, parts, exact, unsure };
}

/** How often each comment stands in a front matter: one on its own line, one beside a value. */
function commentCount(yaml: string): Map<string, number> {
  const count = new Map<string, number>();
  for (const line of yaml.split(/\r?\n/)) {
    // Anything that may be a comment, a "#" in a value among them: at worst it is shown first.
    const own = line.trim();
    const beside = /[ \t](#.*)$/.exec(own)?.[1];
    const c = own.startsWith("#") ? own : beside && `beside ${beside}`;
    if (c !== undefined) count.set(c, (count.get(c) ?? 0) + 1);
  }
  return count;
}

/**
 * What a put-back does to the comments that it should not, in words for its preview: the YAML
 * reader gives a comment to the value beside it, so a field written anew may drop one or write it
 * twice. Undo takes out what the change added and brings what it removed. A put-back takes out
 * only what the change wrote beside a value. Nothing where every comment came through as it should
 * (reviews, 24 December 2026); one the parts say already is not said again.
 */
function commentsAmiss(
  now: string,
  out: string,
  steps: PropStep[],
  all: boolean,
  parts: PropPart[],
): string | undefined {
  const is = commentCount(now);
  const then = commentCount(out);
  const chosen = steps
    .filter((s) => s.chosen)
    .map((s) => ({
      before: commentCount(yamlOf(s.beforeText ?? "")),
      after: commentCount(yamlOf(s.afterText ?? "")),
    }));
  const known = new Set(parts.flatMap((p) => (p.lost ?? []).map((c) => c.trim())));
  const say = new Set<string>();
  const keys = [is, then, ...(all ? chosen.map((c) => c.before) : [])].flatMap((m) => [
    ...m.keys(),
  ]);
  for (const w of new Set(keys)) {
    const n = is.get(w) ?? 0;
    const got = then.get(w) ?? 0;
    let undone = n;
    let most = n;
    // Written again since, in the same words: which of them is the change's cannot be told.
    let either = false;
    for (const c of chosen) {
      const was = c.before.get(w) ?? 0;
      const left = c.after.get(w) ?? 0;
      undone += was - left;
      most = Math.max(most, was);
      if (left > was && n > left) either = true;
    }
    undone = Math.max(0, undone);
    const least = all ? undone : w.startsWith("beside ") ? Math.min(n, undone) : n;
    if (all) most = undone;
    const words = w.replace(/^(?:beside )?#+/, "").trim();
    const name = words === "" ? "A comment" : `The comment “${words.replace(/\s+/g, " ")}”`;
    if (got < least) {
      if (known.has(words)) continue;
      say.add(`${name} ${got < n ? "will be gone, or moved" : "will not come back"}.`);
    } else if (got > most) say.add(`${name} ${got > 1 ? "will stand there twice" : "will stay"}.`);
    else if (either) say.add(`${name} stands there more than once, and the wrong one may go.`);
  }
  return say.size ? [...say].join(" ") : undefined;
}

/**
 * The front matter as text, with only the fields put back written anew: every other field keeps
 * its own lines, with the comments and blank lines above it, byte for byte (plan, section 2: the
 * other fields are untouched). A field written anew keeps the comments above it too, and the map's
 * own indent. Where the front matter cannot be read that way (not a block map, a parse error), it
 * is written whole, and `whole` says so.
 */
function written(
  doc: Document,
  yaml: string,
  touched: Set<string>,
): { yaml: string; whole: boolean } {
  // A list written the way the note's own lists are: "- a" under its key, or indented.
  const opts: ToStringOptions = {
    lineWidth: 0,
    flowCollectionPadding: false,
    indentSeq: !/^[ \t]*-[ \t]/m.test(yaml) || /^[ \t]+-[ \t]/m.test(yaml),
  };
  const whole = () => ({ yaml: doc.toString(opts), whole: yaml.trim() !== "" });
  const orig = docOf(yaml);
  const map = doc.contents;
  const was = orig.contents;
  if (yaml.trim() === "" || orig.errors.length || !isMap(map) || !isMap(was) || was.flow)
    return whole();
  const keyAt = was.items.map((p) => (isScalar(p.key) ? p.key.range?.[0] : undefined));
  if (keyAt.some((n) => n === undefined)) return whole();
  const lineStart = (at: number) => yaml.lastIndexOf("\n", at - 1) + 1;
  const keyLine = (keyAt as number[]).map(lineStart);
  const indent = yaml.slice(keyLine[0] as number, keyAt[0] as number);
  // Every field's key at the map's own indent, or the lines cannot be told apart.
  if (/[^ ]/.test(indent) || keyLine.some((l, i) => yaml.slice(l, keyAt[i] as number) !== indent))
    return whole();
  // Each field's lines start at the comments and blank lines just above its key.
  const lead = keyLine.map((l, i) => {
    let at = l;
    const floor = i === 0 ? 0 : (keyLine[i - 1] as number) + 1;
    while (at > floor) {
      const prev = lineStart(at - 1);
      if (prev < floor) break;
      // Only a comment at the map's own indent: a deeper "#" line or a blank line may be part
      // of the field above (a block scalar's text; Codex recheck, 22 November 2026).
      if (!yaml.slice(prev, at - 1).startsWith(`${indent}#`)) break;
      at = prev;
    }
    return at;
  });
  // Above the first field's comments: a document's own opening lines, kept.
  const own = new Map<string, { lead: string; body: string }>();
  was.items.forEach((p, i) => {
    const end = lead[i + 1] ?? yaml.length;
    const body = yaml.slice(keyLine[i], end);
    own.set(keyText(p.key) as string, {
      lead: yaml.slice(lead[i], keyLine[i]),
      body: body.endsWith("\n") ? body : `${body}\n`,
    });
  });
  try {
    let out = yaml.slice(0, lead[0]);
    for (const pair of map.items) {
      const key = keyText(pair.key);
      const had = key === undefined ? undefined : own.get(key);
      if (had && key !== undefined && !touched.has(key)) {
        out += had.lead + had.body;
        continue;
      }
      // Written alone, under the comments that were above it.
      const one = new Document();
      const p = new Pair(pair.key, pair.value);
      if (isScalar(p.key))
        p.key = Object.assign(p.key.clone(), { commentBefore: undefined, spaceBefore: false });
      const m = new YAMLMap();
      m.items.push(p);
      one.contents = m;
      const text = one
        .toString(opts)
        .split("\n")
        .map((l) => (l === "" ? l : indent + l))
        .join("\n");
      out += (had?.lead ?? "") + text;
    }
    // Checked, not trusted: every field reads back as the put-back means it, or it is written
    // whole and shown first. A splice can never change a value silently.
    const back = docOf(out);
    if (back.errors.length || JSON.stringify(back.toJS()) !== JSON.stringify(doc.toJS()))
      return whole();
    return { yaml: out, whole: false };
  } catch {
    return whole();
  }
}

interface Edit {
  from: number;
  to: number;
  insert: string;
}

/** An edit made as small as it can be, by what it leaves the same at either end. */
function trimmed(text: string, e: Edit): Edit {
  let { from, to, insert } = e;
  while (from < to && insert.length && text[from] === insert[0]) {
    from++;
    insert = insert.slice(1);
  }
  while (from < to && insert.length && text[to - 1] === insert[insert.length - 1]) {
    to--;
    insert = insert.slice(0, -1);
  }
  return { from, to, insert };
}
