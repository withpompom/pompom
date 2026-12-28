// What is drawn acts; what shows its source is edited (docs/one-page-plan.md, section 4). A click on
// a drawn link opens it, at rest and while writing: a note in place, an address in a new tab; one
// that cannot be opened (a note not made yet, a link core found nothing at) shows a card of what
// can be done instead, wherever the cursor is (21 November 2026: "A"). A drawn tag shows its
// notes. In a link that shows its source a click puts the cursor where it lands and shows the card:
// Open, Edit link, Copy. A drag from a link selects and
// opens nothing. Cmd-click opens from anywhere (Alt-Enter opens the block menu, whose first row is Open); Shift-click peeks at a note. Resting
// the pointer on a drawn link shows its hover card, with Open, Edit and Copy.

import { syntaxTree } from "@codemirror/language";
import {
  type EditorState,
  Facet,
  Prec,
  StateEffect,
  StateField,
  type TransactionSpec,
} from "@codemirror/state";
import { EditorView, keymap, showTooltip, type Tooltip, ViewPlugin } from "@codemirror/view";
import { ADDRESS_ENDS } from "@pompom/core/address-end";
import { TAG_IN_SOURCE } from "@pompom/core/tag-word";
import { call, type Rendered } from "../api.ts";
import type { LinkTarget } from "../editor.ts";
import { loadPreview } from "../HoverPreview.tsx";
import { keysHere } from "../keysHere.ts";
import { dayName, dayOfLink } from "../route.ts";
import { openWeb } from "../windowLinks.ts";
import {
  activeLines,
  focusIn,
  formOpen,
  openedLink,
  openLink,
  setForm,
  within,
  writing,
} from "./focus.ts";
import { caretLink, escapedBars, linkAround, linkEdit, linksDrawn } from "./linkEdges.ts";
import { linkAt, linkFor, type MapLink } from "./linkMap.ts";
import type { LiveLinks } from "./livePreview.ts";
import { barQuiet, quietBar } from "./quietBar.ts";
import { caretOpen, focusOwner, isResting, linkCard, opened, openFocused } from "./resting.ts";
import { tagAt } from "./tagSource.ts";
import { caretTitle, titleAction } from "./titleLink.ts";
import { inputNow, type LinkPlace } from "./trashCard.ts";

/** What the editor needs from the page around it. */
export interface ClickDeps {
  links: LiveLinks;
  /** Notes to offer for a link's address. */
  findNotes(query: string): Promise<LinkTarget[]>;
  /** Show the notes that have a tag. */
  showTag(tag: string): void;
}

export type Hit =
  | { kind: "wikilink"; from: number; to: number; embed: boolean; target: string; shown: string }
  | { kind: "link"; from: number; to: number; text: string; url: string; title: string }
  | { kind: "url"; from: number; to: number; url: string }
  | { kind: "tag"; from: number; to: number; tag: string }
  | { kind: "footnote"; from: number; to: number; label: string };

const WIKILINK = /(!?)\[\[([^[\]|\n]+?)(?:\|([^[\]\n]*?))?\]\]/g;
const MDLINK = /(?<!!)\[([^\]\n]*)\]\(([^)\s]*)(?:\s+("[^"]*"))?\)/g;
const FOOTNOTE = /\[\^([^\]\s]+)\](?!:)/g;
const URL_AT = new RegExp(
  `(?<=(?<!\\\\)(?:\\\\\\\\)*<)(https?://[^\\s<>]+)(?=>)|(?:https?://|www\\.)[^\\s<>)\\]${ADDRESS_ENDS}]+`,
  "gi",
);
const CODE = new Set(["InlineCode", "FencedCode", "CodeBlock", "CodeText"]);
/** Inline HTML: a `#` there is an attribute's (href="#top"), never a tag. */
const HTML = new Set(["HTMLTag", "Comment", "ProcessingInstruction", "HTMLBlock", "CommentBlock"]);

function inHtml(state: EditorState, pos: number): boolean {
  for (let n = syntaxTree(state).resolveInner(pos, 1); n; n = n.parent as typeof n)
    if (HTML.has(n.name)) return true;
  return false;
}

/**
 * The link, address, tag or footnote mark whose source the position is in, on its own line. The
 * same rule as the drawing's: a position at either edge is inside, unless `strict`, which a click
 * on the drawn element uses so an element that ends where another starts is told apart.
 */
export function elementAt(state: EditorState, pos: number, strict = false): Hit | null {
  const line = state.doc.lineAt(pos);
  const text = line.text;
  if (!text) return null;
  const at = pos - line.from;
  const inside = (a: number, b: number) => (strict ? at >= a && at < b : at >= a && at <= b);
  for (let n = syntaxTree(state).resolveInner(pos, -1); n; n = n.parent as typeof n)
    if (CODE.has(n.name)) return null;
  for (const m of text.matchAll(WIKILINK)) {
    const from = m.index ?? 0;
    if (!inside(from, from + m[0].length)) continue;
    // In a table cell (its own editor) a `|` is written `\|`: the bar's backslash is not the
    // target's, and the words read with plain bars (Save writes them escaped again, tableCell.ts).
    const cell = state.facet(escapedBars);
    const target = (cell ? (m[2] ?? "").replace(/\\$/, "") : (m[2] ?? "")).trim();
    return {
      kind: "wikilink",
      from: line.from + from,
      to: line.from + from + m[0].length,
      embed: m[1] === "!",
      target,
      shown: cell ? (m[3] ?? "").replaceAll("\\|", "|") : (m[3] ?? ""),
    };
  }
  for (const m of text.matchAll(MDLINK)) {
    const from = m.index ?? 0;
    if (!inside(from, from + m[0].length)) continue;
    return {
      kind: "link",
      from: line.from + from,
      to: line.from + from + m[0].length,
      text: m[1] ?? "",
      url: m[2] ?? "",
      title: m[3] ?? "",
    };
  }
  for (const m of text.matchAll(FOOTNOTE)) {
    const from = m.index ?? 0;
    if (!inside(from, from + m[0].length)) continue;
    if (from === 0 && text[m[0].length] === ":") continue;
    return {
      kind: "footnote",
      from: line.from + from,
      to: line.from + from + m[0].length,
      label: m[1] ?? "",
    };
  }
  for (const m of text.matchAll(URL_AT)) {
    // Trailing punctuation is not the address's, as GFM reads it: `**https://x**` ends at x.
    // One in `<...>` is all of what stands there.
    const url = m[1] ?? m[0].replace(/[.,;:!?'"*_~]+$/, "");
    const from = m.index ?? 0;
    if (!inside(from, from + url.length)) continue;
    return { kind: "url", from: line.from + from, to: line.from + from + url.length, url };
  }
  for (const m of text.matchAll(TAG_IN_SOURCE)) {
    // The one rule core reads tags by (tag-word.ts), as the drawing reads them.
    const hit = tagAt(state, line.from, m);
    if (!hit) continue;
    const from = hit.from - line.from;
    const tag = `#${hit.word}`;
    if (!inside(from, from + tag.length) || inHtml(state, line.from + from + 1)) continue;
    return { kind: "tag", from: line.from + from, to: line.from + from + tag.length, tag };
  }
  return null;
}

/**
 * What an address is: `web` (opens in a new tab), `note` (a note written as markdown) or `inert`,
 * any other kind of link (`javascript:`, `data:`, `file:` and the like), which is never followed:
 * clipped and imported text is data (rule 9).
 */
export function kindOfAddress(url: string): "web" | "note" | "inert" {
  if (webAddress(url)) return "web";
  return /^[a-z][a-z0-9+.-]*:/i.test(url) || /^(?:\/\/|www\.)/i.test(url) ? "inert" : "note";
}

/**
 * The address a web link opens, as the browser parses it, or null: only http, https and mailto,
 * with `www.` and `//` taken as https. Parsed rather than matched, so `www.x:y` (a scheme of its
 * own, Codex review) or encoded tricks never pass.
 */
export function webAddress(url: string): string | null {
  if (!/^(?:https?:|mailto:|\/\/|www\.)/i.test(url)) return null;
  const full = /^\/\//.test(url) ? `https:${url}` : /^www\./i.test(url) ? `https://${url}` : url;
  try {
    const u = new URL(full);
    return ["http:", "https:", "mailto:"].includes(u.protocol) ? u.href : null;
  } catch {
    return null;
  }
}

/** Where the footnote is defined: the end of its line, or null. */
function footnoteDefinition(state: EditorState, label: string) {
  const re = new RegExp(
    `^\\[\\^${label.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\]:[ \\t]*(.*)$`,
    "m",
  );
  const m = re.exec(state.doc.toString());
  if (!m) return null;
  const from = m.index;
  return { from, to: from + m[0].length, text: m[1] ?? "" };
}

/** Scroll to a footnote's definition and put the cursor at its end; at rest, only scroll there. */
export function goToFootnote(view: EditorView, label: string) {
  const d = footnoteDefinition(view.state, label);
  if (!d) return;
  view.dispatch({
    selection: { anchor: d.to },
    effects: EditorView.scrollIntoView(d.to, { y: "center" }),
  });
  if (!isResting(view.state)) view.focus();
}

/**
 * Follow what a hit points at. A link goes only where core says it does (docs/one-page-plan.md,
 * 2.5): a note it resolved, an attachment, an address it passed, or a note not made yet, made on
 * the way, a plain click included; anything else is not followed. A link the text changed under is asked about first.
 */
export function openHit(
  view: EditorView,
  hit: Hit,
  deps: ClickDeps,
  /** A plain click: a link that cannot be followed at once shows its card instead. */
  orCard?: () => void,
  /** A Cmd-click: a note link opens in a new window where there is one (the Dock app's, 3.3). */
  newWindow = false,
) {
  if (hit.kind === "tag") return deps.showTag(hit.tag.slice(1));
  if (hit.kind === "footnote") return goToFootnote(view, hit.label);
  // How it was followed, now, before any answer is waited on; and the editor the hit is in (a
  // table's cell has its own), for a card about the link (trashCard.ts).
  const place: LinkPlace = { from: hit.from, to: hit.to, view, input: inputNow() };
  const act = (l: MapLink) => {
    // A note not made yet is made and opened by the click too (22 October 2026: one click,
    // as in Obsidian, in place of the card's Make it of the one-page plan's decision 9).
    if (
      orCard &&
      l.kind !== "note" &&
      l.kind !== "file" &&
      l.kind !== "web" &&
      l.kind !== "new" &&
      !(l.kind === "outside" && deps.links.outside)
    )
      return orCard();
    follow(l, deps.links, newWindow, place);
  };
  // Known now: followed at once, while the click still counts as one for a new tab.
  const now = linkAt(view.state, hit.from, hit.to);
  if (now) return act(now);
  void linkFor(view, hit.from, hit.to).then((l) => {
    if (l) act(l);
    // Core read the text as it is and found no link there (an address inside a link definition,
    // in HTML): nothing is followed, whatever the words look like (Codex review).
    else if (l === null) orCard?.();
  });
}

function follow(l: MapLink, links: LiveLinks, newWindow = false, at?: LinkPlace) {
  if (l.kind === "note" && l.path) {
    if (newWindow && links.goNew) links.goNew(l.path, l.anchor);
    else links.go(l.path, l.anchor);
  } else if (l.kind === "file" && l.path)
    void links.fileHref(l.path).then((href) => window.open(href, "_blank", "noopener"));
  else if (l.kind === "web") {
    const web = webAddress(l.href ?? "");
    if (web) openWeb(web);
  } else if (l.kind === "new" && l.name) links.open(l.name, null, at);
  // Outside what was opened: macOS's panel there, so a wider grant is the user's own act.
  else if (l.kind === "outside") links.outside?.(l.out);
}

/** What a link's card offers to do with it: open it, make its note, or nothing. */
function cardOpens(state: EditorState, hit: Hit, links: LiveLinks): "open" | "make" | "none" {
  const core = linkAt(state, hit.from, hit.to);
  if (core)
    return core.kind === "new"
      ? "make"
      : core.kind === "missing" ||
          core.kind === "inert" ||
          (core.kind === "outside" && !links.outside)
        ? "none"
        : "open";
  // Not known yet: as the note's links and the address say, and asked about before following.
  if (hit.kind === "link" && kindOfAddress(hit.url) === "inert") return "none";
  return hit.kind === "wikilink" && links.resolve(hit.target) === null ? "make" : "open";
}

const PICTURE = /\.(png|jpe?g|gif|webp|avif|svg|bmp|heic|heif)$/i;
/**
 * A picture's source (`![[x.png]]`, or the address in `![](https://…/x.png)`): a click in it while
 * writing shows no link card (17 November 2026: "a"); a picture that is not there still says
 * why when clicked at rest. Everything the card offered is on the picture itself: ⤢ and a double
 * click open the viewer, Show the source edits it, and the viewer copies.
 */
export function pictureSource(state: EditorState, hit: Hit): boolean {
  if (hit.kind === "wikilink") return hit.embed && PICTURE.test(hit.target.replace(/#.*$/, ""));
  if (hit.kind !== "url" && hit.kind !== "link") return false;
  const line = state.doc.lineAt(hit.from);
  return /!\[[^\]\n]*\]\(\s*<?$/.test(state.sliceDoc(line.from, hit.from));
}

/** The text a Copy button puts on the clipboard: the link as written, or the tag or address. */
function copyOf(state: EditorState, hit: Hit): string {
  if (hit.kind === "url") return hit.url;
  if (hit.kind === "tag") return hit.tag;
  // From a table cell, the link as it is written anywhere else: its bars unescaped.
  const written = state.sliceDoc(hit.from, hit.to);
  return state.facet(escapedBars) ? written.replaceAll("\\|", "|") : written;
}

// ---------------------------------------------------------------------------------------------
// The card.

const closeCard = StateEffect.define<null>();
/** A click that left the cursor where it was, inside an element: its card shows again. */
const openCard = StateEffect.define<null>();
/** The card of a drawn element, shown by a click on it; with `form`, its Edit link form open. */
const showCard = StateEffect.define<{ hit: Hit; form?: boolean }>();

interface Card {
  hit: Hit;
  tip: Tooltip;
}

/**
 * Whether the last mouse press landed on text. A press to the right of a line's end puts the
 * cursor at its end, beside a link there, but it is not a click on the link: no card.
 */
let pressedOnText = true;

const same = (a: Hit, b: Hit) => a.kind === b.kind && a.from === b.from && a.to === b.to;

/** Rebuild a link as plain markdown from the form's two fields. */
export function rewrite(hit: Hit, text: string, goes: string): string {
  const to = goes.trim();
  const words = text.trim();
  // A wikilink cannot hold `[`, `]` or `|` in its name or words, so they are left out.
  if (hit.kind === "wikilink") {
    const name = to.replace(/[[\]|]/g, "");
    const shown = words.replace(/[[\]|]/g, "");
    return `${hit.embed ? "!" : ""}[[${name}${shown && shown !== name ? `|${shown}` : ""}]]`;
  }
  if (hit.kind === "url" && (!words || words === to)) return to;
  // An address keeps its spaces and brackets from breaking the link; the words keep `]` and `|`.
  const url = to.replace(/\s/g, "%20").replace(/\)/g, "%29");
  const title = hit.kind === "link" && hit.title ? ` ${hit.title}` : "";
  return `[${(words || to).replace(/[\]|]/g, "\\$&")}](${url}${title})`;
}

function button(label: string, title: string, run: () => void): HTMLButtonElement {
  const b = document.createElement("button");
  b.type = "button";
  b.textContent = label;
  b.title = title;
  // The editor keeps its focus: a click on a button never takes it.
  b.addEventListener("mousedown", (e) => e.preventDefault());
  b.addEventListener("click", run);
  return b;
}

/** A note's headings, and its blocks that have an id, as a link's address can name them. */
async function anchorsOf(note: string, cache: Map<string, Promise<string[]>>): Promise<string[]> {
  let p = cache.get(note);
  if (!p) {
    p = call<Rendered>("render", { note, target: "app" }).then((r) => {
      const out: string[] = [];
      const doc = new DOMParser().parseFromString(r.html, "text/html");
      for (const h of doc.querySelectorAll("h1, h2, h3, h4, h5, h6"))
        if (h.textContent?.trim()) out.push(h.textContent.trim());
      for (const m of (r.source?.text ?? "").matchAll(/(?:^|\s)\^([A-Za-z0-9-]+)[ \t]*$/gm))
        out.push(`^${m[1]}`);
      return out;
    });
    p.catch(() => cache.delete(note));
    cache.set(note, p);
  }
  return p.catch(() => []);
}

/**
 * Edit a drawn link: the cursor goes into it, so its source shows, and the card opens on its Edit
 * link form. At rest this starts writing.
 */
function editLink(view: EditorView, hit: Hit) {
  pressedOnText = true;
  view.focus();
  // Links drawn while writing (linkEdges.ts): the form opens over the drawn link, the line still.
  if (view.state.facet(linksDrawn)) {
    view.dispatch(drawnEdit(view.state, hit));
    return;
  }
  // A wikilink's source shows only with the cursor inside it: opened, the cursor before its "]]".
  const wiki = hit.kind === "wikilink";
  view.dispatch({
    selection: { anchor: wiki ? hit.to - 2 : hit.to },
    effects: [
      setHover.of(null),
      showCard.of({ hit, form: true }),
      ...(wiki ? [openLink.of({ from: hit.from, to: hit.to })] : []),
    ],
    userEvent: "select",
  });
}

/**
 * Edit link on a drawn link, with links drawn while writing: the card's form opens over the link,
 * and the cursor goes beside it (after it) unless it is already at the link, so writing goes on
 * there once the form closes, never at the note's start (from rest, where the cursor may be
 * anywhere).
 */
export function drawnEdit(state: EditorState, hit: Hit): TransactionSpec {
  const r = state.selection.main;
  const at = state.selection.ranges.length === 1 && r.from >= hit.from && r.to <= hit.to;
  return {
    ...(at ? {} : { selection: { anchor: hit.to }, userEvent: "select" }),
    effects: [setHover.of(null), showCard.of({ hit, form: true })],
  };
}

function cardFor(hit: Hit, deps: ClickDeps, form = false): Tooltip {
  const { links } = deps;
  return {
    pos: hit.from,
    above: true,
    arrow: false,
    create: (view) => {
      const dom = document.createElement("div");
      dom.className = "link-card";
      dom.setAttribute("role", "toolbar");
      dom.setAttribute("aria-label", "This link");
      const close = (refocus = true) => {
        // The form had the focus: without it, nothing is being written.
        view.dispatch({
          effects: [
            closeCard.of(null),
            setForm.of(false),
            ...(view.hasFocus ? [] : [focusIn.of(false)]),
          ],
        });
        if (refocus) {
          if (!isResting(view.state)) view.focus();
          else focusOwner(view);
        }
      };
      // Shown at rest, with no cursor in the text to close it: a press elsewhere or Escape does.
      const outside = (e: MouseEvent) => {
        if (!dom.contains(e.target as Node)) close(false);
      };
      const onEscape = (e: KeyboardEvent) => {
        if (e.key === "Escape" && !dom.contains(e.target as Node) && !view.hasFocus) close(false);
      };
      const said = (b: HTMLButtonElement, text: string) => {
        const was = b.textContent;
        b.textContent = text;
        setTimeout(() => {
          if (b.isConnected) b.textContent = was;
        }, 1200);
      };

      const showButtons = () => {
        dom.replaceChildren();
        if (hit.kind === "tag") {
          dom.append(
            button("Show notes with it", `Notes tagged ${hit.tag}`, () => openHit(view, hit, deps)),
          );
          return;
        }
        if (hit.kind === "footnote") {
          const d = footnoteDefinition(view.state, hit.label);
          const text = document.createElement("span");
          text.className = "link-card-text";
          text.textContent = d?.text || "This footnote has no words yet.";
          dom.append(
            text,
            button("Go to footnote", "Go to where it is written", () =>
              goToFootnote(view, hit.label),
            ),
          );
          return;
        }
        dom.append(
          ...linkButtons(view, hit, deps, {
            close: () => view.dispatch({ effects: closeCard.of(null) }),
            edit: () =>
              isResting(view.state) || !view.hasFocus ? editLink(view, hit) : showForm(),
            said,
            // The click card has no words above its buttons: a link that cannot open says why.
            sayWhyNot: true,
          }),
        );
      };

      const showForm = () => {
        if (hit.kind === "tag" || hit.kind === "footnote") return;
        view.dispatch({ effects: setForm.of(true) });
        dom.replaceChildren();
        dom.classList.add("is-form");
        const field = (label: string, value: string) => {
          const l = document.createElement("label");
          const s = document.createElement("span");
          s.textContent = label;
          const i = document.createElement("input");
          i.type = "text";
          i.value = value;
          i.spellcheck = false;
          i.autocomplete = "off";
          l.append(s, i);
          return { l, i };
        };
        const text = field(
          "Text",
          hit.kind === "wikilink" ? hit.shown : hit.kind === "link" ? hit.text : "",
        );
        const goes = field("Goes to", hit.kind === "wikilink" ? hit.target : hit.url);
        const list = document.createElement("div");
        list.className = "link-card-list";
        const first = { text: text.i.value, goes: goes.i.value };
        const apply = () => {
          if (!goes.i.value.trim()) return;
          // Nothing changed: the link is left exactly as it was written.
          if (text.i.value === first.text && goes.i.value === first.goes) return close();
          const insert = rewrite(hit, text.i.value, goes.i.value);
          view.dispatch({
            changes: { from: hit.from, to: hit.to, insert },
            selection: { anchor: hit.from + insert.length },
            effects: [closeCard.of(null), setForm.of(false)],
            userEvent: "input",
            // Pompom's own edit of the whole link: the link rewriter lets it through.
            annotations: linkEdit.of(true),
          });
          view.focus();
        };
        const cache = new Map<string, Promise<string[]>>();
        let ask = 0;
        const offer = async () => {
          const mine = ++ask;
          const value = goes.i.value;
          const hash = value.indexOf("#");
          let options: { shown: string; goes: string }[];
          if (hit.kind === "wikilink" && hash >= 0) {
            const note = value.slice(0, hash).trim();
            const part = value.slice(hash + 1).toLowerCase();
            options = (note ? await anchorsOf(note, cache) : [])
              .filter((a) => a.toLowerCase().includes(part.replace(/^\^/, "")) || !part)
              .slice(0, 6)
              .map((a) => ({ shown: a, goes: `${note}#${a}` }));
          } else if (value.trim() && hit.kind === "wikilink") {
            options = (await deps.findNotes(value.trim())).slice(0, 6).map((t) => ({
              shown: t.detail ? `${t.target}  ·  ${t.detail}` : t.target,
              goes: t.target,
            }));
          } else options = [];
          if (mine !== ask) return;
          list.replaceChildren(
            ...options.map((o) => {
              const b = document.createElement("button");
              b.type = "button";
              b.textContent = o.shown;
              b.addEventListener("mousedown", (e) => e.preventDefault());
              b.addEventListener("click", () => {
                goes.i.value = o.goes;
                goes.i.focus();
                list.replaceChildren();
              });
              return b;
            }),
          );
        };
        // Not answered (Pompom not answering just now): the list stays as it was, and the next
        // key asks again.
        goes.i.addEventListener("input", () => void offer().catch(() => {}));
        const row = document.createElement("div");
        row.className = "link-card-row";
        row.append(
          button("Save", "Save the link (Enter)", apply),
          button("Cancel", "Leave it as it was (Escape)", () => close()),
        );
        dom.append(text.l, goes.l, list, row);
        // An input method's own Enter and Escape (choosing a word) are not the form's. Safari sends
        // the Enter that confirms a choice just after the composition ends.
        let composedAt = 0;
        for (const i of [text.i, goes.i]) {
          i.addEventListener("compositionend", () => {
            composedAt = Date.now();
          });
          i.addEventListener("keydown", (e) => {
            if (e.isComposing || e.keyCode === 229 || Date.now() - composedAt < 50) return;
            if (e.key === "Enter") {
              e.preventDefault();
              apply();
            } else if (e.key === "Escape") {
              e.preventDefault();
              e.stopPropagation();
              close();
            }
          });
        }
        goes.i.focus();
        goes.i.select();
      };

      dom.addEventListener("focusout", (e) => {
        // Focus moving out of the card, and not back to the text: the form is given up.
        const to = e.relatedTarget as Node | null;
        if (!dom.classList.contains("is-form") || (to && dom.contains(to))) return;
        setTimeout(() => {
          if (!dom.isConnected || dom.contains(document.activeElement)) return;
          // The editor is not focused either: it is no longer being written in.
          view.dispatch({
            effects: [
              closeCard.of(null),
              setForm.of(false),
              ...(view.hasFocus ? [] : [focusIn.of(false)]),
            ],
          });
        }, 0);
      });
      document.addEventListener("mousedown", outside, true);
      document.addEventListener("keydown", onEscape);
      if (!form) showButtons();
      return {
        dom,
        // The form takes the focus once the card is in the page.
        mount: () => {
          // After the update that put the card in the page: the form dispatches as it opens.
          if (form) setTimeout(() => dom.isConnected && showForm(), 0);
        },
        destroy: () => {
          document.removeEventListener("mousedown", outside, true);
          document.removeEventListener("keydown", onEscape);
        },
      };
    },
  };
}

/**
 * A link's buttons, one set in both cards (17 November 2026: "a"): Open ↗ (or Make it),
 * Preview for a note that is there, Edit link, Use page title for a bare address, then Copy, in
 * that order with the same words and tooltips. The hover card shows the note above them; the click
 * card is the buttons alone, so it also says why a link cannot open.
 */
function linkButtons(
  view: EditorView,
  hit: Hit,
  deps: ClickDeps,
  o: {
    close: () => void;
    edit: () => void;
    said: (b: HTMLButtonElement, text: string) => void;
    sayWhyNot: boolean;
    beforeOpen?: () => void;
  },
): HTMLButtonElement[] {
  const out: HTMLButtonElement[] = [];
  const opens = cardOpens(view.state, hit, deps.links);
  const open = () => {
    o.beforeOpen?.();
    openHit(view, hit, deps);
  };
  if (opens === "none") {
    if (o.sayWhyNot) {
      const core = linkAt(view.state, hit.from, hit.to);
      const no = button(
        core?.kind === "missing" ? "Nothing there to open" : "Can't open this kind of link",
        core?.kind === "missing"
          ? "The note, heading or file it names is not in this vault"
          : "Pompom opens web, mail and note links",
        () => {},
      );
      no.disabled = true;
      out.push(no);
    }
  } else
    out.push(
      opens === "make"
        ? dayOfLink(linkAt(view.state, hit.from, hit.to)?.name ?? "")
          ? button("Open ↗", "Open this day's page", open)
          : button("Make it", "Make this note and open it", open)
        : button("Open ↗", keysHere("Open (Cmd-click, or Option-Enter then Enter)"), open),
    );
  // A note that is there: beside this one too, as Shift-click previews.
  if (opens !== "make") {
    const note = linkAt(view.state, hit.from, hit.to);
    if (note?.kind === "note" && note.path) {
      const path = note.path;
      out.push(
        button("Preview", "Preview it beside this note (Shift-click)", () => {
          o.close();
          // As Open does: the second press of a quick double click does nothing on what was under it.
          opened();
          deps.links.peek(path);
        }),
      );
    }
  }
  if (!view.state.readOnly)
    out.push(button("Edit link", "Change its words and where it goes", o.edit));
  const useTitle = titleAction(view, hit);
  if (useTitle)
    out.push(
      button("Use page title", "Show the page's title in place of its address", () => {
        o.close();
        useTitle();
      }),
    );
  const copy = button("Copy", "Copy the link", () => {
    void navigator.clipboard.writeText(copyOf(view.state, hit)).then(
      () => o.said(copy, "Copied"),
      () => o.said(copy, keysHere("Use Cmd-C")),
    );
  });
  out.push(copy);
  return out;
}

/** The first lines of a note, for its hover card: its own words, sanitised by core. */
function previewOf(path: string, into: HTMLElement) {
  void loadPreview(path).then(
    (note) => {
      const title = document.createElement("div");
      title.className = "hover-card-title";
      title.textContent = dayName(path) ?? note.title;
      const body = document.createElement("div");
      body.className = "hover-card-body note-body";
      // The core renderer's sanitised HTML, as the hover preview shows it.
      body.innerHTML = note.html;
      into.replaceChildren(title, body);
    },
    () => {
      into.textContent = path;
    },
  );
}

/** The hover card shown now, or none. */
const setHover = StateEffect.define<Hit | null>();
/**
 * A right-click on a link: its hover card at once, at the pointer, held (18 November 2026: one
 * card for a link, the hover card, never the browser's menu and never two at once). Held, it
 * outlasts the browser's own selection after the press and the pointer leaving, until a key, a
 * press outside it, Escape, or one of its buttons that leaves the note (Open, Preview, Edit link).
 */
const holdHover = StateEffect.define<{ hit: Hit; pos: number }>();

interface HoverShown {
  hit: Hit;
  tip: Tooltip;
  held?: boolean;
}

/** What a hover card shows of a link: a note's title and first lines, an address, or why not. */
function hoverTip(hit: Hit, deps: ClickDeps, pos = hit.from, held = false): Tooltip {
  return {
    pos,
    above: true,
    arrow: false,
    create: (v) => {
      const dom = document.createElement("div");
      dom.className = "link-card hover-card";
      dom.setAttribute("role", "tooltip");
      const about = document.createElement("div");
      about.className = "hover-card-about";
      const core = linkAt(v.state, hit.from, hit.to, true);
      if (core?.kind === "note" && core.path) previewOf(core.path, about);
      else
        about.textContent =
          core?.kind === "web"
            ? (core.href ?? "")
            : core?.kind === "new"
              ? `No note called ${core.name ?? ""} yet`
              : core?.kind === "missing"
                ? "Nothing there to open"
                : core?.kind === "inert"
                  ? "Can't open this kind of link"
                  : core?.kind === "file"
                    ? (core.path ?? "")
                    : hit.kind === "wikilink"
                      ? hit.target
                      : hit.kind === "link" || hit.kind === "url"
                        ? hit.url
                        : "";
      const row = document.createElement("div");
      row.className = "link-card-row hover-card-row";
      row.append(
        ...linkButtons(v, hit, deps, {
          close: () => v.dispatch({ effects: setHover.of(null) }),
          edit: () => editLink(v, hit),
          said: (b, text) => {
            b.textContent = text;
          },
          // The words above already say why a link cannot open.
          sayWhyNot: false,
          beforeOpen: () => {
            v.dispatch({ effects: setHover.of(null) });
            opened();
          },
        }),
      );
      dom.append(about, row);
      if (!held) return { dom };
      // Held by a right-click, perhaps at rest with no cursor in the text: a press outside it or a
      // key closes it, as the click card's own.
      const close = () => v.dispatch({ effects: setHover.of(null) });
      const outside = (e: MouseEvent) => {
        if (!dom.contains(e.target as Node)) close();
      };
      const key = (e: KeyboardEvent) => {
        if (!dom.contains(e.target as Node)) close();
      };
      document.addEventListener("mousedown", outside, true);
      document.addEventListener("keydown", key);
      return {
        dom,
        destroy: () => {
          document.removeEventListener("mousedown", outside, true);
          document.removeEventListener("keydown", key);
        },
      };
    },
  };
}

/** How long the pointer rests on a link before its card shows, and how long the card outlasts it. */
const HOVER_MS = 350;
const LINGER_MS = 300;

/**
 * The hover card: resting the pointer on a drawn link shows what it leads to with the link's
 * buttons, the click card's own (linkButtons). It stays while the pointer is on the link or the card, and for a moment after it leaves
 * both, so its buttons can be reached.
 */
function hoverCard(deps: ClickDeps, cardOpen: (state: EditorState) => boolean) {
  const field = StateField.define<HoverShown | null>({
    create: () => null,
    update(v, tr) {
      for (const e of tr.effects) {
        if (e.is(setHover)) return e.value ? { hit: e.value, tip: hoverTip(e.value, deps) } : null;
        if (e.is(holdHover))
          return {
            hit: e.value.hit,
            tip: hoverTip(e.value.hit, deps, e.value.pos, true),
            held: true,
          };
      }
      // A click (the cursor moving) or the click card takes its place; a held card outlasts the
      // browser's selection after its right-click.
      if (tr.docChanged || tr.effects.some((e) => e.is(showCard))) return null;
      if (tr.selection && !v?.held) return null;
      return v;
    },
    provide: (f) => showTooltip.from(f, (v) => v?.tip ?? null),
  });
  const plugin = ViewPlugin.fromClass(
    class {
      show: ReturnType<typeof setTimeout> | undefined;
      hide: ReturnType<typeof setTimeout> | undefined;
      over: HTMLElement | null = null;
      constructor(readonly view: EditorView) {
        document.addEventListener("mousemove", this.move);
      }
      move = (e: MouseEvent) => {
        const v = this.view;
        const t = e.target as HTMLElement | null;
        const shown = v.state.field(field);
        const onCard = !!t?.closest(".hover-card");
        const link = t?.closest<HTMLElement>("[data-lp-target], [data-lp-url]") ?? null;
        const onLink = !!link && v.contentDOM.contains(link);
        if (onCard || shown?.held || (onLink && shown && link === this.over)) {
          clearTimeout(this.hide);
          this.hide = undefined;
          return;
        }
        if (onLink && link !== this.over) {
          this.over = link;
          clearTimeout(this.show);
          this.show = setTimeout(() => this.open(link), HOVER_MS);
        }
        if (!onLink) {
          this.over = null;
          clearTimeout(this.show);
        }
        if (shown && !this.hide)
          this.hide = setTimeout(() => {
            this.hide = undefined;
            if (this.view.state.field(field)) this.view.dispatch({ effects: setHover.of(null) });
          }, LINGER_MS);
      };
      open(link: HTMLElement) {
        const v = this.view;
        if (!link.isConnected || link !== this.over || beingWritten(link) || v.composing) return;
        const hit = elementAt(v.state, v.posAtDOM(link), true);
        if (!hit || (hit.kind !== "wikilink" && hit.kind !== "link" && hit.kind !== "url")) return;
        if (hit.kind === "wikilink" && hit.embed) return;
        // The link being written shows its source, and the click card, not this one.
        if (
          (v.state.field(writing, false) &&
            hit.kind === "wikilink" &&
            v.state.field(openedLink, false)?.from === hit.from) ||
          v.state.selection.ranges.some((r) =>
            hit.kind === "wikilink"
              ? within(r, hit.from, hit.to)
              : r.from <= hit.to && r.to >= hit.from,
          )
        )
          return;
        const now = v.state.field(field);
        if (now?.held || (now && same(now.hit, hit))) return;
        // Not over the click card, which says the same and more: it is a tooltip in the page's
        // body, not the editor's, so its field says whether it is open (18 November 2026: a
        // right-click's menu held open, and the hover card above it).
        if (cardOpen(v.state)) return;
        clearTimeout(this.hide);
        this.hide = undefined;
        v.dispatch({ effects: setHover.of(hit) });
      }
      destroy() {
        clearTimeout(this.show);
        clearTimeout(this.hide);
        document.removeEventListener("mousemove", this.move);
      }
    },
  );
  /** A link being written, drawn as its source, has no hover card. */
  const beingWritten = (el: HTMLElement) => el.classList.contains("cm-lp-editing-link");
  return { field, extension: [field, plugin] };
}

function cardField(deps: ClickDeps) {
  return StateField.define<Card | null>({
    create: () => null,
    update(card, tr) {
      for (const e of tr.effects)
        if (e.is(showCard))
          // Asked for outright (a picture that is not there says why at rest): always shown.
          return {
            hit: e.value.hit,
            tip: cardFor(e.value.hit, deps, e.value.form),
          };
      if (tr.effects.some((e) => e.is(closeCard))) return null;
      if (tr.docChanged) return null;
      if (tr.effects.some((e) => e.is(openCard))) {
        const sel = tr.state.selection.main;
        const hit = sel.empty && pressedOnText ? elementAt(tr.state, sel.head) : null;
        if (!hit || pictureSource(tr.state, hit)) return null;
        return card && same(card.hit, hit) ? card : { hit, tip: cardFor(hit, deps) };
      }
      if (!tr.selection) return card;
      const sel = tr.state.selection.main;
      if (!sel.empty) return null;
      if (tr.isUserEvent("select.pointer")) {
        // At rest a click on a link acts; it never puts a cursor there with a card.
        if (isResting(tr.state)) return null;
        const hit = pressedOnText ? elementAt(tr.state, sel.head) : null;
        if (!hit || pictureSource(tr.state, hit)) return null;
        if (card && same(card.hit, hit)) return card;
        return { hit, tip: cardFor(hit, deps) };
      }
      return card && sel.head >= card.hit.from && sel.head <= card.hit.to ? card : null;
    },
    provide: (f) => showTooltip.from(f, (c) => c?.tip ?? null),
  });
}

/** A click on a drawn footnote's mark: its card, with its text and Go to footnote. */
export function showMarkCard(view: EditorView, hit: Hit) {
  view.dispatch({ effects: [setHover.of(null), showCard.of({ hit })] });
}

/** Whether a point is on the words of a line, not in the empty space after its last one. */
function onText(view: EditorView, x: number, y: number): boolean {
  const pos = view.posAtCoords({ x, y });
  if (pos === null) return false;
  // The line's end as drawn (marks that are hidden take no room), on the row the press is on.
  const end = view.coordsAtPos(view.state.doc.lineAt(pos).to);
  return !end || y < end.top || y > end.bottom || x <= end.right + 2;
}

const MAC = typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform);

/**
 * Whether an element acts on a click: not while it shows its source. A drawn link opens on a click
 * wherever the cursor is (21 November 2026: "A", replacing 17 October's card in the block being
 * written); a tag in the block being written still puts the cursor where it lands
 * (docs/one-page-plan.md, decision 2). The block is the run of lines with words around those the
 * cursor or selection touches.
 */
function drawnNow(view: EditorView, el: HTMLElement): boolean {
  if (el.classList.contains("cm-lp-editing-link")) return false;
  if (el.matches("[data-lp-target], [data-lp-url]") && !el.matches(".cm-lp-tag")) return true;
  const { state } = view;
  // The lines being written: the editor's focus is read as it is now, not as last told.
  const active = view.hasFocus
    ? new Set(
        state.selection.ranges.flatMap((r) => {
          const a = state.doc.lineAt(r.from).number;
          const b = state.doc.lineAt(r.to).number;
          return Array.from({ length: b - a + 1 }, (_, i) => a + i);
        }),
      )
    : activeLines(state);
  if (!active.size) return true;
  const { doc } = state;
  const at = doc.lineAt(view.posAtDOM(el)).number;
  const blank = (n: number) => !doc.line(n).text.trim();
  for (const n of active) {
    if (n === at) return false;
    let a = n;
    let b = n;
    while (a > 1 && !blank(a - 1) && !blank(a)) a--;
    while (b < doc.lines && !blank(b + 1) && !blank(b)) b++;
    if (at >= a && at <= b) return false;
  }
  return true;
}

/**
 * A click on what is drawn: a link opens (Shift peeks at a note), a tag shows its notes, and a link
 * that cannot be opened shows its card.
 */
function act(view: EditorView, hit: Hit, deps: ClickDeps, shift: boolean) {
  if (shift && hit.kind !== "tag") {
    const l = linkAt(view.state, hit.from, hit.to);
    if (l?.kind === "note" && l.path) return deps.links.peek(l.path);
  }
  view.dispatch({ effects: setHover.of(null) });
  opened();
  openHit(view, hit, deps, () => view.dispatch({ effects: showCard.of({ hit }) }));
}

/**
 * A press on a drawn element: released within 4 px, it acts; moved further, it selects text from
 * where it was pressed and acts on nothing. While writing the press is taken from the editor, so the
 * cursor does not jump into the link first; at rest the editor's own selecting is left to run.
 */
function press(view: EditorView, e: MouseEvent, hit: Hit, deps: ClickDeps) {
  const { clientX: x0, clientY: y0, shiftKey } = e;
  const resting = isResting(view.state);
  const from = view.posAtCoords({ x: x0, y: y0 }) ?? hit.from;
  let dragging = false;
  const move = (m: MouseEvent) => {
    // Let go outside the window: no release came, so this press is over and does nothing.
    if (m.buttons === 0) {
      dragging = true;
      return up();
    }
    if (!dragging && Math.hypot(m.clientX - x0, m.clientY - y0) < 4) return;
    dragging = true;
    if (resting) return;
    const head = view.posAtCoords({ x: m.clientX, y: m.clientY }, false);
    view.dispatch({ selection: { anchor: from, head }, userEvent: "select.pointer" });
  };
  const up = () => {
    document.removeEventListener("mousemove", move, true);
    document.removeEventListener("mouseup", up, true);
    if (!dragging) act(view, hit, deps, shiftKey);
  };
  document.addEventListener("mousemove", move, true);
  document.addEventListener("mouseup", up, true);
}

/** An address on the web, written bare or as a link's destination. */
const webLink = (hit: Hit) =>
  hit.kind === "url" || (hit.kind === "link" && /^(https?:\/\/|www\.)/i.test(hit.url));

/** The web link or [[note]] link drawn at an event's target, if it is one: right-click's menu. */
function menuLinkAt(view: EditorView, target: EventTarget | null): Hit | null {
  const at =
    target instanceof Element ? target : target instanceof Node ? target.parentElement : null;
  const el = at?.closest<HTMLElement>("[data-lp-url], [data-lp-target]") ?? null;
  if (!el) return null;
  const hit = elementAt(view.state, view.posAtDOM(el), true);
  return hit && (webLink(hit) || (hit.kind === "wikilink" && !hit.embed)) ? hit : null;
}

/** What the note's clicks were made with: a table cell's editor makes its own from them. */
export const clickDeps = Facet.define<ClickDeps, ClickDeps | undefined>({ combine: (v) => v[0] });

/** The clicks: a click on what is drawn acts; Cmd-click and Alt-Enter open from anywhere. */
export function clicks(deps: ClickDeps) {
  const field = cardField(deps);
  const hover = hoverCard(deps, (state) => !!state.field(field, false));
  /** A card held open by a right-click closes: another press in the note, or a key. */
  const letGo = (view: EditorView) => {
    const quiet = barQuiet(view.state);
    const held = view.state.field(hover.field, false)?.held;
    if (held || quiet)
      view.dispatch({
        effects: [...(held ? [setHover.of(null)] : []), ...(quiet ? [quietBar.of(false)] : [])],
      });
  };
  return [
    clickDeps.of(deps),
    formOpen,
    field,
    hover.extension,
    // The block menu's first row, Open, when the caret is on a link or embed (Option-Enter).
    caretOpen.of((view) => {
      if (isResting(view.state)) return null;
      const hit = elementAt(view.state, view.state.selection.main.head);
      return hit ? () => openHit(view, hit, deps) : null;
    }),
    caretLink.of((view) => {
      if (isResting(view.state) || !view.state.facet(linksDrawn)) return null;
      // Maths in a line beside the caret (card M): Show the source opens its TeX.
      const head = view.state.selection.main.head;
      const maths = linkAround(view.state, head);
      if (maths?.kind === "maths")
        return {
          source: () => {
            view.focus();
            view.dispatch({
              selection: { anchor: maths.to - 1 },
              effects: [setHover.of(null), openLink.of({ from: maths.from, to: maths.to })],
              userEvent: "select",
            });
          },
        };
      const hit = elementAt(view.state, view.state.selection.main.head);
      if (!hit || (hit.kind !== "link" && hit.kind !== "wikilink" && hit.kind !== "footnote"))
        return null;
      const link = hit.kind === "link" || (hit.kind === "wikilink" && !hit.embed);
      return {
        ...(link ? { edit: () => editLink(view, hit) } : {}),
        source: () => {
          // Shown as written until the cursor leaves it: the cursor just inside its end.
          view.focus();
          view.dispatch({
            selection: { anchor: hit.to - (hit.kind === "wikilink" ? 2 : 1) },
            effects: [setHover.of(null), openLink.of({ from: hit.from, to: hit.to })],
            userEvent: "select",
          });
        },
      };
    }),
    caretTitle.of((view) => {
      if (isResting(view.state)) return null;
      const hit = elementAt(view.state, view.state.selection.main.head);
      return hit ? titleAction(view, hit) : null;
    }),
    linkCard.of((view, from) => {
      const hit = elementAt(view.state, from, true);
      if (hit) view.dispatch({ effects: [setHover.of(null), showCard.of({ hit })] });
    }),
    openFocused.of((view, el) => {
      const hit = elementAt(view.state, view.posAtDOM(el), true);
      if (hit) act(view, hit, deps, false);
    }),
    EditorView.domEventHandlers({
      mousedown(e, view) {
        pressedOnText = onText(view, e.clientX, e.clientY);
        if (e.button !== 0) return false;
        const el = (e.target as HTMLElement).closest<HTMLElement>(
          "[data-lp-target], [data-lp-url], .cm-lp-tag",
        );
        // Ctrl-click is the context menu on a Mac; there only Cmd opens.
        if (e.metaKey || (e.ctrlKey && !MAC)) {
          if (!el) return false;
          const hit = elementAt(view.state, view.posAtDOM(el), true);
          if (!hit) return false;
          e.preventDefault();
          opened();
          openHit(view, hit, deps, undefined, true);
          return true;
        }
        if (el && !e.ctrlKey && !e.altKey && drawnNow(view, el)) {
          // While an input method composes, a click is the input method's.
          if (view.composing || view.compositionStarted) return false;
          const hit = elementAt(view.state, view.posAtDOM(el), true);
          if (hit) {
            press(view, e, hit, deps);
            if (isResting(view.state)) return false;
            e.preventDefault();
            return true;
          }
        }
        if (!e.ctrlKey && !e.shiftKey && !isResting(view.state))
          // A click that does not move the cursor (it is there already) makes no selection change.
          document.addEventListener(
            "mouseup",
            () =>
              setTimeout(() => {
                if (!view.state.field(field) && view.state.selection.main.empty)
                  view.dispatch({ effects: openCard.of(null) });
              }, 0),
            { once: true },
          );
        return false;
      },
    }),
    // A right-click (or Ctrl-click) on a web link or a [[note]] link opens its hover card at once,
    // at the pointer, before the spelling card; anywhere else in the note the system's menu stays
    // (16 November 2026: "a", and [[note]] links as Desk suggested; 18 November: the hover
    // card itself, one card only, never the browser's menu).
    Prec.high(
      EditorView.domEventHandlers({
        // Safari selects the word under a right-click as it goes down: on a link that press
        // selects nothing, and the selection bar stays quiet until the card has settled. Any other
        // press in the note, or a key, closes a held card.
        mousedown(e, view) {
          if (e.button === 2 || (MAC && e.button === 0 && e.ctrlKey)) {
            if (!menuLinkAt(view, e.target)) return false;
            e.preventDefault();
            // No bar for the word the browser selects under the press (quietBar.ts).
            if (!barQuiet(view.state)) view.dispatch({ effects: quietBar.of(true) });
            return true;
          }
          letGo(view);
          return false;
        },
        keydown(e, view) {
          // Escape closes a held card and only that: the note stays as it was.
          const held = !!view.state.field(hover.field, false)?.held;
          letGo(view);
          if (held && e.key === "Escape") {
            e.preventDefault();
            return true;
          }
          return false;
        },
        contextmenu(e, view) {
          const hit = menuLinkAt(view, e.target);
          if (!hit) {
            // Pressed on a link and let go elsewhere (Windows opens the menu as the button comes
            // up): the bar is no longer kept quiet (Claude review).
            if (barQuiet(view.state)) view.dispatch({ effects: quietBar.of(false) });
            return false;
          }
          e.preventDefault();
          const before = view.state.selection;
          const at = view.posAtCoords({ x: e.clientX, y: e.clientY }, false);
          const pos = Math.min(Math.max(at, hit.from), hit.to);
          view.dispatch({ effects: [closeCard.of(null), holdHover.of({ hit, pos })] });
          // The word Safari selected as the card opened is let go, once the browser has settled.
          setTimeout(() => {
            // The note may have closed meanwhile, or a table cell's editor gone (Claude review).
            if (!view.dom.isConnected) return;
            const open = view.state.field(hover.field);
            const back = open?.held && !view.state.selection.eq(before);
            view.dispatch({
              ...(back ? { selection: before } : {}),
              effects: quietBar.of(false),
            });
          }, 50);
          return true;
        },
      }),
    ),
    Prec.highest(
      keymap.of([
        {
          key: "Escape",
          run: (view) => {
            if (!view.state.field(field)) return false;
            view.dispatch({ effects: [closeCard.of(null), setForm.of(false)] });
            return true;
          },
        },
      ]),
    ),
  ];
}
