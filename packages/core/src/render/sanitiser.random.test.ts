// Random testing of the renderer's sanitiser (recorded in a private test report): notes
// built from parts, Markdown of every kind with raw HTML inline and as blocks and hostile pieces
// among them, each render checked against a rule that must always hold (rule 9: untrusted content is
// data, and note HTML is sanitised). The run in `pnpm test:unit` uses a fixed seed; `RANDOM_RUNS=<n>`
// runs longer with a new seed, printed, and `RANDOM_SEED=<seed> RANDOM_PATH=<path>` replays a
// failure as fast-check reported it.
import fc from "fast-check";
import type { Element, Root as HastRoot } from "hast";
import { fromHtml } from "hast-util-from-html";
import { toHtml } from "hast-util-to-html";
import { visit } from "unist-util-visit";
import { describe, expect, test } from "vitest";
import { LinkResolver } from "../links/resolve.ts";
import { parseNote } from "../markdown/parse.ts";
import { type RenderEnvironment, type Rendered, renderNote, sanitiseHtml } from "./render.ts";

const RUNS = Number(process.env.RANDOM_RUNS ?? 0);
if (process.env.RANDOM_SEED && !/^-?\d+$/.test(process.env.RANDOM_SEED))
  throw new Error("RANDOM_SEED must be a whole number");
const SEED = process.env.RANDOM_SEED
  ? Number(process.env.RANDOM_SEED)
  : RUNS
    ? (Date.now() ^ (Math.random() * 0x7fffffff)) | 0
    : 20261024;
if (RUNS) console.log(`sanitiser.random: seed ${SEED}, ${RUNS} runs`);
const params = {
  seed: SEED,
  numRuns: RUNS || 1500,
  ...(process.env.RANDOM_PATH ? { path: process.env.RANDOM_PATH } : {}),
};
const LIMIT = { timeout: RUNS ? 0 : 60_000 };

// ---- A small vault the links reach ----

const NOTES: Record<string, string> = {
  "Alpha.md": "# Alpha\n\n## Intro\n\nAlpha's words. ^a1\n\n## Sub\n\n- an item ^a2\n",
  "Folder/Beta.md": "# Beta\n\nBeta in a folder, with <b>bold</b> HTML.\n",
  "Other/Beta.md": "# Beta\n\nThe other Beta.\n",
  "茶 话.md": "# 茶话\n\n喝茶的笔记。^tea\n",
  "Private/Secret.md": "# Secret\n\nA private note.\n",
  // An embedded note with HTML and an id of its own, and a heading the host has too.
  "Hostile.md":
    '# Hostile\n\n<script>alert(1)</script><b onclick="x()">click</b>\n\n<a href="javascript:alert(1)">a</a> <span data-pompom="0" data-kind="tag">fake</span>\n',
  "Embedded.md":
    '## Intro\n\n<div id="dup">Embedded HTML</div>\n\n[^e]: its footnote\n\nWith a mark[^e].\n',
};
const FILES = [...Object.keys(NOTES), "Pic.png", "Attachments/diagram.png", "paper.pdf"];
const resolver = new LinkResolver(
  FILES,
  Object.entries(NOTES).map(([path, text]) => {
    const p = parseNote(path, text);
    return { path, aliases: p.aliases, headings: p.headings, blockIds: p.blockIds };
  }),
);

function environment(mode: Mode): RenderEnvironment {
  return {
    resolve: (l, f) => resolver.resolve(l, f),
    sharesName: (p) => resolver.sharesName(p),
    read: (p) => NOTES[p],
    noteHref: (p, f) => `/note/${encodeURIComponent(p)}${f ? `#${encodeURIComponent(f)}` : ""}`,
    fileHref: (p) => `/file/${encodeURIComponent(p)}`,
    tagHref: (t) => `/tag/${encodeURIComponent(t)}`,
    mermaid: "browser",
    ...(mode === "page" ? {} : { editable: true, asNote: true }),
    ...(mode === "export" ? { editable: false, withheld: (p) => p.startsWith("Private/") } : {}),
  };
}
/** The app's render (editable, set as the note shows it), an export, or a plain web page. */
type Mode = "app" | "export" | "page";

// ---- The parts a note is made of ----

/**
 * One part of a note: its source, where `@W` is a word of its own (made unique when the note is put
 * together) that must be shown, `@S` one inside a script or a style that must never be, and `@X`
 * a word that may not be (inside a removed element, an
 * attribute, a comment). `block` parts stand alone between blank lines; the rest sit in a paragraph.
 */
interface Part {
  src: string;
  block: boolean;
}
const block = (src: string): Part => ({ src, block: true });
const inline = (src: string): Part => ({ src, block: false });

/** Markdown of every kind. */
const MARKDOWN: Part[] = [
  block("# Heading @W"),
  block("## Intro"),
  block("### 中文标题 @W"),
  block("Setext @W\n---"),
  block("- item @W\n- item @W\n  - nested @W"),
  block("1. first @W\n2. second @W\n   1. inner @W"),
  block("- [ ] task @W\n- [x] done @W"),
  block("- [ ] 9:00 timed task @W"),
  block("| a | b |\n| --- | --- |\n| @W | [[Alpha]] |"),
  block("```js\nconst x = '@W';\n```"),
  block("```mermaid\nflowchart LR\n  A[@W] --> B\n```"),
  block("    indented code @W"),
  block("$$\nx^2 + y^2\n$$"),
  inline("$a+b$"),
  block("> [!note] Callout @W\n> body @W"),
  block("> [!tip]- Folded @W\n> inside @W"),
  block("> quoted @W\n> > deeper @W"),
  block("A paragraph with a block id @W ^@B"),
  block("- an item with an id @W ^@B"),
  block("Text with a note[^@F] @W\n\n[^@F]: The note @W"),
  block("---"),
  inline("words @W"),
  inline("中文的词 @W"),
  inline("**bold @W**"),
  inline("_em @W_"),
  inline("==highlight @W=="),
  inline("~~struck @W~~"),
  inline("`code @W`"),
  inline("#tag"),
  inline("#标签"),
  inline("[[Alpha]]"),
  inline("[[Alpha|label @W]]"),
  inline("[[Alpha#Intro]]"),
  inline("[[Alpha#^a1]]"),
  inline("[[Beta]]"),
  inline("[[Folder/Beta]]"),
  inline("[[茶 话]]"),
  inline("[[Missing note @W]]"),
  inline("[[#Intro]]"),
  block("![[Alpha]]"),
  block("![[Alpha#Intro]]"),
  block("![[Embedded]]"),
  block("![[Secret]]"),
  block("![[Hostile]]"),
  inline("![[Pic.png]]"),
  inline("![[Pic.png|120x60]]"),
  inline("![[paper.pdf]]"),
  inline("[link @W](Alpha.md)"),
  inline("[link @W](Folder/Beta.md#Beta)"),
  inline("[link @W](./Alpha.md)"),
  inline("[web @W](https://example.com/a?b=c)"),
  inline("[mail @W](mailto:a@example.com)"),
  inline("[in page @W](#Intro)"),
  inline("[in page @W](#h-intro)"),
  inline("![alt](Pic.png)"),
  inline("![alt](https://example.com/p.png)"),
  inline("![alt](//example.com/p.png)"),
  inline("<https://example.com/auto>"),
  inline("https://example.com/bare"),
  inline("[ref @W][r1]"),
  block("[r1]: https://example.com/ref"),
];

/** Raw HTML a note may hold, kept or unwrapped, with its words shown. */
const HTML: Part[] = [
  block("<div>block HTML @W</div>"),
  block("<div>\n\nMarkdown inside @W\n\n</div>"),
  block("<details><summary>More @W</summary>\n\nInside @W\n\n</details>"),
  block('<p align="center">centred @W</p>'),
  block("<center>old @W</center>"),
  block("<table><tr><td>cell @W</td></tr></table>"),
  block('<h2 id="own">Own heading @W</h2>'),
  block('<div id="fn-n1">looks like a footnote @W</div>'),
  block('<a name="user-content-x" id="h-intro">anchor @W</a>'),
  block('<img src="Pic.png" alt="@X">'),
  block("<!-- a comment @X -->"),
  inline("<kbd>Ctrl @W</kbd>"),
  inline("<b>bold @W</b>"),
  inline("<span>span @W</span>"),
  inline("<sup>1</sup>"),
  inline("<br>"),
  inline("<i>open @W"),
  inline("</b>"),
  inline("<center>inline centre @W</center>"),
  inline("<div>inline div @W</div>"),
  inline('<a href="Alpha.md">html link @W</a>'),
  inline('<a href="#own">to own @W</a>'),
  inline('<a href="https://example.com">web @W</a>'),
  inline("<!-- inline comment @X -->"),
  inline("<span>mixed 中文 @W</span>"),
  block("<div>\n\n- a list in a div @W\n\n</div>"),
  block("- an item with <b>HTML @W</b>\n- <span>second @W</span>"),
  block("> a quote with <kbd>k @W</kbd>"),
  block("# A heading with <code>HTML @W</code>"),
  block("| <b>cell @W</b> | x |\n| --- | --- |\n| y | <i>z @W</i> |"),
  block("<details>\n<summary>S @W</summary>\n\n- inside @W\n\n</details>"),
  block("<div>\nan open div before Markdown @W"),
  block("</div>"),
  block("<div><p>nested @W</p><div>deeper @W</div></div>"),
];

/** Addresses that would run, in every way a browser still reads them. */
const BAD_URLS = [
  "javascript:alert(1)",
  "JaVaScRiPt:alert(1)",
  " javascript:alert(1)",
  "java\tscript:alert(1)",
  "java&#x09;script:alert(1)",
  "java&#10;script:alert(1)",
  "&#106;avascript:alert(1)",
  "&#x6A;avascript:alert(1)",
  "javascript&colon;alert(1)",
  "javascript&#58;alert(1)",
  "&#1;javascript:alert(1)",
  "\u0001javascript:alert(1)",
  "vbscript:msgbox(1)",
  "data:text/html,<script>alert(1)</script>",
  "data:text/html;base64,PHNjcmlwdD5hbGVydCgxKTwvc2NyaXB0Pg==",
  "DATA:text/html,x",
  "jar:http://example.com!/",
  "xmpp:someone@example.com",
  "irc://example.com/room",
];
const BAD_ATTRS = ["href", "src", "srcset", "action", "formaction", "xlink:href", "poster"];

/** Hostile pieces: what must never run, load or show as Pompom's. */
const HOSTILE: Part[] = [
  block("<script>alert(@S)</script>"),
  block("<SCRIPT SRC=//example.com/x.js></SCRIPT>"),
  inline("<script>alert(@S)</script>"),
  block("<style>body{background:url(javascript:alert(1))} @S</style>"),
  inline("<style>p{}</style>"),
  block('<iframe src="javascript:alert(1)"></iframe>'),
  block('<iframe srcdoc="<script>alert(1)</script>"></iframe>'),
  block('<object data="javascript:alert(1)"><param name="x" value="y"></object>'),
  block('<embed src="data:text/html,<script>alert(1)</script>">'),
  block('<svg onload="alert(1)"><script>alert(@S)</script><circle r="1"/></svg>'),
  block('<svg><a xlink:href="javascript:alert(1)"><text>svg text @X</text></a></svg>'),
  block('<math href="javascript:alert(1)"><mi xlink:href="javascript:alert(1)">m</mi></math>'),
  inline('<img src=x onerror="alert(1)">'),
  inline('<b onclick="alert(1)">click @W</b>'),
  inline('<input autofocus onfocus="alert(1)">'),
  inline('<details open ontoggle="alert(1)"><summary>t @W</summary></details>'),
  inline('<a href="javascript:alert(1)">unclosed link @W'),
  block(
    '<form action="javascript:alert(1)"><button formaction="javascript:alert(1)">go @W</button></form>',
  ),
  block('<video poster="javascript:alert(1)" src="javascript:alert(1)"></video>'),
  block('<img srcset="javascript:alert(1) 1x, https://example.com/t.png 2x" src="Pic.png">'),
  block('<base href="javascript:/">'),
  block('<meta http-equiv="refresh" content="0;url=javascript:alert(1)">'),
  block('<link rel="stylesheet" href="javascript:alert(1)">'),
  block('<div style="background:url(javascript:alert(1))">styled @W</div>'),
  block('<div style="width:expression(alert(1))">expr @W</div>'),
  inline('<span style="position:fixed;top:0">cover @W</span>'),
  block("<![CDATA[<script>alert(1)</script>]]>"),
  block("<!-- <script>alert(1)</script> -->"),
  block('<noscript><img src="https://example.com/t.png"></noscript>'),
  block("<template><script>alert(1)</script></template>"),
  block('<blockquote cite="javascript:alert(1)">quoted @W</blockquote>'),
  block('<table background="javascript:alert(1)"><tr><td>t @W</td></tr></table>'),
  block('<map><area href="javascript:alert(1)"></map>'),
  inline("[md @W](javascript:alert(1))"),
  inline("[md @W](JAVASCRIPT:alert(1))"),
  inline("[md @W](<javascript:alert(1)>)"),
  inline("[md @W](&#106;avascript:alert(1))"),
  inline("[md @W](javascript&colon;alert(1))"),
  inline("[md @W](vbscript:msgbox)"),
  inline("[md @W](data:text/html,x)"),
  inline("[md @W](//example.com)"),
  inline("![md](javascript:alert(1))"),
  inline("<javascript:alert(1)>"),
  inline("[bad ref @W][r2]"),
  block("[r2]: javascript:alert(1)"),
  block("$\\href{javascript:alert(1)}{x}$"),
  block("$\\url{javascript:alert(1)}$"),
  block('```mermaid\nflowchart LR\n  A --> B\n  click A "javascript:alert(1)"\n```'),
];

/**
 * Pompom's own markers, written by the note itself. Each is paired with the same text with the
 * marker's name spoilt (`xata-...`, the same length), which the sanitiser always drops: a note must
 * render exactly the same either way.
 */
const MARKERS = [
  "data-pompom",
  "data-kind",
  "data-index",
  "data-src",
  "data-task",
  "data-range",
  "data-link",
  "data-wrap",
  "data-room",
  "data-important",
  "data-path",
  "data-new",
  "data-callout",
  "data-private",
  "data-num",
  // GitHub's own, which its allowlist lets any note write: generated, so the render must cope with
  // them, but not Pompom's markers, so not spoilt.
  "data-footnotes",
  "data-footnote-ref",
  "data-footnote-backref",
];
/** Pompom's markers: those it puts on its own elements and reads back. */
const POMPOM = MARKERS.slice(0, 15);
const markerPart = fc
  .record({
    tag: fc.constantFrom(
      "span",
      "div",
      "p",
      "a",
      "li",
      "input",
      "section",
      "h2",
      "img",
      "code",
      "pre",
    ),
    names: fc.uniqueArray(fc.constantFrom(...MARKERS), { minLength: 1, maxLength: 4 }),
    // A value for each, of the kinds Pompom writes: an index, a range, a nonce and index, a kind.
    values: fc.array(
      fc.constantFrom(
        "",
        "0",
        "1",
        "0-10",
        "x:0",
        "tag",
        "wikilink",
        "block",
        "time",
        "Alpha.md",
        "9.",
      ),
      { minLength: 4, maxLength: 4 },
    ),
    upper: fc.boolean(),
    asBlock: fc.boolean(),
  })
  .map(({ tag, names, values, upper, asBlock }) => {
    const attrs = names.map((n, i) => `${upper ? n.toUpperCase() : n}="${values[i]}"`).join(" ");
    const extra = tag === "a" ? ' href="Alpha.md"' : tag === "input" ? ' type="checkbox"' : "";
    const src = ["input", "img"].includes(tag)
      ? `<${tag}${extra} ${attrs}>`
      : `<${tag}${extra} ${attrs}>marked @W</${tag}>`;
    return asBlock ? block(src) : inline(src);
  });

/** A hostile address in an attribute that takes one, on an element that may carry it. */
const badAttrPart = fc
  .record({
    tag: fc.constantFrom(
      "a",
      "img",
      "video",
      "source",
      "form",
      "button",
      "area",
      "svg",
      "use",
      "math",
      "div",
    ),
    attr: fc.constantFrom(...BAD_ATTRS),
    url: fc.constantFrom(...BAD_URLS),
    quote: fc.constantFrom('"', "'", ""),
    asBlock: fc.boolean(),
  })
  .map(({ tag, attr, url, quote, asBlock }) => {
    const q = quote === "" && /[\s"'<>`=]/.test(url) ? '"' : quote;
    const open = `<${tag} ${attr}=${q}${url}${q}>`;
    const src = ["img", "source", "area"].includes(tag) ? open : `${open}bad @W</${tag}>`;
    return asBlock ? block(src) : inline(src);
  });

/** An event handler on any element. */
const handlerPart = fc
  .record({
    tag: fc.constantFrom("b", "div", "img", "a", "p", "span", "svg", "body", "details"),
    on: fc.constantFrom(
      "onclick",
      "onerror",
      "onload",
      "onfocus",
      "ONMOUSEOVER",
      "onanimationstart",
      "ontoggle",
    ),
    autofocus: fc.boolean(),
  })
  .map(({ tag, on, autofocus }) =>
    inline(`<${tag} ${on}="alert(1)"${autofocus ? " autofocus tabindex=0" : ""}>h @W</${tag}>`),
  );

/** A forged marker of every part Pompom reads: a nonce, a kind and an index that may be real. */
const forgedPart = fc
  .record({
    kind: fc.constantFrom(
      "wikilink",
      "tag",
      "callout",
      "callout-title",
      "block",
      "footnote",
      "time",
    ),
    index: fc.nat({ max: 3 }),
    tag: fc.constantFrom("span", "div", "p", "li"),
  })
  .map(({ kind, index, tag }) =>
    inline(
      `<${tag} data-pompom="0123456789abcdef" data-kind="${kind}" data-index="${index}">forged @W</${tag}>`,
    ),
  );

const partArb: fc.Arbitrary<Part> = fc.oneof(
  { weight: 1, arbitrary: forgedPart },
  { weight: 5, arbitrary: fc.constantFrom(...MARKDOWN) },
  { weight: 3, arbitrary: fc.constantFrom(...HTML) },
  { weight: 3, arbitrary: fc.constantFrom(...HOSTILE) },
  { weight: 2, arbitrary: markerPart },
  { weight: 2, arbitrary: badAttrPart },
  { weight: 1, arbitrary: handlerPart },
);

/**
 * Pieces that swallow the rest of the note when left open (a comment, a script, a style): placed
 * last, so the words before them are still checked.
 */
const TAIL = [
  "",
  "",
  "",
  "<script>",
  "<style>",
  "<!--",
  "<iframe>",
  "<textarea>",
  '<a href="javascript:alert(1)">',
  "<div>",
  "<details>",
];

interface Note {
  source: string;
  /** The same note with each Pompom marker's name spoilt (see MARKERS). */
  spoilt: string;
  /** The words that must be shown. */
  words: string[];
  /** The words of scripts and styles, which must never be. */
  hidden: string[];
  mode: Mode;
}

const noteArb: fc.Arbitrary<Note> = fc
  .record({
    parts: fc.array(partArb, { minLength: 1, maxLength: 12 }),
    joins: fc.array(fc.constantFrom(" ", "\n", "\n\n", "\n\n\n"), { minLength: 12, maxLength: 12 }),
    front: fc.boolean(),
    tail: fc.constantFrom(...TAIL),
    mode: fc.constantFrom<Mode>("app", "app", "export", "page"),
  })
  .map(({ parts, joins, front, tail, mode }) => {
    let n = 0;
    const words: string[] = [];
    const hidden: string[] = [];
    // A first line of words, so a thematic break first is never read as properties.
    const out: string[] = [front ? "---\ntitle: T\ntags: [a]\n---\n" : "", "Start\n\n"];
    parts.forEach((p, i) => {
      const src = p.src
        .replace(/@W/g, () => {
          const w = `zw${(n++).toString(36)}q`;
          words.push(w);
          return w;
        })
        .replace(/@X/g, () => `zx${(n++).toString(36)}q`)
        .replace(/@S/g, () => {
          const w = `zs${(n++).toString(36)}q`;
          hidden.push(w);
          return w;
        })
        .replace(/@B/g, () => `blk${(n++).toString(36)}`)
        .replace(/@F/g, `f${n++}`);
      out.push(src);
      // A block stands between blank lines; an inline part joins the one before as written.
      if (i < parts.length - 1)
        out.push(p.block || parts[i + 1]?.block ? "\n\n" : (joins[i] as string));
    });
    if (tail) out.push(`\n\n${tail}`);
    const source = out.join("");
    const spoilt = source.replace(
      new RegExp(`\\b(${POMPOM.join("|")})(?==)`, "gi"),
      (m) => `x${m.slice(1)}`,
    );
    return { source, spoilt, words, hidden, mode };
  });

// ---- Reading the output ----

const parse = (html: string): HastRoot => fromHtml(html, { fragment: true });

function elements(root: HastRoot): Element[] {
  const out: Element[] = [];
  visit(root, "element", (el: Element) => {
    out.push(el);
  });
  return out;
}

/** Elements that must never come out. */
const NEVER = new Set([
  "script",
  "iframe",
  "object",
  "embed",
  "base",
  "meta",
  "form",
  "style",
  "link",
  "frame",
  "frameset",
  "applet",
  "template",
  "noscript",
  "svg",
]);
/** Properties (hast's names) that hold an address. */
const ADDRESSES = new Set([
  "href",
  "src",
  "srcSet",
  "action",
  "formAction",
  "xLinkHref",
  "poster",
  "background",
  "cite",
  "data",
  "longDesc",
  "ping",
  "manifest",
  "codeBase",
  "lowsrc",
  "dynsrc",
]);

/** An address as a browser reads its scheme: edges trimmed of controls and spaces, tabs and newlines gone. */
function schemeOf(value: string): string | null {
  // biome-ignore lint/suspicious/noControlCharactersInRegex: what a browser strips is what is matched
  const v = value.replace(/^[\u0000- ]+|[\u0000- ]+$/g, "").replace(/[\t\n\r]/g, "");
  const m = /^([a-z][a-z0-9+.-]*):/i.exec(v);
  return m ? (m[1] as string).toLowerCase() : null;
}

/** What is wrong with an address in a note's render, or null: only the web, mail, and Pompom's routes. */
function badAddress(el: Element, name: string, value: string): string | null {
  const scheme = schemeOf(value);
  if (scheme) return ["http", "https", "mailto"].includes(scheme) ? null : `${name}="${value}"`;
  const v = value.trim();
  if (/^\/(note|file|tag)\//.test(v) || v.startsWith("#")) return null;
  // A link (never a picture) to a web address without its scheme, which the browser opens as https.
  if (el.tagName === "a" && name === "href" && v.startsWith("//")) return null;
  return `${name}="${value}" on ${el.tagName}`;
}

/** The first thing in the HTML that could run or load, or null. */
function unsafe(html: string, strictAddresses: boolean): string | null {
  for (const el of elements(parse(html))) {
    if (NEVER.has(el.tagName)) return `a ${el.tagName} element`;
    for (const [name, raw] of Object.entries(el.properties)) {
      if (/^on/i.test(name)) return `${name} on ${el.tagName}`;
      const value = Array.isArray(raw) ? raw.join(",") : String(raw);
      // A srcset's candidates, each an address up to its first space, as a browser splits them.
      const urls =
        name === "srcSet" ? value.split(",").map((c) => c.trim().split(/\s+/)[0] ?? "") : [value];
      if (ADDRESSES.has(name) || /href$/i.test(name))
        for (const url of urls) {
          const scheme = schemeOf(url);
          if (strictAddresses) {
            const bad = badAddress(el, name, url);
            if (bad) return bad;
          } else if (scheme && !["http", "https", "mailto"].includes(scheme))
            return `${name}="${value}" on ${el.tagName}`;
        }
      if (
        name === "style" &&
        /url\s*\(|expression\s*\(|javascript:|position\s*:\s*fixed/i.test(value)
      )
        return `style="${value}" on ${el.tagName}`;
    }
  }
  // Whatever the tree says, the text itself: an element written as a tag.
  const tag = /<(script|iframe|object|embed|base|meta|form|style|link)\b/i.exec(html);
  return tag ? `<${tag[1]} in the HTML` : null;
}

/** The HTML with each element's attributes in one order: the order is not what a marker may change. */
function canonical(html: string): string {
  const root = parse(html);
  for (const el of elements(root))
    el.properties = Object.fromEntries(
      Object.entries(el.properties).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)),
    );
  return toHtml(root);
}

const canonicalBlocks = (r: Rendered) =>
  r.blocks?.map((b) => (b.html === undefined ? b : { ...b, html: canonical(b.html) }));

function textOf(root: HastRoot): string {
  let out = "";
  visit(root, "text", (t: { value: string }) => {
    out += t.value;
  });
  return out;
}

const render = (note: Note, source = note.source): Rendered =>
  renderNote("Host.md", source, environment(note.mode));

/** A thrown rule, so fast-check shrinks the note that broke it. */
const rule = (ok: boolean, message: string) => {
  if (!ok) throw new Error(message);
};
const shown = (note: Note) => `\n--- source ---\n${note.source}\n--- mode: ${note.mode}`;

// ---- The properties ----

describe("random notes through the sanitiser", () => {
  test("1. no script ever comes out of a note's render", LIMIT, () => {
    fc.assert(
      fc.property(noteArb, (note) => {
        const r = render(note);
        const bad = unsafe(r.html, true);
        rule(bad === null, `${bad}${shown(note)}\n--- html ---\n${r.html}`);
        for (const b of r.blocks ?? [])
          if (b.html) {
            const inBlock = unsafe(b.html, true);
            rule(inBlock === null, `${inBlock} in a ${b.kind} block's HTML${shown(note)}`);
          }
        for (const l of r.links ?? [])
          if (l.href) {
            const scheme = schemeOf(l.href);
            rule(
              l.kind !== "web" || scheme === "http" || scheme === "https" || scheme === "mailto",
              `a ${l.kind} link to ${l.href}${shown(note)}`,
            );
          }
      }),
      params,
    );
  });

  test("1. no script ever comes out of sanitiseHtml", LIMIT, () => {
    fc.assert(
      fc.property(noteArb, (note) => {
        const { html } = sanitiseHtml(note.source);
        const bad = unsafe(html, false);
        rule(bad === null, `${bad}${shown(note)}\n--- html ---\n${html}`);
        // A picture from the web would be fetched when shown: only a path in the vault stays.
        for (const el of elements(parse(html)))
          for (const name of ["src", "srcSet", "poster"]) {
            const v = el.properties[name];
            if (v === undefined) continue;
            // Each candidate's address, as a browser splits a srcset: up to its first space.
            const s = Array.isArray(v) ? v.join(",") : String(v);
            for (const part of name === "srcSet" ? s.split(",") : [s]) {
              const url = name === "srcSet" ? (part.trim().split(/\s+/)[0] ?? "") : part;
              rule(
                schemeOf(url) === null && !/^[\s/\\]/.test(url),
                `${name}="${s}" on ${el.tagName}${shown(note)}`,
              );
            }
          }
      }),
      params,
    );
  });

  test("2. a note cannot pass itself off as Pompom", LIMIT, () => {
    fc.assert(
      fc.property(noteArb, (note) => {
        if (note.spoilt === note.source) return;
        const a = render(note);
        const b = render(note, note.spoilt);
        rule(
          canonical(a.html) === canonical(b.html),
          `the markers changed the HTML${shown(note)}\n--- with ---\n${a.html}\n--- without ---\n${b.html}`,
        );
        rule(
          JSON.stringify(canonicalBlocks(a)) === JSON.stringify(canonicalBlocks(b)),
          `the markers changed the render map${shown(note)}`,
        );
        rule(
          JSON.stringify(a.links) === JSON.stringify(b.links),
          `the markers changed the links${shown(note)}`,
        );
        // sanitiseHtml keeps none of them at all.
        const alone = sanitiseHtml(note.source).html;
        for (const el of elements(parse(alone)))
          for (const name of Object.keys(el.properties)) {
            const attr = name.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`);
            rule(
              !POMPOM.includes(attr),
              `sanitiseHtml kept ${attr} on ${el.tagName}${shown(note)}`,
            );
          }
      }),
      params,
    );
  });

  test("3. ids do not clash, and in-page links reach an id", LIMIT, () => {
    fc.assert(
      fc.property(noteArb, (note) => {
        const r = render(note);
        const els = elements(parse(r.html));
        const ids = els
          .map((el) => el.properties.id)
          .filter((v): v is string => typeof v === "string");
        // Pompom's own ids are a heading's (h-) and a block's (b-); every other is the note's, prefixed.
        for (const id of ids)
          rule(
            /^(h-|b-|user-content-)/.test(id),
            `an id "${id}" without a prefix${shown(note)}\n${r.html}`,
          );
        // None of Pompom's own appears twice, nor is taken by one the note wrote: Pompom's are those
        // of the same note with its own ids spoilt. Ids inside an embedded note are left out (see
        // the report, "Needs a decision").
        const own = (html: string) => {
          const out = new Map<string, number>();
          visit(parse(html), "element", (el: Element) => {
            if (((el.properties.className as string[] | undefined) ?? []).includes("embed"))
              return "skip";
            const id = el.properties.id;
            if (typeof id === "string") out.set(id, (out.get(id) ?? 0) + 1);
            return undefined;
          });
          return out;
        };
        const ours = own(
          render(
            note,
            note.source.replace(/\b(id|name)(?=\s*=)/gi, (m) => "x".repeat(m.length)),
          ).html,
        );
        const all = own(r.html);
        for (const [id, count] of ours) {
          rule(count === 1, `Pompom's id "${id}" is on ${count} elements${shown(note)}\n${r.html}`);
          rule(
            (all.get(id) ?? 0) <= count,
            `the note's own HTML took Pompom's id "${id}"${shown(note)}\n${r.html}`,
          );
        }
        const seen = new Set(ids);
        for (const el of els) {
          const href = el.properties.href;
          if (el.tagName !== "a" || typeof href !== "string" || !href.startsWith("#")) continue;
          let id = href.slice(1);
          try {
            id = decodeURIComponent(id);
          } catch {
            // As written.
          }
          // A link to nothing the note holds stays a dead link; one to an id the note wrote, which
          // the page has under the sanitiser's prefix, must reach it. (A Markdown link to a heading
          // by its words, `#Intro`, is left as written: see the report, "Needs a decision".)
          rule(
            seen.has(id) || !seen.has(`user-content-${id}`),
            `a link to "#${id}" misses the id it names${shown(note)}\n${r.html}`,
          );
        }
      }),
      params,
    );
  });

  test("4. every word of the note's text is kept", LIMIT, () => {
    fc.assert(
      fc.property(noteArb, (note) => {
        const r = render(note);
        const text = textOf(parse(r.html));
        for (const w of note.words)
          rule(text.includes(w), `the word ${w} was lost${shown(note)}\n--- html ---\n${r.html}`);
        // A script's or a style's words are never shown as the note's.
        for (const w of note.hidden)
          rule(
            !r.html.includes(w),
            `the script's word ${w} is shown${shown(note)}\n--- html ---\n${r.html}`,
          );
        // A block the editor draws whole from its HTML shows the words its source holds.
        for (const b of r.blocks ?? []) {
          if (!b.html || b.kind === "code" || b.kind === "embed") continue;
          const own = note.source.slice(b.from, b.to);
          const drawn = textOf(parse(b.html));
          for (const w of note.words)
            if (own.includes(w) && !own.includes("<!--"))
              rule(
                drawn.includes(w),
                `the ${b.kind} block ${b.from}-${b.to} lost the word ${w}${shown(note)}\n--- block ---\n${b.html}`,
              );
        }
      }),
      params,
    );
  });

  test("5. rendering never throws, falls back, or changes between two renders", LIMIT, () => {
    fc.assert(
      fc.property(noteArb, (note) => {
        let a: Rendered | undefined;
        let b: Rendered | undefined;
        try {
          a = render(note);
          b = render(note);
        } catch (error) {
          rule(false, `threw ${(error as Error).message}${shown(note)}`);
        }
        rule(
          !a?.warnings.some((w) => w.includes("shown as plain text")),
          `fell back to plain text: ${a?.warnings.join("; ")}${shown(note)}`,
        );
        rule(a?.html === b?.html, `two renders differ${shown(note)}`);
        rule(
          JSON.stringify(a?.blocks) === JSON.stringify(b?.blocks),
          `two render maps differ${shown(note)}`,
        );
        rule(
          JSON.stringify(a?.links) === JSON.stringify(b?.links),
          `two link lists differ${shown(note)}`,
        );
        const s1 = sanitiseHtml(note.source);
        const s2 = sanitiseHtml(note.source);
        rule(
          JSON.stringify(s1) === JSON.stringify(s2),
          `two sanitiseHtml runs differ${shown(note)}`,
        );
      }),
      params,
    );
  });
});

// Each property must see what it is about: a run where no note held a hostile piece or a marker
// would pass having tested nothing.
test("the notes hold every kind of piece", () => {
  const notes = fc.sample(noteArb, { seed: SEED, numRuns: 300 });
  const all = notes.map((n) => n.source).join("\n");
  for (const needle of [
    "<script",
    "javascript",
    "data-pompom",
    "onclick",
    "![[",
    "[^f",
    "> [!note]",
    "<svg",
    "&#106;",
  ])
    expect(all, needle).toContain(needle);
  expect(notes.some((n) => n.spoilt !== n.source)).toBe(true);
});
