// Whether a Mermaid diagram is safe to draw (moved here from render.ts, 11 November 2026, so the
// editor's code guess can ask it without loading the render pipeline). The render and the guess
// agree: a diagram the render would keep as code is never offered as one.

/**
 * Mermaid syntax that loads an image, links out (by any address, `//host` included), runs an action
 * or changes Mermaid's settings (an `%%{init}%%` directive, or a `config:` in the diagram's own
 * front matter, which could raise how much it may draw and hang the page).
 */
const UNSAFE_MERMAID =
  /\bimg\s*:|\bicon\s*:|\burl\s*\(|%%\s*\{|\bclick\b|\bhref\b|\bcallback\b|<img|<a\b|https?:|(?:^|[\s"'(=[{|>])\/\/|\bstyle\b[^\n]*\burl/im;
/** Longer than this, a diagram stays code: no guard below then runs on more than this much. */
const MAX_MERMAID = 50_000;
/**
 * Whether the diagram's own front matter (a `---` block at its start) changes Mermaid's settings
 * (`config:` or `init:`). One pass over that block's lines, nothing after it.
 */
function frontMatterSets(source: string): boolean {
  const lines = source.split("\n");
  let i = 0;
  while (i < lines.length && !(lines[i] as string).trim()) i++;
  if ((lines[i] ?? "").trim() !== "---") return false;
  for (i++; i < lines.length; i++) {
    const line = lines[i] as string;
    if (line.trim() === "---") return false;
    if (/^\s*(?:config|init)\s*:/i.test(line)) return true;
  }
  // Never closed: Mermaid would not read it as front matter, but nothing is lost keeping it code.
  return true;
}
/** Characters written as entities, `&#40;` or Mermaid's own `#40;` and `#lpar;`, as Mermaid reads them. */
const NAMED: Record<string, string> = {
  lpar: "(",
  rpar: ")",
  colon: ":",
  sol: "/",
  period: ".",
  quot: '"',
  apos: "'",
  lt: "<",
  gt: ">",
  amp: "&",
  lbrace: "{",
  rbrace: "}",
  percnt: "%",
  num: "#",
  newline: "\n",
};
/**
 * The text with its entities read as Mermaid reads them, or null when one names no character
 * (out of range, a surrogate, or too many digits): such a diagram is kept as code. Never throws.
 */
function decodeEntities(text: string): string | null {
  let out = text;
  let invalid = false;
  const point = (n: number) => {
    if (!Number.isSafeInteger(n) || n < 0 || n > 0x10ffff || (n >= 0xd800 && n <= 0xdfff)) {
      invalid = true;
      return "";
    }
    return String.fromCodePoint(n);
  };
  // Twice, for an entity whose own characters were written as entities.
  for (let i = 0; i < 2 && !invalid; i++)
    out = out.replace(/&?#(x[0-9a-f]+|\d+|[a-z]+);/gi, (whole, code: string) => {
      if (/^x/i.test(code))
        return code.length > 9 ? point(-1) : point(Number.parseInt(code.slice(1), 16));
      if (/^\d/.test(code)) return code.length > 8 ? point(-1) : point(Number(code));
      return NAMED[code.toLowerCase()] ?? whole;
    });
  return invalid ? null : out;
}
export function unsafeMermaid(source: string): boolean {
  if (source.length > MAX_MERMAID) return true;
  const decoded = decodeEntities(source);
  if (decoded === null) return true;
  return (
    UNSAFE_MERMAID.test(source) ||
    UNSAFE_MERMAID.test(decoded) ||
    frontMatterSets(source) ||
    frontMatterSets(decoded)
  );
}
