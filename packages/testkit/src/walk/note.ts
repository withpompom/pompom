import fc from "fast-check";
import { edgeById, edgesOf } from "../edge/catalogue.ts";
import { MESSY_NAMES } from "../messy.ts";
import { TEST_PICTURES } from "../pictures.ts";
import { EN_WORDS, ZH_WORDS } from "../words.ts";

export type Lang = "en" | "zh" | "mixed";
export const KINDS = [
  "paragraph",
  "heading",
  "heading-underlined",
  "bullet",
  "numbered",
  "task",
  "quote",
  "code",
  "table",
  "rule",
  "picture",
  "album",
  "properties",
  "callout",
  "maths",
  "footnote",
  "html",
  "embed",
  "pdf",
  "clipping",
] as const;
export type Kind = (typeof KINDS)[number];
/** Line is one-based; ch is a UTF-16 offset at a grapheme boundary. */
export type Pos = { line: number; ch: number };
export type Note = {
  text: string;
  blocks: { kind: Kind; from: Pos; to: Pos }[];
  pictures: { name: string; width: number; height: number }[];
  crlf?: boolean;
};
export type NoteOptions = {
  kinds?: Kind[];
  lang?: Lang | Lang[];
  pictures?: { min: number; max: number };
  maxBytes?: number;
  crlf?: boolean;
};

// Reuse the catalogue's actual strings, including BOM, tabs, CRLF, combining marks and ZWJ.
// Code blocks can carry them intact without accidentally changing the surrounding block's kind.
// Up to 4 KB each, so a code block never carries the 1 MB line (walks stay quick).
const edgeText = edgesOf("text").flatMap((e) =>
  typeof e.value === "string" && e.value.length <= 4096 ? [e.value] : [],
);
const edge = fc.constantFrom(...edgeText);
const bomEntry = edgeById("text.bom")?.value;
const bom = typeof bomEntry === "string" ? bomEntry.slice(0, 1) : "";
const prose = (lang: Lang) => {
  const en = fc
    .array(fc.constantFrom(...EN_WORDS), { minLength: 1, maxLength: 18 })
    .map((ws) => ws.join(" "));
  const zh = fc
    .array(fc.constantFrom(...ZH_WORDS), { minLength: 1, maxLength: 18 })
    .map((ws) => ws.join(""));
  return lang === "en" ? en : lang === "zh" ? zh : fc.tuple(en, zh).map(([a, b]) => `${a} ${b}`);
};

function markdown(kind: Kind, words: string, extra: string, names: string[], id: number): string {
  const picture = (i: number) => `![[${names[i % names.length]}]]`;
  switch (kind) {
    case "paragraph":
      return words;
    case "heading":
      return `## ${words}`;
    case "heading-underlined":
      return `${words}\n===`;
    case "bullet":
      return `- ${words}\n  - ${words}`;
    case "numbered":
      return `1. ${words}\n2. ${words}`;
    case "task":
      return `- [ ] ${words}\n- [x] ${words}`;
    case "quote":
      return `> ${words}\n> ${words}`;
    case "code": {
      const body = `${words}\n${extra.replace(/\r\n?|\n/g, "\n")}`;
      const fence = "`".repeat(
        Math.max(3, ...[...body.matchAll(/`+/g)].map((m) => m[0].length + 1)),
      );
      return `${fence}text\n${body}\n${fence}`;
    }
    case "table":
      return `| ${words} | Value |\n| --- | --- |\n| ${words} | 1 |`;
    case "rule":
      return "---";
    case "picture":
      return names.length ? picture(0) : "";
    // Two uses of one picture are also a valid album when the requested asset maximum is one.
    case "album":
      return names.length ? `${picture(0)}\n${picture(1)}\n${picture(2)}` : "";
    case "properties":
      return `---\ntitle: ${JSON.stringify(words)}\ntags: [walk]\n---`;
    case "callout":
      return `> [!note]- ${words}\n> ${words}`;
    case "maths":
      return "$$\nx^2 + y^2 = z^2\n$$";
    case "footnote":
      return `${words}[^walk${id}]\n\n[^walk${id}]: ${words}`;
    case "html":
      return `<div>\n<p>${words}</p>\n</div>`;
    case "embed":
      // `#` and `|` would make it a heading anchor or an alias, not a plain embed (Claude review).
      return `![[${(MESSY_NAMES[id % MESSY_NAMES.length] ?? "Note").replace(/\.md$/, "").replace(/[#|^]/g, " ").trim() || "Note"}]]`;
    case "pdf":
      return "![[paper.pdf]]";
    case "clipping":
      return `## ${words}\n\nSource: [Example](https://example.com/article)\n\n${words}\n\n> ${words}`;
  }
}

/** Pure, shrinkable notes. Whole blocks are admitted by UTF-8 budget; syntax is never sliced. */
export function arbNote(opts: NoteOptions = {}): fc.Arbitrary<Note> {
  const maxBytes = opts.maxBytes ?? 20 * 1024;
  const { min, max } = opts.pictures ?? { min: 0, max: 3 };
  for (const [name, n] of Object.entries({ maxBytes, min, max })) {
    if (!Number.isSafeInteger(n) || n < 0)
      throw new RangeError(`${name} must be a non-negative safe integer`);
  }
  if (min > max) throw new RangeError("pictures.min must not exceed pictures.max");
  const kinds = [...new Set(opts.kinds ?? KINDS)];
  const langs =
    opts.lang === undefined
      ? (["en", "zh", "mixed"] as const)
      : typeof opts.lang === "string"
        ? [opts.lang]
        : opts.lang;
  if (!langs.length) throw new RangeError("lang must not be empty");
  const block = kinds.length
    ? fc.record({
        kind: fc.constantFrom(...kinds),
        words: fc.constantFrom(...langs).chain(prose),
        extra: edge,
      })
    : undefined;
  return fc
    .tuple(
      block
        ? fc.array(block, {
            minLength: 1,
            maxLength: Math.min(256, Math.max(1, Math.ceil(maxBytes / 100))),
          })
        : fc.constant([]),
      fc.array(fc.constantFrom(...TEST_PICTURES), { minLength: min, maxLength: max }),
      opts.crlf === undefined ? fc.boolean() : fc.constant(opts.crlf),
      fc.boolean(),
    )
    .map(([drawn, assets, crlf, withBom]) => {
      const pictures = assets.map((p, i) => ({ ...p, name: `walk-${i + 1}-${p.name}` }));
      const prefix = withBom && maxBytes >= Buffer.byteLength(bom) ? bom : "";
      const note: Note = { text: prefix, blocks: [], pictures, crlf };
      const eol = crlf ? "\r\n" : "\n";
      let bytes = Buffer.byteLength(prefix);
      let line = 1;
      // YAML is recognised only at the file's start. Keep at most one properties block there.
      const properties = drawn.find((b) => b.kind === "properties");
      const ordered = [
        ...(properties ? [properties] : []),
        ...drawn.filter((b) => b.kind !== "properties"),
      ];
      for (const [i, b] of ordered.entries()) {
        const raw = markdown(
          b.kind,
          b.words,
          b.extra,
          pictures.map((p) => p.name),
          i,
        );
        if (!raw) continue;
        const text = raw.replace(/\r\n?|\n/g, eol);
        const separator = note.blocks.length ? eol + eol : b.kind === "rule" ? eol : "";
        const added = Buffer.byteLength(separator + text, "utf8");
        if (bytes + added > maxBytes) continue;
        if (separator) line += note.blocks.length ? 2 : 1;
        const lines = text.split(eol);
        const firstColumn = note.blocks.length === 0 && !separator ? prefix.length : 0;
        const from = { line, ch: firstColumn };
        line += lines.length - 1;
        const to = {
          line,
          ch: (lines.at(-1) as string).length + (lines.length === 1 ? firstColumn : 0),
        };
        note.blocks.push({ kind: b.kind, from, to });
        note.text += separator + text;
        bytes += added;
      }
      return note;
    });
}
