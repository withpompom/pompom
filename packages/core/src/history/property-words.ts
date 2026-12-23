// What a change did to a note's properties, read from the versions before and after, and said in
// words: "removed the alias Trinity College Dublin", "changed status from draft to done"
// (docs/history-props-plan.md, section 1). Worked out when asked for and never written into a commit
// message, so a private tag's name stays on Pompom's own screens (history plan 3.11).

import { propertiesOf, type YamlMap } from "./diff.ts";

export type PropertyChange =
  /** A list's values: one entry per value, counted (`[A, A]` to `[A]` removed one A). */
  | { field: string; kind: "listRemoved" | "listAdded"; value: unknown; count: number }
  /** A single value: set where there was none, removed, or changed. */
  | { field: string; kind: "set"; value: unknown }
  | { field: string; kind: "removed"; value: unknown }
  | { field: string; kind: "changed"; from: unknown; to: unknown }
  /** A list became a single value, or a single value a list. */
  | { field: string; kind: "kindChanged"; toList: boolean };

const key = (v: unknown) => JSON.stringify(v);
const isList = (v: unknown): v is unknown[] => Array.isArray(v);

function counts(list: unknown[]): Map<string, { value: unknown; n: number }> {
  const out = new Map<string, { value: unknown; n: number }>();
  for (const v of list) {
    const k = key(v);
    const had = out.get(k);
    if (had) had.n++;
    else out.set(k, { value: v, n: 1 });
  }
  return out;
}

/** What changed between two property maps, field by field, in the order the fields were written. */
export function changesBetween(before: YamlMap, after: YamlMap): PropertyChange[] {
  const out: PropertyChange[] = [];
  // A field gone and another come with the same value is two changes, never taken for a rename by
  // its value alone (Codex's recheck): `status: draft` deleted and `category: draft` added.
  const fields = [...new Set([...Object.keys(before), ...Object.keys(after)])];
  for (const field of fields) {
    const had = Object.hasOwn(before, field);
    const has = Object.hasOwn(after, field);
    const was = before[field];
    const now = after[field];
    if (had && !has) {
      if (isList(was))
        for (const { value, n } of counts(was).values())
          out.push({ field, kind: "listRemoved", value, count: n });
      else out.push({ field, kind: "removed", value: was });
      continue;
    }
    if (!had && has) {
      if (isList(now))
        for (const { value, n } of counts(now).values())
          out.push({ field, kind: "listAdded", value, count: n });
      else out.push({ field, kind: "set", value: now });
      continue;
    }
    if (key(was) === key(now)) continue;
    if (isList(was) !== isList(now)) {
      out.push({ field, kind: "kindChanged", toList: isList(now) });
      continue;
    }
    if (isList(was) && isList(now)) {
      const a = counts(was);
      const b = counts(now);
      for (const [k, { value, n }] of a) {
        const left = b.get(k)?.n ?? 0;
        if (left < n) out.push({ field, kind: "listRemoved", value, count: n - left });
      }
      for (const [k, { value, n }] of b) {
        const had = a.get(k)?.n ?? 0;
        if (had < n) out.push({ field, kind: "listAdded", value, count: n - had });
      }
      continue;
    }
    out.push({ field, kind: "changed", from: was, to: now });
  }
  return out;
}

/** The property changes from one version's text to another's; none when either cannot be read. */
export function propertyChanges(before: string, after: string): PropertyChange[] {
  const a = propertiesOf(before);
  const b = propertiesOf(after);
  if (!a || !b) return [];
  return changesBetween(a ?? {}, b ?? {});
}

/** A value as the words show it: quoted only by its own words, cut at 40 characters. */
export function valueWords(v: unknown): string {
  const s =
    v === null || v === undefined
      ? "nothing"
      : typeof v === "string"
        ? v
        : typeof v === "number" || typeof v === "boolean"
          ? String(v)
          : JSON.stringify(v);
  const one = s.replace(/\s+/g, " ").trim();
  return one.length > 40 ? `${one.slice(0, 39)}…` : one;
}

/** The three fields Pompom knows say their own word: "the alias", "the tag". */
const ITEM: Record<string, [string, string]> = {
  aliases: ["alias", "aliases"],
  tags: ["tag", "tags"],
  cssclasses: ["class", "classes"],
};

const itemWords = (field: string, value: unknown) =>
  field === "tags" ? `#${valueWords(value).replace(/^#/, "")}` : valueWords(value);

/**
 * The changes in words, removals first: "removed the alias Trinity College Dublin and the tag
 * #travel", "added 2 tags", "changed status from draft to done". Empty when nothing changed.
 */
export function propertyWords(changes: PropertyChange[]): string {
  const removed: string[] = [];
  const said: string[] = [];
  const added = new Map<string, number>();
  for (const c of changes) {
    const item = ITEM[c.field];
    switch (c.kind) {
      case "listRemoved": {
        const what = item ? `the ${item[0]}` : `${valueWords(c.value)} from`;
        const one = item ? `${what} ${itemWords(c.field, c.value)}` : `${what} ${c.field}`;
        removed.push(c.count > 1 ? `${one} (${c.count} times)` : one);
        break;
      }
      case "listAdded":
        added.set(c.field, (added.get(c.field) ?? 0) + c.count);
        break;
      case "removed":
        removed.push(c.field);
        break;
      case "set":
        said.push(`set ${c.field} to ${valueWords(c.value)}`);
        break;
      case "changed":
        said.push(`changed ${c.field} from ${valueWords(c.from)} to ${valueWords(c.to)}`);
        break;
      case "kindChanged":
        said.push(`changed ${c.field} to ${c.toList ? "a list" : "a single value"}`);
        break;
    }
  }
  const parts: string[] = [];
  if (removed.length) parts.push(`removed ${joined(removed)}`);
  for (const [field, n] of added) {
    const item = ITEM[field];
    parts.push(
      item
        ? `added ${n === 1 ? `a${/^[aeiou]/.test(item[0]) ? "n" : ""} ${item[0]}` : `${n} ${item[1]}`}`
        : `added ${n === 1 ? "a value" : `${n} values`} to ${field}`,
    );
  }
  parts.push(...said);
  return joined(parts);
}

function joined(parts: string[]): string {
  if (parts.length <= 1) return parts[0] ?? "";
  return `${parts.slice(0, -1).join(", ")} and ${parts[parts.length - 1]}`;
}
