// Writes test/consistency.known.ts from a run of the consistency test with CONSISTENCY_DUMP set, and
// says what changed against the list as it is: which entries went (fixed), which came (new
// differences, each to be fixed or justified), and which got worse. The test itself never changes
// the list; this is how a step records what it fixed.
// Run it on a Mac: the list is a Mac's. What one other system alone shows is kept by hand in
// test/consistency.known-platform.ts and added on that system.
//
//   CONSISTENCY_DUMP=/tmp/dump pnpm exec vitest run test/consistency.test.ts
//   pnpm exec tsx scripts/consistency-known.ts /tmp/dump          (prints the changes)
//   pnpm exec tsx scripts/consistency-known.ts /tmp/dump --write  (and writes the list)
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { KNOWN, type Variant } from "../test/consistency.known.ts";

type Tally = Record<string, Record<string, [number, number]>>;
const dir = process.argv[2];
if (!dir) throw new Error("Usage: consistency-known.ts <dump folder> [--write]");
const write = process.argv.includes("--write");
const LISTED: Variant[] = ["1280 light", "390 light", "1280 today"];

/** The step of the plan's "Order of fixes" that removes an entry, from its kind and property. */
const STEPS: [string, string][] = [
  [
    "start",
    "the note's start: the first heading repeats the title in Live Preview, which Reading hides",
  ],
  [
    "rhythm",
    "the rhythm: blank lines drawn as full lines, and the editor's own heading padding, instead of Reading's block margins",
  ],
  [
    "styles",
    "styles in one place: the same element styled twice, with different type, colours or boxes",
  ],
  [
    "measure",
    "the measure: the editor limits every line to 66ch, Reading only text, so wide blocks differ",
  ],
  [
    "lists",
    "lists and tasks: the bullet, number or box is text in the line, not a marker hanging in the indent",
  ],
  [
    "code",
    "code blocks: fences drawn as lines of text, no code box padding, a different size and colour",
  ],
  [
    "html",
    "blocks from Reading's HTML: callouts, tables, maths, diagrams, embeds, Missing labels and raw HTML drawn by the editor's own renderers, or not at all",
  ],
  [
    "inline",
    "footnotes and inline leftovers: footnote marks and definitions, bare web addresses and other inline elements drawn differently or not at all",
  ],
  ["breaks", "soft line breaks: Reading joins a paragraph's lines; Live Preview shows each"],
  [
    "allowed",
    "a difference the plan keeps (docs/one-page-plan.md, 2.2): inline HTML that never closes stays as its literal text, in quiet grey",
  ],
  [
    "server",
    "what the server's render still sets otherwise than the note after step 4 (docs/one-page-plan.md, 3.2): a task's time chip and a link's words wrapping a little differently at 390 px, the room before a rule after a paragraph",
  ],
  [
    "cards",
    "a difference the plan keeps (docs/smart-table-plan.md, step 11): below about 480 px the note at rest draws a table's rows as cards under a bar of buttons; the server's render keeps the table",
  ],
];

/**
 * Differences the plan keeps (docs/one-page-plan.md, 2.2): inline HTML that never closes stays as
 * its literal text, in quiet grey, where Reading hides the tag.
 */
const ALLOWED: [RegExp, RegExp, string][] = [
  [
    /^Rendering\/Broken markdown\.md$/,
    /^L31 paragraph: (shows marks Reading hides|text start|width|line breaks)$/,
    "a tag that never closes",
  ],
];

/**
 * Entries where the note at rest is right and Reading is not (docs/one-page-plan.md, 2.1, "settled
 * on whichever side is wrong"), by note, each with why. The server follows in step 4.
 */
const SERVER: [RegExp, RegExp, string][] = [
  // Each blank line beyond the first between two blocks adds a paragraph's room (decision 7).
  [
    /^Rendering\/Pasted web page\.md$/,
    /^(L(10|21|29|46|54) \w+: space above|note end: drift)$/,
    "blank lines",
  ],
  // A blank line is never under 12 px, so the cursor shows on it (12 October 2026); Reading
  // puts less below a small heading (h3 to h6).
  [
    /^(Rendering\/Long essay|World models|Rendering\/Pasted web page)\.md$/,
    /^(L(17|21|24|31|35|39|60|70) (paragraph|list item): space above|note end: drift)$/,
    "a blank line's least room",
  ],
  // A task's time is a chip in the note; Reading shows it as words.
  [
    /^Daily\/2026-10-09\.md$/,
    /^(L[56] task: (text start|width|height|line breaks)|note end: drift)$/,
    "a task's time",
  ],
  // A footnote where it is written has no arrow back; Reading's gathered list does.
  [
    /^(Footnotes|Rendering\/Long essay)\.md$/,
    /^L(10|11|79|81) footnote: (width|height|line breaks)$/,
    "a footnote's arrow back",
  ],
  // A note not made yet wraps as words; Reading's button keeps its words together, centred.
  [
    /^Rendering\/Long words and addresses\.md$/,
    /^(L26 paragraph: (height|line breaks)|note end: drift)$/,
    "a note not made yet",
  ],
  // A <div> that never closes holds the rest of the note in Reading; the note draws it as its
  // own lines, and the server will close it where its block ends.
  [
    /^Rendering\/Broken markdown\.md$/,
    /^(L(29|35|37) html: not measured|(table|paragraph): not drawn in Live Preview|L(29|35) line: shown only in Live Preview|L37 paragraph: shown only in Live Preview|L31 paragraph: space above|note end: drift)$/,
    "an open div",
  ],
  // A block tag (<center>) among a paragraph's words: Reading breaks the paragraph apart there.
  [
    /^Rendering\/Broken markdown\.md$/,
    /^L33 paragraph: (text start|width|height|line breaks|words differ|shows marks Reading hides)$/,
    "a block tag among words",
  ],
  // Spaces as written, two between words in a pasted line; Reading folds them into one.
  [/^Rendering\/Pasted web page\.md$/, /^L23 paragraph: width$/, "spaces as written"],
];
/** Tables drawn as cards at 390 px (docs/smart-table-plan.md, step 11), by note, and what follows. */
const CARDS: [RegExp, RegExp][] = [
  [/^Rendering\/中文笔记\.md$/, /^(L23 table: .+|note end: drift)$/],
  [/^Tables and code\.md$/, /^(L10 table: .+|note end: drift)$/],
];

function stepOf(key: string, note = ""): string {
  if (ALLOWED.some(([n, k]) => n.test(note) && k.test(key))) return "allowed";
  if (CARDS.some(([n, k]) => n.test(note) && k.test(key))) return "cards";
  if (SERVER.some(([n, k]) => n.test(note) && k.test(key))) return "server";
  const [what, property = ""] = key.replace(/^L\d+ /, "").split(": ");
  const kind = (what ?? "").split(" > ")[0] ?? "";
  const inner = (what ?? "").split(" > ")[1];
  if (kind === "note start" || (kind === "heading 1" && /shown only/.test(property)))
    return "start";
  if (property === "space above" || kind === "note end") return "rhythm";
  if (/callout|table|maths block|diagram|embed|warning|html/.test(kind) || kind === "line")
    return "html";
  if (/content not drawn/.test(property)) return "html";
  if (/code block|code fence/.test(kind) || property === "syntax colours") return "code";
  if (kind === "footnote" || inner === "footnote mark") return "inline";
  if (inner && /not drawn|shown only/.test(property)) return "inline";
  if (/item|task/.test(kind) && property === "text start") return "lists";
  if (property === "width") return "measure";
  if (kind === "paragraph" && /line breaks|height|words differ/.test(property)) return "breaks";
  return "styles";
}

const lineOf = (key: string) => Number(/^L(\d+) /.exec(key)?.[1] ?? 0);
const next: Partial<Record<Variant, Tally>> = {};
const report: string[] = [];
for (const variant of LISTED) {
  const seen = JSON.parse(readFileSync(join(dir, `tally-${variant}.json`), "utf8")) as Tally;
  next[variant] = seen;
  const known = KNOWN[variant] ?? {};
  const added: string[] = [];
  const gone: string[] = [];
  const worse: string[] = [];
  for (const note of new Set([...Object.keys(seen), ...Object.keys(known)])) {
    const s = seen[note] ?? {};
    const k = known[note] ?? {};
    for (const key of Object.keys(s))
      if (!k[key]) added.push(`${note}: ${key} ${JSON.stringify(s[key])}`);
      else if (
        (s[key] as [number, number])[0] > (k[key] as [number, number])[0] ||
        (s[key] as [number, number])[1] > (k[key] as [number, number])[1] + 1
      )
        worse.push(`${note}: ${key} ${JSON.stringify(s[key])} was ${JSON.stringify(k[key])}`);
    for (const key of Object.keys(k)) if (!s[key]) gone.push(`${note}: ${key}`);
  }
  const count = (t: Tally) => Object.values(t).reduce((n, x) => n + Object.keys(x).length, 0);
  report.push(
    `${variant}: ${count(known)} entries known, ${count(seen)} seen; ${gone.length} gone, ${added.length} new, ${worse.length} worse`,
    ...added.map((a) => `  new: ${a}`),
    ...worse.map((a) => `  worse: ${a}`),
  );
  if (process.argv.includes("--gone")) report.push(...gone.map((a) => `  gone: ${a}`));
}
console.log(report.join("\n"));

if (write) {
  const out: string[] = [
    "// Today's differences between the server's render and the note at rest, as test/consistency.test.ts finds them,",
    "// by variant, note and block: `L<line> kind: property`, the block known by the line its markdown",
    "// starts on, with [how many times, the most it is off by in whole pixels]. Dark is not listed: it",
    "// must show exactly what light shows at the same width. Within a note, entries are grouped by the",
    '// step of docs/rendering-consistency-plan.md ("Order of fixes") that removes them; each fix lowers',
    "// or removes its entries in the same change. Written by scripts/consistency-known.ts. The steps:",
    "//",
    ...STEPS.map(([s, why]) => `// ${s}: BUG (${why}).`),
    "",
    'export type Variant = "1280 light" | "390 light" | "1280 dark" | "390 dark" | "1280 today";',
    "",
    "export const KNOWN: Partial<Record<Variant, Record<string, Record<string, [number, number]>>>> = {",
  ];
  for (const variant of LISTED) {
    out.push(`  ${JSON.stringify(variant)}: {`);
    const seen = next[variant] ?? {};
    for (const note of Object.keys(seen).sort()) {
      out.push(`    ${JSON.stringify(note)}: {`);
      const entries = seen[note] ?? {};
      for (const [step] of STEPS) {
        const keys = Object.keys(entries)
          .filter((k) => stepOf(k, note) === step)
          .sort((a, b) => lineOf(a) - lineOf(b) || (a < b ? -1 : 1));
        if (!keys.length) continue;
        out.push(`      // BUG (${step})`);
        for (const k of keys)
          out.push(`      ${JSON.stringify(k)}: ${JSON.stringify(entries[k])},`);
      }
      out.push("    },");
    }
    out.push("  },");
  }
  out.push("};", "");
  writeFileSync(
    join(import.meta.dirname, "../test/consistency.known.ts"),
    out.join("\n").replace(/\[(\d+),(\d+)\]/g, "[$1, $2]"),
  );
  console.log("Wrote test/consistency.known.ts");
}
