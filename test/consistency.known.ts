// Today's differences between the server's render and the note at rest, as test/consistency.test.ts finds them,
// by variant, note and block: `L<line> kind: property`, the block known by the line its markdown
// starts on, with [how many times, the most it is off by in whole pixels]. Dark is not listed: it
// must show exactly what light shows at the same width. Within a note, entries are grouped by the
// step of docs/rendering-consistency-plan.md ("Order of fixes") that removes them; each fix lowers
// or removes its entries in the same change. Written by scripts/consistency-known.ts. The steps:
//
// start: BUG (the note's start: the first heading repeats the title in Live Preview, which Reading hides).
// rhythm: BUG (the rhythm: blank lines drawn as full lines, and the editor's own heading padding, instead of Reading's block margins).
// styles: BUG (styles in one place: the same element styled twice, with different type, colours or boxes).
// measure: BUG (the measure: the editor limits every line to 66ch, Reading only text, so wide blocks differ).
// lists: BUG (lists and tasks: the bullet, number or box is text in the line, not a marker hanging in the indent).
// code: BUG (code blocks: fences drawn as lines of text, no code box padding, a different size and colour).
// html: BUG (blocks from Reading's HTML: callouts, tables, maths, diagrams, embeds, Missing labels and raw HTML drawn by the editor's own renderers, or not at all).
// inline: BUG (footnotes and inline leftovers: footnote marks and definitions, bare web addresses and other inline elements drawn differently or not at all).
// breaks: BUG (soft line breaks: Reading joins a paragraph's lines; Live Preview shows each).
// allowed: BUG (a difference the plan keeps (docs/one-page-plan.md, 2.2): inline HTML that never closes stays as its literal text, in quiet grey).
// server: BUG (what the server's render still sets otherwise than the note after step 4 (docs/one-page-plan.md, 3.2): a task's time chip and a link's words wrapping a little differently at 390 px, the room before a rule after a paragraph).
// cards: BUG (a difference the plan keeps (docs/smart-table-plan.md, step 11): below about 480 px the note at rest draws a table's rows as cards under a bar of buttons; the server's render keeps the table).

export type Variant = "1280 light" | "390 light" | "1280 dark" | "390 dark" | "1280 today";

export const KNOWN: Partial<Record<Variant, Record<string, Record<string, [number, number]>>>> = {
  "1280 light": {
    "Hostile/Script tags.md": {
      // BUG (rhythm)
      "note end: drift": [1, 14],
      "L43 paragraph: space above": [1, 14],
    },
    "Rendering/Broken markdown.md": {
      // BUG (allowed)
      "L31 paragraph: line breaks": [1, 0],
      "L31 paragraph: shows marks Reading hides": [1, 0],
      "L31 paragraph: text start": [1, 10],
      "L31 paragraph: width": [1, 55],
    },
    "Rendering/Long words and addresses.md": {
      // BUG (rhythm)
      "L32 heading 2: space above": [1, 31],
      // BUG (server)
      "note end: drift": [1, 31],
    },
    "Rendering/Pasted web page.md": {
      // BUG (server)
      "note end: drift": [1, 31],
      "L54 rule: space above": [1, 30],
    },
  },
  "390 light": {
    "Daily/2026-10-09.md": {
      // BUG (styles)
      "L7 task: line breaks": [1, 0],
      // BUG (measure)
      "L7 task: width": [1, 21],
      "L10 task: width": [1, 10],
    },
    "Rendering/Long essay.md": {
      // BUG (styles)
      "L45 quote paragraph: line breaks": [1, 0],
      // BUG (breaks)
      "L9 paragraph: line breaks": [1, 0],
    },
    "Rendering/中文笔记.md": {
      // BUG (measure)
      "L35 paragraph: width": [1, 18],
      // BUG (breaks)
      "L35 paragraph: line breaks": [1, 1],
      // BUG (cards)
      "note end: drift": [1, 486],
      "L23 table: height": [1, 379],
      "L23 table: line breaks": [1, 5],
      "L23 table: space above": [1, 107],
      "L23 table: text start": [1, 3],
      // The cloud Mac measures 45, this Mac 42 (1 December 2026).
      "L23 table: width": [1, 45],
      "L23 table: words differ": [1, 0],
    },
    "Tables and code.md": {
      // BUG (cards)
      "note end: drift": [1, 438],
      "L10 table: height": [1, 331],
      "L10 table: line breaks": [1, 5],
      "L10 table: space above": [1, 107],
      "L10 table: text start": [1, 3],
      "L10 table: width": [1, 25],
      "L10 table: words differ": [1, 0],
    },
  },
  "1280 today": {},
};
