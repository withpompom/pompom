// A single "-" under a line of text is not a heading's underline in Pompom (15 October 2026),
// as core's parser says too (remark-obsidian.ts): only "--" or more, or "=", underline a heading.

/** Whether a Setext heading's underline line is a lone "-", so the heading is a paragraph. */
export function loneDashLine(line: string): boolean {
  // Only ever asked of a Setext heading's last line, so quote marks and any indent before the dash
  // are the container's: `> -` in a quote, or a list item's own indent (docs/list-writing-plan.md,
  // section 3.1).
  return /^(?:[ \t]*>[ \t]?)*[ \t]*-[ \t]*\r?$/.test(line);
}

/** The same, for a Setext heading ending at `to` in `text`. */
export function loneDashUnderline(text: string, to: number): boolean {
  return loneDashLine(text.slice(text.lastIndexOf("\n", to - 1) + 1, to));
}
