// The block matrix's kinds, surroundings and steps (docs/hand-checks-plan.md, section 3a), and the
// cases drawn from them: every kind meets every surrounding once, with an arrow step taken in turn,
// and every kind meets every step once in a plain surrounding. Pure data, checked by kinds.test.ts.

export interface Kind {
  name: string;
  /** The block's Markdown, with no blank line before or after it. */
  markdown: string;
  /** Opens as its source when the cursor enters it, reflowing its own lines. */
  opensAsSource?: boolean;
  /** Only at a note's top (properties): what would stand above it is left out. */
  topOnly?: boolean;
  /** A picture or album, whose ring and edge line are checked. */
  picture?: boolean;
}

/** The first tier, 15 kinds (section 3a). */
export const KINDS: Kind[] = [
  { name: "wide picture", markdown: "![[Wide.png]]", picture: true },
  { name: "tall picture", markdown: "![[Tall.png]]", picture: true },
  { name: "small picture", markdown: "![[Small.png]]", picture: true },
  {
    name: "album row",
    markdown: "![[Wide.png|220]] ![[Square.png|220]] ![[Tall.png|220]]",
    picture: true,
  },
  {
    name: "album grid",
    markdown: "![[Wide.png|220]] ![[Square.png|220]]\n![[Tall.png|220]] ![[Small.png|220]]",
    picture: true,
  },
  { name: "rule", markdown: "---" },
  {
    name: "table",
    markdown: "| Name | Count |\n| --- | --- |\n| gulls | 3 |\n| terns | 5 |",
    opensAsSource: true,
  },
  { name: "task list", markdown: "- [ ] feed the hamster\n- [x] buy seeds" },
  { name: "bullet list", markdown: "- first item\n  - nested item\n- second item" },
  { name: "numbered list", markdown: "1. first item\n   1. nested item\n2. second item" },
  {
    name: "code block",
    markdown: "```js\nconst gulls = 3;\nconsole.log(gulls);\n```",
    opensAsSource: true,
  },
  { name: "quote", markdown: "> quoted words here\n> and a second line" },
  { name: "ATX heading", markdown: "## A heading in the note" },
  { name: "underlined heading", markdown: "An underlined heading\n=====================" },
  {
    name: "properties",
    markdown: "---\ntitle: Block matrix\ntags: [gulls, terns]\n---",
    topOnly: true,
  },
];

/**
 * Marks of each kind's source that must not show where the kind is drawn (away from the cursor and
 * from a block open as its source), as patterns over a drawn line's text.
 */
export const RAW_MARKS: string[] = [
  "^```", // a code block's fence
  "^#{1,6} ", // a heading's marks
  "^> ", // a quote's mark
  "^\\s*- \\[[ xX]\\] ", // a task's box
  "^---$", // a rule, or properties' fence
  "^={3,}$", // an underlined heading's line
  "^(title|tags): ", // a property shown as its source
];

export const ABOVE = "Words above the block, on a line of their own.";
export const BELOW = "Words below the block, on a line of their own.";
const ABOVE_ZH = "块上面的文字，自成一行。";
const BELOW_ZH = "块下面的文字，自成一行。";
const ABOVE_MIX = "Words above 块上面 the block.";
const BELOW_MIX = "Words below 块下面 the block.";

export interface Surrounding {
  name: string;
  /** The note's text around a block, and the anchors above and below it (null: none). */
  around(block: string, other: Kind): { text: string; above: string | null; below: string | null };
}

const blanks = (n: number) => "\n".repeat(n + 1);
const plain = (block: string, up: number, down: number, a = ABOVE, b = BELOW) => ({
  text: `${a}${blanks(up)}${block}${blanks(down)}${b}\n`,
  above: a,
  below: b,
});

/** The 16 surroundings (section 3a). */
export const SURROUNDINGS: Surrounding[] = [
  {
    name: "first in the note",
    around: (k) => ({ text: `${k}\n\n${BELOW}\n`, above: null, below: BELOW }),
  },
  {
    name: "last in the note",
    around: (k) => ({ text: `${ABOVE}\n\n${k}\n`, above: ABOVE, below: null }),
  },
  ...[0, 1, 2, 4].map((n) => ({
    name: `${n} blank lines above`,
    around: (k: string) => plain(k, n, 1),
  })),
  ...[0, 1, 2, 4].map((n) => ({
    name: `${n} blank lines below`,
    around: (k: string) => plain(k, 1, n),
  })),
  {
    name: "a line of only spaces above",
    around: (k) => ({ text: `${ABOVE}\n   \n${k}\n\n${BELOW}\n`, above: ABOVE, below: BELOW }),
  },
  {
    name: "a line of only spaces below",
    around: (k) => ({ text: `${ABOVE}\n\n${k}\n   \n${BELOW}\n`, above: ABOVE, below: BELOW }),
  },
  {
    name: "against another kind",
    around: (k, other) => {
      const o = other.topOnly ? "## Another block" : other.markdown;
      return { text: `${ABOVE}\n\n${o}\n${k}\n\n${BELOW}\n`, above: ABOVE, below: BELOW };
    },
  },
  {
    name: "properties at the top",
    around: (k) => ({
      text: `---\ntitle: Around\n---\n${ABOVE}\n\n${k}\n\n${BELOW}\n`,
      above: ABOVE,
      below: BELOW,
    }),
  },
  { name: "Chinese", around: (k) => plain(k, 1, 1, ABOVE_ZH, BELOW_ZH) },
  { name: "mixed", around: (k) => plain(k, 1, 1, ABOVE_MIX, BELOW_MIX) },
];

/** The plain surrounding every step is taken in: one blank line above and below. */
export const PLAIN = SURROUNDINGS.findIndex((s) => s.name === "1 blank lines above");

export type Side = "above" | "below";
export interface Step {
  name: string;
  /** Where the cursor starts: the anchor line next to the block, or the block's own edge. */
  from: Side;
  at: "line" | "edge";
  keys: string[];
  /** Changes the text: followed by one Cmd-Z, which must give the text back. */
  edits: boolean;
}

const MOD = process.platform === "darwin" ? "Meta" : "Control";

/** The 20 steps (section 3a). */
export const STEPS: Step[] = [
  ...(["above", "below"] as Side[]).flatMap((from) =>
    ["", "Shift+", `${MOD}+`].flatMap((mod) =>
      ["ArrowUp", "ArrowDown"].map((key) => ({
        name: `${mod}${key} from the line ${from}`,
        from,
        at: "line" as const,
        keys: [`${mod}${key}`],
        edits: false,
      })),
    ),
  ),
  ...(["above", "below"] as Side[]).flatMap((from) =>
    ["Enter", "Backspace", "Delete", "x"].map((key) => ({
      name: `${key} at the block's ${from === "above" ? "top" : "bottom"} edge`,
      from,
      at: "edge" as const,
      keys: [key],
      edits: true,
    })),
  ),
];

export const ARROWS = STEPS.filter((s) => !s.edits);

export interface Case {
  kind: Kind;
  surrounding: Surrounding;
  step: Step;
}

/** The kind next to each kind in "against another kind": the next in the list. */
export const otherOf = (k: number) => KINDS[(k + 1) % KINDS.length] as Kind;

/**
 * A list directly under the note's properties, no line between (Desk, 19 November 2026, from the bug: Backspace on an empty item there did nothing, since the join would break the closing ---).
 */
export const UNDER_PROPERTIES: Surrounding = {
  name: "directly under properties",
  around: (k) => ({
    text: `---\ntitle: Around\n---\n${k}\n\n${BELOW}\n`,
    above: null,
    below: BELOW,
  }),
};

/** The kinds met directly under properties: the lists, and an empty item as the user typed it. */
export const UNDER_KINDS: Kind[] = [
  ...KINDS.filter((k) => k.name.endsWith("list")),
  { name: "empty item", markdown: "- " },
];

/**
 * Every kind with every surrounding (an arrow step in turn), then every kind with every step, then
 * each of UNDER_KINDS directly under properties with the four steps at its top edge.
 */
export function cases(): Case[] {
  const out: Case[] = [];
  KINDS.forEach((kind, k) => {
    SURROUNDINGS.forEach((surrounding, s) => {
      out.push({ kind, surrounding, step: ARROWS[(k + s) % ARROWS.length] as Step });
    });
  });
  KINDS.forEach((kind) => {
    for (const step of STEPS)
      out.push({ kind, surrounding: SURROUNDINGS[PLAIN] as Surrounding, step });
  });
  for (const kind of UNDER_KINDS)
    for (const step of STEPS.filter((s) => s.at === "edge" && s.from === "above"))
      out.push({ kind, surrounding: UNDER_PROPERTIES, step });
  return out;
}

/** A case's name, as a failure prints it. */
export const caseName = (c: Case) => `${c.kind.name} · ${c.surrounding.name} · ${c.step.name}`;

export interface Note {
  text: string;
  /** Where the block starts and ends in the text. */
  from: number;
  to: number;
  above: string | null;
  below: string | null;
}

/** A case's note: the surrounding's text around the kind, the block's place and the anchors. */
export function noteFor(c: Case): Note {
  const k = KINDS.indexOf(c.kind);
  const other = otherOf(k);
  let { text, above, below } = c.surrounding.around(c.kind.markdown, other);
  let start = above ? text.indexOf(above) + above.length : 0;
  if (c.surrounding.name === "against another kind") {
    const o = other.topOnly ? "## Another block" : other.markdown;
    start = text.indexOf(o, start) + o.length;
  }
  let from = text.indexOf(c.kind.markdown, start);
  if (c.kind.topOnly) {
    // Nothing stands above properties: the note starts with them.
    text = text.slice(from);
    from = 0;
    above = null;
  }
  return { text, from, to: from + c.kind.markdown.length, above, below };
}

/**
 * Fixed shapes from bugs found by the user, words replaced by test text (words and pictures
 * never enter the repository): walked line by line with the arrows, every line held.
 */
export const FOUND_SHAPES: { name: string; text: string; anchors: string[] }[] = [
  {
    // The user's note of 19 November 2026: lines under a rule jumped as the cursor passed two blank lines.
    name: "properties, tasks, a rule, a list and a picture (19 November 2026)",
    text: [
      "---",
      "title: Shape one",
      "---",
      "",
      "",
      "- [ ] first task words",
      "- [ ] second task words",
      "",
      "",
      "",
      "",
      "---",
      "",
      "",
      "- first item words",
      "- second item words",
      "",
      "![[Wide.png]]",
      "",
      "Closing words of the note.",
      "",
    ].join("\n"),
    anchors: [
      "first task words",
      "second task words",
      "first item words",
      "second item words",
      "Closing words of the note.",
    ],
  },
  {
    // The user's Today note of 10 December 2026: a rule straight under the properties (Pompom's own
    // id), then a heading and a list; the cursor on the rule was half a cursor.
    name: "properties, a rule straight under them, a heading and a list (10 December 2026)",
    text: [
      "---",
      "id: shapetwo01",
      "---",
      "---",
      "",
      "# Shape two heading",
      "",
      "- first item words",
      "- second item words",
      "",
      "Closing words of the note.",
      "",
      "---",
      "",
    ].join("\n"),
    anchors: ["Shape two heading", "first item words", "Closing words of the note."],
  },
];
