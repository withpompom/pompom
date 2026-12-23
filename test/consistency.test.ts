// Reading and Live Preview set a note the same way (docs/rendering-consistency-plan.md): every note
// of the sample vault and the rendering test set is opened in both modes, with no focus in the
// editor, and their blocks are paired by where their markdown is (the render map's ranges, which
// Reading's blocks carry as `data-range` and Live Preview's lines know as their place in the text),
// with their words as a check. Each pair is compared for the room above it, its height, where its
// text starts and where each of its lines wraps, its type, colour and box, and its code's colours;
// so are the links, code, marks, tags, maths and footnote marks inside it. Run with the browser
// tests (see package.json), against the built app.

import { execFileSync } from "node:child_process";
import {
  cpSync,
  lstatSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import type { Keychain } from "@pompom/core";
import { type RunningServer, startServer } from "@pompom/server";
import { type Browser, type BrowserContext, chromium, type Page, type Response } from "playwright";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { layRenderingVault } from "../scripts/rendering-vault.ts";
import { closeAndWait } from "./close-server.ts";
import { KNOWN, type Variant } from "./consistency.known.ts";
import { knownOn } from "./consistency.known-platform.ts";
import { PICTURES, writePictures } from "./pictures.ts";
import { sampleVault } from "./sample-vault.ts";

const ROOT = join(import.meta.dirname, "..");
// On Windows the runner's tar writes a link out of the vault as a copy of its target, and the copy was
// measured as a note no list knows: sampleVault makes it a link again.
const SAMPLE = sampleVault();
const work = mkdtempSync(join(tmpdir(), "pompom-consistency-test-"));
const vault = join(work, "vault");
cpSync(SAMPLE, vault, { recursive: true, verbatimSymlinks: true });
const renderingNotes = layRenderingVault(vault).map((n) => n.path);

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((n) => {
    const p = join(dir, n);
    const s = lstatSync(p);
    // A link to a file outside the vault is not a note Pompom opens.
    return s.isDirectory() ? files(p) : s.isFile() ? [p] : [];
  });
}
/** Every note of the sample vault, then every note of the rendering test set. */
const sampleNotes = files(SAMPLE)
  .map((f) => relative(SAMPLE, f).split("\\").join("/"))
  .filter((p) => p.endsWith(".md"))
  .sort();
const notes = [...sampleNotes, ...renderingNotes.filter((p) => !sampleNotes.includes(p))];

/** The notes also checked 390 px wide and in dark: one of each kind of content. */
const SAMPLE_OF_NOTES = [
  "Rendering/Long essay.md",
  "Rendering/中文笔记.md",
  "Rendering/Nested callouts.md",
  "Rendering/Code in many languages.md",
  "Rendering/Maths.md",
  "Rendering/Embeds of all kinds.md",
  "Daily/2026-10-09.md",
  "Footnotes.md",
  "Tables and code.md",
];

/** The tolerances, as the plan sets them ("Tolerances"), in CSS pixels. */
const TOLERANCE = {
  space: 2,
  drift: 4,
  height: 2,
  // One space: the editor keeps the space at the end of a wrapped line (`break-spaces`), Reading
  // lets it hang, and neither shows it.
  width: 6,
  x: 1,
  size: 0.5,
  lineHeight: 0.5,
  inlineHeight: 1.5,
};

const VARIANTS: Record<Variant, { width: number; dark: boolean; notes: string[] }> = {
  "1280 light": { width: 1280, dark: false, notes },
  "390 light": { width: 390, dark: false, notes: SAMPLE_OF_NOTES },
  "1280 dark": { width: 1280, dark: true, notes: SAMPLE_OF_NOTES },
  "390 dark": { width: 390, dark: true, notes: SAMPLE_OF_NOTES },
  // Today's daily note, always in Live Preview there, against its Reading on its own page.
  "1280 today": { width: 1280, dark: false, notes: ["Daily/2026-10-09.md"] },
};
const perVariant = <T>(make: () => T) =>
  Object.fromEntries(Object.keys(VARIANTS).map((v) => [v, make()])) as Record<Variant, T>;

let server: RunningServer;
let browser: Browser;
const keychain = {
  get: async () => null,
  set: async () => {},
  delete: async () => false,
};

interface Difference {
  note: string;
  /** Which block: the line its markdown starts on, from 1; none for the note as a whole. */
  line?: number;
  kind: string;
  property: string;
  /** How far apart, in pixels, where it is a measure. */
  by?: number;
  detail: string;
}

/** Every difference found, by variant, for the summary and the known list. */
const found = perVariant<Difference[]>(() => []);
/** How many blocks of each kind Reading showed, by variant. */
const compared = perVariant<Record<string, number>>(() => ({}));

beforeAll(async () => {
  execFileSync("pnpm", ["--filter", "@pompom/web", "build"], { cwd: ROOT, stdio: "ignore" });
  server = await startServer({
    vault,
    cacheDir: join(work, "cache"),
    port: 0,
    webRoot: join(ROOT, "apps/web/dist"),
    keychain: keychain as unknown as Keychain,
    // A fixed morning, so no reminder comes due while the notes are looked at.
    now: () => new Date(2026, 9, 9, 7, 0).getTime(),
  });
  while (!server.host.status.lastSync) await new Promise((r) => setTimeout(r, 50));
  browser = await chromium.launch();
}, 120000);

afterAll(async () => {
  await browser?.close();
  await closeAndWait(server);
  rmSync(work, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
});

/**
 * The page's blocks, measured, as the plan defines them ("How blocks are matched"): Reading's
 * blocks, or Live Preview's lines and drawn blocks, each with the inline elements inside it. A block
 * drawn in Live Preview from Reading's HTML is measured inside, as Reading is. Run in the page; a
 * string, so no bundler helper reaches it. `whole` lists the ranges of raw HTML blocks, measured
 * whole, as a reader sees them.
 */
const MEASURE = `((mode, whole) => {
  const strip = (s) => (s || "").normalize("NFC").replace(/[^\\p{L}\\p{N}]/gu, "");
  const card = document.querySelector(".note-card");
  const root = card && card.querySelector(mode === "reading" ? ".note-body" : ".live-editor .cm-content");
  if (!root) return null;
  const c = card.getBoundingClientRect();
  const sy = window.scrollY;
  // Inside a closed fold (a callout written "[!note]-"), past its title: the browser still gives
  // such an element boxes, placed as if the fold were open, though nothing of it is drawn, so it
  // would be measured in both modes and paired wrongly (the kept PDF note's folded pages).
  const folded = (el) => {
    for (let d = el.closest("details"); d; d = d.parentElement && d.parentElement.closest("details")) {
      if (d.open) continue;
      const summary = [...d.children].find((c) => c.tagName === "SUMMARY");
      if (!summary || !summary.contains(el)) return true;
    }
    return false;
  };
  // A control that shows only on hover or focus (a picture's Open large) is not the page (the
  // one-page plan's allowed differences).
  // A reminding time's bell (part C4 of the offer plan) takes no room: it hangs over the gap after
  // the time, so the words are set as the render sets them, and its own box is not measured.
  // A code block's Copy (22 October 2026) and its language (25 October 2026) are controls in the box's top
  // band, taking no room: not the page.
  const hidden = (el) => !!el.closest(".katex-mathml, .sr-only, .cm-lp-spoken, .cm-widgetBuffer, .cm-lp-expand, .cm-lp-reminds-bell, .cm-lp-code-copy, .cm-lp-code-lang, .cm-lp-drawn-controls, .cm-lp-resize, .cm-lp-width") || el.getClientRects().length === 0 || folded(el);
  // The words of an element, without what a reader never sees (MathML, screen-reader text) and,
  // for a list item, without the lists inside it.
  const words = (el, skip) => {
    let out = "";
    const w = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    for (let t = w.nextNode(); t; t = w.nextNode()) {
      const p = t.parentElement;
      // A list's bullet or number the editor draws, which Reading draws as a marker: not words.
      if (!p || hidden(p) || (skip && skip(p)) || p.closest(".cm-lp-bullet, .cm-lp-listmark")) continue;
      out += t.textContent;
    }
    return out;
  };
  // A word, or one Chinese or Japanese character, which may wrap on its own.
  const WORD = /[\\p{Script=Han}\\p{Script=Hiragana}\\p{Script=Katakana}\\p{Script=Hangul}]|[\\p{L}\\p{N}]+/gu;
  // Where an element's text is: the top of its first line and the bottom of its last, from its
  // text and pictures, never from the boxes around them; where its first letter starts; the words
  // on each line it is set on; and, for code, each word's colour.
  const extent = (el, skip, skipChars = 0, colours = false) => {
    let top = Infinity, bottom = -Infinity, left = Infinity, seen = 0, lo = Infinity, hi = -Infinity;
    const wrap = [];
    const paint = [];
    let lineBottom = -Infinity;
    const w = document.createTreeWalker(el, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT);
    for (let n = w.currentNode; n; n = w.nextNode()) {
      let rects = [];
      if (n.nodeType === 3) {
        const p = n.parentElement;
        // A bullet the editor draws as text, which Reading draws as a list marker: not measured.
        if (!p || hidden(p) || (skip && skip(p)) || p.closest(".cm-lp-bullet, .cm-lp-listmark")) continue;
        const before = seen;
        seen += n.textContent.length;
        // The first letter, after a list's number where the editor shows it as text.
        const from = Math.max(0, skipChars - before);
        if (from >= n.textContent.length || !n.textContent.slice(from).trim()) continue;
        // The words, without the spaces around them or that number, line by line: code's indent,
        // the start of a line in one text node in Reading and of a line of its own in the editor,
        // is not words either.
        const t = n.textContent;
        for (let at = from; at < t.length; ) {
          let end = t.indexOf("\\n", at);
          if (end < 0) end = t.length;
          const piece = t.slice(at, end);
          const first = piece.search(/\\S/);
          if (first >= 0) {
            const r = document.createRange();
            r.setStart(n, at + first);
            r.setEnd(n, at + piece.trimEnd().length);
            rects.push(...r.getClientRects());
          }
          at = end + 1;
        }
        let i = n.textContent.slice(from).search(/[\\p{L}\\p{N}]/u);
        if (i >= 0 && left === Infinity) {
          i += from;
          const one = document.createRange();
          one.setStart(n, i);
          one.setEnd(n, i + 1);
          const lr = one.getBoundingClientRect();
          if (lr.width || lr.height) left = lr.left;
        }
        // Each word on the line it is set on, by where its first letter is.
        const colour = colours ? getComputedStyle(p).color : "";
        for (const m of n.textContent.matchAll(WORD)) {
          if (m.index < from) continue;
          const one = document.createRange();
          one.setStart(n, m.index);
          one.setEnd(n, m.index + 1);
          const lr = one.getClientRects()[0];
          if (!lr || !lr.height) continue;
          const word = m[0].normalize("NFC");
          if (!wrap.length || lr.top >= lineBottom - 2) { wrap.push(word); lineBottom = lr.bottom; }
          else { wrap[wrap.length - 1] += word; lineBottom = Math.max(lineBottom, lr.bottom); }
          if (colours) paint.push(word + " " + colour);
        }
      } else if (/^(img|svg|hr|input|table)$/i.test(n.tagName) && !hidden(n) && !(skip && skip(n))) {
        rects = [n.getBoundingClientRect()];
      } else continue;
      for (const r of rects) {
        if (!r.height) continue;
        top = Math.min(top, r.top); lo = Math.min(lo, r.left); hi = Math.max(hi, r.right);
        bottom = Math.max(bottom, r.bottom);
      }
    }
    if (top === Infinity) {
      const r = el.getBoundingClientRect();
      top = r.top; bottom = r.bottom; lo = r.left; hi = r.right;
    }
    return { top: top + sy, height: bottom - top, width: hi - lo, left: lo - c.left, lines: wrap.length, wrap, paint,
      x: left === Infinity ? null : left - c.left };
  };
  const pseudo = (el, which) => {
    // A code box's language, which the editor draws as a control of its own (codeLang.ts).
    if (which === "::before" && el.matches("pre.code-box")) return "none";
    // A web link's ↗ or icon, which the editor draws as a widget of its own just in front of the
    // link's words, so a mark inside them cannot repeat it (livePreview.ts SiteMark): the link's.
    if (which === "::before" && el.matches(".cm-lp-external") && el.previousElementSibling?.matches(".cm-lp-site"))
      return pseudo(el.previousElementSibling, which);
    const s = getComputedStyle(el, which);
    return s.content === "none" || s.content === "normal" ? "none" : s.content + " " + s.fontSize + " " + s.color;
  };
  const style = (el) => {
    const s = getComputedStyle(el);
    return {
      // The whole stack, so a Chinese fallback that differs is seen too.
      family: s.fontFamily.replace(/["']/g, "").replace(/\\s*,\\s*/g, ", ").trim(),
      size: parseFloat(s.fontSize),
      weight: s.fontWeight,
      style: s.fontStyle,
      lineHeight: s.lineHeight === "normal" ? "normal" : parseFloat(s.lineHeight),
      // A rule's colour is its line's.
      colour: el.tagName === "HR" ? s.borderTopColor : s.color,
      background: s.backgroundColor,
      decoration: s.textDecorationLine,
      letters: s.letterSpacing + " " + s.textTransform,
      // What CSS adds before and after it, such as an external link's arrow, in its size and colour.
      before: pseudo(el, "::before"),
      after: pseudo(el, "::after"),
    };
  };
  const sides = ["Top", "Right", "Bottom", "Left"];
  const corners = (s) => ["TopLeft", "TopRight", "BottomRight", "BottomLeft"].map((d) => s["border" + d + "Radius"]).join(" ");
  const borders = (s) => sides.map((d) => s["border" + d + "Width"] + " " + s["border" + d + "Style"] + " " + s["border" + d + "Color"]).join(", ");
  // The box a block's words sit in: a code block's, a callout's or a quote's background (and
  // whether it has the scroll shadows), padding, borders and corners, side by side.
  const box = (el) => {
    const s = getComputedStyle(el);
    // A list item's indent: Reading's is its list's padding, the editor's its line's. Where the
    // words start is compared as the text's start, not as the line's own padding.
    const indent = el.classList && el.classList.contains("cm-lp-li");
    // A list's guide lines are drawn on the item's line as a background (listGuides.ts): drawing in
    // the indent, not a box the words sit in; Reading draws them as its nested list's border.
    const guides = el.classList && el.classList.contains("cm-lp-guides");
    return [s.backgroundColor, s.backgroundImage === "none" || guides ? "flat" : "shaded",
      "padding " + sides.map((d) => (indent && d === "Left" ? "0px" : s["padding" + d])).join(" "),
      "border " + borders(s), "corners " + corners(s),
    ].join("; ");
  };
  const READING_INLINE = [["link", "a.internal, a.external"], ["missing link", ".link.new-note, .link.broken, .link.blocked"],
       ["code", "code"], ["highlight", "mark:not(.search-hit)"], ["tag", "a.tag"],
       ["maths", ".katex"], ["footnote mark", "a[data-footnote-ref]"],
       ["bold", "strong"], ["italic", "em"], ["struck", "del"]];
  // What the editor draws itself, and what it draws from Reading's HTML inside a line.
  const LIVE_INLINE = [["link", ".cm-lp-link, .cm-lp-wikilink:not(.cm-lp-missing), .cm-lp-drawn-inline :is(a.internal, a.external)"],
       ["missing link", ".cm-lp-missing, .cm-lp-drawn-inline :is(.link.new-note, .link.broken, .link.blocked)"],
       ["code", ".cm-lp-code"], ["highlight", ".cm-lp-highlight"], ["tag", ".cm-lp-tag"],
       ["maths", ".cm-lp-math .katex, .cm-lp-drawn-inline .katex"], ["footnote mark", ".cm-lp-footnote-ref"],
       ["bold", ".cm-lp-strong"], ["italic", ".cm-lp-em"], ["struck", ".cm-lp-strike"]];
  const inlines = (el, skip, kinds) => {
    const out = [];
    for (const [kind, sel] of kinds)
      for (const e of el.querySelectorAll(sel)) {
        if (hidden(e) || (skip && skip(e))) continue;
        if (kind === "code" && e.closest("pre")) continue;
        // A link with no words draws nothing.
        if (/link/.test(kind) && !e.textContent.trim() && !e.querySelector("img, svg")) continue;
        if (kind === "maths" && e.closest(".katex-display, .cm-lp-math-block")) continue;
        // A mark the editor split into pieces is one element: its outermost piece.
        if (e.parentElement && e.parentElement.closest(sel) && el.contains(e.parentElement.closest(sel))) continue;
        const r = e.getBoundingClientRect();
        const s = getComputedStyle(e);
        out.push({ kind, text: strip(words(e)), height: r.height,
          padding: sides.map((d) => s["padding" + d]).join(" "),
          border: borders(s), radius: corners(s), ...style(e) });
      }
    return out;
  };
  const rangeOf = (el) => {
    const v = el.getAttribute("data-range");
    const m = v && /^(\\d+)-(\\d+)$/.exec(v);
    return m ? [Number(m[1]), Number(m[2])] : null;
  };

  // Reading's blocks inside a container: the page, or a block Live Preview drew from Reading's HTML.
  const readingBlocks = (container) => {
    const SEL = "p, h1, h2, h3, h4, h5, h6, pre, table, hr, li, .callout-title, .katex-display, " +
      ".embed, .file-embed, .remote-image, .embed-missing, .note-warning, summary, " +
      // With code, pictures and maths on, Pompom's own figure for a picture alone or a row.
      ".picture-figure, .picture-row, .picture-line, .picture-lines, [data-range]";
    const isWhole = (el) => el.hasAttribute("data-range") && whole.includes(el.getAttribute("data-range"));
    const blocks = [];
    const ordinals = new Map();
    for (const el of container.querySelectorAll(SEL)) {
      if (hidden(el)) continue;
      // Raw HTML is measured whole: what is inside it, not by itself.
      if (el.parentElement && el.parentElement.closest("[data-range]") && [...whole].some((r) => {
        const h = el.parentElement.closest('[data-range="' + r + '"]');
        return h && container.contains(h);
      })) continue;
      // A paragraph that holds a note embedded among its words is set as a div: its own words are
      // a paragraph, and the embed a block of its own below them.
      const among = el.tagName === "DIV" && el.matches("[data-range]") && el.querySelector(":scope > .embed") &&
        strip(words(el, (p) => !!p.closest(".embed")));
      if (!among && el.matches("[data-range]") && !isWhole(el) && !el.matches(SEL.replace(", [data-range]", ""))) continue;
      // Inside a block already counted: a table's cells, a code block's lines, maths, an embed.
      const outer = el.parentElement && el.parentElement.closest("pre, table, .katex-display, .embed, " +
        ".file-embed, .remote-image, .embed-missing, .note-warning, .callout-title, p, summary, " +
        // Pompom's lines of pictures and words, one paragraph: measured whole.
        ".picture-lines");
      if (outer && container.contains(outer)) continue;
      // A list item made of paragraphs is measured by its paragraphs.
      if (el.tagName === "LI" && [...el.children].some((k) => /^(P|PRE|TABLE|BLOCKQUOTE|DIV)$/.test(k.tagName))) continue;
      // A list item's own words: not those of the lists inside it.
      const nested = el.tagName === "LI"
        ? (p) => { const l = p.closest("ul, ol"); return !!l && l !== el.parentElement && el.contains(l); }
        : among ? (p) => !!p.closest(".embed") : null;
      const quote = el.closest("blockquote");
      const callout = el.closest(".callout");
      const item = el.tagName === "LI" ? el : el.parentElement && el.parentElement.tagName === "LI" ? el.parentElement : null;
      let kind;
      if (isWhole(el)) kind = "html";
      else if (el.closest(".footnotes")) kind = "footnote";
      else if (el.matches(".embed, .file-embed, .remote-image, .embed-missing")) kind = "embed";
      else if (/^H[1-6]$/.test(el.tagName)) kind = "heading " + el.tagName[1];
      else if (el.tagName === "PRE") kind = el.classList.contains("mermaid") ? "diagram" : "code block";
      else if (el.tagName === "TABLE") kind = "table";
      else if (el.tagName === "HR") kind = "rule";
      else if (el.matches(".katex-display")) kind = "maths block";
      else if (el.matches(".callout-title")) kind = "callout title";
      else if (el.matches(".note-warning")) kind = "warning";
      else if (item && (el === item || el.tagName === "P"))
        kind = item.querySelector(":scope > input[type=checkbox], :scope > p > input[type=checkbox]") ? "task"
          : item.parentElement.tagName === "OL" ? "numbered item" : "list item";
      else if (el.tagName === "P" && !strip(words(el)) && el.querySelector("img")) kind = "picture";
      // With code, pictures and maths on, a picture alone or a row is Pompom's own figure.
      else if (el.matches(".picture-figure, .picture-row, .picture-line, .picture-lines")) kind = "picture";
      else kind = "paragraph";
      if (callout && kind !== "callout title") kind = "callout " + kind;
      else if (quote && !callout) kind = "quote " + kind;
      // How deep in lists it sits, for the rhythm inventory.
      let depth = 0;
      for (let a = el.parentElement; a && a !== container; a = a.parentElement) if (a.tagName === "LI") depth++;
      // Where its markdown is: its own range, or that of the block it is part of.
      const holder = el.hasAttribute("data-range") ? el : el.closest("[data-range]");
      const range = holder ? rangeOf(holder) : null;
      const key = range ? range.join("-") : "";
      const ordinal = ordinals.get(key) || 0;
      ordinals.set(key, ordinal + 1);
      // An embed is matched by the name it shows, and measured whole, with what it embeds.
      const source = el.matches(".embed") ? el.querySelector(".embed-source") : null;
      blocks.push({ kind, depth, range, own: holder === el, ordinal,
        text: strip(words(source || el, nested)), ...extent(el, nested, 0, el.tagName === "PRE"),
        hasRule: el.tagName === "HR", hasPicture: !!el.querySelector("img") || el.tagName === "IMG",
        embedsNote: !among && !!el.querySelector(".embed-body"),
        box: box(el.closest("pre, .callout, blockquote") || el),
        ...style(el), inline: source || kind === "html" ? [] : inlines(el, nested, READING_INLINE) });
    }
    return blocks;
  };

  if (mode === "reading") {
    // Every range on the page, and the ranges of what the page hides (the repeated title).
    const ranges = [...root.querySelectorAll("[data-range]")].map((e) => ({ range: rangeOf(e), hidden: hidden(e) }));
    return { blocks: readingBlocks(root), start: root.getBoundingClientRect().top + sy, ranges };
  }
  const units = [];
  for (const el of root.children) {
    // The editor's stand-ins for lines out of view: measured when they are in view instead.
    if (hidden(el) || el.classList.contains("cm-gap")) continue;
    // Where the line or widget starts in the note's text, as the editor keeps it on its element.
    const pos = el.cmTile && typeof el.cmTile.posAtStart === "number" ? el.cmTile.posAtStart : null;
    // A block drawn from Reading's HTML: measured inside, as Reading is.
    // (A line is a line even with something drawn in it, a missing embed in its paragraph.)
    if (el.classList.contains("cm-lp-drawn") && el.querySelector("[data-range]")) {
      for (const b of readingBlocks(el)) units.push({ ...b, pos, cls: el.className, drawn: true });
      continue;
    }
    const probe = el.querySelector(".cm-lp-table, .cm-lp-hr") || el;
    // A note embedded among the line's words: a block of its own, measured inside, as Reading's.
    const embedded = [...el.querySelectorAll(".cm-lp-drawn-inline")].filter((d) => d.querySelector(":scope > .embed"));
    const among = embedded.length ? (p) => embedded.some((d) => d.contains(p)) : null;
    const all = words(el, among);
    // A numbered list's number is text in the editor and a marker in Reading: not its words.
    const number = el.matches(".cm-lp-h, .cm-lp-codeblock") ? null : /^\\s*\\d{1,9}[.)]\\s+/.exec(all);
    const code = el.classList.contains("cm-lp-codeblock");
    units.push({ pos, cls: el.className, text: strip(number ? all.slice(number[0].length) : all),
      blank: !all.trim() && !el.querySelector("img, hr, input, svg, table"),
      ...extent(el, among, number ? number[0].length : 0, code), hasRule: !!el.querySelector("hr"), hasPicture: !!el.querySelector("img"),
      embedsNote: !!el.querySelector("[class*=cm-lp-embed]"),
      box: box(el.querySelector(".cm-lp-table, .cm-lp-hr") || el), ...style(probe), inline: inlines(el, among, LIVE_INLINE) });
    for (const d of embedded)
      for (const b of readingBlocks(d)) units.push({ ...b, pos: Number(d.dataset.from), cls: d.className, drawn: true });
  }
  // The text starts below the properties line, which only Live Preview shows (by design).
  const props = root.querySelector(".cm-lp-properties");
  return { blocks: units,
    start: props ? props.getBoundingClientRect().bottom + sy : root.getBoundingClientRect().top + sy };
})`;

interface Inline {
  kind: string;
  text: string;
  height: number;
  padding: string;
  border: string;
  radius: string;
  family: string;
  size: number;
  weight: string;
  style: string;
  colour: string;
  background: string;
  decoration: string;
  letters: string;
  before: string;
  after: string;
}
interface Measured {
  /** Live Preview only: where the line or drawn block starts in the note's text. */
  pos?: number | null;
  /** Live Preview only: measured inside a block drawn from Reading's HTML. */
  drawn?: boolean;
  /** Where its markdown is, in the editor's positions: its own, or its block's (`own` false). */
  range?: [number, number] | null;
  own?: boolean;
  /** Among the blocks with the same range, which one. */
  ordinal?: number;
  box: string;
  letters: string;
  before: string;
  after: string;
  lines: number;
  /** The words on each line it is set on. */
  wrap: string[];
  /** For code: each word and its colour. */
  paint: string[];
  kind?: string;
  /** Reading only: how many list items it sits in. */
  depth?: number;
  cls?: string;
  blank?: boolean;
  text: string;
  top: number;
  height: number;
  width: number;
  /** Where its leftmost line starts, from the card's left. */
  left?: number;
  x: number | null;
  hasRule: boolean;
  hasPicture: boolean;
  embedsNote: boolean;
  family: string;
  size: number;
  weight: string;
  style: string;
  lineHeight: number | "normal";
  colour: string;
  background: string;
  decoration: string;
  inline: Inline[];
}
interface Page1 {
  blocks: Measured[];
  start: number;
  /** Reading only: every range on the page, and whether it is hidden. */
  ranges?: { range: [number, number] | null; hidden: boolean }[];
}

/** The render map, as the note command gives it to the app. */
interface MapBlock {
  kind: string;
  from: number;
  to: number;
  html?: string;
}

async function settle(page: Page) {
  await page.evaluate("document.fonts.ready");
  // The hidden print copy draws its diagrams only after 2 s with no typing and an idle moment
  // (printCopy.ts, drawCopy), so its undrawn ones are left out: they are never measured here.
  await expect
    .poll(() =>
      page.evaluate(
        `[...document.images].every((i) => i.complete) && ![...document.querySelectorAll("pre.mermaid:not([data-processed])")].some((n) => !n.closest(".print-copy"))`,
      ),
    )
    .toBe(true);
  // Every picture that was asked for arrived: a broken one would be measured as nothing.
  const broken = await page.evaluate(
    `[...document.images].filter((i) => i.getAttribute("src") && !i.naturalWidth).map((i) => i.getAttribute("src"))`,
  );
  expect(broken, "pictures that did not load").toEqual([]);
  // And the layout has stopped moving: the same height over two frames, or the page fails.
  let last = -1;
  for (let i = 0; ; i++) {
    const h = (await page.evaluate(
      "new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r(document.scrollingElement.scrollHeight))))",
    )) as number;
    if (h === last) return;
    if (i >= 40) throw new Error("the page kept changing height");
    last = h;
    await page.waitForTimeout(50);
  }
}

/** The window's height while Live Preview is measured: a laptop screen's. */
const WINDOW = 900;

/**
 * The note measured in one mode, until two measures in a row agree in full. Reading is measured in
 * one go, in a window as tall as the note. Live Preview is measured as it is read, a window's
 * height at a time: the editor draws its marks only for the part of the note in the window, so
 * each line is measured while it is in view (an editor in a very tall window was seen to leave
 * lines far down undrawn). A first pass down the note lets the editor learn every line's real
 * height, so the second pass's positions are final.
 */
async function measureMode(page: Page, mode: "reading" | "live", width: number, whole: string[]) {
  await page.setViewportSize({ width, height: WINDOW });
  // Reading has gone (docs/one-page-plan.md, step 7): the server's render, as every server render of
  // the note is set (peeks, hover cards, versions, the printout), is shown in the note's place for
  // this test alone, and held to the note at rest.
  await page.evaluate(`window.pompomShowRender?.(${mode === "reading"})`);
  await page.locator(mode === "reading" ? ".note-body" : ".live-editor .cm-content").waitFor();
  // A tall picture is capped at about 70% of the window's height (rule 17): held to the laptop's
  // window in both modes, though Reading is measured in a window as tall as the note.
  await page.evaluate(
    `document.documentElement.style.setProperty("--picture-most", "${Math.round(0.7 * WINDOW)}px")`,
  );
  // No focus in the editor: the note as it opens to be read.
  if (mode === "live") await page.evaluate("document.activeElement?.blur()");
  await settle(page);
  const once =
    mode === "reading" ? () => measureReading(page, width, whole) : () => measureLive(page, whole);
  let last = JSON.stringify(await once());
  for (let i = 0; i < 6; i++) {
    const next = await once();
    const sign = JSON.stringify(next);
    if (sign === last) return next;
    last = sign;
  }
  throw new Error(`${mode}: the page kept changing`);
}

async function measureReading(page: Page, width: number, whole: string[]): Promise<Page1 | null> {
  for (let i = 0; i < 4; i++) {
    const h = (await page.evaluate("document.scrollingElement.scrollHeight")) as number;
    const want = Math.min(h + 200, 30000);
    if (page.viewportSize()?.height === want) break;
    await page.setViewportSize({ width, height: want });
    await settle(page);
  }
  const tall = (await page.evaluate("document.scrollingElement.scrollHeight")) as number;
  expect(tall, "the note fits in one tall window").toBeLessThanOrEqual(30000);
  await page.evaluate("window.scrollTo(0, 0)");
  await page.waitForTimeout(100);
  const measured = (await page.evaluate(
    `${MEASURE}("reading", ${JSON.stringify(whole)})`,
  )) as Page1 | null;
  await page.setViewportSize({ width, height: WINDOW });
  return measured;
}

async function measureLive(page: Page, whole: string[]): Promise<Page1 | null> {
  // Every unit up to WINDOW - step tall is wholly in at least one window.
  const step = 400;
  const height = () => page.evaluate("document.scrollingElement.scrollHeight") as Promise<number>;
  const at = async (y: number) => {
    await page.evaluate(`window.scrollTo(0, ${y})`);
    await page.waitForTimeout(80);
    await settle(page);
  };
  // First pass: every line seen once, so the editor knows the real heights.
  for (let y = 0; y < (await height()); y += step) await at(y);
  // Second pass: each unit kept from the first window that shows the whole of it (or its top,
  // for one taller than the window), by where it is in the note.
  const units = new Map<string, Measured>();
  let start = 0;
  for (let y = 0; y < (await height()); y += step) {
    await at(y);
    const shown = (await page.evaluate(
      `${MEASURE}("live", ${JSON.stringify(whole)})`,
    )) as Page1 | null;
    if (!shown) return null;
    if (y === 0) start = shown.start;
    const top = (await page.evaluate("window.scrollY")) as number;
    for (const u of shown.blocks) {
      const inView = u.top >= top && (u.top + u.height <= top + WINDOW || u.height > WINDOW - step);
      // By where it starts in the note's text: the same line, whichever window it was seen in.
      expect(u.pos, "the editor's position of a line").not.toBeNull();
      // A gap or other widget drawn before a line starts where the line does: told apart by kind.
      const key = `${u.pos}:${u.cls ?? ""}:${u.range?.join("-") ?? ""}:${u.ordinal ?? ""}`;
      if (inView && !units.has(key)) units.set(key, u);
    }
  }
  await at(0);
  const blocks = [...units.values()].sort(
    (a, b) => (a.pos ?? 0) - (b.pos ?? 0) || (a.top ?? 0) - (b.top ?? 0),
  );
  return { blocks, start };
}

/** What a line only Live Preview shows is, from the editor's classes. */
function liveKind(u: Measured): string {
  if (u.drawn) return u.kind ?? "line";
  const c = u.cls ?? "";
  const h = /cm-lp-h(\d)/.exec(c);
  if (/cm-lp-fence/.test(c)) return "code fence";
  if (h) return `heading ${h[1]}`;
  if (/cm-lp-codeblock/.test(c)) return "code block";
  if (/cm-lp-quote/.test(c)) return "quote";
  if (/cm-lp-table/.test(c)) return "table";
  if (/cm-lp-math-block/.test(c)) return "maths block";
  return "line";
}

/** Lines that differ by design (the plan's "What may differ"): the properties line. */
const BY_DESIGN = /cm-lp-props|cm-lp-properties/;

/** A fence line, which the editor shows as the code box's edge, never as words. */
const FENCE = /cm-lp-fence/;

/**
 * Pair Reading's blocks with Live Preview's units by where their markdown is. A block Live Preview
 * drew from Reading's HTML is paired with the same block inside it (the same range, the same one of
 * that range). Otherwise each line goes to the smallest of Reading's blocks whose range it overlaps;
 * where several blocks share one range (the paragraphs of raw HTML), by their words, in order.
 * Returns, for each of Reading's blocks, the units that show it.
 */
function pair(reading: Measured[], units: Measured[], docLength: number): Map<number, number[]> {
  const out = new Map<number, number[]>();
  const add = (i: number, j: number) => out.set(i, [...(out.get(i) ?? []), j]);
  // Drawn blocks: by range and ordinal.
  const drawnAt = new Map<string, number>();
  units.forEach((u, j) => {
    if (u.drawn && u.range) drawnAt.set(`${u.range.join("-")}#${u.ordinal ?? 0}`, j);
  });
  const lineOf = new Map<number, number>();
  reading.forEach((r, i) => {
    if (!r.range) return;
    const j = drawnAt.get(`${r.range.join("-")}#${r.ordinal ?? 0}`);
    if (j !== undefined) {
      add(i, j);
      lineOf.set(j, i);
    }
  });
  // Lines: where each starts and ends in the text.
  const lines = units
    .map((u, j) => ({ u, j }))
    .filter((x) => !x.u.drawn && typeof x.u.pos === "number" && !/cm-lp-gap/.test(x.u.cls ?? ""));
  lines.forEach(({ u, j }, k) => {
    const from = u.pos as number;
    const to = Math.max(from, ((lines[k + 1]?.u.pos as number | undefined) ?? docLength + 1) - 1);
    let best = -1;
    let size = Infinity;
    const shared: number[] = [];
    reading.forEach((r, i) => {
      if (
        !r.range ||
        (out.has(i) && reading[i]?.range && drawnAt.has(`${r.range.join("-")}#${r.ordinal ?? 0}`))
      )
        return;
      const [a, b] = r.range;
      // Overlapping, or an empty block on this line.
      if (!(from < b && to >= a) && !(a === b && a >= from && a <= to)) return;
      const s = b - a;
      if (s < size) {
        size = s;
        best = i;
        shared.length = 0;
        shared.push(i);
      } else if (s === size && reading[best]?.range?.[0] === a) shared.push(i);
    });
    if (best < 0) return;
    // One block for this range: the line is its. Several (they share a range): the first whose
    // words this line's words start or continue, else the last one given a line.
    let pick = best;
    if (shared.length > 1) {
      const text = u.text;
      pick =
        shared.find((i) => {
          const done = (out.get(i) ?? []).map((x) => units[x]?.text ?? "").join("");
          const want = reading[i]?.text ?? "";
          return text && want.startsWith(done + text);
        }) ??
        shared.filter((i) => out.has(i)).pop() ??
        best;
    }
    add(pick, j);
    lineOf.set(j, pick);
  });
  return out;
}

/** Compare one note's two modes; the differences beyond the tolerances. */
function compare(
  note: string,
  reading: Page1,
  live: Page1,
  variant: Variant,
  doc: string,
  map: MapBlock[],
) {
  const out: Difference[] = [];
  const lineAt = (pos: number) => doc.slice(0, pos).split("\n").length;
  const diff = (
    at: number | undefined,
    kind: string,
    property: string,
    detail: string,
    by?: number,
  ) =>
    out.push({
      note,
      ...(at === undefined ? {} : { line: lineAt(at) }),
      kind,
      property,
      detail,
      ...(by === undefined ? {} : { by }),
    });
  const near = (a: number, b: number, t: number) => Math.abs(a - b) <= t;
  const units = live.blocks.filter((u) => !BY_DESIGN.test(u.cls ?? ""));
  const pairs = pair(reading.blocks, units, doc.length);
  const counts = compared[variant];
  const spans: { i: number; r: Measured; units: number[]; top: number; height: number }[] = [];
  // Every block of the source that Reading shows was measured: each range in the map is measured,
  // or holds a measured block, or is held by one.
  const measured = reading.blocks.filter((r) => r.range).map((r) => r.range as [number, number]);
  const hiddenRanges = new Set(
    (reading.ranges ?? []).filter((x) => x.hidden && x.range).map((x) => x.range?.join("-")),
  );
  for (const b of map) {
    if (["definition", "list", "blockquote", "inlineHtml"].includes(b.kind)) continue;
    if (hiddenRanges.has(`${b.from}-${b.to}`)) continue;
    // Raw HTML the sanitiser emptied (a script, a style, a comment): Reading has nothing of it on
    // the page, and Live Preview must show nothing there either, which its words would tell.
    if (
      b.kind === "html" &&
      b.html !== undefined &&
      !b.html.trim() &&
      !(reading.ranges ?? []).some((x) => x.range?.join("-") === `${b.from}-${b.to}` && !x.hidden)
    ) {
      const shown = units.filter(
        (u) => typeof u.pos === "number" && u.pos >= b.from && u.pos < b.to,
      );
      for (const u of shown)
        if (u.text) diff(b.from, b.kind, "shown only in Live Preview", u.text.slice(0, 30));
      continue;
    }
    const covered = measured.some(
      ([a, z]) => (a >= b.from && z <= b.to) || (b.from >= a && b.to <= z),
    );
    if (!covered) diff(b.from, b.kind, "not measured", doc.slice(b.from, b.from + 30));
  }
  reading.blocks.forEach((r, i) => {
    const kind = r.kind as string;
    const at = r.range?.[0];
    counts[kind] = (counts[kind] ?? 0) + 1;
    const shownBy = pairs.get(i) ?? [];
    if (!shownBy.length) {
      diff(at, kind, "not drawn in Live Preview", r.text.slice(0, 30) || "(no words)");
      return;
    }
    const all = shownBy.map((j) => units[j] as Measured);
    // Its text: without blank lines and a code block's fences, which are not words.
    const textUnits = all.filter((u) => !u.blank && !FENCE.test(u.cls ?? ""));
    const shown = textUnits.length ? textUnits : [all[0] as Measured];
    const words = textUnits.map((u) => u.text).join("");
    if (words !== r.text)
      diff(
        at,
        kind,
        r.text && words.includes(r.text) ? "shows marks Reading hides" : "words differ",
        `${r.text.slice(0, 40)} / ${words.slice(0, 40)}`,
      );
    for (const u of all)
      if (FENCE.test(u.cls ?? "") && u.text)
        diff(u.pos ?? at, "code fence", "shown only in Live Preview", u.text.slice(0, 30));
    const top = Math.min(...shown.map((u) => u.top));
    const height = Math.max(...shown.map((u) => u.top + u.height)) - top;
    spans.push({ i, r, units: shownBy, top, height });
    const l = shown[0] as Measured;
    if (r.embedsNote && !all.some((u) => u.embedsNote))
      diff(at, kind, "content not drawn in Live Preview", r.text.slice(0, 30));
    // Type and colour of the block; a picture's only words are its caption, compared by the picture
    // piece's own test below.
    const wordless = kind === "picture";
    if (!wordless && l.family !== r.family) diff(at, kind, "font", `${r.family} / ${l.family}`);
    if (!wordless && !near(l.size, r.size, TOLERANCE.size))
      diff(at, kind, "size", `${r.size} / ${l.size}`, l.size - r.size);
    if (!wordless && l.weight !== r.weight) diff(at, kind, "weight", `${r.weight} / ${l.weight}`);
    if (!wordless && l.style !== r.style) diff(at, kind, "style", `${r.style} / ${l.style}`);
    if (
      !wordless &&
      (l.lineHeight === "normal" || r.lineHeight === "normal"
        ? l.lineHeight !== r.lineHeight
        : !near(l.lineHeight, r.lineHeight, TOLERANCE.lineHeight))
    )
      diff(
        at,
        kind,
        "line height",
        `${r.lineHeight} / ${l.lineHeight}`,
        typeof l.lineHeight === "number" && typeof r.lineHeight === "number"
          ? l.lineHeight - r.lineHeight
          : undefined,
      );
    if (l.colour !== r.colour) diff(at, kind, "colour", `${r.colour} / ${l.colour}`);
    if (l.letters !== r.letters) diff(at, kind, "letter spacing", `${r.letters} / ${l.letters}`);
    if (boxed(l.box, kind) !== boxed(r.box, kind)) diff(at, kind, "box", `${r.box} / ${l.box}`);
    if (l.before !== r.before || l.after !== r.after)
      diff(at, kind, "added marks", `${r.before} ${r.after} / ${l.before} ${l.after}`);
    if (r.x !== null && l.x !== null && !near(l.x, r.x, TOLERANCE.x))
      diff(at, kind, "text start", `${r.x.toFixed(1)} / ${l.x.toFixed(1)}`, l.x - r.x);
    if (!near(height, r.height, TOLERANCE.height))
      diff(at, kind, "height", `${r.height.toFixed(1)} / ${height.toFixed(1)}`, height - r.height);
    // Where the words wrap: the same words on each line, which height and width alone could miss.
    const wrap = shown.flatMap((u) => u.wrap);
    if (r.text && wrap.join("\n") !== r.wrap.join("\n")) {
      const k = r.wrap.findIndex((w, n) => wrap[n] !== w);
      const n = k < 0 ? r.wrap.length : k;
      diff(
        at,
        kind,
        "line breaks",
        `${r.wrap.length} lines / ${wrap.length}; line ${n + 1}: ${(r.wrap[n] ?? "").slice(0, 24)} / ${(wrap[n] ?? "").slice(0, 24)}`,
        wrap.length - r.wrap.length,
      );
    }
    // The measure: as wide a set of lines, or as wide a picture or table, from the leftmost of its
    // lines to the rightmost (code indented on its second line is wider than either line alone).
    const width =
      Math.max(...shown.map((u) => (u.left ?? 0) + u.width)) -
      Math.min(...shown.map((u) => u.left ?? 0));
    // An item with no words has no measure to compare, only the box its indent sits in.
    // One space of the block's own type: a heading's is wider than the text's, and code's (a
    // monospaced space at 0.8em) wider still, where a line breaks inside inline code.
    const space = Math.max(
      TOLERANCE.width,
      0.3 * r.size,
      r.inline.some((e) => e.kind === "code") ? 0.6 * 0.8 * r.size + 0.5 : 0,
    );
    if ((r.text || r.hasPicture || r.hasRule) && !near(width, r.width, space))
      diff(at, kind, "width", `${r.width.toFixed(1)} / ${width.toFixed(1)}`, width - r.width);
    // Code: each word in the same colour.
    if (r.paint.length) {
      const paint = shown.flatMap((u) => u.paint);
      const k = r.paint.findIndex((p, n) => paint[n] !== p);
      if (k >= 0 || paint.length !== r.paint.length)
        diff(at, kind, "syntax colours", `${r.paint[k] ?? "(end)"} / ${paint[k] ?? "(end)"}`);
    }
    // Inline elements: each of Reading's, against the first of Live Preview's of its kind and words.
    const liveInline = all.flatMap((u) => u.inline);
    const taken = new Set<number>();
    for (const e of r.inline) {
      const k = liveInline.findIndex(
        (o, n) =>
          !taken.has(n) &&
          o.kind === e.kind &&
          (o.text === e.text || o.text.includes(e.text) || e.text.includes(o.text)),
      );
      const what = `${kind} > ${e.kind}`;
      if (k < 0) {
        diff(at, what, "not drawn in Live Preview", e.text.slice(0, 20));
        continue;
      }
      taken.add(k);
      const o = liveInline[k] as Inline;
      if (o.family !== e.family) diff(at, what, "font", `${e.family} / ${o.family}`);
      if (!near(o.size, e.size, TOLERANCE.size)) diff(at, what, "size", `${e.size} / ${o.size}`);
      if (o.weight !== e.weight) diff(at, what, "weight", `${e.weight} / ${o.weight}`);
      if (o.style !== e.style) diff(at, what, "style", `${e.style} / ${o.style}`);
      if (o.colour !== e.colour) diff(at, what, "colour", `${e.colour} / ${o.colour}`);
      if (o.background !== e.background)
        diff(at, what, "background", `${e.background} / ${o.background}`);
      if (o.decoration !== e.decoration)
        diff(at, what, "underline", `${e.decoration} / ${o.decoration}`);
      if (o.padding !== e.padding) diff(at, what, "padding", `${e.padding} / ${o.padding}`);
      if (o.border !== e.border) diff(at, what, "border", `${e.border} / ${o.border}`);
      if (o.radius !== e.radius) diff(at, what, "corners", `${e.radius} / ${o.radius}`);
      if (o.before !== e.before) diff(at, what, "added mark before", `${e.before} / ${o.before}`);
      // A box's height shows only where it has a ground or a border to show it by.
      const seen = (x: Inline) =>
        !/rgba\(0, 0, 0, 0\)|transparent/.test(x.background) ||
        x.border
          .split(" ")
          .filter((t) => /px$/.test(t))
          .some((t) => Number.parseFloat(t) > 0);
      if ((seen(o) || seen(e)) && !near(o.height, e.height, TOLERANCE.inlineHeight))
        diff(at, what, "box height", `${e.height.toFixed(1)} / ${o.height.toFixed(1)}`);
      // What CSS adds after it, such as an external link's arrow.
      if (o.after !== e.after) diff(at, what, "added mark", `${e.after} / ${o.after}`);
    }
    // And the other way: an inline element only Live Preview draws.
    liveInline.forEach((o, n) => {
      if (!taken.has(n))
        diff(at, `${kind} > ${o.kind}`, "shown only in Live Preview", o.text.slice(0, 20));
    });
  });
  // Where each unit is in the page, in order.
  const order = units.map((_, j) => j);
  const firstUnit = (s: (typeof spans)[number]) => Math.min(...s.units);
  const lastUnit = (s: (typeof spans)[number]) => Math.max(...s.units);
  // A footnote's definition sits where it is written in Live Preview, by design: the room it takes
  // there, its own lines and the gap after it up to the next line, is not counted against the
  // blocks around it. A run of definitions is taken out as one.
  const notes = spans.filter((s) => s.r.kind === "footnote");
  const displaced = (afterUnit: number, beforeUnit: number) =>
    notes
      .filter((s) => firstUnit(s) > afterUnit && lastUnit(s) < beforeUnit)
      .reduce((sum, s) => {
        const start = units[firstUnit(s)] as Measured;
        const next = order.find((j) => j > lastUnit(s) && !s.units.includes(j));
        const end = next === undefined ? start.top + start.height : (units[next] as Measured).top;
        return sum + end - start.top;
      }, 0);
  // The room above each block: from the end of the block before it to its own first line.
  const flow = spans.filter((s) => s.r.kind !== "footnote").sort((a, b) => a.i - b.i);
  const first = flow[0];
  if (first) {
    const inLive = first.top - live.start - displaced(-1, firstUnit(first));
    const inReading = first.r.top - reading.start;
    if (!near(inLive, inReading, TOLERANCE.space))
      diff(
        undefined,
        "note start",
        "space above",
        `${inReading.toFixed(1)} / ${inLive.toFixed(1)}`,
        inLive - inReading,
      );
  }
  for (let k = 1; k < flow.length; k++) {
    const a = flow[k - 1] as (typeof flow)[number];
    const b = flow[k] as (typeof flow)[number];
    const inReading = b.r.top - (a.r.top + a.r.height);
    const inLive = b.top - (a.top + a.height) - displaced(lastUnit(a), firstUnit(b));
    if (!near(inLive, inReading, TOLERANCE.space))
      diff(
        b.r.range?.[0],
        b.r.kind as string,
        "space above",
        `after ${a.r.kind}: ${inReading.toFixed(1)} / ${inLive.toFixed(1)}`,
        inLive - inReading,
      );
  }
  // What only Live Preview shows, other than what differs by design: each run of lines of one
  // kind, once.
  const used = new Set([...pairs.values()].flat());
  let run = "";
  units.forEach((u, j) => {
    if (used.has(j) || u.blank) {
      if (!u.blank) run = "";
      return;
    }
    const kind = liveKind(u);
    if (kind !== run)
      diff(u.pos ?? undefined, kind, "shown only in Live Preview", u.text.slice(0, 30));
    run = kind;
  });
  const last = flow[flow.length - 1];
  // How far the end of the last block is from where Reading has it.
  const drift =
    first && last
      ? last.top +
        last.height -
        first.top -
        displaced(lastUnit(first), firstUnit(last)) -
        (last.r.top + last.r.height - first.r.top)
      : 0;
  if (Math.abs(drift) > TOLERANCE.drift)
    diff(undefined, "note end", "drift", `${drift.toFixed(1)} px by ${last?.r.kind}`, drift);
  return { differences: out, drift };
}

const drifts = perVariant<Record<string, number>>(() => ({}));

/** The note's text as the editor holds it (packages/core/src/render/positions.ts). */
const editorText = (raw: string) =>
  raw.includes("\r\n") && !/(^|[^\r])\n/.test(raw) ? raw.replace(/\r\n/g, "\n") : raw;

async function check(note: string, variant: Variant) {
  const { width, dark } = VARIANTS[variant];
  const context = await browser.newContext({
    viewport: { width, height: 900 },
    reducedMotion: "reduce",
    deviceScaleFactor: 1,
    colorScheme: dark ? "dark" : "light",
  });
  // Each page starts in editing: a Reading choice is kept in the browser and would carry over.
  await context.addInitScript(() => {
    try {
      localStorage.removeItem("pompom.mode");
    } catch {
      // A page with no storage: nothing to clear.
    }
  });
  const page = await context.newPage();
  // A date's countdown in a table is the screen's own, never in the render or the printout
  // (docs/table-editor-plan.md, "Dates in tables"), and changes with the day the suite runs: left
  // out of what is compared.
  // So are a smart table's kinds (docs/smart-table-plan.md, Tests): chips, bars, ticks, copy buttons.
  await page.addInitScript(() => {
    (globalThis as { __pompomPlainTables?: boolean }).__pompomPlainTables = true;
    document.addEventListener("DOMContentLoaded", () => {
      const s = document.createElement("style");
      s.textContent = "td.cm-table-date::after { content: none !important; }";
      document.head.append(s);
    });
  });
  try {
    await page.goto(server.signInUrl());
    // The render map, as the page receives it with the note: this note's own answer, since Today,
    // where signing in lands, makes and asks for the day's note meanwhile (15 December 2026).
    const mine = (r: Response) =>
      /\/api\/render$/.test(r.url()) && r.request().postDataJSON()?.note === note;
    const rendered = page.waitForResponse(mine);
    await page.evaluate(() => localStorage.removeItem("pompom.mode"));
    await page.goto(`${server.url}/#/note/${note.split("/").map(encodeURIComponent).join("/")}`);
    // The browser lets an answer go when the page loads again before it is read: the first note of
    // a run, five times on 17 and 18 December 2026. Asked for once more, and no more than that.
    const answer: { blocks?: MapBlock[] } = await (await rendered).json().catch(async (e) => {
      if (!/No data found for resource/.test(String(e))) throw e;
      // Read as it comes, so an answer the reload itself lets go is passed over for the next.
      let body: { blocks?: MapBlock[] } | undefined;
      const again = page.waitForResponse(async (r) => {
        if (mine(r)) body = await r.json().catch(() => undefined);
        return body !== undefined;
      });
      await page.reload();
      await again;
      return body;
    });
    const map = answer.blocks ?? [];
    const whole = map.filter((b) => b.kind === "html").map((b) => `${b.from}-${b.to}`);
    await page.locator(".live-editor .cm-content").waitFor();
    const reading = await measureMode(page, "reading", width, whole);
    // Today's daily note is measured where it is written: on its day's page, as Today shows it.
    if (variant === "1280 today") {
      await page.goto(`${server.url}/#/day/2026-10-09`);
      await page.locator(".live-editor .cm-content:visible").first().waitFor();
    }
    const live = await measureMode(page, "live", width, whole);
    expect(reading, "Reading drawn").not.toBeNull();
    expect(live, "Live Preview drawn").not.toBeNull();
    if (variant === "1280 light") inventory(note, reading as Page1);
    const doc = editorText(readFileSync(join(vault, note), "utf8"));
    const { differences, drift } = compare(
      note,
      reading as Page1,
      live as Page1,
      variant,
      doc,
      map,
    );
    found[variant].push(...differences);
    drifts[variant][note] = drift;
    if (process.env.CONSISTENCY_DUMP)
      writeFileSync(
        join(process.env.CONSISTENCY_DUMP, `${variant}-${note.replace(/\W+/g, "_")}.json`),
        JSON.stringify({ reading, live, differences }, null, 1),
      );
  } finally {
    await context.close();
  }
}

/**
 * The rhythm inventory (the plan's "One shared rhythm"): the room Reading puts between each pair of
 * neighbouring kinds of block, at each depth of list, as measured, with the notes it was seen in.
 * Printed with the 1280 px light summary when CONSISTENCY_INVENTORY is set.
 */
const rhythm = new Map<string, Map<number, Set<string>>>();
function inventory(note: string, reading: Page1) {
  const add = (key: string, gap: number) => {
    const gaps = rhythm.get(key) ?? new Map<number, Set<string>>();
    rhythm.set(key, gaps);
    const g = Math.round(gap * 10) / 10;
    gaps.set(g, (gaps.get(g) ?? new Set<string>()).add(note));
  };
  const where = (b: Measured) => `${b.kind}${b.depth ? ` (in ${b.depth} list)` : ""}`;
  const flow = reading.blocks.filter((b) => b.kind !== "footnote");
  const first = flow[0];
  if (first) add(`(start) -> ${where(first)}`, first.top - reading.start);
  for (let k = 1; k < flow.length; k++) {
    const a = flow[k - 1] as Measured;
    const b = flow[k] as Measured;
    add(`${where(a)} -> ${where(b)}`, b.top - (a.top + a.height));
  }
}
function inventoryTable(): string {
  return [...rhythm]
    .sort((a, b) => (a[0] < b[0] ? -1 : 1))
    .map(([key, gaps]) => {
      const list = [...gaps].sort((a, b) => a[0] - b[0]);
      return `${key}: ${list
        .map(
          ([g, n]) =>
            `${g} px (${n.size}${list.length > 1 ? `: ${[...n].slice(0, 2).join(", ")}` : ""})`,
        )
        .join("; ")}`;
    })
    .join("\n");
}

/** A difference's entry in the known list: the block, by the line its markdown starts on, and what. */
const keyOf = (d: Difference) => `${d.line ? `L${d.line} ` : ""}${d.kind}: ${d.property}`;

for (const variant of Object.keys(VARIANTS) as Variant[])
  describe(`The server's render and the note at rest match, ${variant}`, () => {
    for (const note of VARIANTS[variant].notes)
      test(note, async () => {
        await check(note, variant);
      }, 90000);

    const dark = VARIANTS[variant].dark && variant !== "1280 today";
    test(dark ? "the same differences as in light, no more" : "only the known differences", () => {
      const seen = tally(found[variant]);
      tallies[variant] = seen;
      // In dark, the light list at the same width is the known one: dark adds nothing.
      const light = `${VARIANTS[variant].width} light` as Variant;
      const known = (dark ? tallies[light] : knownOn(KNOWN, variant)) ?? {};
      const changed: string[] = [];
      for (const note of VARIANTS[variant].notes) {
        const s = seen[note] ?? {};
        const k = known[note] ?? {};
        for (const key of [...new Set([...Object.keys(s), ...Object.keys(k)])].sort()) {
          const [n, worst] = s[key] ?? [0, 0];
          const [m, bound] = k[key] ?? [0, 0];
          // Fewer or more, or worse than known by more than a pixel.
          if (n === m && worst <= bound + 1) continue;
          const example = found[variant].find((d) => d.note === note && keyOf(d) === key);
          changed.push(
            `${note}: ${JSON.stringify(key)}: [${n}, ${worst}], known [${m}, ${bound}]${example ? ` (${example.detail})` : ""}`,
          );
        }
      }
      console.log(summary(variant));
      if (process.env.CONSISTENCY_INVENTORY && variant === "1280 light")
        console.log(`Rhythm inventory, Reading at 1280 px:\n${inventoryTable()}`);
      if (process.env.CONSISTENCY_DUMP)
        writeFileSync(
          join(process.env.CONSISTENCY_DUMP, `tally-${variant}.json`),
          JSON.stringify(seen, null, 1),
        );
      expect(changed.join("\n"), "differences that changed: update the known list").toBe("");
    });
  });

/**
 * A block's box, as far as it is the block's own. A code block in the editor is lines, so the box's
 * top and bottom padding and its corners are its fence lines (checked as its height and the room
 * above it), and the soft edges a box shows only when it scrolls never show on code that wraps; a
 * quote's top and bottom padding is the room the rhythm puts around its lines.
 */
function boxed(box: string, kind: string): string {
  const vertical = (b: string) => b.replace(/padding (\S+) (\S+) (\S+) (\S+)/, "padding _ $2 _ $4");
  // With code, pictures and maths on, the editor's code line holds the hanging indent in its own
  // left padding, where the render's line holds it inside the box: the text start is compared.
  if (kind === "code block")
    return vertical(box)
      .replace(/padding _ (\S+) _ \S+/, "padding _ $1 _ _")
      .replace("; shaded;", "; flat;")
      .replace(/corners .*$/, "corners _");
  if (/quote/.test(kind)) return vertical(box);
  return box;
}

/** By note, how many times each block's `kind: property` is seen, and the most it is off by in whole pixels. */
function tally(list: Difference[]): Record<string, Record<string, [number, number]>> {
  const out: Record<string, Record<string, [number, number]>> = {};
  for (const d of list) {
    const note = out[d.note] ?? {};
    out[d.note] = note;
    const [n, worst] = note[keyOf(d)] ?? [0, 0];
    note[keyOf(d)] = [n + 1, Math.max(worst, Math.ceil(Math.abs(d.by ?? 0)))];
  }
  return out;
}
const tallies: Partial<Record<Variant, Record<string, Record<string, [number, number]>>>> = {};

/** A table of the differences by kind of block, the most first. */
function summary(variant: Variant): string {
  const byKind = new Map<string, { n: number; props: Map<string, number>; worst: number }>();
  for (const d of found[variant]) {
    const [kind, inner] = d.kind.split(" > ") as [string, string | undefined];
    const row = byKind.get(kind) ?? { n: 0, props: new Map(), worst: 0 };
    row.n++;
    const prop = inner ? `${inner} ${d.property}` : d.property;
    row.props.set(prop, (row.props.get(prop) ?? 0) + 1);
    if (d.by !== undefined) row.worst = Math.max(row.worst, Math.abs(d.by));
    byKind.set(kind, row);
  }
  const rows = [...byKind].sort((a, b) => b[1].n - a[1].n);
  return [
    `Reading and Live Preview, ${variant}: ${found[variant].length} differences`,
    "kind of block          blocks  diffs  worst px  what",
    ...rows.map(([kind, r]) =>
      [
        kind.padEnd(22),
        String(compared[variant][kind] ?? "").padStart(6),
        String(r.n).padStart(6),
        (r.worst ? r.worst.toFixed(0) : "").padStart(9),
        " ",
        [...r.props]
          .sort((a, b) => b[1] - a[1])
          .map(([p, n]) => `${p} ${n}`)
          .join(", "),
      ].join(" "),
    ),
    `most drift by the last block: ${Object.entries(drifts[variant])
      .sort((a, b) => Math.abs(b[1]) - Math.abs(a[1]))
      .slice(0, 3)
      .map(([n, d]) => `${n} ${d.toFixed(0)} px`)
      .join(", ")}`,
  ].join("\n");
}

describe("the picture piece draws the same page in the editor and the render", () => {
  const work2 = mkdtempSync(join(tmpdir(), "pompom-pictures-consistency-"));
  const vault2 = join(work2, "vault");
  let on: RunningServer;
  let ctx: BrowserContext;
  beforeAll(async () => {
    cpSync(SAMPLE, vault2, { recursive: true, verbatimSymlinks: true });
    writePictures(vault2);
    writeFileSync(join(vault2, "Picture layout.md"), PICTURES);
    on = await startServer({
      vault: vault2,
      cacheDir: join(work2, "cache"),
      port: 0,
      webRoot: join(ROOT, "apps/web/dist"),
      keychain: keychain as unknown as Keychain,
      features: { "code-and-pictures": true, spelling: true } as NonNullable<
        Parameters<typeof startServer>[0]["features"]
      >,
    });
    while (!on.host.status.lastSync) await new Promise((r) => setTimeout(r, 50));
    ctx = await browser.newContext();
    const p = await ctx.newPage();
    await p.goto(on.signInUrl());
    await p.close();
  }, 120_000);
  afterAll(async () => {
    await ctx?.close();
    await closeAndWait(on);
    // On Windows a git child the server started (cat-file) can still hold the folder for a moment
    // after close: EPERM or EBUSY, retried rather than failing the file (A, 30 November 2026).
    rmSync(work2, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  });
  for (const width of [1280, 390])
    for (const theme of ["light", "dark"])
      test(`captions, centring and rows agree at ${width} px in ${theme}`, async () => {
        const p = await ctx.newPage();
        try {
          await p.setViewportSize({ width, height: 2400 });
          await p.emulateMedia({ colorScheme: theme as "light" | "dark" });
          await p.addInitScript((theme) => {
            localStorage.setItem("pompom.theme", theme);
            localStorage.setItem("pompom.left.open", "0");
          }, theme);
          await p.goto(`${on.url}/#/note/Picture%20layout.md`);
          await p.locator(".cm-lp-picture").first().waitFor();
          await p.evaluate(
            () => document.activeElement instanceof HTMLElement && document.activeElement.blur(),
          );
          const measurePictures = async (reading: boolean) => {
            await p.evaluate(`window.pompomShowRender?.(${reading})`);
            const root = reading ? ".note-body" : ".live-editor .cm-content";
            await p.locator(root).waitFor();
            await p.evaluate("document.fonts.ready");
            await expect
              .poll(() =>
                p
                  .locator(`${root} img:not(.cm-widgetBuffer)`)
                  .evaluateAll(
                    (imgs) =>
                      imgs.length === 9 &&
                      imgs.every((img) => (img as HTMLImageElement).naturalWidth > 0),
                  ),
              )
              .toBe(true);
            return p.locator(root).evaluate((root) => {
              const column = root.getBoundingClientRect();
              const images = [
                ...root.querySelectorAll<HTMLImageElement>("img:not(.cm-widgetBuffer)"),
              ];
              const first = images[0]?.getBoundingClientRect().top ?? 0;
              return {
                pictures: images.map((img) => {
                  const r = img.getBoundingClientRect();
                  return {
                    width: r.width,
                    height: r.height,
                    x: r.left - column.left,
                    y: r.top - first,
                    alt: img.alt,
                  };
                }),
                captions: [...root.querySelectorAll("figcaption, .picture-caption")].map((el) => {
                  const s = getComputedStyle(el);
                  return {
                    words: el.textContent,
                    font: s.font,
                    colour: s.color,
                    height: el.getBoundingClientRect().height,
                  };
                }),
              };
            });
          };
          const live = await measurePictures(false);
          const reading = await measurePictures(true);
          expect(live.captions).toEqual(reading.captions);
          expect(live.pictures).toHaveLength(reading.pictures.length);
          live.pictures.forEach((img, i) => {
            const other = reading.pictures[i];
            expect(img.alt).toBe(other?.alt);
            for (const k of ["width", "height", "x"] as const)
              expect(Math.abs(img[k] - (other?.[k] ?? 0)), `picture ${i} ${k}`).toBeLessThanOrEqual(
                2,
              );
            expect(
              Math.abs(img.y - (other?.y ?? 0)),
              `picture ${i} vertical rhythm`,
            ).toBeLessThanOrEqual(4);
          });
        } finally {
          await p.close();
        }
      });
});
