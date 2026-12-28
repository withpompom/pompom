// The edge catalogue (docs/test-patterns-plan.md, 8.2): every awkward value we know, by dimension,
// each with the reason it matters. Written once here; features are checked against it through
// adapters, never with awkward inputs of their own.
//
// Limits. The size edges are worked out from the limits the code exports, so they move when a limit
// does. Testkit cannot import core or the server (core already depends on testkit, and tsc's project
// references may not form a cycle), so an entry's value may be a function of `Limits`, as 8.2's
// `Edge<T>` allows, and whoever runs it passes the real numbers in. `catalogue.test.ts` builds
// `Limits` from these exports and fails if one is renamed or moves:
// - noteBytes        packages/core/src/migrate/limits.ts        LIMITS.note
// - importDepth      packages/core/src/migrate/limits.ts        LIMITS.depth
// - titleDepth       packages/core/src/capture/page-title.ts    MOST_DEPTH
// - titleChars       packages/core/src/capture/page-title.ts    TITLE_MOST
// - attachmentBytes  packages/core/src/capture/queue.ts         CONTENT_LIMIT
// - textBodyBytes    packages/core/src/capture/other-files.ts   TEXT_BODY_MOST
// - folderNotes      packages/core/src/files/folder.ts          LIMITS.notes
// - treePage         packages/core/src/files/tree.ts            MAX_PAGE
// - moveBatch        packages/core/src/tasks/task-writes.ts     MOVE_LIMIT
// - outsideJob       packages/server/src/watcher.ts             OUTSIDE_JOB_SIZE
// The typing budget's 100 KB is a speed budget in CLAUDE.md, not a code constant, so it is written
// here as `TYPING_BUDGET_BYTES`.
//
// Ids are never reused: a retired entry keeps its id in `RETIRED` so no new entry takes it.
import { MESSY_NAMES } from "../messy.ts";

export type Dimension =
  | "text"
  | "markdown"
  | "yaml"
  | "bytes"
  | "name"
  | "tree"
  | "vault"
  | "time"
  | "size"
  | "outside"
  | "input"
  | "privacy";

export const DIMENSIONS: readonly Dimension[] = [
  "text",
  "markdown",
  "yaml",
  "bytes",
  "name",
  "tree",
  "vault",
  "time",
  "size",
  "outside",
  "input",
  "privacy",
];

export type Platform = "mac" | "linux" | "windows";

/** The code's own limits, passed in by whoever runs the catalogue (see the list at the top). */
export interface Limits {
  noteBytes: number;
  importDepth: number;
  titleDepth: number;
  titleChars: number;
  attachmentBytes: number;
  textBodyBytes: number;
  folderNotes: number;
  treePage: number;
  moveBatch: number;
  outsideJob: number;
}

export const LIMIT_NAMES: readonly (keyof Limits)[] = [
  "noteBytes",
  "importDepth",
  "titleDepth",
  "titleChars",
  "attachmentBytes",
  "textBodyBytes",
  "folderNotes",
  "treePage",
  "moveBatch",
  "outsideJob",
];

/** CLAUDE.md, Speed budgets: typing in a note of up to 100 KB of UTF-8 text. */
export const TYPING_BUDGET_BYTES = 100 * 1024;

/**
 * An edge that is not one value but a set-up: two paths, a moment in time, another program at
 * work (8.2, "Values and scenarios differ"). A case counts as tried only once it reached the
 * operation, not when it was set up.
 */
export interface Scenario<S = unknown> {
  readonly scenario: true;
  /** What it needs to be set up (a file system that keeps case apart, a lane that can make the name). */
  needs: readonly string[];
  /** What the feature should do where it cannot run (a stated refusal). */
  ifCannot: string;
  /** Sets it up under `dir` and returns what the adapter needs to drive it. */
  build(dir: string, at: Limits): Promise<S>;
}

/** A moment as a wall clock shows it in one zone, with the locale the screen uses. */
export interface TimeValue {
  /** Local date and time, `YYYY-MM-DDTHH:MM[:SS]`, read in `zone`. */
  local: string;
  zone: string;
  locale?: string;
}

/** Registry input as raw JSON text, so a lone surrogate can be written at all. */
export interface InputValue {
  json: string;
}

/** A few notes, some private, holding canary words that must never leave Pompom's screens (card I). */
export interface PrivacyValue {
  files: readonly { path: string; body: string }[];
  /** The notes the Private rule covers. */
  private: readonly string[];
  canary: string;
}

/** What each dimension's values are. */
export interface DimValues {
  text: string;
  markdown: string;
  yaml: string;
  bytes: Uint8Array;
  name: string | Scenario;
  tree: Scenario;
  vault: Scenario;
  time: TimeValue | Scenario;
  size: number;
  outside: Scenario;
  input: InputValue;
  privacy: PrivacyValue | Scenario;
}

export interface Edge<T> {
  /** "text.crlf", "name.case-only"; never reused. */
  id: string;
  dim: Dimension;
  /** A group within the dimension, for the quick tier's all pairs of classes (8.4). */
  class: string;
  /** Sizes are worked out from the code's own limits. */
  value: T | ((at: Limits) => T);
  /** What it breaks, in one line. */
  why: string;
  /** Where it applies or behaves differently. */
  platforms?: Platform[];
  /** A behaviour decided for it, with where it was decided. */
  expect?: string;
}

export type AnyEdge = { [D in Dimension]: Edge<DimValues[D]> & { dim: D } }[Dimension];

/** Ids that were used once and must never be used again. */
export const RETIRED: readonly string[] = [];

/** A scenario builder not written yet: says what it needs and fails plainly if run. */
function scenario<S = unknown>(needs: string[], ifCannot: string): Scenario<S> {
  return {
    scenario: true,
    needs,
    ifCannot,
    build: () =>
      // TODO(C): build each scenario once the first adapter that needs it is written (8.9).
      Promise.reject(new Error(`TODO(C): scenario not built yet; it needs ${needs.join("; ")}`)),
  };
}

export function isScenario(v: unknown): v is Scenario {
  return typeof v === "object" && v !== null && (v as { scenario?: unknown }).scenario === true;
}

/** An edge's value, worked out from the limits where it depends on them. */
export function resolve<T>(edge: Edge<T>, at: Limits): T {
  const v = edge.value;
  return typeof v === "function" ? (v as (at: Limits) => T)(at) : v;
}

const utf8 = (s: string) => new TextEncoder().encode(s);

const CANARY = "plum lantern harbour 7c1f";

type E<D extends Dimension> = Omit<Edge<DimValues[D]>, "dim">;
const dim = <D extends Dimension>(d: D, entries: E<D>[]) =>
  entries.map((e) => ({ ...e, dim: d }) as Edge<DimValues[D]> & { dim: D });

const TEXT = dim("text", [
  { id: "text.empty", class: "size", value: "", why: "nothing to parse, split or index" },
  { id: "text.one-char", class: "size", value: "a", why: "off-by-one in ranges and snippets" },
  {
    id: "text.typing-budget",
    class: "size",
    value: () =>
      "Words to type in. "
        .repeat(Math.ceil(TYPING_BUDGET_BYTES / 18))
        .slice(0, TYPING_BUDGET_BYTES),
    why: "the typing budget's largest note (CLAUDE.md, Speed budgets)",
  },
  {
    id: "text.line-1mb",
    class: "size",
    value: () => "x".repeat(1024 * 1024),
    why: "a single 1 MB line with no break: per-line work and regular expressions",
  },
  {
    id: "text.chinese",
    class: "scripts",
    value: "世界模型是机器人学习的关键。",
    why: "no spaces between words: tokenising, snippets, word movement",
  },
  {
    id: "text.mixed",
    class: "scripts",
    value: "我们用 world model 做 planning，效果不错。",
    why: "script boundaries inside one sentence",
  },
  {
    id: "text.emoji-zwj",
    class: "scripts",
    value: "family 👨\u200D👩\u200D👧 and flag 🇬🇧",
    why: "one grapheme over many code units: cursor steps, slicing, lengths",
  },
  {
    id: "text.rtl",
    class: "scripts",
    value: "English then עברית and العربية then English",
    why: "bidirectional runs: selection, caret and rendering order",
  },
  {
    id: "text.combining",
    class: "unicode",
    value: "Zalgo: Z\u0335\u0353a\u0337l\u0336g\u0334o, and Vietnamese: Tiếng Việt",
    why: "several marks on one base: slicing between a letter and its mark",
  },
  {
    id: "text.nfc",
    class: "unicode",
    value: "café".normalize("NFC"),
    why: "the composed form of a word that also exists decomposed",
    expect:
      "matched with its NFD twin by search and find (NFC; docs/find-replace-plan.md, docs/ask-plan.md)",
  },
  {
    id: "text.nfd",
    class: "unicode",
    value: "café".normalize("NFD"),
    why: "the same word decomposed, as macOS once wrote it: equal to a person, not to ===",
    expect:
      "matched with its NFC twin by search and find (NFC; docs/find-replace-plan.md, docs/ask-plan.md)",
  },
  {
    id: "text.u2028",
    class: "unicode",
    value: "one\u2028two\u2029three",
    why: "line and paragraph separators that JavaScript treats as line ends and Markdown does not",
  },
  {
    id: "text.crlf",
    class: "line-endings",
    value: "# Title\r\n\r\nWritten on Windows.\r\n",
    why: "offsets drift by one per line; a rewrite must keep CRLF",
  },
  {
    id: "text.mixed-endings",
    class: "line-endings",
    value: "# Mixed\r\n\nOne line\r\nAnother\n",
    why: "no single line ending to keep",
  },
  {
    id: "text.no-final-newline",
    class: "line-endings",
    value: "# No final newline\n\nThe end",
    why: "appending joins the last line",
  },
  {
    id: "text.bom",
    class: "encoding",
    value: "\uFEFF# Byte order mark\n\nStarts with a BOM.\n",
    why: "an invisible first character: front matter and headings not seen",
  },
  {
    id: "text.tabs",
    class: "whitespace",
    value: "-\tone\n\t-\ttwo\n",
    why: "tab width and list nesting",
  },
  {
    id: "text.trailing-spaces",
    class: "whitespace",
    value: "line with two spaces  \nand a hard break\n",
    why: "Markdown's hard break; trimming changes meaning",
  },
  {
    id: "text.dashes-hash-body",
    class: "structure",
    value: "Body\n\n---\n\n# Not a title\n\n---\n",
    why: "`---` and `#` in the body read as front matter or a heading",
  },
  {
    id: "text.unclosed-fence",
    class: "structure",
    value: "Before\n\n```js\nconst a = [[not a link]];\n",
    why: "everything after an unclosed fence is code",
  },
  {
    id: "text.list-100-deep",
    class: "structure",
    value: Array.from({ length: 100 }, (_, i) => `${"  ".repeat(i)}- level ${i}`).join("\n"),
    why: "deep nesting: recursion and indentation",
  },
]);

const MARKDOWN = dim("markdown", [
  {
    id: "md.link-alias",
    class: "links",
    value: "[[Plan|the plan]]",
    why: "rename must keep the alias",
  },
  {
    id: "md.link-heading",
    class: "links",
    value: "[[Plan#Next steps]]",
    why: "heading part of a link",
  },
  {
    id: "md.link-block",
    class: "links",
    value: "[[Plan#^abc123]]",
    why: "block reference part of a link",
  },
  {
    id: "md.link-md-escaped",
    class: "links",
    value: "[the plan](My%20Plan.md)",
    why: "a Markdown link whose path is percent-encoded",
  },
  {
    id: "md.embed-note",
    class: "embeds",
    value: "![[Plan]]",
    why: "an embed pulls another note's text in",
  },
  {
    id: "md.embed-picture",
    class: "embeds",
    value: "![[photo 3.png|300]]",
    why: "an embed with a size",
  },
  {
    id: "md.link-in-code",
    class: "escapes",
    value: "`[[Not a link]]` and\n\n```\n[[Nor this]]\n```\n",
    why: "links inside code are not links",
  },
  {
    id: "md.escaped-link",
    class: "escapes",
    value: "\\[[Not a link]]",
    why: "an escaped bracket is text",
  },
  {
    id: "md.tag-colour",
    class: "tags",
    value: "#fff",
    why: "a colour code is not a tag (tag-word.ts)",
  },
  {
    id: "md.tag-ordinal",
    class: "tags",
    value: "#3rd",
    why: "an ordinal is not a tag (tag-word.ts)",
  },
  { id: "md.tag-decade", class: "tags", value: "#1990s", why: "a decade is a tag (tag-word.ts)" },
  { id: "md.tag-chinese", class: "tags", value: "#中文", why: "a tag in Chinese" },
  { id: "md.tag-nested", class: "tags", value: "#project/alpha/notes", why: "nested tags" },
  {
    id: "md.task-time",
    class: "tasks",
    value: "- [ ] call the bakery (@2026-12-01 09:30)",
    why: "a task with a date and a time",
  },
  {
    id: "md.task-day-link",
    class: "tasks",
    value: "- [ ] send the letter [[2026-12-24]]",
    why: "a task dated by a link to a daily note",
  },
  {
    id: "md.task-repeat",
    class: "tasks",
    value: "- [ ] pay rent every month on the 1st ^rent",
    why: "a repeating task with a block id",
  },
  {
    id: "md.block-id",
    class: "blocks",
    value: "A paragraph to cite. ^abc123",
    why: "a block id at a line's end",
  },
  {
    id: "md.footnote",
    class: "blocks",
    value: "Claim.[^1]\n\n[^1]: The source.\n",
    why: "a footnote and its definition",
  },
  {
    id: "md.table",
    class: "blocks",
    value: "| a | b |\n| --- | --- |\n| [[x\\|y]] | `|` |\n",
    why: "a table with an escaped pipe inside a link, and an unescaped one in a code span, which GFM reads as a cell break",
  },
  {
    id: "md.maths",
    class: "blocks",
    value: "$$\n\\sum_{i=1}^n [[i]]\n$$\n",
    why: "maths that looks like a link",
  },
  {
    id: "md.raw-html",
    class: "blocks",
    value: '<div class="callout">kept <b>HTML</b> [[inside]]</div>',
    why: "raw HTML, sanitised, with a link inside",
  },
  // The shapes of a note's top, its words left out: whoever uses one puts words under it, but for
  // the one with no line end (the property block read one way, 19 December 2026).
  {
    id: "md.props-no-final-break",
    class: "properties",
    value: "---\nid: a1\ntags: [garden]\n---",
    why: "nothing after the closing dashes: words put at the end join them, and the block is open",
  },
  {
    id: "md.props-alone",
    class: "properties",
    value: "---\nid: a1\n---\n",
    why: "a block and no words: the first words go under it, never into it",
  },
  {
    id: "md.props-crlf",
    class: "properties",
    value: "---\r\nid: a1\r\ntags: [garden]\r\n---\r\n",
    why: "two characters for each line end: places counted as one drift",
  },
  {
    id: "md.props-cr",
    class: "properties",
    value: "---\rid: a1\rtags: [garden]\r---\r",
    why: "a lone CR ends a line for the parser and not for a pattern that looks for `\\n`",
  },
  {
    id: "md.props-bom",
    class: "properties",
    value: "\uFEFF---\nid: a1\ntags: [garden]\n---\n",
    why: "an invisible character before the dashes: the block is missed and a second put above it",
  },
  {
    id: "md.props-padded",
    class: "properties",
    value: "--- \nid: a1\ntags: [garden]\n---\t\n",
    why: "spaces after the dashes are dashes still",
  },
  {
    id: "md.props-empty",
    class: "properties",
    value: "---\n---\n",
    why: "a block with nothing in it: a pattern that wants a line runs on into the words",
  },
  {
    id: "md.props-open",
    class: "properties",
    value: "---\ntitle: Plan\n\n",
    why: "never closed: nothing may go above it, nor a line of dashes under it",
  },
  {
    id: "md.props-dots",
    class: "properties",
    value: "---\ntitle: Plan\n...\n\n",
    why: "`...` ends YAML and not a note's properties",
  },
  {
    id: "md.props-rule",
    class: "properties",
    value: "---\nWalk home\n\n",
    why: "a rule over words: no properties at all",
  },
  {
    id: "md.props-later-rule",
    class: "properties",
    value: "---\nid: a1\n---\nWalk home\n\n---\n\n",
    why: "a rule in the words: the first closing line ends the block, not the last",
  },
  {
    id: "md.props-fence-below",
    class: "properties",
    value: "---\nicon: \u{1F331}\n---\n---\nid: b2\n---\n",
    why: "words that start as a block does: the block above taken out, they become the properties",
  },
  {
    id: "md.props-map",
    class: "properties",
    value: "---\n{title: Plan, tags: [garden]}\n---\n",
    why: "a map in braces: no line can be put into it",
  },
  {
    id: "md.props-comment-in-value",
    class: "properties",
    value: "---\nicon: \u{1F331}\n  # keep these words\ntitle: Plan\n---\n",
    why: "a comment indented under a value is the writer's own",
  },
  {
    id: "md.props-long",
    class: "properties",
    value: `---\nid: a1\nsummary: ${"long ".repeat(5000)}\n---\n`,
    why: "past the first 20,000 characters, where a reader of the start alone finds no closing line",
  },
  {
    id: "md.props-chinese",
    class: "properties",
    value: "---\n标题: 计划\n标签: [花园]\n---\n",
    why: "keys that are no Latin words",
  },
]);

const YAML = dim("yaml", [
  {
    id: "yaml.literal-hash",
    class: "scalars",
    value: "notes: |\n  # not a comment\n  line two\n",
    why: "`#` inside `|`",
  },
  {
    id: "yaml.keep-block",
    class: "scalars",
    value: "notes: |+\n  kept\n\n",
    why: "`|+` keeps trailing blank lines",
  },
  {
    id: "yaml.folded-strip",
    class: "scalars",
    value: "notes: >-\n  folded\n  text\n",
    why: "`>-` folds and strips",
  },
  {
    id: "yaml.comment-between",
    class: "comments",
    value: "a: 1\n# between\nb: 2 # after\n",
    why: "comments between and after keys must survive a write",
  },
  {
    id: "yaml.flow-list",
    class: "flow",
    value: "tags: [a, b, 'c, d']\n",
    why: "a flow list with a quoted comma",
  },
  {
    id: "yaml.flow-map",
    class: "flow",
    value: "where: {city: Leeds, zip: null}\n",
    why: "a flow map",
  },
  {
    id: "yaml.quoting",
    class: "quoting",
    value: "a: 'single ''quoted'''\nb: \"double \\\"quoted\\\"\"\nc: plain\n",
    why: "each quoting style must round-trip",
  },
  {
    id: "yaml.colon-value",
    class: "quoting",
    value: "title: 'Q: why?'\nurl: http://x.y/a:b\n",
    why: "a `:` in a value",
  },
  {
    id: "yaml.norway",
    class: "types",
    value: "country: no\nlight: on\nnothing: null\ntilde: ~\n",
    why: "words that YAML 1.1 reads as booleans and null",
  },
  {
    id: "yaml.dates",
    class: "types",
    value: "day: 2026-12-01\nat: !!timestamp 2026-12-01T09:30:00Z\n",
    why: "dates that a parser turns into Date objects",
  },
  {
    id: "yaml.duplicate-keys",
    class: "keys",
    value: "a: 1\na: 2\n",
    why: "which one wins, and is either lost",
  },
  {
    id: "yaml.odd-keys",
    class: "keys",
    value: "1: one\ntrue: yes\n",
    why: "number and boolean keys",
  },
  {
    id: "yaml.anchors",
    class: "structure",
    value: "base: &b {x: 1}\nother: *b\n",
    why: "anchors and aliases: a write must not expand them",
  },
  {
    id: "yaml.indented",
    class: "structure",
    value: "  a: 1\n  b: 2\n",
    why: "a whole block indented",
  },
  {
    id: "yaml.crlf",
    class: "structure",
    value: "a: 1\r\nb: two\r\n",
    why: "CRLF inside front matter",
  },
  { id: "yaml.empty", class: "structure", value: "", why: "an empty front matter block" },
]);

const BYTES = dim("bytes", [
  {
    id: "bytes.invalid-utf8",
    class: "encoding",
    value: Uint8Array.from([0x23, 0x20, 0x41, 0xc3, 0x28, 0x0a, 0xff, 0xfe, 0x0a]),
    why: "invalid UTF-8: decoding replaces bytes and a write loses them",
  },
  {
    id: "bytes.latin1",
    class: "encoding",
    value: Uint8Array.from([0x43, 0x61, 0x66, 0xe9, 0x0a]),
    why: "a Latin-1 file (`Café`) read as UTF-8",
  },
  {
    id: "bytes.utf16-bom",
    class: "encoding",
    value: Uint8Array.from([0xff, 0xfe, 0x23, 0x00, 0x20, 0x00, 0x41, 0x00, 0x0a, 0x00]),
    why: "UTF-16 with its mark: every other byte NUL",
  },
  {
    id: "bytes.nul",
    class: "control",
    value: utf8("before\u0000after\n"),
    why: "a NUL byte: C strings and git's binary guess",
  },
]);

const NAME = dim("name", [
  {
    id: "name.case-only",
    class: "case",
    value: scenario(
      [
        "two paths differing only in case: `Plan.md` and `plan.md`",
        "a file system that keeps case apart",
      ],
      "refuse with a stated reason; never merge the two",
    ),
    why: "one file on the Mac, two on Linux",
    platforms: ["mac", "linux", "windows"],
  },
  {
    id: "name.dotted-i",
    class: "case",
    value: "İstanbul.md",
    why: "case folding beyond ASCII: `İ` lowercases to two code points",
  },
  { id: "name.sharp-s", class: "case", value: "Straße.md", why: "`ß` folds to `ss`" },
  {
    id: "name.nfd",
    class: "unicode",
    value: "Café.md".normalize("NFD"),
    why: "an NFD name, as macOS once wrote them",
    expect:
      "keyed as the resolver keys it, `[[Café]]` in NFC reaches it (docs/test-coverage-proposal.md, scoped link names)",
  },
  { id: "name.emoji", class: "unicode", value: "🌱 garden.md", why: "an emoji in a file name" },
  {
    id: "name.chinese",
    class: "unicode",
    value: "世界模型 笔记.md",
    why: "Chinese in a file name",
  },
  {
    id: "name.windows-reserved",
    class: "windows",
    value: "CON.md",
    why: "a Windows reserved device name",
    platforms: ["windows"],
  },
  {
    id: "name.windows-reserved-lower",
    class: "windows",
    value: "aux.md",
    why: "reserved names ignore case and extension",
    platforms: ["windows"],
  },
  {
    id: "name.windows-chars",
    class: "windows",
    value: 'Q: why? *really* "yes" <no>.md',
    why: "characters Windows refuses, common in titles",
    platforms: ["windows"],
  },
  {
    id: "name.trailing-dot",
    class: "dots",
    value: "Plan.md.",
    why: "a trailing dot Windows drops",
    platforms: ["windows"],
  },
  {
    id: "name.trailing-space",
    class: "dots",
    value: "Plan.md ",
    why: "a trailing space Windows drops",
    platforms: ["windows"],
  },
  {
    id: "name.leading-dot",
    class: "dots",
    value: ".hidden.md",
    why: "a leading dot hides it on the Mac and Linux",
  },
  {
    id: "name.newline",
    class: "dots",
    value: "two\nlines.md",
    why: "a newline in a name breaks line-based tools",
    platforms: ["mac", "linux"],
  },
  {
    id: "name.255-bytes",
    class: "length",
    value: `${"名".repeat(84)}.md`,
    why: "a name of 252 bytes and `.md`, at the 255-byte limit",
  },
  {
    id: "name.path-over-260",
    class: "length",
    value: `${"Folder name/".repeat(22)}Note.md`,
    why: "a path over Windows' 260 characters",
    platforms: ["windows"],
  },
  {
    id: "name.hash",
    class: "symbols",
    value: "Q&A #1.md",
    why: "`#` reads as a heading part in a link",
  },
  {
    id: "name.percent",
    class: "symbols",
    value: "100% done.md",
    why: "`%` reads as an escape in a URL",
  },
  { id: "name.brackets", class: "symbols", value: "[[x]] notes.md", why: "`[[` in a name" },
  { id: "name.pipe", class: "symbols", value: "a | b.md", why: "`|` reads as an alias in a link" },
  { id: "name.upper-ext", class: "extension", value: "Plan.MD", why: "an extension in capitals" },
  {
    id: "name.markdown-ext",
    class: "extension",
    value: "Plan.markdown",
    why: "the long extension",
  },
  { id: "name.no-ext", class: "extension", value: "Plan", why: "no extension at all" },
  // messy.ts's names, imported so there is one list (8.2).
  ...MESSY_NAMES.map((value, i) => ({
    id: `name.messy-${i}`,
    class: "messy",
    value,
    why: "a name from the messy vault (testkit/src/messy.ts, MESSY_NAMES)",
  })),
]);

const TREE = dim("tree", [
  {
    id: "tree.symlink-inside",
    class: "links",
    value: scenario(
      ["a symbolic link to a folder inside the vault"],
      "follow it once; never index a note twice",
    ),
    why: "the same note at two paths",
    platforms: ["mac", "linux"],
  },
  {
    id: "tree.symlink-outside",
    class: "links",
    value: scenario(
      ["a symbolic link to a folder outside the vault"],
      "never read or write through it",
    ),
    why: "a path that escapes the vault",
    platforms: ["mac", "linux"],
  },
  {
    id: "tree.icloud-placeholder",
    class: "placeholders",
    value: scenario(
      ["a file named `.Note.md.icloud`"],
      "show the note as not downloaded; never write over it",
    ),
    why: "iCloud's placeholder for a file not yet downloaded",
    platforms: ["mac"],
  },
  {
    id: "tree.onedrive-placeholder",
    class: "placeholders",
    value: scenario(
      ["a OneDrive cloud-only file (an offline attribute)"],
      "never force a download while indexing",
    ),
    why: "reading a placeholder downloads it",
    platforms: ["windows"],
  },
  {
    id: "tree.conflict-dropbox",
    class: "conflicts",
    value: scenario(
      ["`Plan.md` and `Plan (Me's conflicted copy 2026-11-20).md`"],
      "both shown; neither merged silently",
    ),
    why: "Dropbox's conflicted copy",
  },
  {
    id: "tree.conflict-icloud",
    class: "conflicts",
    value: scenario(["`Plan.md` and `Plan 2.md`"], "both shown; neither merged silently"),
    why: "iCloud's numbered copy",
  },
  {
    id: "tree.conflict-syncthing",
    class: "conflicts",
    value: scenario(
      ["`Plan.md` and `Plan.sync-conflict-20261120-101500-ABCDEFG.md`"],
      "both shown; neither merged silently",
    ),
    why: "Syncthing's conflict copy",
  },
  {
    id: "tree.empty-folder",
    class: "folders",
    value: scenario(["an empty folder"], "listed, and kept on a move"),
    why: "git does not keep empty folders",
  },
  {
    id: "tree.folder-like-note",
    class: "folders",
    value: scenario(["a folder `Plan/` beside `Plan.md`"], "links reach the note"),
    why: "a folder named like a note",
  },
  {
    id: "tree.10k-in-folder",
    class: "scale",
    value: scenario(["10,000 files in one folder"], "listed in pages, within the speed budgets"),
    why: "one directory read and one list that grow with the folder",
  },
  {
    id: "tree.many-folders",
    class: "scale",
    value: scenario(
      ["more folders than Linux's inotify watch limit"],
      "say watching is limited; fall back to scanning",
    ),
    why: "Linux's watch limit",
    platforms: ["linux"],
  },
  {
    id: "tree.nested-git",
    class: "git",
    value: scenario(
      ["a `.git` folder inside a subfolder"],
      "the vault's history skips it, as git does",
    ),
    why: "a repository inside the vault's repository",
  },
]);

const VAULT = dim("vault", [
  {
    id: "vault.path-spaces",
    class: "path",
    value: scenario(["a vault path with spaces"], "works as any path"),
    why: "unquoted paths in commands",
  },
  {
    id: "vault.path-chinese",
    class: "path",
    value: scenario(["a vault path in Chinese"], "works as any path"),
    why: "non-ASCII paths in git and the cache key",
  },
  {
    id: "vault.path-nfd",
    class: "path",
    value: scenario(["a vault path in NFD"], "one cache for both forms"),
    why: "the cache is keyed by the real path",
    platforms: ["mac"],
  },
  {
    id: "vault.path-symlink",
    class: "path",
    value: scenario(
      ["the vault reached through a symbolic link"],
      "one cache, keyed by the real path",
    ),
    why: "two paths, one vault",
  },
  {
    id: "vault.moved",
    class: "path",
    value: scenario(
      ["a vault moved to a new folder"],
      "the index rebuilds; no note or history lost",
    ),
    why: "the cache is keyed by the real path",
  },
  {
    id: "vault.git-index-lock",
    class: "git",
    value: scenario(
      ["git's `index.lock` left behind"],
      "wait, then say what holds it; never delete it unasked",
    ),
    why: "a git command crashed or is running",
  },
  {
    id: "vault.git-detached",
    class: "git",
    value: scenario(["a detached HEAD"], "history still recorded; say so"),
    why: "no branch to commit to",
  },
  {
    id: "vault.git-own-commits",
    class: "git",
    value: scenario(
      ["The user's own commits and `.gitignore` in the vault"],
      "kept; history never rewritten (rule 6)",
    ),
    why: "someone else uses the repository",
  },
  {
    id: "vault.git-conflict-markers",
    class: "git",
    value: scenario(
      ["a note with `<<<<<<<` conflict markers from a git sync"],
      "shown as text; never resolved silently",
    ),
    why: "a sync left a conflict in a note",
  },
  {
    id: "vault.no-git",
    class: "git",
    value: scenario(["a vault with no `.git`"], "start history without asking"),
    why: "first run on an old folder",
  },
  {
    id: "vault.bad-settings",
    class: "config",
    value: scenario(["a malformed `pompom.yaml`"], "defaults, and say which line is wrong"),
    why: "settings are a file the user can break",
  },
  {
    id: "vault.bad-guidelines",
    class: "config",
    value: scenario(["a malformed `AGENTS.md`"], "agents run with the fixed guidelines only"),
    why: "the Guidelines note is a file the user can break",
  },
  {
    id: "vault.cache-deleted",
    class: "cache",
    value: scenario(
      ["the cache folder deleted"],
      "the index rebuilds; no note or history lost (rule 1)",
    ),
    why: "the cache is disposable",
  },
  {
    id: "vault.cache-corrupt",
    class: "cache",
    value: scenario(["a cache database overwritten with junk"], "moved aside and rebuilt"),
    why: "a crash or a disk fault",
  },
  {
    id: "vault.file-read-only",
    class: "files",
    value: scenario(["a note made read-only"], "say it cannot be saved; keep the words"),
    why: "a write fails part way",
  },
  {
    id: "vault.file-held",
    class: "files",
    value: scenario(["a note held open by another program"], "retry, then say so; keep the words"),
    why: "Windows refuses to replace a file another program holds",
    platforms: ["windows"],
  },
]);

const DOUBLED = "reminders at the first occurrence (docs/test-patterns-plan.md, 8.6)";
const MISSING = "reminders at the first minute after the gap (docs/test-patterns-plan.md, 8.6)";

const TIME = dim("time", [
  {
    id: "time.before-midnight",
    class: "day-edge",
    value: { local: "2026-12-01T23:59:59", zone: "Europe/London" },
    why: "the last second of a day",
  },
  {
    id: "time.midnight",
    class: "day-edge",
    value: { local: "2026-12-02T00:00:00", zone: "Europe/London" },
    why: "the day changes",
  },
  {
    id: "time.la-evening",
    class: "day-edge",
    value: { local: "2026-12-01T20:00", zone: "America/Los_Angeles" },
    why: "the UTC date is already tomorrow: catches `toISOString().slice(0, 10)`",
  },
  {
    id: "time.dst-missing.london",
    class: "clock-change",
    value: { local: "2027-03-28T01:30", zone: "Europe/London" },
    why: "a local time that does not exist",
    expect: MISSING,
  },
  {
    id: "time.dst-overlap.london",
    class: "clock-change",
    value: { local: "2027-10-31T01:30", zone: "Europe/London" },
    why: "a local time that happens twice",
    expect: DOUBLED,
  },
  {
    id: "time.dst-missing.los-angeles",
    class: "clock-change",
    value: { local: "2027-03-14T02:30", zone: "America/Los_Angeles" },
    why: "the US clock change, two weeks before Europe's",
    expect: MISSING,
  },
  {
    id: "time.dst-overlap.lord-howe",
    class: "clock-change",
    value: { local: "2027-04-04T01:45", zone: "Australia/Lord_Howe" },
    why: "a clock change of half an hour",
    expect: DOUBLED,
  },
  {
    id: "time.leap-day",
    class: "calendar",
    value: { local: "2028-02-29T09:00", zone: "Europe/London" },
    why: "29 February: yearly repeats and day arithmetic",
  },
  {
    id: "time.year-end",
    class: "calendar",
    value: { local: "2026-12-31T23:59", zone: "Europe/London" },
    why: "the year's last minute: week numbers, yearly files",
  },
  {
    id: "time.kiritimati",
    class: "zone",
    value: { local: "2026-12-01T09:00", zone: "Pacific/Kiritimati" },
    why: "+14: the earliest day on Earth",
  },
  {
    id: "time.shanghai",
    class: "zone",
    value: { local: "2026-12-01T09:00", zone: "Asia/Shanghai" },
    why: "no clock changes at all",
  },
  {
    id: "time.zone-change",
    class: "zone",
    value: scenario(
      ["the machine's time zone changed while Pompom runs"],
      "days and due times follow the new zone",
    ),
    why: "travel: a due time read in the old zone",
  },
  {
    id: "time.asleep",
    class: "clock-jump",
    value: scenario(
      ["the clock jumps past a due time with no timers run (`clock.setSystemTime`)"],
      "the morning notice once if woken before 18:00, none after (8.6)",
    ),
    why: "a Mac asleep across a due time",
  },
  {
    id: "time.set-back",
    class: "clock-jump",
    value: scenario(
      ["the clock set back an hour"],
      "history checkpoints: none lost, order kept (8.6)",
    ),
    why: "a clock corrected backwards",
  },
  {
    id: "time.past-2038",
    class: "epoch",
    value: { local: "2038-01-19T03:14:08", zone: "UTC" },
    why: "past 32-bit seconds",
  },
  {
    id: "time.before-1970",
    class: "epoch",
    value: { local: "1969-12-31T23:59:59", zone: "UTC" },
    why: "a negative timestamp",
  },
  {
    id: "time.locale-en-gb",
    class: "locale",
    value: { local: "2026-12-06T15:00", zone: "Europe/London", locale: "en-GB" },
    why: "day before month; the week starts on Monday",
  },
  {
    id: "time.locale-en-us",
    class: "locale",
    value: { local: "2026-12-06T15:00", zone: "America/Los_Angeles", locale: "en-US" },
    why: "month before day; a 12-hour clock; the week starts on Sunday (section 2's day-format bug)",
  },
  {
    id: "time.locale-zh-cn",
    class: "locale",
    value: { local: "2026-12-06T15:00", zone: "Asia/Shanghai", locale: "zh-CN" },
    why: "Chinese day and month names",
  },
]);

const kebab = (s: string) => s.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`);

/** The id of the size edge just below, at or just above a limit: `size.note-bytes.at`. */
export const sizeId = (limit: keyof Limits, where: "below" | "at" | "above") =>
  `size.${kebab(limit)}.${where}`;

/** 0 and 1 once, then just below, at and just above each limit (8.2, size). */
const SIZE = dim("size", [
  { id: "size.zero", class: "tiny", value: 0, why: "nothing at all" },
  { id: "size.one", class: "tiny", value: 1, why: "one of something" },
  ...LIMIT_NAMES.flatMap((name) =>
    (
      [
        ["below", -1],
        ["at", 0],
        ["above", 1],
      ] as const
    ).map(([where, by]) => ({
      id: sizeId(name, where),
      class: kebab(name),
      value: (at: Limits) => at[name] + by,
      why: `${where === "at" ? "exactly" : where === "below" ? "one under" : "one over"} the code's ${name} limit`,
    })),
  ),
]);

const OUTSIDE = dim("outside", [
  {
    id: "outside.change-mid-save",
    class: "concurrent",
    value: scenario(
      ["another program writes the note between Pompom's hash check and its rename"],
      "re-read, never overwrite (rule 6)",
    ),
    why: "the safe-write race",
  },
  {
    id: "outside.temp-rename",
    class: "concurrent",
    value: scenario(
      ["a save by temporary file and rename, as Obsidian and most editors save"],
      "seen as one change to the same note",
    ),
    why: "a delete and an add in the watcher's eyes",
  },
  {
    id: "outside.two-writes-10ms",
    class: "timing",
    value: scenario(["two writes 10 ms apart"], "the second is the one kept and indexed"),
    why: "coalesced watcher events",
  },
  {
    id: "outside.same-size-same-mtime",
    class: "timing",
    value: scenario(
      ["a change of the same size within the file system's time resolution"],
      "seen by its hash, not its size and time",
    ),
    why: "a change a size-and-time check misses",
  },
  {
    id: "outside.future-mtime",
    class: "timing",
    value: scenario(
      ["a file whose modified time is in the future"],
      "ordered by content, not trusted blindly",
    ),
    why: "a copy from another machine",
  },
  {
    id: "outside.truncate-write",
    class: "recreate",
    value: scenario(["a file truncated, then written"], "never index or save the empty middle"),
    why: "an editor that writes in place",
  },
  {
    id: "outside.delete-recreate",
    class: "recreate",
    value: scenario(["a file deleted and made again"], "one note, history continued"),
    why: "a new inode for the same note",
  },
  {
    id: "outside.missed-event",
    class: "watcher",
    value: scenario(["a watcher event that never arrives"], "the next scan finds the change"),
    why: "watchers drop events under load",
  },
  {
    id: "outside.two-tabs",
    class: "tabs",
    value: scenario(["two Pompom tabs on one note"], "both see each other's saves; no word lost"),
    why: "two editors of one file inside Pompom",
  },
]);

const INPUT = dim("input", [
  { id: "input.zero", class: "numbers", value: { json: "0" }, why: "a count of nothing" },
  {
    id: "input.minus-one",
    class: "numbers",
    value: { json: "-1" },
    why: "a negative count or index",
  },
  { id: "input.huge", class: "numbers", value: { json: "1e308" }, why: "a number past any limit" },
  {
    id: "input.unsafe-int",
    class: "numbers",
    value: { json: "9007199254740993" },
    why: "past JavaScript's safe integers",
  },
  {
    id: "input.fraction",
    class: "numbers",
    value: { json: "2.5" },
    why: "a fraction where a whole number is meant",
  },
  { id: "input.empty-list", class: "lists", value: { json: "[]" }, why: "an empty list" },
  {
    id: "input.long-list",
    class: "lists",
    value: (at) => ({
      json: `[${Array.from({ length: at.moveBatch + 1 }, (_, i) => i).join(",")}]`,
    }),
    why: "a list longer than a batch limit",
  },
  {
    id: "input.unknown-field",
    class: "fields",
    value: { json: '{"unknownField":true}' },
    why: "a field the schema does not know",
  },
  {
    id: "input.lone-high-surrogate",
    class: "strings",
    value: { json: '"a\\ud800b"' },
    why: "a lone surrogate in JSON: not valid UTF-16 text",
  },
  {
    id: "input.lone-low-surrogate",
    class: "strings",
    value: { json: '"\\udc00"' },
    why: "a lone low surrogate",
  },
]);

const PRIVACY = dim("privacy", [
  {
    id: "privacy.folder",
    class: "folder",
    value: {
      files: [{ path: "Private/Diary.md", body: `# Diary\n\n${CANARY}\n` }],
      private: ["Private/Diary.md"],
      canary: CANARY,
    },
    why: "a note private by its folder",
  },
  {
    id: "privacy.tag",
    class: "tag",
    value: {
      files: [
        { path: "Health log.md", body: `---\ntags: [health]\n---\n# Health log\n\n${CANARY}\n` },
      ],
      private: ["Health log.md"],
      canary: CANARY,
    },
    why: "a note private by a tag marked private (needs `health` marked private in settings)",
  },
  {
    id: "privacy.embedded",
    class: "embed-quote",
    value: {
      files: [
        { path: "Private/Secret.md", body: `# Secret\n\n${CANARY}\n` },
        { path: "Public.md", body: "# Public\n\n![[Secret]]\n" },
      ],
      private: ["Private/Secret.md"],
      canary: CANARY,
    },
    why: "a public note that embeds a private one: text pulled in second-hand (rule 8)",
  },
  {
    id: "privacy.quoted",
    class: "embed-quote",
    value: {
      files: [
        {
          path: "Private/Secret.md",
          body: `# Secret\n\nThe ${CANARY} came at dawn over the hill.\n`,
        },
        { path: "Public.md", body: `# Public\n\n> The ${CANARY} came at dawn over the hill.\n` },
      ],
      private: ["Private/Secret.md"],
      canary: CANARY,
    },
    why: "a public note that quotes eight or more words of a private one",
  },
  {
    id: "privacy.made-private",
    class: "change",
    value: scenario(
      ["a public note moved into Private mid-scenario"],
      "nothing of it leaves from that moment",
    ),
    why: "privacy changes while work is waiting",
  },
  {
    id: "privacy.made-public",
    class: "change",
    value: scenario(
      ["a private note moved out of Private mid-scenario"],
      "it may leave only from that moment",
    ),
    why: "privacy relaxes while work is waiting",
  },
]);

/** The whole catalogue, in dimension order. */
export const CATALOGUE: readonly AnyEdge[] = [
  ...TEXT,
  ...MARKDOWN,
  ...YAML,
  ...BYTES,
  ...NAME,
  ...TREE,
  ...VAULT,
  ...TIME,
  ...SIZE,
  ...OUTSIDE,
  ...INPUT,
  ...PRIVACY,
] as AnyEdge[];

/** The entries of one dimension. */
export function edgesOf<D extends Dimension>(d: D): (Edge<DimValues[D]> & { dim: D })[] {
  return CATALOGUE.filter((e) => e.dim === d) as unknown as (Edge<DimValues[D]> & { dim: D })[];
}

/** The classes of one dimension, in catalogue order. */
export function classesOf(d: Dimension): string[] {
  return [...new Set(edgesOf(d).map((e) => e.class))];
}

export function edgeById(id: string): AnyEdge | undefined {
  return CATALOGUE.find((e) => e.id === id);
}
