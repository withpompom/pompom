// Pattern's matching, as the page's Web Worker runs it (docs/find-replace-plan.md, 4.2): pure and
// browser-safe. The Node runner (pattern-runner.ts) carries the same loop as a string, since its
// worker is evaluated with no build step; a test holds the two to the same answers.

/** The answer: flat triples `[segment, from, to]` and each match's groups, or why there is none. */
export type PatternAnswer =
  | { matches: number[]; groups: ((string | undefined)[] | null)[] }
  | { tooMany: true }
  | { error: string };

/**
 * A pattern's matches in each segment, with the `u` and `m` flags (and `i` when case is folded).
 * An empty match moves on by one code point, never splitting a pair; past `max` matches it stops.
 */
export function matchPattern(
  source: string,
  matchCase: boolean,
  segments: readonly string[],
  max: number,
): PatternAnswer {
  let re: RegExp;
  try {
    re = new RegExp(source, matchCase ? "umg" : "umig");
  } catch (e) {
    return { error: String((e as Error).message) };
  }
  const matches: number[] = [];
  const groups: ((string | undefined)[] | null)[] = [];
  for (let s = 0; s < segments.length; s++) {
    const text = segments[s] as string;
    re.lastIndex = 0;
    for (let m = re.exec(text); m !== null; m = re.exec(text)) {
      if (m[0] === "") {
        const c = text.codePointAt(re.lastIndex);
        re.lastIndex += c !== undefined && c > 0xffff ? 2 : 1;
        if (re.lastIndex > text.length) break;
        continue;
      }
      matches.push(s, m.index, m.index + m[0].length);
      groups.push(m.length > 1 ? m.slice(1, 10) : null);
      if (matches.length / 3 > max) return { tooMany: true };
    }
  }
  return { matches, groups };
}

/**
 * Pattern's replacement: `$1` to `$9` a group (nothing if it did not take part), `$&` the whole
 * match, `$$` a dollar sign; any other `$` is itself.
 */
export function expandReplacement(
  template: string,
  whole: string,
  groups: readonly (string | undefined)[] = [],
): string {
  return template.replace(/\$([1-9&$])/g, (_, c: string) =>
    c === "$" ? "$" : c === "&" ? whole : (groups[Number(c) - 1] ?? ""),
  );
}
