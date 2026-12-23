// How a property's value is written into a note's properties (docs/completion-plan.md, 15.2), by
// the YAML writer Pompom uses for properties: as it was written when that keeps its meaning, quoted
// when it would otherwise be read as something else ("2026" kept as text, "a: b", "#x", "- x",
// "true", "null" and the like), so taking a value from a menu never changes what the property means.

import { parse, stringify } from "../yaml-quiet.ts";

export type ValueKind = "text" | "number" | "bool" | "date";

/** What a value reads back as, after `key: ` and as a list item. */
function readsAs(written: string): unknown[] {
  try {
    const one = parse(`k: ${written}\n`) as { k?: unknown } | null;
    const list = parse(`k:\n  - ${written}\n`) as { k?: unknown[] } | null;
    return [one?.k, Array.isArray(list?.k) && list.k.length === 1 ? list.k[0] : Symbol("none")];
  } catch {
    return [Symbol("broken")];
  }
}

/**
 * The text that writes `value` of `kind` after `key: ` or `- `, on one line: plain when it reads
 * back the same in both places, otherwise in double quotes, checked the same way. A number or a
 * true or false stays as it was written. Nothing when no one line reads back the same.
 */
export function propertyValueText(value: string, kind: ValueKind): string | undefined {
  const want: unknown =
    kind === "number" ? Number(value) : kind === "bool" ? value === "true" : value;
  const same = (w: string) => !/[\r\n]/.test(w) && readsAs(w).every((r) => r === want);
  if (kind === "number" || kind === "bool") return same(value) ? value : undefined;
  const plain = stringify(value, { lineWidth: 0 }).replace(/\n$/, "");
  if (same(plain)) return plain;
  const quoted = JSON.stringify(value);
  // A value no single line writes back the same is not offered.
  return same(quoted) ? quoted : undefined;
}

/**
 * The text that writes `key` before `: ` at a line's start in the properties: plain when it reads
 * back as that key, otherwise in double quotes, checked the same way; nothing when neither does.
 */
export function propertyKeyText(key: string): string | undefined {
  const same = (w: string) => {
    if (/[\r\n]/.test(w)) return false;
    try {
      const o = parse(`${w}: x\n`) as Record<string, unknown> | null;
      return !!o && Object.keys(o).length === 1 && o[key] === "x";
    } catch {
      return false;
    }
  };
  const plain = stringify(key, { lineWidth: 0 }).replace(/\n$/, "");
  if (same(plain)) return plain;
  const quoted = JSON.stringify(key);
  return same(quoted) ? quoted : undefined;
}
