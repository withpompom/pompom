// Notes to HTML. The order is the security model: markdown becomes HTML, raw HTML in the note is
// parsed, the sanitiser removes anything unsafe, and only then does Pompom add its own output (links,
// tags, callouts, embeds, maths, highlighting). Pompom's own elements carry a random marker per
// render, so HTML written in a note cannot pass itself off as one. A last pass removes anything
// executable that might remain.
import { randomBytes } from "node:crypto";
import { mayHoldEmoji } from "@pompom/emoji";
import GithubSlugger from "github-slugger";
import type { Element, ElementContent, Root as HastRoot, Properties } from "hast";
import { defaultSchema, type Schema, sanitize } from "hast-util-sanitize";
import { toHtml } from "hast-util-to-html";
import { h } from "hastscript";
import type {
  FootnoteDefinition,
  Heading,
  Html,
  List,
  ListItem,
  Root as MdastRoot,
  Table as MdTable,
  Nodes,
  PhrasingContent,
  RootContent,
  Text,
} from "mdast";
import rehypeHighlight from "rehype-highlight";
import rehypeKatex from "rehype-katex";
import rehypeRaw from "rehype-raw";
import rehypeSanitize from "rehype-sanitize";
import remarkRehype, { defaultHandlers, type Options as RehypeOptions } from "remark-rehype";
import { unified } from "unified";
import { EXIT, SKIP, visit } from "unist-util-visit";
import { OLD_SECTIONS, SECTION } from "../filing/section.ts";
import { textRuns } from "../find/runs.ts";
import { piecesIn, type ShownRun } from "../find/spans.ts";
import { findHeading } from "../links/heading-path.ts";
import type { ResolvedLink } from "../links/resolve.ts";
import { addressPlaces } from "../markdown/address-places.ts";
import { hangOf, languageOf } from "../markdown/code-lines.ts";
import { unsafeMermaid } from "../markdown/mermaid-safe.ts";
import { type LinkRef, localUrl, parseNote, type ShownRef, textOf } from "../markdown/parse.ts";
import { pictureCaption, pictureSize } from "../markdown/pictures.ts";
import type { WikiLink } from "../markdown/remark-obsidian.ts";
import { type EmptyCells, MOST_EMPTY_CELLS, mayFill } from "../tables/kinds.ts";
import { digestOf, mapCell, type TableMap } from "../tables/map.ts";
import type { Align } from "../tables/reader.ts";
import { LEAD_ENDS, LEAD_TIME } from "../tasks/lead-time.ts";
import { parserToEditor } from "./positions.ts";

export interface RenderEnvironment {
  /** The empty cells the page's tables, and those it embeds, may still be filled up with: `renderNote`'s own, unless given. */
  emptyCells?: EmptyCells;
  /**
   * The editor's folded months in an "Echoes from your daily notes" section (night filing): months before `now`
   * not in `open` are folded there, so their entries are left out of this render and drawn when
   * opened. As months are written, "2026-09". Absent: every month is drawn (a print, an export).
   */
  days?: { now: string; open: string[]; leftOut?: number };
  /** Resolve a link written in the note at `from`. */
  resolve(link: LinkRef, from: string): ResolvedLink;
  /** Whether another note has this one's name, so a link to it shows its folder. Absent: never. */
  sharesName?(path: string): boolean;
  /**
   * The text of another note, for embeds; undefined if it cannot be read. `asLink` when it is there
   * but not read here: the embed becomes a link to it, with the words given saying why.
   */
  read(path: string): string | undefined | { asLink: string };
  /**
   * Where a link to a note points: a route in the app, or a file name in an export. `anchor` is the
   * link's anchor as written, a heading path such as `Section#Sub` or a block such as `^id`; the
   * target page finds the element it names.
   */
  noteHref(path: string, anchor?: string): string;
  /** Where an attachment is served from. */
  fileHref(path: string): string;
  /** Where a tag points. */
  tagHref(tag: string): string;
  /** Draw Mermaid in the browser, or leave the diagram as code (CLI output). */
  mermaid: "browser" | "code";
  /**
   * Whether a wikilink to a note that does not exist offers to make it. False for a file opened
   * from outside the vault (docs/markdown-reader-plan.md), where a link never makes a note.
   * Absent: it does.
   */
  newNotes?: boolean;
  /** How deep embeds may nest. */
  maxEmbedDepth?: number;
  /** Mark each top-level block with where its markdown is, so the app can edit it in place. */
  editable?: boolean;
  /**
   * Whether an embedded note stays out of this render, shown as its name: a private note embedded
   * in a public one, when the page leaves Pompom (an export, a printout; docs/one-page-plan.md,
   * decision 10). Asked at every depth, so nested embeds are covered. Absent: every embed is shown.
   */
  withheld?: (path: string) => boolean;
  /**
   * Whether an embedded note is a private one in a public note, on Pompom's own screens: shown, and
   * marked `data-private`, so a copy made in the page carries its link, not its words (decision 10).
   */
  marksPrivate?: (path: string) => boolean;
  /**
   * Set as the note shows itself in the app (docs/one-page-plan.md, 3.2: the server follows the
   * note): footnotes' definitions where they are written, numbered as their marks are (decision 6);
   * the room of blank lines beyond the first (decision 7); a task's time as a chip; spaces as
   * written; a tag left open closed where its block ends. Otherwise as a web page has it.
   */
  asNote?: boolean;
  /** The preview piece: captions, centred pictures and rows, off unless explicitly enabled. */
  codeAndPictures?: boolean;
  /**
   * The emoji piece: each emoji sequence in a `pp-emoji` span, drawn in the emoji font at the
   * text's size (docs/emoji-plan.md, section 5).
   */
  emoji?: boolean;
  /** With that piece: a picture file's width and height, so the page holds its space as it loads. */
  pictureShape?: (path: string) => { width: number; height: number } | undefined;
}

/**
 * With the piece: the class that gives a picture its calm frame (styles.css). No style of its own:
 * the last safety pass keeps styles only inside KaTeX, so the editor alone caps a tall picture.
 */
function framed(
  env: RenderEnvironment,
  free: boolean,
  size: { width?: number; height?: number } = {},
): { className?: string[] } {
  if (!env.codeAndPictures) return {};
  // With no width written, a picture in a row takes its share of one shared height.
  const className = free ? ["pic", "pic-free"] : ["pic"];
  // The file's shape (width over height) to a ten-thousandth, one class a digit, so a tall one is drawn at
  // most about 70% of the window's height, as in the editor (styles.css): the page's HTML keeps no
  // style of its own.
  if (size.width && size.height) {
    const shape = Math.round((10000 * size.width) / size.height);
    // Wide ones too, up to ten to one: a row shares its height by these shapes (Codex review).
    if (shape >= 1 && shape < 100000)
      className.push(
        ...[10000, 1000, 100, 10, 1].map((unit, i) => `shape${i}-${Math.floor(shape / unit) % 10}`),
      );
  }
  return { className };
}

/** A picture that is not there: a quiet card with its name, sized as a picture (rule 17). */
function missingCard(name: string, why: string): Element {
  return h("span", { className: ["pic-missing"], title: why }, [
    h("span", { className: ["pic-missing-name"] }, name),
    h("span", { className: ["pic-missing-word"] }, "Not found"),
  ]);
}

/** What a link out of an opened file comes to: the page offers macOS's panel for it. */
function outsideOf(r: ResolvedLink): LinkOutcome | undefined {
  if (!r.outside) return undefined;
  return { kind: "outside", ...(r.outside.link !== undefined ? { out: r.outside.link } : {}) };
}

/**
 * A link out of an opened file, drawn as a button to the keys and a screen reader: where it leads
 * from the grant's place is on it, and the page asks macOS's panel there (Pompom's own markers,
 * set after the sanitiser, so a file's HTML cannot set them).
 */
function outsideButton(r: ResolvedLink, label: string): Element {
  const pictures = r.outside?.pictures === true;
  return h(
    "span",
    {
      className: pictures
        ? ["pic-missing", "outside", "outside-pictures"]
        : ["link", "blocked", "outside"],
      role: "button",
      tabIndex: 0,
      dataOut: r.outside?.link ?? "",
      title: pictures
        ? "Pictures beside this file are shown once its folder is opened"
        : "Outside what you opened: click to choose it in macOS's window",
    },
    pictures
      ? [
          h("span", { className: ["pic-missing-name"] }, label),
          h("span", { className: ["pic-missing-reveal"] }, "Show pictures from this folder"),
        ]
      : label,
  );
}

/** A picture's width and height to write, from what was written and the file's own shape. */
function heldSize(
  env: RenderEnvironment,
  path: string,
  written: { width?: number; height?: number },
): { width?: number; height?: number } {
  const shape = env.pictureShape?.(path);
  if (!shape || written.height !== undefined) return written;
  const width = written.width ?? shape.width;
  return { width, height: Math.max(1, Math.round((width * shape.height) / shape.width)) };
}

export interface Rendered {
  html: string;
  title: string;
  /** Problems a reader may want to know about, such as broken embeds. Never thrown. */
  warnings: string[];
  /** The render map, for an editable render: see `RenderBlock`. */
  blocks?: RenderBlock[];
  /** For an editable render: every link written in the note itself, as core resolved it. */
  links?: RenderLink[];
}

/**
 * A link, bare address or picture written in the note itself (not in an embed), where its markdown
 * is in the editor's positions, and what core made of it (docs/one-page-plan.md, section 2.5): the
 * editor opens only what this says, so a link is what the server says it is. `note` opens `path`
 * at `anchor` (this note's own path for a link within it); `file` is an attachment; `web` opens
 * `href`, an http, https or mailto address; `new` is a note not made yet, called `name`; `missing`
 * leads nowhere (a note, heading or file not there, or a path that climbs out of the vault); `inert`
 * is any other kind of address (`javascript:`, `data:` and the like), never followed.
 */
export interface RenderLink {
  from: number;
  to: number;
  kind: "note" | "file" | "web" | "new" | "missing" | "inert" | "outside";
  path?: string;
  /**
   * `outside`: an opened file's link leading outside what was opened, which the page opens through
   * macOS's panel: where it leads from the grant's place, absent for the grant's place itself.
   */
  out?: string;
  anchor?: string;
  href?: string;
  name?: string;
  /** A picture (`![](...)` or `![[...]]`), drawn rather than followed. */
  picture?: boolean;
  /** The folder of the note a link reaches, when another note has the same name: shown beside it. */
  folder?: string;
  /** In a task's line: the day core reads this link as, or null when it looks like one and is none. */
  day?: string | null;
  /**
   * A reference link (`[words][ref]`), whose address is in a definition elsewhere in the note: any
   * edit may change what it leads to.
   */
  reference?: boolean;
}

/** A `!` and a time at the start of a task's words. */
const TASK_LEAD = new RegExp(`^(\\s*)(!\\s*)?(${LEAD_TIME})${LEAD_ENDS}`);
const MONTH_WORDS = [
  "Jan",
  "Feb",
  "Mar",
  "Apr",
  "May",
  "Jun",
  "Jul",
  "Aug",
  "Sep",
  "Oct",
  "Nov",
  "Dec",
];
const DAY_WORDS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

/**
 * A daily note's day in words, as a link to it reads: "Wed 21 Oct", with the year when it is not
 * this one. Undefined for any other path.
 */
export function dayOfLink(path: string, now = new Date()): string | undefined {
  const m = /^Daily\/(\d{4})-(\d{2})-(\d{2})\.md$/.exec(path);
  if (!m) return undefined;
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const t = new Date(Date.UTC(y, mo - 1, d));
  if (t.getUTCFullYear() !== y || t.getUTCMonth() !== mo - 1 || t.getUTCDate() !== d)
    return undefined;
  const words = `${DAY_WORDS[t.getUTCDay()]} ${d} ${MONTH_WORDS[mo - 1]}`;
  return y === now.getFullYear() ? words : `${words} ${y}`;
}

const WEEKDAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const MONTHS_LONG = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
];

/**
 * A date heading of the Echoes section, "Saturday, 21 November 2026", in Pompom's short form: "Sat
 * 21 Nov", its year when not this year. Never "Today": a print is read later.
 */
export function shortDayHeading(heading: string): string | undefined {
  const m = /^([A-Z][a-z]+), (\d{1,2}) ([A-Z][a-z]+) (\d{4})$/.exec(heading.trim());
  if (!m || !WEEKDAYS.includes(m[1] as string) || !MONTHS_LONG.includes(m[3] as string))
    return undefined;
  const year = Number(m[4]) === new Date().getFullYear() ? "" : ` ${m[4]}`;
  return `${(m[1] as string).slice(0, 3)} ${m[2]} ${(m[3] as string).slice(0, 3)}${year}`;
}

/** A daily note's day, as a filed entry's caption says it: "Friday 10 October". */
function fromYourDay(path: string): { weekday: string; words: string } | undefined {
  const m = /^Daily\/(\d{4})-(\d{2})-(\d{2})\.md$/.exec(path);
  if (!m) return undefined;
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const t = new Date(Date.UTC(y, mo - 1, d));
  if (t.getUTCMonth() !== mo - 1 || t.getUTCDate() !== d) return undefined;
  const weekday = WEEKDAYS[t.getUTCDay()] as string;
  const year = y === new Date().getFullYear() ? "" : ` ${y}`;
  return { weekday, words: `${weekday} ${d} ${MONTHS_LONG[mo - 1]}${year}` };
}

/** What core made of one link: a `RenderLink` without its place. */
type LinkOutcome = Omit<RenderLink, "from" | "to">;

/** A link of the note itself while it renders: where it is in the parser's positions. */
interface LinkRecord extends LinkOutcome {
  from: number;
  to: number;
}

/**
 * One block of the note in the render map (docs/rendering-consistency-plan.md): what kind it is,
 * where its markdown is, in the editor's positions (see positions.ts), and, for the kinds the editor
 * draws whole, the block's own HTML exactly as Reading has it. The page's elements for a block carry
 * the same range as `data-range="from-to"`. A block may give several elements, or none (a raw HTML
 * block the sanitiser emptied, a link definition).
 */
export interface RenderBlock {
  kind:
    | "paragraph"
    | "heading"
    | "list"
    | "listItem"
    | "blockquote"
    | "callout"
    | "code"
    | "diagram"
    | "math"
    | "table"
    | "thematicBreak"
    | "html"
    | "footnoteDefinition"
    | "definition"
    /** An embed written in a paragraph: its range is the `![[...]]` itself. */
    | "embed"
    /**
     * HTML written inside a paragraph or a heading: a pair of tags that closes there (`<kbd>…</kbd>`),
     * a lone tag such as `<br>`, or a comment. Its range runs from the first tag to the last.
     */
    | "inlineHtml"
    /** Maths written in a line (`$x$`), as KaTeX drew it for the page. */
    | "inlineMath";
  from: number;
  to: number;
  /** A heading's level. */
  depth?: number;
  /** The block's HTML, for the kinds the editor draws whole, and code (for its colours). */
  html?: string;
  /** A text block's text, run by run, with where each run starts. */
  runs?: ShownRun[];
  /**
   * The id its element has on the page, for a heading (`h-...`) or a block with a `^id` (`b-...`),
   * so a link's anchor lands where Reading lands it.
   */
  id?: string;
  /** A heading's words as Reading shows them, which a link's heading path is matched against. */
  text?: string;
  /** The headings a raw HTML block holds, in order, which Reading's anchors reach too. */
  headings?: { depth: number; text: string; id?: string }[];
  /** A table's rows and cells, as core's parse found them (the table editor's table map). */
  table?: TableMap;
}

/**
 * The kinds whose HTML the map carries: those the editor draws whole from Reading's HTML, rather
 * than as lines of text, and code, whose lines the editor colours as Reading's highlighting does.
 */
const DRAWN_WHOLE = new Set<RenderBlock["kind"]>([
  "callout",
  "diagram",
  "math",
  "table",
  "html",
  "inlineHtml",
  "inlineMath",
  "embed",
  "code",
]);

/** How many raw HTML blocks of one note are rendered alone; the rest show their source. */
const MAX_HTML_BLOCKS = 200;

/** The containers whose raw HTML is a block of its own; anywhere else it is inline. */
const BLOCK_PARENTS = new Set(["root", "blockquote", "listItem", "footnoteDefinition"]);
/** Elements with no closing tag. */
const VOID_TAGS = new Set([
  "area",
  "base",
  "br",
  "col",
  "embed",
  "hr",
  "img",
  "input",
  "link",
  "meta",
  "source",
  "track",
  "wbr",
]);

/**
 * The margins the note's rhythm reads from the page's CSS (apps/web/src/live/rhythm.ts, READING;
 * styles.css, the --above-* and --below-* properties), in pixels: kept in step with both.
 */
const ROOM: Record<string, [number, number]> = {
  p: [0, 18],
  h1: [43.5, 13.05],
  h2: [36.25, 11.25],
  h3: [28.35, 8.4],
  h4: [26, 7],
  h5: [24, 6],
  h6: [20.8, 5.2],
  list: [0, 18],
  quote: [0, 18],
  callout: [0, 18],
  code: [14, 14],
  table: [0, 19.2],
  maths: [20, 20],
  hr: [40, 40],
  html: [0, 0],
  footnote: [0, 0],
  embed: [0, 20],
};

/** A top-level element's kind, as the rhythm names it, from what it is on the page. */
function kindOfElement(el: Element): string {
  const cls = ((el.properties.className as string[] | undefined) ?? []).map(String);
  if (/^h[1-6]$/.test(el.tagName)) return el.tagName;
  if (el.tagName === "ul" || el.tagName === "ol") return "list";
  if (el.tagName === "blockquote") return "quote";
  if (el.tagName === "pre" || cls.includes("mermaid-refused")) return "code";
  if (el.tagName === "table" || cls.includes("table-wrap")) return "table";
  if (el.tagName === "hr") return "hr";
  if (cls.includes("callout")) return "callout";
  if (cls.includes("katex-display")) return "maths";
  if (cls.includes("footnote")) return "footnote";
  if (cls.includes("embed")) return "embed";
  // A div or details of the note's own HTML is set with a paragraph's room (styles.css).
  if ((el.tagName === "div" || el.tagName === "details") && !cls.length) return "p";
  return el.tagName === "p" ||
    cls.includes("picture-figure") ||
    cls.includes("picture-row") ||
    cls.includes("picture-lines")
    ? "p"
    : "html";
}

/**
 * How much room, beyond what two blocks' margins give where they meet, the note puts between them
 * for so many blank lines: each blank line beyond the first is a line of the room between two
 * paragraphs, and a blank line is never under 12 px (rhythm.ts, the room lines).
 */
export function roomFor(prev: string, next: string, blanks: number): number {
  if (blanks < 1) return 0;
  const below = ROOM[prev]?.[1] ?? 0;
  const above = ROOM[next]?.[0] ?? 0;
  const h = Math.max(below, above);
  const line = Math.max(Math.min(h, 18), 12);
  const total = h >= 12 ? h + (blanks - 1) * line : blanks * 12;
  // With a spacer between them their margins no longer meet: both count, then the spacer.
  const extra = total - h;
  return extra > 0.01 ? Math.round((total - below - above) * 64) / 64 : 0;
}

/** Tags that would end a paragraph where they stand, were they not kept in their line. */
const INLINE_BREAKERS = new Set([
  "center",
  "div",
  "p",
  "section",
  "article",
  "aside",
  "header",
  "footer",
  "main",
  "nav",
  "address",
  "figure",
]);

/** Close, at the end of the block of HTML that opened it, a tag that nothing in the note closes. */
function closeOpenTags(tree: MdastRoot) {
  const open: { name: string; node: { value: string } }[] = [];
  // In the order of the text: a block's opening tag, closed by a closing tag anywhere after it,
  // among a paragraph's words too (`Body </details>`, Codex review).
  // A pair among one paragraph's words closes itself first.
  const among = new Map<object, string[]>();
  visit(tree, "html", (node: { value: string }, _i, parent) => {
    if (!parent) return;
    const block = BLOCK_PARENTS.has(parent.type);
    const own = among.get(parent) ?? [];
    among.set(parent, own);
    const text = node.value.replace(/<!--[\s\S]*?(?:-->|$)/g, "");
    for (const m of text.matchAll(/<(\/?)([A-Za-z][A-Za-z0-9-]*)\b[^>]*?(\/?)>/g)) {
      const name = (m[2] as string).toLowerCase();
      if (VOID_TAGS.has(name) || m[3]) continue;
      if (!m[1]) {
        if (block) open.push({ name, node });
        else own.push(name);
      } else if (!block && own.lastIndexOf(name) >= 0) own.splice(own.lastIndexOf(name), 1);
      else {
        const i = open.map((o) => o.name).lastIndexOf(name);
        if (i >= 0) open.splice(i, 1);
      }
    }
  });
  for (const o of open.reverse()) {
    const closing = `</${o.name}>`;
    o.node.value += closing;
    // What the parser will place past the block's own source: its elements reach no further.
    const n = o.node as { value: string; data?: { closedBy?: number } };
    n.data = { ...n.data, closedBy: (n.data?.closedBy ?? 0) + closing.length };
  }
}

/** Footnotes' numbers, as their marks first appear in the text: the numbers the marks show. */
function footnoteNumbers(tree: MdastRoot): Map<string, number> {
  const out = new Map<string, number>();
  visit(tree, "footnoteReference", (r: { identifier: string }) => {
    if (!out.has(r.identifier)) out.set(r.identifier, out.size + 1);
  });
  return out;
}

/**
 * A footnote's definition drawn where it is written: its number in the indent, then its words, as
 * the note shows it. The gathered list at the end is then left out (`dropFootnoteList`).
 */
function inPlace(numbers: Map<string, number>) {
  return (
    state: {
      all(n: FootnoteDefinition): unknown[];
      patch(from: FootnoteDefinition, to: Element): void;
      applyData(from: FootnoteDefinition, to: Element): unknown;
    },
    node: FootnoteDefinition,
  ): Element => {
    const n = numbers.get(node.identifier);
    const result: Element = {
      type: "element",
      tagName: "div",
      properties: { id: `fn-${node.identifier}` },
      children: [
        h("span", n === undefined ? "" : `${n}.`),
        ...(state.all(node) as ElementContent[]),
      ],
    };
    state.patch(node, result);
    return state.applyData(node, result) as Element;
  };
}

/**
 * The inline HTML of a paragraph or heading, as ranges: each pair of tags that closes within the
 * same parent, each lone or self-closing tag, each comment; the outermost only. A tag that never
 * closes is in none, so its words stay as written.
 */
function inlineHtml(block: Nodes): { from: number; to: number; tag: string; slack: number }[] {
  const out: { from: number; to: number; tag: string; slack: number }[] = [];
  visit(block, (parent) => {
    if (!("children" in parent) || parent === undefined) return undefined;
    const open: { name: string; from: number; grown: number }[] = [];
    // How much longer than its source each tag was made (a block's tag kept in its line).
    let grown = 0;
    for (const child of parent.children as Nodes[]) {
      if (child.type !== "html") continue;
      const from = child.position?.start.offset;
      const to = child.position?.end.offset;
      if (from === undefined || to === undefined) continue;
      const own = Math.max(0, (child.data as { grownBy?: number } | undefined)?.grownBy ?? 0);
      grown += own;
      const tag = child.value.trim();
      // The parser gives each tag whole: its name is enough (`<br/>`, `title="1>2"`).
      const start = /^<([A-Za-z][A-Za-z0-9-]*)(?=[\s/>])/.exec(tag);
      const end = /^<\/([A-Za-z][A-Za-z0-9-]*)/.exec(tag);
      if (/^<(?:!--[\s\S]*-->|[!?][\s\S]*>)$/.test(tag)) out.push({ from, to, tag: "!", slack: 0 });
      else if (start?.[1] && (VOID_TAGS.has(start[1].toLowerCase()) || /\/>$/.test(tag)))
        out.push({ from, to, tag: start[1].toLowerCase(), slack: own });
      else if (start?.[1]) open.push({ name: start[1].toLowerCase(), from, grown: grown - own });
      else if (end?.[1]) {
        const name = end[1].toLowerCase();
        const i = open.map((o) => o.name).lastIndexOf(name);
        if (i < 0) continue;
        const o = open[i] as { from: number; grown: number };
        out.push({ from: o.from, to, tag: name, slack: grown - o.grown });
        open.length = i;
      }
    }
    return undefined;
  });
  // The outermost only: a pair inside another is drawn with it.
  out.sort((a, b) => a.from - b.from || b.to - a.to);
  const kept: { from: number; to: number; tag: string; slack: number }[] = [];
  for (const r of out) {
    const last = kept[kept.length - 1];
    if (last && r.from < last.to) continue;
    kept.push(r);
  }
  return kept;
}

const IMAGE = /\.(png|jpe?g|gif|webp|avif|bmp|svg|heic|heif)$/i;
const SAFE_URL = /^(https?:|mailto:|#|\/|\.|[^:]*$)/i;
const BLOCKED_ELEMENTS = new Set([
  "script",
  "style",
  "iframe",
  "object",
  "embed",
  "link",
  "meta",
  "base",
  "form",
  "frame",
  "frameset",
  "applet",
  "noscript",
  "template",
]);

/** The sanitiser's allowlist: GitHub's, plus the markers Pompom puts on its own elements. */
const SCHEMA: Schema = {
  ...defaultSchema,
  // Removed with their contents, not just their tags.
  strip: ["script", "style", "noscript", "template", "title"],
  attributes: {
    ...defaultSchema.attributes,
    "*": [
      ...(defaultSchema.attributes?.["*"] ?? []),
      "dataPompom",
      "dataKind",
      "dataIndex",
      "dataSrc",
      "dataTask",
      "dataRange",
      "dataLink",
      "dataWrap",
      "dataRoom",
      "dataImportant",
    ],
    code: [
      ...(defaultSchema.attributes?.code ?? []),
      ["className", /^language-./, "math-inline", "math-display"],
    ],
  },
};

/**
 * HTML on its own, cleaned by the same allowlist every note's render uses, with what was taken out
 * named once each (an element such as `script`, or an attribute such as `onclick`). For migration's
 * report, so what cannot carry over is listed, never dropped unseen (docs/migrate-plan.md, section
 * 3a); its output is for showing, never written into a note.
 */
export function sanitiseHtml(html: string): { html: string; dropped: string[] } {
  const tree = unified()
    .use(rehypeRaw)
    .runSync({
      type: "root",
      children: [{ type: "raw", value: html }],
    } as unknown as HastRoot) as HastRoot;
  const dropped = new Set<string>();
  // Each element alone, its children left out, through the same allowlist: an element that does
  // not come back was taken out; a property that does not come back, or comes back empty, was.
  visit(tree, "element", (el: Element) => {
    const alone = sanitize(
      { type: "root", children: [{ ...el, children: [] }] },
      SCHEMA,
    ) as HastRoot;
    const kept = alone.children.find(
      (c): c is Element => c.type === "element" && c.tagName === el.tagName,
    );
    if (!kept) {
      dropped.add(el.tagName);
      return;
    }
    for (const [name, value] of Object.entries(el.properties ?? {})) {
      const now = kept.properties?.[name];
      const gone =
        now === undefined ||
        now === null ||
        (Array.isArray(now) && Array.isArray(value) && !now.length && value.length > 0);
      if (gone) dropped.add(attributeName(name));
    }
  });
  const clean = sanitize(tree, SCHEMA) as HastRoot;
  // What the allowlist keeps for Pompom's own use (its markers) is not the HTML's to set, and a
  // picture from the web would be a network call when shown (rule 7): both go, and are named.
  visit(clean, "element", (el: Element) => {
    for (const name of Object.keys(el.properties ?? {})) {
      const value = el.properties[name];
      const marker = POMPOM_MARKERS.has(name);
      // Only a plain path inside the vault stays: it starts with a letter, a digit or one of
      // . _ ~ % - and holds no colon, backslash or control character. Anything else (a scheme, a
      // slash or backslash or a control character first, which a browser may read as another
      // host) counts as from the web.
      const remote =
        (name === "src" || name === "srcSet" || name === "poster") &&
        !String(Array.isArray(value) ? value.join(" ") : value)
          .split(",")
          .every((part) =>
            /^[\p{L}\p{N}._~%-][^:\\\p{Cc}]*$/u.test(part.trim().split(/\s+/)[0] ?? ""),
          );
      // What a note's render takes out too (`finalPass`): an address the allowlist keeps without
      // checking it (`action`, on any element), and a link to another app (`irc:`, `xmpp:`).
      const loading =
        (LOADING_ATTRIBUTES.has(name) && name !== "srcSet" && name !== "poster") ||
        (name === "href" && typeof value === "string" && !SAFE_URL.test(value.trim()));
      if (!marker && !remote && !loading) continue;
      delete el.properties[name];
      dropped.add(remote ? `${attributeName(name)} (from the web)` : attributeName(name));
    }
  });
  return { html: toHtml(clean), dropped: [...dropped] };
}

/** The attributes the allowlist lets through for Pompom's own elements only. */
const POMPOM_MARKERS = new Set(
  (SCHEMA.attributes?.["*"] ?? []).filter(
    (a): a is string =>
      typeof a === "string" &&
      /^data[A-Z]/.test(a) &&
      !(defaultSchema.attributes?.["*"] ?? []).includes(a),
  ),
);

/** An HTML attribute's own name from hast's property name: `onClick` is `onclick`, `dataX` is `data-x`. */
function attributeName(property: string): string {
  if (property === "className") return "class";
  if (property === "htmlFor") return "for";
  if (property.startsWith("data") && /^data[A-Z]/.test(property))
    return `data-${property
      .slice(4)
      .replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`)
      .replace(/^-/, "")}`;
  return property.toLowerCase();
}

/**
 * Anchor for a heading, as the reading view writes it. Ids carry a prefix so a heading called
 * "config" cannot become `window.config` or collide with the app's own ids.
 */
export function headingAnchor(text: string): string {
  return `h-${new GithubSlugger().slug(text)}`;
}

export const blockAnchor = (id: string) => `b-${id}`;

/** The element id a link anchor points at on a rendered page: a heading's slug or a block's id. */
export function fragmentFor(anchor: string | undefined): string | undefined {
  if (!anchor) return undefined;
  if (anchor.startsWith("^")) return blockAnchor(anchor.slice(1));
  return headingAnchor(anchor.split("#").pop() ?? anchor);
}

interface Pending {
  kind:
    | "wikilink"
    | "tag"
    | "callout"
    | "callout-title"
    | "block"
    | "footnote"
    | "time"
    | "doneTime"
    | "days"
    | "pictures";
  node: Nodes;
}

/** Picture-only lines, from the Markdown itself, before HTML can add or remove anything. */
function pictureLines(node: Nodes): number[] {
  if (node.type !== "paragraph") return [];
  const lines: number[] = [];
  let count = 0;
  let words = false;
  const end = () => {
    lines.push(words ? 0 : count);
    count = 0;
    words = false;
  };
  for (const c of node.children) {
    if (c.type === "html") return [];
    if (
      c.type === "image" ||
      c.type === "imageReference" ||
      (c.type === "wikiLink" && c.embed && IMAGE.test(c.target))
    )
      count++;
    else if (c.type === "break") end();
    else if (c.type === "text") {
      const parts = c.value.split("\n");
      parts.forEach((part, i) => {
        if (i) end();
        if (part.trim()) words = true;
      });
    } else words = true;
  }
  end();
  return lines;
}

/** The part of a note an embed asks for: everything, one heading's section, or one block. */
function slice(tree: MdastRoot, anchor: string | undefined): RootContent[] | undefined {
  if (!anchor) return tree.children.filter((n) => n.type !== "yaml");
  if (anchor.startsWith("^")) {
    const id = anchor.slice(1);
    let found: RootContent | undefined;
    let list: List | undefined;
    visit(tree, (n, i, parent) => {
      if (!found && n.data?.blockId === id && n.type !== "root") {
        found = n as RootContent;
        if (n.type === "listItem" && parent?.type === "list") {
          // An ordered item keeps its own number: the list's start plus its place in it.
          const own = parent as List;
          list = own.ordered
            ? { ...own, start: (own.start ?? 1) + (i ?? 0), children: [] }
            : undefined;
        }
      }
    });
    if (!found) return undefined;
    // A list item is shown inside a list, so it renders as one, numbered as it is where it lives.
    const item = found as RootContent;
    return item.type === "listItem"
      ? [
          list
            ? { ...list, children: [item] }
            : { type: "list", ordered: false, spread: false, children: [item] },
        ]
      : [item];
  }
  const headingNodes = tree.children
    .map((n, i) => ({ n, i }))
    .filter((x) => x.n.type === "heading");
  const found = findHeading(
    headingNodes.map((x) => ({ level: (x.n as Heading).depth, text: textOf(x.n) })),
    anchor,
  );
  const start = found === -1 ? -1 : (headingNodes[found] as { i: number }).i;
  if (start === -1) return undefined;
  const depth = (tree.children[start] as Heading).depth;
  let end = start + 1;
  while (end < tree.children.length) {
    const n = tree.children[end] as RootContent;
    if (n.type === "heading" && n.depth <= depth) break;
    end++;
  }
  return tree.children.slice(start, end);
}

/** Blocks that are not edited where they show: properties, link definitions and footnotes, raw HTML. */
const NOT_EDITABLE = new Set(["yaml", "definition", "footnoteDefinition", "html"]);

/** The first checkbox inside a list item: its own, before any nested list. */
function firstCheckbox(el: Element): Element | undefined {
  for (const child of el.children) {
    if (child.type !== "element") continue;
    if (child.tagName === "input" && child.properties.type === "checkbox") return child;
    if (child.tagName === "ul" || child.tagName === "ol") return undefined;
    const inner = firstCheckbox(child);
    if (inner) return inner;
  }
  return undefined;
}

/**
 * Where a top-level block starts in the text: its own mark, its place in the render map, or the
 * first place inside it.
 */
function startOf(el: Element, nonce: string, mapped: MapRecord[] | undefined): number | undefined {
  const src = /^(\d+)-/.exec(prop(el, "dataSrc") ?? "");
  if (src) return Number(src[1]);
  const range = prop(el, "dataRange");
  if (range?.startsWith(`${nonce}:`)) {
    const r = mapped?.[Number(range.slice(nonce.length + 1))];
    if (r) return r.from;
  }
  let at: number | undefined;
  visit(el, (n) => {
    const o = n.position?.start.offset;
    if (o !== undefined) {
      at = o;
      return EXIT;
    }
    return undefined;
  });
  return at;
}

function prop(el: Element, name: string): string | undefined {
  const v = el.properties?.[name];
  return v === undefined || v === null ? undefined : String(v);
}

const MONTHS = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
];
/** A day as filing writes it, its weekday first: a heading of yours that ends in a date is none. */
const DATE = new RegExp(
  `^(?:Mon|Tues|Wednes|Thurs|Fri|Satur|Sun)day, (\\d{1,2}) (${MONTHS.join("|")}) (\\d{4})$`,
);

/** A heading line's words without its marks, as the editor reads them: `## Days ##` is "Days". */
const headingWords = (line: string) =>
  line
    .replace(/^ {0,3}#{1,6}(?:[ \t]+|$)/, "")
    .replace(/[ \t]+#+[ \t]*$/, "")
    .trim();

/** The section's name when the note's own lines say it owns one, read as the editor reads them. */
function editorOwns(lines: string[]): string | undefined {
  if (lines.length < 2 || (lines[0] ?? "").trim() !== "---") return undefined;
  for (let n = 1; n < Math.min(lines.length, 200); n++) {
    const text = lines[n] ?? "";
    if (/^(---|\.\.\.)\s*$/.test(text)) return undefined;
    const m = /^days_section:\s*(.*?)\s*$/.exec(text);
    if (m) return sectionNamed((m[1] ?? "").replace(/^(["'])(.*)\1$/, "$2"));
  }
  return undefined;
}

/** The name, when it is one of Pompom's for its section (the earlier ones until renamed). */
const sectionNamed = (name: unknown): string | undefined =>
  typeof name === "string" &&
  (name === SECTION || (OLD_SECTIONS as readonly string[]).includes(name))
    ? name
    : undefined;

/** A date heading's month, "2026-09" for "Friday, 18 September 2026"; null for other words. */
function monthOfHeading(text: string): string | null {
  const m = DATE.exec(text);
  return m ? `${m[3]}-${String(MONTHS.indexOf(m[2] as string) + 1).padStart(2, "0")}` : null;
}

/**
 * How a table's row is drawn: filled up with empty cells to the header's width while the page may,
 * then with the cells it has and one empty one. That one is for the parser: a cell closes what raw
 * HTML left open in the cell before it, so without it a page would lose words and pictures its rows
 * hold, and a file only a private note shows would be missed (Claude review, 25 December 2026).
 */
const tableRow =
  (allowance: EmptyCells | undefined): typeof defaultHandlers.tableRow =>
  (state, node, parent) => {
    if (!allowance || parent?.type !== "table")
      return defaultHandlers.tableRow(state, node, parent);
    const held = node.children.length;
    if (mayFill(allowance, (parent.align?.length ?? 0) - held))
      return defaultHandlers.tableRow(state, node, parent);
    const align = parent.align?.slice(0, held + 1) ?? [];
    return defaultHandlers.tableRow(state, node, { ...parent, align });
  };

/** Render a note, or part of it, to a hast tree. */
function renderTree(
  path: string,
  source: string,
  env: RenderEnvironment,
  anchor: string | undefined,
  stack: string[],
  warnings: string[],
  /** Filled with the render map, for the note itself in an editable render. */
  map?: MapRecord[],
  /** Filled with the note's own links, with the render map. */
  linksOut?: LinkRecord[],
): { tree: HastRoot; title: string } {
  const note = parseNote(path, source);
  const nonce = randomBytes(8).toString("hex");
  const pending: Pending[] = [];
  const mark = (node: Nodes, kind: Pending["kind"], extra: Properties = {}, hName = "span") => {
    pending.push({ kind, node });
    node.data = {
      ...node.data,
      hName: (node.data as { hName?: string } | undefined)?.hName ?? hName,
      hProperties: {
        ...((node.data as { hProperties?: Properties } | undefined)?.hProperties ?? {}),
        ...extra,
        dataPompom: nonce,
        dataKind: kind,
        dataIndex: pending.length - 1,
      },
    };
  };

  const children = slice(note.tree, anchor);
  if (!children) {
    warnings.push(`${path}: nothing at #${anchor}`);
    return {
      tree: {
        type: "root",
        children: [
          h("p", { className: ["embed-missing"] }, `Nothing at #${anchor} in ${note.title}`),
        ],
      },
      title: note.title,
    };
  }
  const tree: MdastRoot = { type: "root", children };

  // Pompom's own scaffolding of an "Echoes from your daily notes" section it owns (night filing), or
  // one still under an earlier name: its heading and date headings drawn quietly, so the note's own
  // headings stay its outline.
  const daysName = sectionNamed(note.properties.days_section);
  if (anchor === undefined && daysName !== undefined) {
    let inside = false;
    for (const node of children) {
      if (node.type !== "heading") continue;
      const text = textOf(node).trim();
      if (node.depth <= 2) inside = node.depth === 2 && text === daysName;
      if (inside && (node.depth === 2 || node.depth === 3))
        mark(node, "days", {}, `h${node.depth}`);
    }
  }
  // A month the editor keeps folded is not drawn now: its entries are rendered when it opens, so a
  // note of many months opens as fast as one of a few (plan D14). Judged on the lines as written,
  // exactly as the editor folds them (live/daysSection.ts), so nothing is left out that the editor
  // shows; only the entries go, the headings and anything else in the section stay.
  if (anchor === undefined && stack.length === 1 && env.days) {
    const days = env.days;
    const lines = parsedCopy(source).split("\n");
    const lineOf = (n: RootContent) => lines[(n.position?.start.line ?? 0) - 1] ?? "";
    const owns = editorOwns(lines);
    if (owns !== undefined) {
      let inside = false;
      let month: string | null = null;
      const left = new Set<RootContent>();
      for (const node of children) {
        if (node.type === "heading") {
          const words = headingWords(lineOf(node));
          if (node.depth <= 2) {
            inside = node.depth === 2 && words === owns;
            month = null;
          } else if (inside && node.depth === 3) month = monthOfHeading(words);
          continue;
        }
        // An entry is a paragraph holding an embed; a definition or a footnote's text, which text
        // elsewhere may use, always stays.
        if (
          inside &&
          node.type === "paragraph" &&
          month !== null &&
          month < days.now &&
          !days.open.includes(month)
        ) {
          let embeds = false;
          visit(node, (n) => {
            if (
              (n as { type: string; embed?: boolean }).type === "wikiLink" &&
              (n as WikiLink).embed
            )
              embeds = true;
          });
          if (embeds) left.add(node);
        }
      }
      if (left.size) {
        const kept = children.filter((n) => !left.has(n));
        children.splice(0, children.length, ...kept);
        days.leftOut = (days.leftOut ?? 0) + left.size;
      }
    }
  }

  // Each top-level block of the note itself, not of an embed, says where its markdown is, so the
  // page can edit that block in place. Marked with this render's nonce, like Pompom's own elements.
  if (env.editable && anchor === undefined && stack.length === 1)
    for (const node of children) {
      const start = node.position?.start.offset;
      const end = node.position?.end.offset;
      if (start === undefined || end === undefined || NOT_EDITABLE.has(node.type)) continue;
      node.data = {
        ...node.data,
        hProperties: {
          ...((node.data as { hProperties?: Properties } | undefined)?.hProperties ?? {}),
          dataSrc: `${nonce}:${start}-${end}`,
        },
      };
    }

  // The room of blank lines, as the note shows it (decision 7): what Pompom puts between two blocks
  // is the room the note's rhythm gives them, worked out here, and a block that needs more than its
  // margins give is marked for a spacer before it (`roomFor`, set after the last pass).
  /** Blank lines before a block, by where it starts in the text. */
  const roomAt = new Map<number, number>();
  if (env.asNote && anchor === undefined && stack.length === 1) {
    const text = parsedCopy(source);
    for (let i = 1; i < children.length; i++) {
      const prev = children[i - 1] as RootContent;
      const node = children[i] as RootContent;
      const a = prev.position?.end.offset;
      const b = node.position?.start.offset;
      if (a === undefined || b === undefined) continue;
      const blanks = text.slice(a, b).split("\n").length - 2;
      if (blanks < 1) continue;
      roomAt.set(b, blanks);
      node.data = {
        ...node.data,
        hProperties: {
          ...((node.data as { hProperties?: Properties } | undefined)?.hProperties ?? {}),
          dataRoom: `${nonce}:${blanks}`,
        },
      };
    }
  }

  // A tag a block of HTML opens and nothing in the note ever closes is closed where that block
  // ends, as the note draws it (the block's own lines); one closed later, enclosing markdown in
  // between, is left to do so.
  if (env.asNote) closeOpenTags(tree);
  // Spaces as written, as the note shows them: two spaces stay two (each after the first kept by a
  // space that does not fold), one character for one, so the map's runs still line up.
  if (env.asNote)
    visit(tree, "text", (t: Text) => {
      if (t.value.includes("  "))
        t.value = t.value.replace(/ {2,}/g, (m) => ` ${"\u00a0".repeat(m.length - 1)}`);
    });
  // A block's tag among a paragraph's words (`<center>`, `<div>`): kept in its line, as the note
  // draws it, rather than breaking the paragraph apart.
  if (env.asNote)
    visit(tree, "html", (node: Html, _i, parent) => {
      if (!parent || BLOCK_PARENTS.has(parent.type)) return;
      const before = node.value.length;
      node.value = node.value.replace(
        /^<(\/?)([A-Za-z][A-Za-z0-9-]*)/,
        (whole, slash: string, name: string) =>
          INLINE_BREAKERS.has(name.toLowerCase()) ? `<${slash}span` : whole,
      );
      // Longer than its source: the render map lets its elements reach that much further.
      if (node.value.length !== before)
        node.data = { ...node.data, grownBy: node.value.length - before } as Html["data"];
    });

  // A time at the start of a task is a chip, as the note shows it (an ! before it, a reminder
  // that comes through a Focus, goes into the chip); a done task's, faded (13 November 2026).
  if (env.asNote)
    visit(tree, "listItem", (item: ListItem) => {
      if (item.checked !== false && item.checked !== true) return;
      const para = item.children[0];
      const first = para?.type === "paragraph" ? para.children[0] : undefined;
      if (first?.type !== "text") return;
      const m = TASK_LEAD.exec(first.value);
      if (!m || !para || para.type !== "paragraph") return;
      // Each piece keeps where it is in the text, for the render map's runs of words.
      const start = first.position?.start;
      const at = (from: number, to: number) =>
        start
          ? {
              position: {
                start: {
                  ...start,
                  column: start.column + from,
                  offset: (start.offset ?? 0) + from,
                },
                end: { ...start, column: start.column + to, offset: (start.offset ?? 0) + to },
              },
            }
          : {};
      const t0 = (m[1] ?? "").length + (m[2] ?? "").length;
      const t1 = t0 + (m[3] as string).length;
      const time = {
        type: "taskTime",
        value: m[3] as string,
        data: { hName: "span", hChildren: [{ type: "text", value: m[3] as string }] },
        ...at(t0, t1),
      } as unknown as PhrasingContent;
      mark(time as Nodes, item.checked ? "doneTime" : "time", m[2] ? { dataImportant: "" } : {});
      const rest = first.value.slice(m[0].length);
      para.children.splice(
        0,
        1,
        ...(m[1] ? [{ type: "text", value: m[1], ...at(0, m[1].length) } as Text] : []),
        time,
        ...(rest ? [{ type: "text", value: rest, ...at(t1, t1 + rest.length) } as Text] : []),
      );
    });

  // Each task's box says where its `[ ]` is, so the page can tick it. Only in the note itself.
  if (env.editable && anchor === undefined && stack.length === 1) {
    const parsed = parsedCopy(source);
    const mark = markOf(source);
    const placed = parserToEditor(source.slice(mark));
    visit(tree, "listItem", (item: ListItem) => {
      const start = item.position?.start.offset;
      if (typeof item.checked !== "boolean" || start === undefined) return;
      const m = /^[ \t]*(?:[-*+]|\d{1,9}[.)])[ \t]+\[[ xX]\]/.exec(parsed.slice(start, start + 40));
      if (!m) return;
      item.data = {
        ...item.data,
        hProperties: {
          ...((item.data as { hProperties?: Properties } | undefined)?.hProperties ?? {}),
          dataTask: `${nonce}:${placed(start + m[0].length - 3) + mark}`,
        },
      };
    });
  }

  // The render map: every block of the note itself says where its markdown is, marked with this
  // render's nonce like Pompom's own elements. Raw HTML has no node to mark yet; its elements are
  // found by position once the HTML is parsed, below.
  const mapped =
    map && env.editable && anchor === undefined && stack.length === 1 ? map : undefined;
  if (mapped) {
    // The parser's copy of the text, which the tree's positions are in.
    const parsedText = parsedCopy(source);
    const record = (node: Nodes, kind: RenderBlock["kind"], extra: Partial<MapRecord> = {}) => {
      const from = node.position?.start.offset;
      const to = node.position?.end.offset;
      if (from === undefined || to === undefined) return;
      mapped.push({ kind, from, to, elements: [], ...extra });
      if (kind === "html") return;
      node.data = {
        ...node.data,
        hProperties: {
          ...((node.data as { hProperties?: Properties } | undefined)?.hProperties ?? {}),
          dataRange: `${nonce}:${mapped.length - 1}`,
        },
      };
    };
    visit(tree, (node, _index, parent) => {
      switch (node.type) {
        case "paragraph":
        case "heading": {
          const runs = textRuns(node as Nodes, parsedText);
          record(node, node.type, {
            runs,
            ...(node.type === "heading" ? { depth: node.depth } : {}),
          });
          for (const r of inlineHtml(node as Nodes))
            mapped.push({ kind: "inlineHtml", ...r, elements: [] });
          return undefined;
        }
        case "blockquote":
          record(node, node.data?.callout ? "callout" : "blockquote");
          return undefined;
        case "code":
          record(node, node.lang === "mermaid" ? "diagram" : "code");
          return SKIP;
        case "table":
          // Its cells' words, for finding in the note (a table is drawn whole), and where its rows
          // and cells are, for the table editor (the table map, finished in renderNote).
          {
            const table = tableRaw(node as MdTable);
            record(node, "table", {
              runs: textRuns(node as Nodes, parsedText),
              ...(table ? { table } : {}),
            });
          }
          return SKIP;
        case "list":
        case "listItem":
        case "thematicBreak":
        case "footnoteDefinition":
        case "definition":
          record(node, node.type);
          return undefined;
        case "math":
          record(node, "math");
          return SKIP;
        case "inlineMath":
          record(node, "inlineMath");
          return SKIP;
        case "html":
          // Raw HTML in a paragraph or a heading is inline, recorded with its paragraph.
          if (parent && BLOCK_PARENTS.has(parent.type))
            record(node, "html", {
              slack: (node.data as { closedBy?: number } | undefined)?.closedBy ?? 0,
            });
          return SKIP;
        case "wikiLink":
          if ((node as WikiLink).embed) record(node, "embed");
          return SKIP;
      }
      return undefined;
    });
  }

  // The note's own links and pictures, so what core makes of each joins the map. Marked with this
  // render's nonce, so a `data-link` written in the note's HTML is never taken for one.
  const links = mapped ? linksOut : undefined;
  // An address in brackets that are no link has no place of its own: it would look like a link and
  // never open.
  const places = links
    ? addressPlaces(tree, source.normalize("NFC").replace(/\r\n?/g, "\n"))
    : undefined;
  const recordLink = (node: Nodes, outcome: LinkOutcome) => {
    const place = node.type === "link" ? places?.get(node) : undefined;
    const from = node.position?.start.offset ?? place?.from;
    const to = node.position?.end.offset ?? place?.to;
    if (links && from !== undefined && to !== undefined) links.push({ from, to, ...outcome });
  };
  const written: Nodes[] = [];
  if (links)
    visit(tree, (node) => {
      if (
        node.type !== "link" &&
        node.type !== "linkReference" &&
        node.type !== "image" &&
        node.type !== "imageReference"
      )
        return undefined;
      written.push(node);
      node.data = {
        ...node.data,
        hProperties: {
          ...((node.data as { hProperties?: Properties } | undefined)?.hProperties ?? {}),
          dataLink: `${nonce}:${written.length - 1}`,
        },
      };
      return undefined;
    });

  visit(tree, (node, _index, parent) => {
    if (node.type === "wikiLink") {
      const w = node as WikiLink;
      const text = w.display && !w.embed ? w.display : w.anchor && !w.target ? w.anchor : w.target;
      mark(node, "wikilink");
      node.data = { ...node.data, hChildren: [{ type: "text", value: text }] } as typeof node.data;
      return SKIP;
    }
    if (node.type === "tag") {
      mark(node, "tag");
      node.data = {
        ...node.data,
        hChildren: [{ type: "text", value: `#${node.value}` }],
      } as typeof node.data;
      return SKIP;
    }
    if (node.type === "footnoteDefinition" && env.asNote) mark(node, "footnote", {}, "div");
    if (node.type === "blockquote" && node.data?.callout) mark(node, "callout", {}, "div");
    else if (node.type === "paragraph" && node.data?.calloutTitle)
      mark(node, "callout-title", {}, "div");
    // An item's id is the item's: its paragraph, which carries it too, is not given it again.
    else if (
      node.data?.blockId &&
      node.type !== "root" &&
      !(parent?.type === "listItem" && parent.data?.blockId === node.data.blockId)
    )
      mark(
        node,
        "block",
        {},
        // A table keeps its own element (a div in its place would lose its rows' drawing).
        node.type === "paragraph"
          ? "p"
          : node.type === "listItem"
            ? "li"
            : node.type === "table"
              ? "table"
              : "div",
      );
    if (
      env.codeAndPictures &&
      node.type === "paragraph" &&
      !node.data?.calloutTitle &&
      pictureLines(node).some(Boolean)
    ) {
      // A div keeps the paragraph in a tight list too. Only after sanitising is it made a figure.
      mark(node, "pictures", {}, "div");
    }
    return undefined;
  });

  // A single newline inside a paragraph is a line break (10 October 2026), as Obsidian shows
  // it and as the editor shows the note's lines: both modes break a paragraph's lines alike.
  visit(tree, "text", (node: Text, index, parent) => {
    if (!parent || index === undefined || !node.value.includes("\n")) return undefined;
    const out: PhrasingContent[] = [];
    node.value.split("\n").forEach((piece, i) => {
      if (i) out.push({ type: "break" });
      if (piece) out.push({ type: "text", value: piece });
    });
    (parent.children as PhrasingContent[]).splice(index, 1, ...out);
    return [SKIP, index + out.length];
  });

  const parsed = unified()
    .use(remarkRehype, {
      allowDangerousHtml: true,
      clobberPrefix: "",
      handlers: {
        tableRow: tableRow(env.emptyCells),
        ...(env.asNote ? { footnoteDefinition: inPlace(footnoteNumbers(tree)) } : {}),
      } as NonNullable<RehypeOptions["handlers"]>,
    })
    .use(rehypeRaw)
    .runSync(tree as never) as HastRoot;
  // Definitions drawn where written: the list a web page gathers at the end is left out. Only that
  // list, which comes from no place in the text: a section the note's own HTML wrote stays. Looked
  // for at any depth, as a tag the note left open (`<i>`) takes in everything after it.
  if (env.asNote)
    visit(parsed, "element", (c: Element, index, parent) => {
      if (c.tagName !== "section" || !("dataFootnotes" in c.properties) || c.position) return;
      if (!parent || index === undefined) return;
      parent.children.splice(index, 1);
      return index;
    });
  // Raw HTML in the map, block and inline: what was parsed from each, by where it came from, taken
  // from the whole note's parse so references, footnotes and ids are the page's own. Each run of
  // nodes is wrapped for the sanitiser, then unwrapped and kept (`nodes`). A block whose elements
  // enclose markdown written after it (an open <div> before a paragraph) reaches as far as they do.
  if (mapped) claimHtml(parsed, mapped, nonce, parsedCopy(source));
  const hast = unified()
    .use(rehypeSanitize, SCHEMA)
    .runSync(parsed as never) as HastRoot;
  unwrapHtml(hast, mapped, nonce);

  // Links and images written in the note, before Pompom adds elements of its own.
  visit(hast, "element", (el: Element) => {
    const linkMark = prop(el, "dataLink");
    delete el.properties.dataLink;
    const node = linkMark?.startsWith(`${nonce}:`)
      ? written[Number(linkMark.slice(nonce.length + 1))]
      : undefined;
    // An address the sanitiser removed (`javascript:` and the like) is never followed.
    if (el.tagName === "a") {
      const outcome: LinkOutcome =
        typeof el.properties.href === "string" ? rewriteAnchor(el, path, env) : { kind: "inert" };
      if (node) recordLink(node, { ...outcome, ...referenceOf(node) });
    }
    if (el.tagName === "img") {
      const outcome: LinkOutcome =
        typeof el.properties.src === "string" ? rewriteImage(el, path, env) : { kind: "inert" };
      if (node) recordLink(node, { ...outcome, picture: true, ...referenceOf(node) });
      if (outcome.kind === "file" && outcome.path) {
        const w = Number(el.properties.width);
        const h = Number(el.properties.height);
        const size = heldSize(env, outcome.path, {
          ...(w > 0 ? { width: w } : {}),
          ...(h > 0 ? { height: h } : {}),
        });
        if (size.width) el.properties.width = size.width;
        if (size.height) el.properties.height = size.height;
        Object.assign(
          el.properties,
          framed(env, !(w > 0), env.pictureShape?.(outcome.path) ?? size),
        );
      }
      return SKIP;
    }
    return undefined;
  });

  // Pompom's own output, now that the note's HTML is safe.
  numberNestedLists(hast);
  const slugger = new GithubSlugger();
  const replacements: [Element, ElementContent[]][] = [];
  const pictureParagraphs: [Element, number[]][] = [];
  visit(hast, "element", (el: Element) => {
    // With the definitions where written there is no gathered list for a mark to point to.
    if (env.asNote && el.tagName === "a" && "dataFootnoteRef" in el.properties)
      delete el.properties.ariaDescribedBy;
    // Headings get prefixed slug ids; one that already has an id, such as the footnotes label, keeps it.
    if (/^h[1-6]$/.test(el.tagName) && el.properties.id === undefined)
      el.properties = { ...el.properties, id: `h-${slugger.slug(toText(el))}` };
    // A block's place in the markdown: kept only if this render wrote it.
    const src = prop(el, "dataSrc");
    if (src !== undefined) {
      if (src.startsWith(`${nonce}:`)) el.properties.dataSrc = src.slice(nonce.length + 1);
      else delete el.properties.dataSrc;
    }
    // A task's box: kept, and made clickable, only if this render marked it.
    const task = prop(el, "dataTask");
    if (task !== undefined) {
      if (task.startsWith(`${nonce}:`)) {
        el.properties.dataTask = task.slice(nonce.length + 1);
        const box = firstCheckbox(el);
        if (box) {
          delete box.properties.disabled;
          box.properties.ariaLabel = "Done";
        }
      } else delete el.properties.dataTask;
    }
    const marker = prop(el, "dataPompom");
    const kind = prop(el, "dataKind");
    const index = Number(prop(el, "dataIndex"));
    const important = "dataImportant" in el.properties;
    // Gone from every element, Pompom's or not: the allowlist lets the note's own HTML write them.
    for (const k of ["dataPompom", "dataKind", "dataIndex", "dataImportant"])
      delete el.properties[k];
    // A marker that is not this render's came from HTML in the note: it gets no special treatment.
    if (marker === undefined || marker !== nonce) return;
    const p = pending[index];
    if (!p || p.kind !== kind) return;
    if (p.kind === "pictures") {
      pictureParagraphs.push([el, pictureLines(p.node)]);
      if (p.node.data?.blockId) el.properties.id = blockAnchor(p.node.data.blockId as string);
    } else if (p.kind === "tag") {
      replacements.push([
        el,
        [
          h(
            "a",
            { className: ["tag"], href: env.tagHref((p.node as { value: string }).value) },
            toText(el),
          ),
        ],
      ]);
    } else if (p.kind === "block") {
      el.properties.id = blockAnchor(p.node.data?.blockId as string);
    } else if (p.kind === "days") {
      el.properties.className = ["days-heading"];
      // Drawn as the card names them (review of the section, 21 November 2026): the section
      // "Echoes", each day once in Pompom's short form; the file keeps its words whole.
      if (el.tagName === "h2") el.children = [{ type: "text", value: "Echoes" }];
      else {
        const short = shortDayHeading(toText(el));
        if (short) el.children = [{ type: "text", value: short }];
      }
    } else if (p.kind === "time" || p.kind === "doneTime") {
      el.properties.className = [
        "task-time",
        ...(important ? ["important"] : []),
        ...(p.kind === "doneTime" ? ["done"] : []),
      ];
    } else if (p.kind === "footnote") {
      // A definition where it is written: its number in the indent (inPlace).
      el.properties.className = ["footnote"];
      const num = el.children[0];
      if (num?.type === "element") num.properties.className = ["footnote-num"];
    } else if (p.kind === "callout-title") {
      el.properties.className = ["callout-title"];
    } else if (p.kind === "callout") {
      const { type, fold } = (p.node.data?.callout ?? { type: "note", fold: "" }) as {
        type: string;
        fold: string;
      };
      const titleEl = el.children.find((child) => child.type === "element");
      const content = el.children.filter(
        (child) =>
          child !== titleEl &&
          (child.type === "element" || (child.type === "text" && child.value.trim() !== "")),
      );
      const title: ElementContent[] =
        titleEl && toText(titleEl).trim()
          ? titleEl.children
          : [{ type: "text", value: type.charAt(0).toUpperCase() + type.slice(1) }];
      const body = h("div", { className: ["callout-content"] }, content);
      // The title's place in the render map stays with the title.
      const titleRange =
        titleEl?.properties.dataRange === undefined
          ? {}
          : { dataRange: titleEl.properties.dataRange };
      const src = {
        ...(el.properties.dataSrc === undefined ? {} : { dataSrc: el.properties.dataSrc }),
        ...(el.properties.dataRoom === undefined ? {} : { dataRoom: el.properties.dataRoom }),
        ...(el.properties.dataRange === undefined ? {} : { dataRange: el.properties.dataRange }),
      };
      const box = fold
        ? h(
            "details",
            {
              className: ["callout"],
              dataCallout: type,
              ...src,
              ...(fold === "+" ? { open: true } : {}),
            },
            [h("summary", { className: ["callout-title"], ...titleRange }, title), body],
          )
        : h("div", { className: ["callout"], dataCallout: type, ...src }, [
            h("div", { className: ["callout-title"], ...titleRange }, title),
            body,
          ]);
      replacements.push([el, [box]]);
    } else if (p.kind === "wikilink") {
      const nodes = renderWikiLink(p.node as WikiLink, path, env, stack, warnings, (o) =>
        recordLink(p.node, o),
      );
      // An embed in the map: its range goes to what it became.
      const first = nodes[0];
      if (el.properties.dataRange !== undefined && first?.type === "element")
        first.properties = { ...first.properties, dataRange: el.properties.dataRange };
      replacements.push([el, nodes]);
    }
  });
  replaceElements(hast, replacements);
  for (const [el, lines] of pictureParagraphs) {
    if (lines.length > 1) {
      const groups: ElementContent[][] = [[]];
      for (const c of el.children) {
        if (c.type === "element" && c.tagName === "br") groups.push([]);
        else groups[groups.length - 1]?.push(c);
      }
      if (groups.length === lines.length) {
        el.tagName = "div";
        el.properties.className = ["picture-lines"];
        el.children = groups.map((group, i) => {
          const pictures = group.filter(
            (c): c is Element => c.type === "element" && c.tagName === "img",
          );
          const count = lines[i] ?? 0;
          const only =
            count > 0 &&
            pictures.length === count &&
            group.every(
              (c) => (c.type === "text" && !c.value.trim()) || pictures.includes(c as Element),
            );
          return h(
            "div",
            {
              className: [only ? (count === 1 ? "picture-line" : "picture-row") : "picture-words"],
            },
            only ? pictures : group.length ? group : [h("br")],
          );
        });
        continue;
      }
    }
    const pictures = el.children.filter(
      (c): c is Element => c.type === "element" && c.tagName === "img",
    );
    if (
      !pictures.length ||
      el.children.some((c) => c.type !== "text" && !pictures.includes(c as Element))
    ) {
      el.tagName = "p";
      continue;
    }
    if (pictures.length > 1) {
      el.tagName = "div";
      el.properties.className = ["picture-row"];
      el.children = pictures;
      continue;
    }
    const img = pictures[0] as Element;
    const alt = String(img.properties.alt ?? "");
    const caption = pictureCaption(alt, String(img.properties.src ?? ""));
    el.tagName = "figure";
    el.properties.className = ["picture-figure"];
    el.children = [img];
    if (caption) {
      img.properties.alt = "";
      el.children.push(h("figcaption", caption));
    }
  }

  // A code block's range is on its `code`; the block is its `pre`. Maths is replaced whole by KaTeX,
  // so a marker before it carries its range across.
  if (mapped) {
    visit(hast, "element", (el: Element, index, parent) => {
      // Maths in a line: a marker before it, as for maths on its own lines below.
      if (el.tagName === "code" && parent && index !== undefined && parent.type === "element") {
        const range = el.properties.dataRange;
        const classes = (el.properties.className as string[] | undefined) ?? [];
        if (
          parent.tagName !== "pre" &&
          (classes.includes("math-inline") || classes.includes("language-math")) &&
          typeof range === "string" &&
          new RegExp(`^${nonce}:\\d+$`).test(range)
        ) {
          delete el.properties.dataRange;
          parent.children.splice(index, 0, { type: "comment", value: `pompom-range ${range}` });
          return [SKIP, index + 2];
        }
        return undefined;
      }
      if (el.tagName !== "pre" || !parent || index === undefined) return undefined;
      const code = el.children.find((c) => c.type === "element" && c.tagName === "code") as
        | Element
        | undefined;
      // Only a range this render wrote: one the note's own HTML wrote is never carried.
      const ours = (v: unknown) =>
        typeof v === "string" && new RegExp(`^${nonce}:\\d+$`).test(v) ? v : undefined;
      const range = ours(code?.properties.dataRange) ?? ours(el.properties.dataRange);
      if (code) delete code.properties.dataRange;
      if (range === undefined || !code) return undefined;
      el.properties.dataRange = range;
      const classes = (code.properties.className as string[] | undefined) ?? [];
      if (classes.includes("language-math") || classes.includes("math-display")) {
        parent.children.splice(index, 0, {
          type: "comment",
          value: `pompom-range ${String(range)}`,
        });
        return [SKIP, index + 2];
      }
      return SKIP;
    });
  }

  // A block's room for blank lines, carried across KaTeX and the code's own box by a marker before
  // the block (the spacer pass, below): code carries it on its inner `code`, and maths is replaced
  // whole, mark and all.
  for (let i = 0; i < hast.children.length; i++) {
    const el = hast.children[i];
    if (el?.type !== "element") continue;
    const code =
      el.tagName === "pre"
        ? (el.children.find((c) => c.type === "element" && c.tagName === "code") as
            | Element
            | undefined)
        : undefined;
    const room = prop(el, "dataRoom") ?? (code ? prop(code, "dataRoom") : undefined);
    delete el.properties.dataRoom;
    if (code) delete code.properties.dataRoom;
    if (!room?.startsWith(`${nonce}:`)) continue;
    // Before any marker of the block's place in the map, which must stay just before it.
    let at = i;
    while (at > 0 && hast.children[at - 1]?.type === "comment") at--;
    hast.children.splice(at, 0, { type: "comment", value: `pompom-room ${room}` });
    i++;
  }
  unified()
    // Sizes are capped so maths cannot draw a shape over the page; the final pass drops any style
    // with a large offset, which a size cap alone does not prevent.
    .use(rehypeKatex, { trust: false, strict: "ignore", maxSize: 20, maxExpand: 500 })
    .use(rehypeHighlight, { detect: false, plainText: ["mermaid", "math", "txt", "text"] })
    .runSync(hast as never);
  mermaid(hast, env.mermaid);
  if (env.codeAndPictures) codeLines(hast);
  tidy(hast);
  zhEmSpans(hast);
  if (env.emoji) emojiSpans(hast);
  finalPass(hast);
  // Room for blank lines (above): a spacer, Pompom's own, before each block that needs more room
  // than its margins and the previous block's give, by the kinds of block they became.
  let before: Element | undefined;
  for (let i = 0; i < hast.children.length; i++) {
    const el = hast.children[i];
    if (el?.type !== "element") continue;
    // The markers just before the block: its room (above), and maths' place in the map.
    let first = i;
    let blanks = 0;
    let rangeFrom: number | undefined;
    for (let k = i - 1; k >= 0; k--) {
      const c = hast.children[k];
      if (c?.type !== "comment") break;
      const room = /^pompom-room ([0-9a-f]+):(\d+)$/.exec(c.value);
      const range = /^pompom-range [0-9a-f]+:(\d+)$/.exec(c.value);
      if (room && room[1] === nonce) {
        blanks = Number(room[2]);
        hast.children.splice(k, 1);
        i--;
      } else if (range) rangeFrom = mapped?.[Number(range[1])]?.from;
      else break;
      first = k;
    }
    first = Math.min(first, i);
    // Raw HTML has no mark: known by where it starts (Codex review).
    if (!blanks) blanks = roomAt.get(rangeFrom ?? startOf(el, nonce, mapped) ?? -1) ?? 0;
    const px = before && blanks > 0 ? roomFor(kindOfElement(before), kindOfElement(el), blanks) : 0;
    before = el;
    if (!(px > 0) || px > 2000) continue;
    // Before the markers, which must stay just before their block.
    hast.children.splice(first, 0, {
      type: "element",
      tagName: "div",
      properties: { className: ["blank-room"], ariaHidden: "true", style: `height: ${px}px` },
      children: [],
    });
    i++;
  }
  // A mark this render did not write, anywhere else, is dropped; and a room marker left over.
  visit(hast, "element", (el: Element) => {
    if (el.properties.dataRoom !== undefined) delete el.properties.dataRoom;
  });
  visit(hast, "comment", (c: { value: string }, index, parent) => {
    if (!parent || index === undefined || !c.value.startsWith("pompom-room ")) return undefined;
    parent.children.splice(index, 1);
    return index;
  });
  collectMap(hast, nonce, mapped);
  return { tree: hast, title: note.title };
}

/** A table as the parse found it, in the parser's positions: each row's cells, start to end. */
interface TableRaw {
  align: Align[];
  rows: { from: number; cells: [number, number][] }[];
}

function tableRaw(node: MdTable): TableRaw | undefined {
  const rows: TableRaw["rows"] = [];
  for (const row of node.children) {
    const from = row.position?.start.offset;
    if (from === undefined) return undefined;
    const cells: [number, number][] = [];
    for (const cell of row.children) {
      const a = cell.position?.start.offset;
      const z = cell.position?.end.offset;
      if (a === undefined || z === undefined) return undefined;
      cells.push([a, z]);
    }
    rows.push({ from, cells });
  }
  return { align: (node.align ?? []).map((a) => a ?? null), rows };
}

/**
 * The table map (docs/table-editor-plan.md): each row's line, its cells between their pipes, and
 * the alignment row (the line after the header), in the editor's positions, as a digest.
 */
function tableMapOf(
  raw: TableRaw,
  parsed: string,
  at: (n: number) => number,
): TableMap | undefined {
  const lineOf = (n: number) => {
    const from = parsed.lastIndexOf("\n", n - 1) + 1;
    const end = parsed.indexOf("\n", n);
    return { from: at(from), to: at(end < 0 ? parsed.length : end), next: end + 1 };
  };
  const header = raw.rows[0];
  if (!header) return undefined;
  const head = lineOf(header.from);
  if (head.next <= 0) return undefined;
  const { from, to } = lineOf(head.next);
  return {
    columns: raw.align.length,
    align: raw.align,
    rows: raw.rows.length,
    digest: digestOf({
      delimiter: { from, to },
      rows: raw.rows.map((row) => {
        const line = lineOf(row.from);
        return {
          from: line.from,
          to: line.to,
          cells: row.cells.map(([a, z], k) => {
            const c = mapCell(parsed, a, z, k === row.cells.length - 1);
            return {
              from: at(c.from),
              to: at(c.to),
              textFrom: at(c.textFrom),
              textTo: at(c.textTo),
            };
          }),
        };
      }),
    }),
  };
}

/** A block of the render map while the note renders: where it is in the parser's positions. */
interface MapRecord {
  kind: RenderBlock["kind"];
  from: number;
  to: number;
  depth?: number;
  runs?: ShownRun[];
  /** A table's rows and cells where the parse found them, and its columns' alignment. */
  table?: TableRaw;
  /** What it became on the page. */
  elements: Element[];
  /** For raw HTML: everything it became, text included, in order. */
  nodes?: ElementContent[];
  /** For inline HTML: the name of its first tag, `!` for a comment. */
  tag?: string;
  /** A raw HTML block drawn from its own source alone (see `encloses`). */
  alone?: boolean;
  /** For raw HTML: closing tags Pompom added at its end (`closeOpenTags`), past its own source. */
  slack?: number;
  /** A raw HTML block grown over the markdown its elements enclose. */
  grown?: boolean;
}

type Claimed = HastRoot["children"][number];

/**
 * Every emoji sequence Unicode recommends (`\p{RGI_Emoji}`): a lone ❤ written without the emoji
 * selector is text, as Unicode intends, and ❤️ with it the emoji. Built at run time, since the
 * `v` flag is newer than the TypeScript target.
 */
const V_FLAG: string = "gv";
const RGI_EMOJI = new RegExp("\\p{RGI_Emoji}", V_FLAG);
/** Where an emoji keeps the text's own font: code, maths, a picture's words and the like. */
const NO_EMOJI_SPAN = new Set([
  "code",
  "pre",
  "kbd",
  "samp",
  "script",
  "style",
  "svg",
  "math",
  "textarea",
  "title",
]);

/** A run of Chinese, with its punctuation, as the editor marks it (livePreview.ts, ZH_RUN). */
const ZH_RUN = /[\p{Script=Han}\u3000-\u303f\uff00-\uffef]+/gu;
const NO_ZH_SPAN = NO_EMOJI_SPAN;

/**
 * Chinese inside emphasis stays upright with emphasis dots under it, English beside it keeps its
 * italic (25 November 2026, docs/decisions.md, a-zh-system-font): each run of Chinese in an
 * `em` goes in a `span.zh-em`, which the page's CSS sets.
 */
function zhEmSpans(root: HastRoot) {
  const walk = (parent: HastRoot | Element, inEm: boolean) => {
    for (let i = 0; i < parent.children.length; i++) {
      const c = parent.children[i] as ElementContent;
      if (c.type === "element") {
        const cls = (c.properties.className as string[] | undefined) ?? [];
        if (NO_ZH_SPAN.has(c.tagName) || cls.some((x) => String(x).startsWith("katex"))) continue;
        walk(c, inEm || c.tagName === "em");
        continue;
      }
      if (!inEm || c.type !== "text") continue;
      const parts: ElementContent[] = [];
      let last = 0;
      for (const m of c.value.matchAll(ZH_RUN)) {
        const at = m.index as number;
        if (at > last) parts.push({ type: "text", value: c.value.slice(last, at) });
        parts.push({
          type: "element",
          tagName: "span",
          properties: { className: ["zh-em"] },
          children: [{ type: "text", value: m[0] }],
        });
        last = at + m[0].length;
      }
      if (!parts.length) continue;
      if (last < c.value.length) parts.push({ type: "text", value: c.value.slice(last) });
      parent.children.splice(i, 1, ...(parts as never[]));
      i += parts.length - 1;
    }
  };
  walk(root, false);
}

/** Each emoji in a `pp-emoji` span (section 5 of the plan), outside code, maths and Pompom's own. */
function emojiSpans(root: HastRoot) {
  const walk = (parent: HastRoot | Element) => {
    for (let i = 0; i < parent.children.length; i++) {
      const c = parent.children[i] as ElementContent;
      if (c.type === "element") {
        const cls = (c.properties.className as string[] | undefined) ?? [];
        if (
          NO_EMOJI_SPAN.has(c.tagName) ||
          cls.some((x) => String(x).startsWith("katex") || x === "pp-emoji")
        )
          continue;
        walk(c);
        continue;
      }
      if (c.type !== "text" || !mayHoldEmoji(c.value)) continue;
      const parts: ElementContent[] = [];
      let last = 0;
      for (const m of c.value.matchAll(RGI_EMOJI)) {
        const at = m.index as number;
        if (at > last) parts.push({ type: "text", value: c.value.slice(last, at) });
        parts.push({
          type: "element",
          tagName: "span",
          properties: { className: ["pp-emoji"] },
          children: [{ type: "text", value: m[0] }],
        });
        last = at + m[0].length;
      }
      if (!parts.length) continue;
      if (last < c.value.length) parts.push({ type: "text", value: c.value.slice(last) });
      parent.children.splice(i, 1, ...(parts as never[]));
      i += parts.length - 1;
    }
  };
  walk(root);
}

/** The furthest any of the nodes, or anything in them, reaches in the source. */
function reach(nodes: Claimed[]): number {
  let end = -1;
  for (const n of nodes)
    visit(n as unknown as HastRoot, (d) => {
      const at = d.position?.end?.offset;
      if (at !== undefined && at > end) end = at;
    });
  return end;
}

/**
 * Wraps, in the parsed note, the nodes each raw HTML record became: the outermost nodes that start
 * inside its range, at whatever depth they are. An inline record whose nodes reach past its last
 * tag (a pair the parser split) gets none, so it stays as written; a block's range grows to what
 * its nodes enclose, and the records inside it are drawn with it.
 */
function claimHtml(parsed: HastRoot, mapped: MapRecord[], nonce: string, text: string) {
  const html = mapped
    .map((r, i) => ({ r, i }))
    .filter((x) => x.r.kind === "html" || x.r.kind === "inlineHtml")
    .sort((a, b) => a.r.from - b.r.from || b.r.to - a.r.to);
  if (!html.length) return;
  const starts = html.map((x) => x.r.from);
  /** By record, the runs of sibling nodes it claimed. */
  const runs = new Map<number, { parent: HastRoot | Element; nodes: Claimed[] }[]>();
  /** Records already weighed: inside one drawn alone, the search goes on past them. */
  const weighed = new Set<number>();
  const claim = (root: HastRoot | Element) =>
    visit(root as HastRoot, (node, _index, parent) => {
      const at = node.position?.start?.offset;
      if (node === root || at === undefined || !parent) return undefined;
      let lo = 0;
      let hi = starts.length - 1;
      while (lo < hi) {
        const mid = (lo + hi + 1) >> 1;
        if ((starts[mid] as number) <= at) lo = mid;
        else hi = mid - 1;
      }
      // Records do not overlap: blocks lie apart, and inline HTML is inside paragraphs.
      const hit = html[lo];
      if (!hit || at < hit.r.from || at >= hit.r.to) return undefined;
      if (weighed.has(hit.i)) return undefined;
      // A paragraph that starts with inline HTML starts where it does, but is not what it became.
      if (
        hit.r.tag &&
        at === hit.r.from &&
        !(hit.r.tag === "!" ? node.type === "comment" : (node as Element).tagName === hit.r.tag)
      )
        return undefined;
      const list = runs.get(hit.i) ?? [];
      const last = list[list.length - 1];
      const p = parent as HastRoot | Element;
      if (last && last.parent === p) last.nodes.push(node as Claimed);
      else list.push({ parent: p, nodes: [node as Claimed] });
      runs.set(hit.i, list);
      return SKIP;
    });
  claim(parsed);
  const blocks = mapped
    .map((m, k) => ({ from: m.from, k, kind: m.kind }))
    .filter((m) => !NOT_IN_THE_WAY.has(m.kind))
    .sort((a, b) => a.from - b.from);
  /** By parent, each claimed node: the wrapper it goes into, put where the run's first node was. */
  const into = new Map<HastRoot | Element, Map<Claimed, { wrap: Element; first: boolean }>>();
  // Weighed in rounds: inside a block drawn alone (an open <div> before markdown), the HTML in the
  // markdown it took in is looked for again, so inline HTML there is still drawn (the sweep).
  for (let round = 0; round < 8; round++) {
    const fresh = [...runs].filter(([i]) => !weighed.has(i));
    if (!fresh.length) break;
    for (const [i] of fresh) weighed.add(i);
    for (const [i, list] of fresh) weigh(i, list);
  }
  // A block nothing was claimed for: drawn alone, from its own source.
  for (const x of html) if (x.r.kind === "html" && !runs.has(x.i)) x.r.alone = true;
  function weigh(i: number, list: { parent: HastRoot | Element; nodes: Claimed[] }[]) {
    const r = mapped[i] as MapRecord;
    // Words before the first node it claimed were joined to the text before the record, around a
    // tag the parser ignores (`<body>` among the note's lines): what it claimed is not all it holds.
    // Inline HTML is then not drawn, so its words stay in the line, and a block is drawn from its
    // own source alone.
    const first = list[0]?.nodes[0]?.position?.start?.offset ?? r.from;
    if (/\S/.test(text.slice(r.from, first).replace(/<!--[\s\S]*?-->|<[^>]*>/g, ""))) {
      if (r.kind === "html") {
        r.alone = true;
        for (const n of list.flatMap((x) => x.nodes)) if (n.type === "element") claim(n);
      }
      return;
    }
    const end = reach(list.flatMap((x) => x.nodes));
    if (r.kind === "inlineHtml" && end > r.to + (r.slack ?? 0)) return;
    if (r.kind === "html" && end > r.to + (r.slack ?? 0)) {
      // Drawn alone, from its own source, where growing would draw what it does not hold.
      if (
        !encloses(
          r,
          list.flatMap((x) => x.nodes),
          end,
          blocks,
          nonce,
          text,
        )
      ) {
        r.alone = true;
        for (const n of list.flatMap((x) => x.nodes)) if (n.type === "element") claim(n);
        return;
      }
      r.to = end;
      r.grown = true;
    }
    for (const { parent, nodes } of list) {
      // A block's elements say where it is, as every block's do.
      if (r.kind === "html")
        for (const n of nodes)
          if (n.type === "element") n.properties = { ...n.properties, dataRange: `${nonce}:${i}` };
      const wrap: Element = {
        type: "element",
        tagName: "span",
        properties: { dataWrap: `${nonce}:${i}` },
        children: nodes as ElementContent[],
      };
      const seen = into.get(parent) ?? new Map();
      nodes.forEach((n, k) => {
        seen.set(n, { wrap, first: k === 0 });
      });
      into.set(parent, seen);
    }
  }
  // One pass over each parent's children, so thousands of blocks cost no more than their number.
  for (const [parent, seen] of into) {
    const out: Claimed[] = [];
    for (const c of parent.children as Claimed[]) {
      const w = seen.get(c);
      if (!w) out.push(c);
      else if (w.first) out.push(w.wrap as Claimed);
    }
    parent.children = out as never;
  }
}

/**
 * Whether a raw HTML block may grow to what its elements reach: each element reaching past it
 * closes with its own end tag (an open <div> that never closes would take the rest of the note),
 * and every block of markdown in the way is inside them (a paragraph the parser moved out of a
 * <table> is not).
 */
function encloses(
  r: MapRecord,
  nodes: Claimed[],
  end: number,
  blocks: { from: number; k: number }[],
  nonce: string,
  text: string,
): boolean {
  for (const n of nodes) {
    if (n.type !== "element") continue;
    const reaches = reach([n]);
    if (reaches <= r.to) continue;
    const close = new RegExp(`</${n.tagName}\\s*>\\s*$`, "i");
    if (!close.test(text.slice(r.to, reaches))) return false;
  }
  const inside = new Set<number>();
  for (const n of nodes)
    visit(n as unknown as HastRoot, "element", (el: Element) => {
      const v = el.properties.dataRange;
      if (typeof v === "string" && v.startsWith(`${nonce}:`))
        inside.add(Number(v.slice(nonce.length + 1)));
    });
  // The blocks of markdown that start in the way, found by a binary search.
  let lo = 0;
  let hi = blocks.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if ((blocks[mid] as { from: number }).from < r.to) lo = mid + 1;
    else hi = mid;
  }
  for (let j = lo; j < blocks.length && (blocks[j] as { from: number }).from < end; j++)
    if (!inside.has((blocks[j] as { k: number }).k)) return false;
  return true;
}

/** The kinds that are no block of markdown in the way of an HTML block's growing. */
const NOT_IN_THE_WAY = new Set(["html", "inlineHtml", "definition", "footnoteDefinition"]);

/** Elements that are blocks of their own on the page; anything else sits in a line of text. */
const BLOCK_TAGS = new Set([
  "address",
  "article",
  "aside",
  "blockquote",
  "details",
  "dialog",
  "div",
  "dl",
  "fieldset",
  "figure",
  "footer",
  "form",
  "h1",
  "h2",
  "h3",
  "h4",
  "h5",
  "h6",
  "header",
  "hr",
  "li",
  "main",
  "nav",
  "ol",
  "p",
  "pre",
  "section",
  "summary",
  "table",
  "ul",
]);

/**
 * After the sanitiser: each wrapper's nodes go back where they were, and their record keeps them.
 * A raw HTML block that holds only words and inline tags (`<img>` or `<b>…</b>` on a line of its
 * own) is set as a paragraph, so it has a paragraph's room around it rather than none.
 */
function unwrapHtml(root: HastRoot, mapped: MapRecord[] | undefined, nonce: string) {
  visit(root, "element", (el: Element, index, parent) => {
    const wrap = prop(el, "dataWrap");
    if (wrap === undefined) return undefined;
    delete el.properties.dataWrap;
    if (!wrap.startsWith(`${nonce}:`) || !parent || index === undefined) return undefined;
    const i = Number(wrap.slice(nonce.length + 1));
    const record = mapped?.[i];
    let nodes = el.children;
    const inline =
      record?.kind === "html" &&
      parent.type === "root" &&
      nodes.some((n) => (n.type === "text" ? n.value.trim() : n.type === "element")) &&
      nodes.every((n) => n.type !== "element" || !BLOCK_TAGS.has(n.tagName));
    if (inline) {
      // Its edges' line breaks are the source's, not words.
      const kept = [...nodes];
      while (kept[0]?.type === "text" && !kept[0].value.trim()) kept.shift();
      while (kept.at(-1)?.type === "text" && !(kept.at(-1) as { value: string }).value.trim())
        kept.pop();
      // The paragraph says where the block is, not what is inside it.
      for (const n of kept) if (n.type === "element") delete n.properties.dataRange;
      nodes = [h("p", { dataRange: `${nonce}:${i}` }, kept) as Element];
    }
    if (record) record.nodes = [...(record.nodes ?? []), ...nodes];
    parent.children.splice(index, 1, ...nodes);
    return index;
  });
}

/**
 * The render map's last step: the marker before each formula goes to what KaTeX drew; each element
 * this render marked joins its block and says where it is as `data-range` (made the editor's
 * positions later, in `renderNote`); a range this render did not write is removed.
 */
function collectMap(root: HastRoot, nonce: string, mapped: MapRecord[] | undefined) {
  const ours = (v: unknown) =>
    typeof v === "string" && v.startsWith(`${nonce}:`) ? Number(v.slice(nonce.length + 1)) : -1;
  // What raw HTML became, as it is on the page now: a node a later pass removed is not drawn.
  const onPage = new Set<unknown>();
  visit(root, (node) => {
    onPage.add(node);
  });
  if (mapped)
    for (const r of mapped) {
      if (!r.nodes) continue;
      const kept = r.nodes.filter((n) => onPage.has(n));
      // A later pass replaced what it became (KaTeX, a diagram): what carries its range now.
      // A later pass replaced some of what it became (KaTeX, a diagram): a block is drawn from its
      // own source alone, through every pass; inline HTML is not drawn, so its words stay.
      if (kept.length < r.nodes.length) {
        delete r.nodes;
        // Not one that grew over markdown: alone, that markdown would lose the note's references
        // and footnotes (Codex recheck); its lines then show as written.
        if (r.kind === "html" && !r.grown) r.alone = true;
      } else r.nodes = kept;
    }
  visit(root, (node, index, parent) => {
    if (node.type === "comment" && parent && index !== undefined) {
      const m = /^pompom-range ([0-9a-f]+:\d+)$/.exec(node.value);
      if (!m) return undefined;
      const next = parent.children[index + 1];
      if (mapped && next?.type === "element" && ours(m[1]) >= 0)
        next.properties = { ...next.properties, dataRange: m[1] as string };
      parent.children.splice(index, 1);
      return index;
    }
    if (node.type !== "element") return undefined;
    const el = node as Element;
    if (el.properties.dataRange === undefined) return undefined;
    const i = ours(el.properties.dataRange);
    const record = mapped?.[i];
    if (!record) {
      delete el.properties.dataRange;
      return undefined;
    }
    record.elements.push(el);
    return undefined;
  });
}

/** The headings written in a raw HTML block's elements, at any depth, in order. */
function htmlHeadings(elements: Element[]): Pick<RenderBlock, "headings"> {
  const headings: NonNullable<RenderBlock["headings"]> = [];
  for (const root of elements)
    visit(root, "element", (el: Element) => {
      // Another note's headings, embedded, are not this note's (Codex review).
      if (((el.properties.className as string[] | undefined) ?? []).includes("embed")) return SKIP;
      if (!/^h[1-6]$/.test(el.tagName)) return undefined;
      const id = prop(el, "id");
      headings.push({
        depth: Number(el.tagName.slice(1)),
        text: toText(el),
        ...(id && id.startsWith("h-") ? { id } : {}),
      });
      return SKIP;
    });
  return headings.length ? { headings } : {};
}

function toText(el: Element | HastRoot): string {
  let out = "";
  visit(el, "text", (t: { value: string }) => {
    out += t.value;
  });
  return out;
}

/** A node's text, all of it. */
function plainText(n: ElementContent): string {
  if (n.type === "text") return n.value;
  return n.type === "element" ? n.children.map(plainText).join("") : "";
}

/** A run of code's nodes cut at its line breaks: each line's nodes, a coloured span crossing lines cut in two. */
function linesOf(nodes: ElementContent[]): ElementContent[][] {
  const out: ElementContent[][] = [[]];
  const last = () => out[out.length - 1] as ElementContent[];
  for (const n of nodes) {
    if (n.type === "text") {
      n.value.split("\n").forEach((part, i) => {
        if (i > 0) out.push([]);
        if (part) last().push({ type: "text", value: part });
      });
    } else if (n.type === "element" && !n.children.length) {
      // An element with nothing in it (a `<br>` in raw HTML): kept as it is.
      last().push(n);
    } else if (n.type === "element") {
      linesOf(n.children).forEach((part, i) => {
        if (i > 0) out.push([]);
        if (part.length) last().push({ ...n, properties: { ...n.properties }, children: part });
      });
    } else last().push(n);
  }
  return out;
}

/**
 * Each line of a code block in a span of its own (docs/code-and-pictures-plan.md, section 3, item
 * 5), classed by its indent, so a long line's wrapped part hangs past where its words start, as
 * in the editor. The line breaks stay in the text, so a copy of the page keeps them. Its language
 * is named in the band at the box's top, as in the editor (item 1), from an attribute, so no copy
 * of the page takes it as words.
 */
function codeLines(hast: HastRoot) {
  visit(hast, "element", (el: Element) => {
    if (el.tagName !== "pre") return;
    const code = el.children.find((c) => c.type === "element" && c.tagName === "code") as
      | Element
      | undefined;
    if (!code) return SKIP;
    // The box gets a band at its top, as in the editor, holding the language's usual name.
    const word = ((code.properties.className as string[] | undefined) ?? [])
      .map(String)
      .find((c) => c.startsWith("language-"))
      ?.slice("language-".length);
    // A diagram's source waits to be drawn as a diagram, not set as code.
    if (word === "mermaid" || word === "math") return SKIP;
    const lang = word ? languageOf(word) : null;
    el.properties.className = [
      ...((el.properties.className as string[] | undefined) ?? []),
      "code-box",
    ];
    if (lang?.word) el.properties.dataLang = lang.name;
    const lines = linesOf(code.children);
    // The break that ends the last line, as the code's own text ends, makes no line of its own.
    const ended = lines.length > 1 && !(lines[lines.length - 1] as ElementContent[]).length;
    if (ended) lines.pop();
    code.children = lines.map((line, i) => {
      const text = line.map(plainText).join("");
      return {
        type: "element",
        tagName: "span",
        properties: { className: ["code-line", `hang-${hangOf(text)}`] },
        // Every break as written, the last one too when the code ended with one.
        children: i < lines.length - 1 || ended ? [...line, { type: "text", value: "\n" }] : line,
      } satisfies Element;
    });
    return SKIP;
  });
}

/**
 * Each replacement in its order, its element found through a map of parents made once, so the cost
 * follows the note's size and not its size times its links (a walk of the whole tree per link took
 * 0.8 s at 100 KB and 9 minutes at 2 MB). Nodes put in are mapped too, so a later replacement can
 * find an element inside them. The result is the walk's exactly: an element no longer in the tree
 * (it, or a parent of it, was replaced away) is left alone, as the walk would not find it; and from
 * an element that is in more than one place, or that the map does not know, on, every replacement
 * is found by walking.
 */
export function replaceElements(root: HastRoot, replacements: Array<[Element, ElementContent[]]>) {
  if (!replacements.length) return;
  const parents = new Map<Element, Element | HastRoot>();
  const removed = new Set<Element>();
  const shared = new Set<Element>();
  /** Whether the element is still in the tree, by its chain of parents up to the root. */
  const attached = (el: Element) => {
    for (let at: Element | HastRoot = el; at !== root; ) {
      if (at.type !== "element" || removed.has(at) || shared.has(at)) return false;
      const parent = parents.get(at);
      if (!parent) return false;
      at = parent;
    }
    return true;
  };
  /** Each element under the node, with its parent there. */
  const under = (node: Element | HastRoot) => {
    const found: Array<[Element, Element | HastRoot]> = [];
    visit(node, "element", (el: Element, _index, parent) => {
      if (parent) found.push([el, parent as Element | HastRoot]);
    });
    return found;
  };
  for (const [el, parent] of under(root)) {
    if (parents.has(el)) shared.add(el);
    parents.set(el, parent);
  }
  // Once one replacement has needed the walk, the map may no longer match the tree, so every
  // replacement after it walks too; a note's ordinary links and callouts never need it.
  let walking = false;
  for (const [el, nodes] of replacements) {
    const parent = walking ? undefined : parents.get(el);
    const index = parent && !shared.has(el) && attached(el) ? parent.children.indexOf(el) : -1;
    if (!parent || index < 0) {
      walking = true;
      replaceElement(root, el, nodes);
      continue;
    }
    parent.children.splice(index, 1, ...nodes);
    removed.add(el);
    // What was put in: first, which of it is still in place elsewhere (put in twice), judged by
    // the map as it was; one moved out of the replaced element is not. Then the map is updated.
    const placed: Array<[Element, Element | HastRoot]> = [];
    for (const node of nodes) {
      if (node.type !== "element") continue;
      placed.push([node, parent], ...under(node));
    }
    const seen = new Set<Element>();
    const again: Element[] = [];
    for (const [e] of placed) {
      if (seen.has(e) || (parents.has(e) && attached(e))) again.push(e);
      seen.add(e);
    }
    for (const [e, p] of placed) {
      parents.set(e, p);
      removed.delete(e);
    }
    for (const e of again) shared.add(e);
  }
}

export function replaceElement(root: HastRoot, target: Element, nodes: ElementContent[]) {
  visit(root, "element", (el: Element, index, parent) => {
    if (el === target && parent && index !== undefined) {
      parent.children.splice(index, 1, ...nodes);
      return [SKIP, index + nodes.length];
    }
    return undefined;
  });
}

function renderWikiLink(
  w: WikiLink,
  from: string,
  env: RenderEnvironment,
  stack: string[],
  warnings: string[],
  /** Told what the link came to. */
  came: (o: LinkOutcome) => void = () => {},
): ElementContent[] {
  const link: LinkRef = {
    raw: w.raw,
    target: w.target,
    embed: w.embed,
    source: "body",
    line: 0,
    ...(w.anchor ? { anchor: w.anchor } : {}),
    ...(w.display !== undefined ? { display: w.display } : {}),
  };
  const r = env.resolve(link, from);
  // Without display text a link reads as its note, then its heading: "World models › Why they matter".
  const heading =
    w.anchor && !w.anchor.startsWith("^") ? w.anchor.split("#").join(" › ") : undefined;
  // A note's name without its folder; a daily note as its day (20 October 2026).
  // With a heading too: "Mon 26 Oct › Pompom" (25 October 2026).
  const day = !w.display && r.to ? dayOfLink(r.to) : undefined;
  // A path that climbs out ("../README") is shown as written: it names no note of the vault.
  // So is one that ends in "/", which has no name to show.
  const named =
    /(^|\/)\.\.(\/|$)/.test(w.target) || w.target.endsWith("/")
      ? w.target
      : w.target.slice(w.target.lastIndexOf("/") + 1);
  const label =
    w.display && !w.embed
      ? w.display
      : !w.target
        ? (heading ?? w.anchor ?? "")
        : heading
          ? `${day ?? named} › ${heading}`
          : (day ?? named);
  // A link to a note that does not exist yet: a click makes it, as in Obsidian. Only a note's name,
  // never a file of another kind or a path that climbs out.
  if (
    env.newNotes !== false &&
    r.status === "broken" &&
    !r.to &&
    !w.embed &&
    w.target &&
    !w.target.split("/").some((p) => p === ".." || p === "." || p === "") &&
    (!/\.[a-z0-9]{1,5}$/i.test(w.target) || /\.md$/i.test(w.target))
  ) {
    came({ kind: "new", name: w.target.replace(/\.md$/i, "") });
    return [
      // Words in the line that wrap as words do, a button to the keys and a screen reader.
      h(
        "span",
        {
          className: ["link", "new-note"],
          role: "button",
          tabIndex: 0,
          dataNew: w.target.replace(/\.md$/i, ""),
          title: "No note yet: click to make it",
        },
        label,
      ),
    ];
  }
  if (r.status !== "ok" || !r.to) {
    const out = outsideOf(r);
    came({
      ...(out ?? { kind: "missing" }),
      ...(w.embed && IMAGE.test(w.target) ? { picture: true } : {}),
    });
    if (w.embed) warnings.push(`${from}: cannot embed ${w.raw} (${r.reason ?? r.status})`);
    if (out)
      return [outsideButton(r, w.embed ? w.target.slice(w.target.lastIndexOf("/") + 1) : label)];
    if (env.codeAndPictures && w.embed && IMAGE.test(w.target))
      return [missingCard(w.target.slice(w.target.lastIndexOf("/") + 1), r.reason ?? r.status)];
    return [
      h(
        "span",
        { className: ["link", r.status], title: r.reason ?? r.status },
        w.embed ? `Missing: ${label}` : label,
      ),
    ];
  }
  const to = r.to;
  const md = to.toLowerCase().endsWith(".md");
  // Another note of the same name: its folder, quietly, so the two can be told apart.
  const folder =
    !w.embed && !w.display && to.includes("/") && env.sharesName?.(to)
      ? to.slice(0, to.lastIndexOf("/"))
      : undefined;
  const toNote: LinkOutcome = md
    ? {
        kind: "note",
        path: to,
        ...(w.anchor ? { anchor: w.anchor } : {}),
        ...(folder ? { folder } : {}),
      }
    : { kind: "file", path: to, ...(folder ? { folder } : {}) };
  if (!w.embed) came(toNote);
  else if (IMAGE.test(to)) came({ kind: "file", path: to, picture: true });
  else if (!md) came(toNote);
  if (!w.embed)
    return [
      h("a", { className: ["internal"], href: env.noteHref(to, w.anchor), dataPath: to }, [label]),
      // Beside the link, not in it, so it is never underlined; held to the name by no-break spaces.
      ...(folder ? [h("span", { className: ["link-folder"] }, `\u00a0·\u00a0${folder}`)] : []),
    ];
  if (IMAGE.test(to)) {
    if (env.codeAndPictures) {
      const { alt, ...size } = pictureSize(w.display);
      return [
        h("img", {
          src: env.fileHref(to),
          alt: alt || to.slice(to.lastIndexOf("/") + 1),
          ...heldSize(env, to, size),
          ...framed(
            env,
            size.width === undefined,
            env.pictureShape?.(to) ?? heldSize(env, to, size),
          ),
        }),
      ];
    }
    const size = w.display?.match(/^(\d+)(?:x(\d+))?$/);
    return [
      h("img", {
        src: env.fileHref(to),
        alt: w.display && !size ? w.display : to.slice(to.lastIndexOf("/") + 1),
        ...(size ? { width: size[1], ...(size[2] ? { height: size[2] } : {}) } : {}),
      }),
    ];
  }
  if (!to.toLowerCase().endsWith(".md")) {
    const name = to.slice(to.lastIndexOf("/") + 1);
    return [
      h(
        "a",
        { className: ["file-embed"], href: env.fileHref(to) },
        `${/\.pdf$/i.test(to) ? "PDF" : "File"}: ${name}`,
      ),
    ];
  }
  const max = env.maxEmbedDepth ?? 3;
  if (stack.includes(to) || stack.length > max) {
    came(toNote);
    return [
      h("div", { className: ["embed", "embed-stopped"] }, [
        h("a", { className: ["internal"], href: env.noteHref(to, w.anchor), dataPath: to }, label),
        " is embedded here again, so it is shown as a link.",
      ]),
    ];
  }
  // A private note embedded in a public one, on a page that leaves Pompom: its name, not its words.
  if (env.withheld?.(to)) {
    came(toNote);
    return [
      h(
        "span",
        { className: ["link", "embed-private"], title: "A private note: its words stay in Pompom" },
        label,
      ),
    ];
  }
  const got = env.read(to);
  if (typeof got === "object" && got !== null) {
    came(toNote);
    return [
      h("div", { className: ["embed", "embed-stopped"] }, [
        h("a", { className: ["internal"], href: env.noteHref(to, w.anchor), dataPath: to }, label),
        ` ${got.asLink}`,
      ]),
    ];
  }
  const text = got;
  came(text === undefined ? { kind: "missing" } : toNote);
  if (text === undefined)
    return [h("span", { className: ["link", "broken"] }, `Missing: ${label}`)];
  // A passage of a daily note, as filing shows it in a topic note (docs/night-filing-plan.md,
  // section 6): drawn as if written there, with a small dated caption beneath that opens the day at
  // the passage. Gone from the day, it says so quietly.
  const filed = w.anchor?.startsWith("^") ? fromYourDay(to) : undefined;
  if (filed) {
    const inner = renderTree(to, text, env, w.anchor, [...stack, to], warnings);
    const found = !(
      inner.tree.children.length === 1 &&
      (inner.tree.children[0] as Element).properties?.className
        ?.toString()
        .includes("embed-missing")
    );
    // A link to the page's own note, inside its echo, is its words: it would open the page you are
    // on (the review of the section, item 4).
    const page = stack[0];
    visit(inner.tree, "element", (el: Element, i, parent) => {
      if (el.tagName !== "a" || el.properties.dataPath !== page || !parent || i === undefined)
        return;
      parent.children[i] = h("span", { className: ["self-link"] }, el.children);
    });
    // The day is said once, in the heading above: the caption only opens it (item 2).
    const open = h(
      "a",
      {
        className: ["internal", "embed-day-open"],
        href: env.noteHref(to, w.anchor),
        dataPath: to,
        title: filed.words,
      },
      found ? "Edit in that day" : "Open that day",
    );
    return [
      h(
        "div",
        {
          className: ["embed", "embed-day", ...(found ? [] : ["embed-day-gone"])],
          dataPath: to,
          ...(env.marksPrivate?.(to) ? { dataPrivate: "" } : {}),
        },
        [
          found
            ? h("div", { className: ["embed-body"] }, inner.tree.children as ElementContent[])
            : h("p", { className: ["embed-day-missing"] }, "No longer in that day's note"),
          h("p", { className: ["embed-day-caption"] }, [open]),
        ],
      ),
    ];
  }
  const inner = renderTree(to, text, env, w.anchor, [...stack, to], warnings);
  return [
    h(
      "div",
      {
        className: ["embed"],
        dataPath: to,
        ...(env.marksPrivate?.(to) ? { dataPrivate: "" } : {}),
      },
      [
        h(
          "a",
          {
            className: ["embed-source", "internal"],
            href: env.noteHref(to, w.anchor),
            dataPath: to,
          },
          label,
        ),
        h("div", { className: ["embed-body"] }, inner.tree.children as ElementContent[]),
      ],
    ),
  ];
}

const referenceOf = (node: Nodes): Pick<LinkOutcome, "reference"> =>
  node.type === "linkReference" || node.type === "imageReference" ? { reference: true } : {};

/** A link's address made safe to follow, and what it came to. */
function rewriteAnchor(el: Element, from: string, env: RenderEnvironment): LinkOutcome {
  const href = String(el.properties.href);
  if (/^[a-z][a-z0-9+.-]*:/i.test(href)) {
    if (/^https?:|^mailto:/i.test(href)) {
      el.properties = {
        ...el.properties,
        className: ["external"],
        target: "_blank",
        rel: ["noopener", "noreferrer", "nofollow"],
      };
      return { kind: "web", href };
    }
    delete el.properties.href;
    return { kind: "inert" };
  }
  if (href.startsWith("#")) {
    let anchor = href.slice(1);
    try {
      anchor = decodeURIComponent(anchor);
    } catch {
      // Left as written.
    }
    return { kind: "note", path: from, ...(anchor ? { anchor } : {}) };
  }
  const hash = href.indexOf("#");
  const target = hash === -1 ? href : href.slice(0, hash);
  let anchor: string | undefined;
  if (hash !== -1) {
    try {
      anchor = decodeURIComponent(href.slice(hash + 1));
    } catch {
      anchor = href.slice(hash + 1);
    }
  }
  const r = env.resolve(
    { raw: href, target, embed: false, source: "markdown", line: 0, ...(anchor ? { anchor } : {}) },
    from,
  );
  if (r.status === "ok" && r.to) {
    const note = r.to.toLowerCase().endsWith(".md");
    el.properties.href = note ? env.noteHref(r.to, anchor) : env.fileHref(r.to);
    el.properties.className = ["internal"];
    el.properties.dataPath = r.to;
    return note
      ? { kind: "note", path: r.to, ...(anchor ? { anchor } : {}) }
      : { kind: "file", path: r.to };
  }
  delete el.properties.href;
  const out = outsideOf(r);
  if (out) {
    // The link's own words and marks stay; it becomes the panel's button.
    const b = outsideButton(r, "");
    Object.assign(el, { tagName: "span", properties: { ...b.properties, ...keepRange(el) } });
    return out;
  }
  el.properties.className = ["link", r.status];
  el.properties.title = r.reason ?? r.status;
  return { kind: "missing" };
}

/** An element's place in the render map, kept when it becomes another. */
const keepRange = (el: Element) =>
  el.properties.dataRange !== undefined ? { dataRange: el.properties.dataRange } : {};

/** A picture's address made safe to load, or a link in its place, and what it came to. */
function rewriteImage(el: Element, from: string, env: RenderEnvironment): LinkOutcome {
  // Its place in the render map stays with whatever it becomes.
  const range = el.properties.dataRange;
  const keep = () => {
    if (range !== undefined) el.properties = { ...el.properties, dataRange: range };
  };
  const src = String(el.properties.src);
  const alt = typeof el.properties.alt === "string" ? el.properties.alt : "";
  if (/^[a-z][a-z0-9+.-]*:/i.test(src) || src.startsWith("//")) {
    // A note never makes a network request: a remote image becomes a link the reader can follow.
    const safe = /^https?:/i.test(src) || src.startsWith("//");
    const placeholder = h(
      "a",
      {
        className: ["remote-image"],
        ...(safe
          ? { href: src, target: "_blank", rel: ["noopener", "noreferrer", "nofollow"] }
          : {}),
      },
      `Image from the web, not loaded${alt ? `: ${alt}` : ""}`,
    );
    Object.assign(el, placeholder);
    keep();
    return safe
      ? { kind: "web", href: src.startsWith("//") ? `https:${src}` : src }
      : { kind: "inert" };
  }
  const r = env.resolve({ raw: src, target: src, embed: true, source: "markdown", line: 0 }, from);
  if (r.status === "ok" && r.to) {
    el.properties.src = env.fileHref(r.to);
    // A size after a bar in the description, as Obsidian takes it: ![A chart|300](chart.png).
    // Split at the last bar and check only what follows, so long text cannot make it backtrack.
    const bar = alt.lastIndexOf("|");
    const size = /^(\d{1,5})(?:x(\d{1,5}))?$/.exec(bar < 0 ? alt : alt.slice(bar + 1));
    if (size) {
      el.properties.alt = bar < 0 ? "" : alt.slice(0, bar);
      el.properties.width = size[1];
      if (size[2]) el.properties.height = size[2];
    }
    keep();
    return { kind: "file", path: r.to };
  }
  const out = outsideOf(r);
  if (out) {
    Object.assign(el, outsideButton(r, alt || src.slice(src.lastIndexOf("/") + 1)));
    keep();
    return out;
  }
  Object.assign(
    el,
    env.codeAndPictures
      ? missingCard(src.slice(src.lastIndexOf("/") + 1), r.reason ?? r.status)
      : h(
          "span",
          { className: ["link", r.status], title: r.reason ?? r.status },
          `Missing image${alt ? `: ${alt}` : ""}`,
        ),
  );
  keep();
  return { kind: "missing" };
}

/** Mermaid diagrams are drawn by the browser; in CLI output they stay as code. */
function mermaid(root: HastRoot, mode: "browser" | "code") {
  if (mode === "code") return;
  visit(root, "element", (el: Element, index, parent) => {
    if (el.tagName !== "pre" || !parent || index === undefined) return undefined;
    const code = el.children.find((c) => c.type === "element" && c.tagName === "code") as
      | Element
      | undefined;
    const classes = (code?.properties.className as string[] | undefined) ?? [];
    if (!code || !classes.includes("language-mermaid")) return undefined;
    const source = toText(code);
    // Its place in the render map, if it has one, goes with it.
    const range =
      el.properties.dataRange === undefined ? {} : { dataRange: el.properties.dataRange };
    // Mermaid loads images and follows actions while it draws, before anything can clean its output,
    // and its directives can change its own settings. A diagram that asks for any of these stays code.
    if (unsafeMermaid(source)) {
      delete el.properties.dataRange;
      parent.children[index] = h("div", { className: ["mermaid-refused"], ...range }, [
        h(
          "p",
          { className: ["note-warning"] },
          "This diagram is shown as code: it loads images, links out or changes Mermaid's settings.",
        ),
        el,
      ]);
      return SKIP;
    }
    parent.children[index] = h("pre", { className: ["mermaid"], ...range }, source);
    return SKIP;
  });
}

/**
 * Two fixes to the structure: a paragraph that came to hold a block (an embedded note) becomes a
 * `div`, and in-page links follow the ids the sanitiser renamed (`fn-1` became `user-content-fn-1`).
 */
function tidy(root: HastRoot) {
  const ids = new Set<string>();
  visit(root, "element", (el: Element) => {
    if (typeof el.properties.id === "string") ids.add(el.properties.id);
    if (
      el.tagName === "p" &&
      el.children.some(
        (c) =>
          c.type === "element" &&
          ["div", "details", "pre", "ul", "ol", "table"].includes(c.tagName),
      )
    )
      el.tagName = "div";
  });
  visit(root, "element", (el: Element) => {
    const href = el.properties.href;
    if (
      el.tagName === "a" &&
      typeof href === "string" &&
      href.startsWith("#") &&
      !ids.has(href.slice(1)) &&
      ids.has(`user-content-${href.slice(1)}`)
    ) {
      el.properties.href = `#user-content-${href.slice(1)}`;
    }
  });
}

/** Attributes that load something; only `img src` and links are kept, and only as checked. */
const LOADING_ATTRIBUTES = new Set([
  "srcSet",
  "poster",
  "background",
  "ping",
  "lowsrc",
  "dynsrc",
  "longDesc",
  "cite",
  "data",
  "codeBase",
  "manifest",
  "formAction",
  "action",
  "xLinkHref",
]);
/** A KaTeX length this large is drawing, not typesetting. */
const HUGE_LENGTH = /-?\d+(\.\d+)?(em|ex|px|pt|mm|cm|in)/g;

function hugeStyle(style: string): boolean {
  for (const m of style.matchAll(HUGE_LENGTH)) {
    const n = Math.abs(Number.parseFloat(m[0]));
    const em = m[2] === "em" || m[2] === "ex" ? n : n / 16;
    if (em > 40) return true;
  }
  return false;
}

/**
 * Defence in depth: whatever got this far, nothing executable and nothing that loads from elsewhere
 * leaves the renderer. Style attributes survive only on KaTeX's own spans, and only with sane sizes.
 */
function finalPass(root: HastRoot) {
  const walk = (node: HastRoot | Element, katex: boolean) => {
    for (let i = 0; i < node.children.length; i++) {
      const el = node.children[i];
      if (el?.type !== "element") continue;
      if (BLOCKED_ELEMENTS.has(el.tagName)) {
        node.children.splice(i, 1);
        i--;
        continue;
      }
      const inKatex =
        katex ||
        ((el.properties.className as string[] | undefined) ?? []).some((x) =>
          String(x).startsWith("katex"),
        );
      for (const key of Object.keys(el.properties)) {
        const v = el.properties[key];
        if (/^on/i.test(key) || LOADING_ATTRIBUTES.has(key)) delete el.properties[key];
        else if (
          (key === "href" || key === "src") &&
          typeof v === "string" &&
          !SAFE_URL.test(v.trim())
        )
          delete el.properties[key];
        else if (key === "src" && el.tagName !== "img") delete el.properties[key];
        else if (key === "style" && (!inKatex || typeof v !== "string" || hugeStyle(v)))
          delete el.properties[key];
      }
      walk(el, inKatex);
    }
  };
  walk(root, false);
}

/** Render a note to HTML. Never throws for a note's content; problems come back as warnings. */
/**
 * The files a note's page reaches by a picture or a link written as a Markdown address (in raw
 * HTML, by a reference, or as a Markdown link, which `links` holds too), as the app draws the note
 * for editing: the renderer itself is asked, each address it looks up is answered with a marker,
 * and only the markers left in what it drew count. So whatever HTML, references, footnotes,
 * callouts or unclosed tags the note holds, what the page draws counts and nothing else (hunt P;
 * Codex's rechecks found every separate reading differed somewhere). The address is as the
 * renderer resolves it: a picture's whole, a link's without its anchor. Notes are left out: these
 * are for files. Nothing is read.
 */
export function drawnFiles(path: string, source: string): ShownRef[] {
  const asked: ShownRef[] = [];
  // Unguessable, so no words of the note can pass for a picture the page draws.
  const mark = `pompom-drawn-${randomBytes(8).toString("hex")}-`;
  const rendered = renderNote(path, source, {
    asNote: true,
    editable: true,
    resolve: (link) => {
      const target = link.target.trim();
      if (link.source !== "markdown" || !localUrl(target) || /\.md$/i.test(target))
        return { ...link, to: null, status: "broken" };
      asked.push({ target, line: link.line, embed: link.embed });
      return { ...link, to: `${mark}${asked.length - 1}`, status: "ok" };
    },
    read: () => undefined,
    noteHref: () => "#",
    fileHref: (to) => to,
    tagHref: () => "#",
    mermaid: "code",
  });
  // What is drawn: the page, and each block the editor draws whole. Not `links`, which lists what
  // was resolved, even a picture a callout's title then dropped (Codex's fifth look).
  const drawn = [rendered.html, ...(rendered.blocks ?? []).map((b) => b.html ?? "")].join("\n");
  const out: ShownRef[] = [];
  for (const m of drawn.matchAll(new RegExp(`${mark}(\\d+)`, "g"))) {
    const s = asked[Number(m[1])];
    if (s && !out.some((o) => o.target === s.target && o.embed === s.embed)) out.push(s);
  }
  return out;
}

/**
 * The `href` of every link and picture a note's render shows, before Pompom's own elements
 * (docs/dock-step3-plan.md, 3.2, option b): core's parse turned into HTML as the render turns it,
 * footnote definitions in place and the note's HTML through the same sanitiser, so an address is
 * exactly what the editor is given, and HTML the render drops gives none (Codex recheck, 19
 * November 2026). Read by `noteOutsideLinks` (markdown/outside-link.ts).
 */
export function renderedHrefs(text: string): { href: string; picture: boolean }[] {
  const tree = parseNote("note.md", text).tree;
  const html = unified()
    .use(remarkRehype, {
      allowDangerousHtml: true,
      clobberPrefix: "",
      handlers: {
        tableRow: tableRow({ left: MOST_EMPTY_CELLS }),
        footnoteDefinition: inPlace(footnoteNumbers(tree)),
      } as NonNullable<RehypeOptions["handlers"]>,
    })
    .use(rehypeRaw)
    .use(rehypeSanitize, SCHEMA)
    .runSync(tree as never) as HastRoot;
  const out: { href: string; picture: boolean }[] = [];
  visit(html, "element", (el: Element) => {
    const { href, src } = el.properties;
    if (el.tagName === "a" && typeof href === "string") out.push({ href, picture: false });
    if (el.tagName === "img" && typeof src === "string") out.push({ href: src, picture: true });
  });
  return out;
}

/** 1 when a byte order mark comes first: the editor holds it as a character, the parser does not. */
const markOf = (source: string) => (source.startsWith("\uFEFF") ? 1 : 0);

/** The parser's copy of a note's text, which the tree's positions are in: no byte order mark first. */
const parsedCopy = (source: string) =>
  source
    .replace(/^\uFEFF/, "")
    .normalize("NFC")
    .replace(/\r\n?/g, "\n");

export function renderNote(path: string, source: string, given: RenderEnvironment): Rendered {
  const env: RenderEnvironment = {
    ...given,
    emptyCells: given.emptyCells ?? { left: MOST_EMPTY_CELLS },
  };
  const warnings: string[] = [];
  try {
    const map: MapRecord[] = [];
    const written: LinkRecord[] = [];
    const { tree, title } = renderTree(
      path,
      source,
      env,
      undefined,
      [path],
      warnings,
      map,
      written,
    );
    if (!env.editable) return { html: toHtml(tree), title, warnings };
    // The map in the editor's positions; each block's elements say where they are.
    // The parser counts from after a byte order mark; the editor holds it as a character.
    const mark = markOf(source);
    const placed = parserToEditor(source.slice(mark));
    const at = (pos: number) => placed(pos) + mark;
    const parsedText = parsedCopy(source);
    const blocks: RenderBlock[] = map.map((r) => {
      const table = r.table && tableMapOf(r.table, parsedText, at);
      const from = at(r.from);
      const to = at(r.to);
      // Blocks say where they are on the page; what is drawn in a line does not.
      for (const el of r.elements)
        if (r.kind === "inlineMath") delete el.properties.dataRange;
        else el.properties.dataRange = `${from}-${to}`;
      // A heading's or a block's id, as Pompom wrote it: the sanitiser prefixes any the note wrote.
      const first = r.elements[0];
      const id = first ? prop(first, "id") : undefined;
      return {
        kind: r.kind,
        from,
        to,
        ...(r.depth === undefined ? {} : { depth: r.depth }),
        ...(r.runs ? { runs: r.runs.map((x) => piecesIn(x, at)) } : {}),
        ...(id && /^[hb]-/.test(id) ? { id } : {}),
        ...(r.kind === "heading" && first ? { text: toText(first) } : {}),
        ...(r.kind === "html" ? htmlHeadings(r.elements) : {}),
        ...(table ? { table } : {}),
      };
    });
    const links: RenderLink[] = written
      .map((l) => ({ ...l, from: at(l.from), to: at(l.to) }))
      .sort((a, b) => a.from - b.from || b.to - a.to);
    const parsed = parsedText;
    let alone = 0;
    map.forEach((r, i) => {
      if (!DRAWN_WHOLE.has(r.kind)) return;
      const b = blocks[i] as RenderBlock;
      if (r.kind !== "html" && r.kind !== "inlineHtml") {
        b.html = r.elements.map((el) => toHtml(el)).join("");
        return;
      }
      // Raw HTML as the whole note's render has it, text the sanitiser kept included; or, for a
      // block that cannot be drawn so (it would cover what it does not hold, or a later pass
      // replaced part of it), as its own source renders alone (a few hundred at most). What was
      // never taken from the render (a pair of tags the parser split) is not drawn: its words stay.
      if (r.nodes) b.html = r.nodes.map((n) => toHtml(n)).join("");
      else if (r.alone && alone++ < MAX_HTML_BLOCKS)
        b.html = toHtml(
          renderTree(
            path,
            parsed.slice(r.from, r.to),
            { ...env, editable: false },
            undefined,
            [path],
            [],
          ).tree,
        );
    });
    // In the order of the text: a paragraph's inline HTML follows it.
    blocks.sort((a, b) => a.from - b.from || b.to - a.to);
    return { html: toHtml(tree), title, warnings, blocks, links };
  } catch (error) {
    // A note too strange to typeset, such as thousands of nested tags, is shown as plain text.
    warnings.push(
      `${path}: shown as plain text (${error instanceof Error ? error.message : String(error)})`,
    );
    const title = path.slice(path.lastIndexOf("/") + 1).replace(/\.md$/i, "");
    return { html: toHtml(h("pre", { className: ["note-plain"] }, source)), title, warnings };
  }
}

/**
 * A numbered item nested in numbered items shows "2.1", "2.1.1" (14 October 2026): its label is
 * set as data-num for Reading's marker. Display only, as in Live Preview; a bullet anywhere above
 * keeps a numbered list's numbers plain.
 */
function numberNestedLists(
  node: HastRoot | Element,
  above: number[] | null = null,
  plain = false,
): void {
  const tag = node.type === "element" ? node.tagName : "";
  let n = node.type === "element" && tag === "ol" ? Number(node.properties.start ?? 1) || 1 : 0;
  for (const child of node.children) {
    if (child.type !== "element") continue;
    if (tag === "ol" && child.tagName === "li") {
      const chain = above ? [...above, n] : [n];
      if (above && !plain) child.properties.dataNum = `${chain.join(".")}.`;
      n++;
      numberNestedLists(child, chain, plain);
    } else {
      const keep = tag === "li" && child.tagName === "ol";
      numberNestedLists(
        child,
        keep ? above : null,
        plain || (tag === "ul" && child.tagName === "li"),
      );
    }
  }
}
