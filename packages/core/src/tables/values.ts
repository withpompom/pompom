import type { ColumnKind } from "./kinds.ts";

export interface ColumnValue {
  /** The first spelling, with edge spaces removed. */
  value: string;
  key: string;
  /** Number of cells using it, not repetitions within one cell. */
  count: number;
}

/** Most used first; ties keep the order in which values first appeared. */
export function columnValues(column: ColumnKind): ColumnValue[] {
  const values = new Map<string, ColumnValue>();
  for (const cell of column.cells) {
    const seen = new Set<string>();
    for (const part of cell.parts) {
      const value = part.trim();
      const key = value.toLowerCase();
      if (!key || seen.has(key)) continue;
      seen.add(key);
      const previous = values.get(key);
      if (previous) previous.count++;
      else values.set(key, { value, key, count: 1 });
    }
  }
  return [...values.values()].sort((a, b) => b.count - a.count);
}

/** Where a word may start inside a value: after a space, a dash, a slash, a dot or a bracket. */
const WORD_START = /[\s\-_/.·()（）,，、]+/u;

/**
 * Whether `typed` finds `value` (docs/smart-table-plan.md, 2. Typing offers the column's own
 * values): the start of the value or of any of its words, without case or edge spaces; for a value
 * in Chinese characters, also the start of its Pinyin, full or by initials (`pinyin`, worked out by
 * `valuePinyin` in core, since the reading needs a dictionary the browser does not load).
 */
export function valueMatches(
  value: string,
  typed: string,
  pinyin: readonly string[] = [],
): boolean {
  const t = typed.trim().toLowerCase();
  if (!t) return true;
  const v = value.trim().toLowerCase();
  if (v.startsWith(t)) return true;
  if (v.split(WORD_START).some((w) => w && w.startsWith(t))) return true;
  if (!/^[a-z]+$/.test(t)) return false;
  return pinyin.some((k) => k.startsWith(t));
}

/** The values `typed` finds, in the column's own order (most used first). */
export function matchValues<V extends { value: string; pinyin?: readonly string[] }>(
  values: readonly V[],
  typed: string,
): V[] {
  return values.filter((v) => valueMatches(v.value, typed, v.pinyin));
}
