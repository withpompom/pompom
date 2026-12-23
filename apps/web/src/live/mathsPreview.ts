// The maths preview (docs/code-and-pictures-plan.md, section 4, item 2): while the cursor is in a
// formula's source, the formula drawn by KaTeX floats just above it, following what is typed and
// never moving the line being written. Only where the note's own parser found maths, so "$5 and
// $10" stays money. A formula KaTeX cannot read says why in plain words, after a pause, with the
// last good drawing kept faint meanwhile; the source is never changed. While an input method is
// choosing a word, the preview waits.
import { syntaxTree } from "@codemirror/language";
import { type EditorState, StateField } from "@codemirror/state";
import {
  type EditorView,
  showTooltip,
  type Tooltip,
  type TooltipView,
  type ViewUpdate,
} from "@codemirror/view";
import type { SyntaxNode } from "@lezer/common";
import katex from "katex";
import { renderMap } from "./drawn.ts";
import { writing } from "./focus.ts";
import { INLINE_MATHS } from "./inlineMaths.ts";
import { KATEX_COMMANDS } from "./katexCommands.ts";

export { INLINE_MATHS };

const HUGE_LENGTH = /-?\d+(\.\d+)?(em|ex|px|pt|mm|cm|in)/g;

/** A style with a length past 40 em, as core's last pass judges it (render.ts, hugeStyle). */
export function hugeStyle(style: string): boolean {
  for (const m of style.matchAll(HUGE_LENGTH)) {
    const n = Math.abs(Number.parseFloat(m[0]));
    const em = m[2] === "em" || m[2] === "ex" ? n : n / 16;
    if (em > 40) return true;
  }
  return false;
}

/**
 * A formula drawn into `el` with the limits core draws maths with, and its last pass over sizes
 * (Codex: a formula drawn here alone could cover the editor with 20,000-em boxes). Throws KaTeX's
 * error when asked to.
 */
export function typeset(el: HTMLElement, tex: string, display: boolean, throwOnError: boolean) {
  el.innerHTML = katex.renderToString(tex, {
    displayMode: display,
    throwOnError,
    output: "html",
    trust: false,
    strict: "ignore",
    maxSize: 20,
    maxExpand: 500,
  });
  for (const s of el.querySelectorAll<HTMLElement>("[style]"))
    if (hugeStyle(s.getAttribute("style") ?? "")) s.removeAttribute("style");
}

/** The formula the cursor is in: where its source is, and the LaTeX inside its dollars. */
export interface Formula {
  from: number;
  to: number;
  tex: string;
  display: boolean;
}

const CODE = new Set(["InlineCode", "FencedCode", "CodeBlock", "CodeText", "HTMLBlock", "Comment"]);

/** The LaTeX of a `$$` block, its quote marks taken off; null if it is not closed as written. */
function blockTex(state: EditorState, from: number, to: number): string | null {
  let source = state.doc.sliceString(from, to);
  if (/^[ \t]*>/.test(state.doc.lineAt(from).text))
    source = source.replace(/^[ \t]*(?:>[ \t]?)*/gm, "");
  source = source.trim();
  // As drawn.ts draws it: a $$ that never closes is left as written.
  if (source.length < 4 || !source.startsWith("$$") || !source.endsWith("$$")) return null;
  if (/\n\s*\n/.test(source)) return null;
  return source.slice(2, -2);
}

/**
 * The formula holding the cursor, as the note's render found it, or one typed in this line since,
 * by Reading's rule; never inside code. Only for one cursor with nothing selected.
 */
export function formulaAt(state: EditorState): Formula | null {
  const { ranges, main } = state.selection;
  if (ranges.length !== 1 || !main.empty) return null;
  const head = main.head;
  for (const b of state.field(renderMap, false) ?? []) {
    if (b.from >= head || b.to <= head) continue;
    if (b.kind === "math") {
      const tex = blockTex(state, b.from, b.to);
      if (tex !== null) return { from: b.from, to: b.to, tex, display: true };
    }
    if (b.kind === "inlineMath") {
      const m = /^(\${1,2})([\s\S]*)\1$/.exec(state.doc.sliceString(b.from, b.to));
      // Not when the text has since become two formulas, `$a$ and $b$`, until the next render.
      if (m?.[2] && !/(?<!\\)\$/.test(m[2]))
        return { from: b.from, to: b.to, tex: m[2], display: false };
    }
  }
  const line = state.doc.lineAt(head);
  const tree = syntaxTree(state);
  for (const m of line.text.matchAll(INLINE_MATHS)) {
    const from = line.from + (m.index ?? 0);
    const to = from + m[0].length;
    if (from >= head || to <= head) continue;
    for (let n: SyntaxNode | null = tree.resolveInner(from, 1); n; n = n.parent)
      if (CODE.has(n.name)) return null;
    return { from, to, tex: m[1] ?? "", display: false };
  }
  return null;
}

/** Words of an error: plain text, and code shown as code. */
export type Words = (string | { code: string })[];

/** Optimal string alignment distance: an edit, an insertion, a deletion or two letters swapped. */
function distance(a: string, b: string): number {
  const d: number[][] = Array.from({ length: a.length + 1 }, (_, i) => [i]);
  for (let j = 1; j <= b.length; j++) (d[0] as number[])[j] = j;
  for (let i = 1; i <= a.length; i++)
    for (let j = 1; j <= b.length; j++) {
      const row = d[i] as number[];
      const up = d[i - 1] as number[];
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      row[j] = Math.min(
        (up[j] as number) + 1,
        (row[j - 1] as number) + 1,
        (up[j - 1] as number) + cost,
      );
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1])
        row[j] = Math.min(row[j] as number, ((d[i - 2] as number[])[j - 2] as number) + 1);
    }
  return (d[a.length] as number[])[b.length] as number;
}

/** The command KaTeX knows nearest to one it does not, if one is near enough: `fracc` gives `frac`. */
export function nearestCommand(name: string): string | null {
  const lower = name.toLowerCase();
  const same =
    KATEX_COMMANDS.find((c) => c === lower) ??
    KATEX_COMMANDS.find((c) => c.toLowerCase() === lower);
  if (same) return same;
  const most = name.length <= 4 ? 1 : 2;
  let best: string | null = null;
  let bestScore = Number.POSITIVE_INFINITY;
  for (const c of KATEX_COMMANDS) {
    if (Math.abs(c.length - name.length) > most) continue;
    const d = distance(name, c);
    if (d > most) continue;
    // Nearer first; then one that starts as typed; then one as long.
    const score = d * 100 + (c[0] === name[0] ? 0 : 10) + Math.abs(c.length - name.length);
    if (score < bestScore) {
      best = c;
      bestScore = score;
    }
  }
  return best;
}

/** Braces opened and not closed, backslashed ones aside. */
function openBraces(tex: string): number {
  let depth = 0;
  for (const m of tex.matchAll(/\\.|[{}]/g)) {
    if (m[0] === "{") depth++;
    else if (m[0] === "}") depth--;
  }
  return depth;
}

/** KaTeX's error, said in plain words; what it cannot say plainly, it says gently. */
export function plainError(raw: string, tex: string): Words {
  let m = /^Undefined control sequence: (\\[A-Za-z@]+|\\.)/.exec(raw);
  if (m) {
    const name = m[1] as string;
    const near = /^\\[A-Za-z]+$/.test(name) ? nearestCommand(name.slice(1)) : null;
    return near
      ? [{ code: name }, " is not a command KaTeX knows; ", { code: `\\${near}` }, " is."]
      : [{ code: name }, " is not a command KaTeX knows."];
  }
  if (/^Unexpected end of input in a macro argument|^Expected '\}', got 'EOF'/.test(raw)) {
    if (openBraces(tex) > 0) return ["A ", { code: "{" }, " is not closed."];
    if (/expected '\]'/.test(raw)) return ["A ", { code: "[" }, " is not closed."];
    const last = /\\([A-Za-z]+)[^\\]*$/.exec(tex)?.[1];
    return last
      ? [{ code: `\\${last}` }, " needs more after it."]
      : ["The formula stops before it is finished."];
  }
  m = /^Expected group (?:after|as argument to) '(.+)'/.exec(raw);
  if (m) return [{ code: m[1] as string }, " needs something after it."];
  if (/^Expected '\\right', got 'EOF'/.test(raw))
    return ["A ", { code: "\\left" }, " needs a ", { code: "\\right" }, " to close it."];
  if (/^Expected & or \\\\ or \\cr or \\end/.test(raw))
    return ["A ", { code: "\\begin" }, " needs an ", { code: "\\end" }, " to close it."];
  m = /^Expected 'EOF', got '(.+)'/.exec(raw);
  if (m) {
    const got = m[1] as string;
    if (got === "}") return ["A ", { code: "}" }, " has no ", { code: "{" }, " before it."];
    if (got === "\\right")
      return ["A ", { code: "\\right" }, " has no ", { code: "\\left" }, " before it."];
    if (got === "\\end")
      return ["An ", { code: "\\end" }, " has no ", { code: "\\begin" }, " before it."];
    if (got === "&")
      return [
        { code: "&" },
        " works only inside an environment, such as ",
        { code: "\\begin{aligned}" },
        ".",
      ];
    if (got === "#") return [{ code: "#" }, " needs a backslash here: ", { code: "\\#" }, "."];
    return [{ code: got }, " is not expected here."];
  }
  if (/^Double superscript/.test(raw))
    return [
      "Two ",
      { code: "^" },
      " in a row; group one in braces, as in ",
      { code: "{a^b}^c" },
      ".",
    ];
  if (/^Double subscript/.test(raw))
    return [
      "Two ",
      { code: "_" },
      " in a row; group one in braces, as in ",
      { code: "{a_b}_c" },
      ".",
    ];
  m = /^Invalid delimiter '(.+)' after '(.+)'/.exec(raw);
  if (m) return [{ code: m[1] as string }, " cannot follow ", { code: m[2] as string }, "."];
  m = /^No such environment: (.+?)(?: at |$)/.exec(raw);
  if (m) return [{ code: m[1] as string }, " is not an environment KaTeX knows."];
  m = /^Mismatch: (\\begin\{.*?\}) matched by (\\end\{.*?\})/.exec(raw);
  if (m)
    return [
      { code: m[1] as string },
      " is closed by ",
      { code: m[2] as string },
      "; the two names must match.",
    ];
  return ["KaTeX cannot draw this formula yet."];
}

/**
 * The longest formula drawn while it is written (Codex: 50,000 characters took KaTeX 350 ms, which
 * a key arriving meanwhile would wait for); a longer one is drawn when the cursor leaves it.
 */
const MOST_CHARS = 2000;

/** How long typing pauses before a formula that cannot be drawn says why. */
const SAY_MS = 600;
/** How soon after a key the formula is drawn again: out of the key's own frame. */
const DRAW_MS = 30;

class Preview implements TooltipView {
  dom: HTMLElement;
  readonly maths: HTMLElement;
  readonly words: HTMLElement;
  tex: string | null = null;
  display = false;
  drew = false;
  timer: ReturnType<typeof setTimeout> | undefined;
  say: ReturnType<typeof setTimeout> | undefined;

  constructor(readonly view: EditorView) {
    this.dom = document.createElement("div");
    this.dom.className = "maths-preview is-empty";
    this.maths = document.createElement("div");
    this.maths.className = "maths-preview-drawing";
    // The source is what a screen reader reads; the words of an error are said politely.
    this.maths.setAttribute("aria-hidden", "true");
    this.words = document.createElement("div");
    this.words.className = "maths-preview-words";
    this.words.setAttribute("aria-live", "polite");
    this.dom.append(this.maths, this.words);
    this.draw(true);
  }

  update(u: ViewUpdate) {
    if (u.docChanged || u.selectionSet || u.startState.field(preview) !== u.state.field(preview))
      this.soon();
  }

  soon() {
    clearTimeout(this.timer);
    this.timer = setTimeout(() => this.draw(false), DRAW_MS);
  }

  draw(first: boolean) {
    // An input method choosing a word: the preview waits for it.
    if (this.view.composing) return this.soon();
    const shown = this.view.state.field(preview, false);
    if (!shown) return;
    const { tex, display } = shown.formula;
    if (tex === this.tex && display === this.display) return;
    this.tex = tex;
    this.display = display;
    clearTimeout(this.say);
    if (!tex.trim()) {
      this.drew = false;
      this.dom.classList.remove("is-stale");
      this.maths.replaceChildren();
      this.show(["Write LaTeX here, such as ", { code: "\\frac{a}{b}" }, "."]);
      return;
    }
    if (tex.length > MOST_CHARS) {
      // The last drawing stays, faint, as while a formula is unfinished.
      if (this.drew) this.dom.classList.add("is-stale");
      this.show(["A formula this long is drawn when the cursor leaves it."]);
      return;
    }
    try {
      typeset(this.maths, tex, display, true);
      this.drew = true;
      this.dom.classList.remove("is-stale");
      this.show(null);
    } catch (e) {
      const raw = e instanceof katex.ParseError ? (e.rawMessage ?? e.message) : "";
      // The last good drawing stays, faint, while typing goes on; the reason comes after a pause.
      if (this.drew) this.dom.classList.add("is-stale");
      else this.maths.replaceChildren();
      const words = plainError(raw, tex);
      if (first) this.show(words);
      else this.say = setTimeout(() => this.show(words), SAY_MS);
    }
  }

  show(words: Words | null) {
    this.words.replaceChildren();
    for (const w of words ?? []) {
      if (typeof w === "string") this.words.append(w);
      else {
        const c = document.createElement("code");
        c.textContent = w.code;
        this.words.append(c);
      }
    }
    this.words.hidden = !words;
    this.dom.classList.toggle("is-empty", !words && !this.drew);
  }

  destroy() {
    clearTimeout(this.timer);
    clearTimeout(this.say);
  }
}

interface Shown {
  formula: Formula;
  tip: Tooltip;
}

/** The formula being written in, while writing, and the preview above it. */
export const preview = StateField.define<Shown | null>({
  create: () => null,
  update(value, tr) {
    if (
      !tr.docChanged &&
      !tr.selection &&
      tr.startState.field(writing, false) === tr.state.field(writing, false) &&
      tr.startState.field(renderMap, false) === tr.state.field(renderMap, false)
    )
      return value;
    const formula = tr.state.field(writing, false) ? formulaAt(tr.state) : null;
    if (!formula) return null;
    // The same formula keeps its preview, so it is never made again while typing.
    if (value && value.formula.from === formula.from && value.formula.display === formula.display)
      return { formula, tip: value.tip };
    return {
      formula,
      tip: { pos: formula.from, above: true, create: (view) => new Preview(view) },
    };
  },
  provide: (f) => showTooltip.from(f, (v) => v?.tip ?? null),
});

/** The maths preview, with the piece on. */
export const mathsPreview = [preview];
