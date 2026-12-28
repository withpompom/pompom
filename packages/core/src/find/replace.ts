// Replacing in a note's shown words, checked, not guessed (docs/find-replace-plan.md, 4.3). The
// matches are found as the find bar finds them (one matcher, find/match.ts), each is written into
// the file where its words sit, and the changes are made on a scratch copy parsed by core's own
// parser, changed top-level blocks only, in the note's context (its link and footnote definitions).
// A change is kept only if its block shows exactly what was asked, its structure is the same (the
// same kinds of blocks and inline marks, every link leading to the same place) and the rest of the
// note is untouched. A failing set is narrowed down by halving, each level of every block parsed at
// once in small windows, then checked whole. Pure, with no Node or browser dependency: the page's
// bar and the commands both use it, and nothing here writes.
//
// Positions are kept apart by kind: the check works in the parser's (NFC, `\n` line ends); what it
// gives back is in the editor's (render/positions.ts).

import type { Nodes, Root, RootContent } from "mdast";
import { parseTreeUncached as parseTree } from "../markdown/tree.ts";
import { editorText, parserToEditor } from "../render/positions.ts";
import {
  type FindOptions,
  findInSegments,
  type LeftReason,
  type Match,
  placeMatch,
  type Segment,
  segmentsOf,
  wholeAt,
} from "./match.ts";
import { expandReplacement } from "./pattern-match.ts";
import { shownRuns } from "./runs.ts";
import { type ShownRun, sourceLength } from "./spans.ts";

/** One replacement: the source range, what is written there, and what it should show. */
export interface Edit {
  from: number;
  to: number;
  /** What is written into the file. */
  insert: string;
  /** What the block should show in the match's place (the replacement as typed). */
  want: string;
  /** Inside code: never escaped. */
  code?: boolean;
}

export interface Checked {
  kept: Edit[];
  left: Edit[];
  /** How many parses the check took. */
  parses: number;
  /** Milliseconds by phase, for the bench. */
  timing?: Record<string, number>;
}

export interface CheckOptions {
  /** False parses letters-for-letters edits too (the bench times the parse path with it). */
  inert?: boolean;
}

/** ASCII punctuation markdown may read as formatting; a backslash keeps it plain words. */
const SIGNIFICANT = /[\\`*_{}[\]<>()#+\-.!|~$&=:^"']/g;
/** Only letters (Chinese included), no digits, marks of their own or spaces. */
const LETTERS = /^\p{L}+$/u;
/** A neighbour that may join letters to markup. */
/** A letter of a word, for the whole word round a fast-path edit. */
const WORD_CHAR = /\p{L}/u;
/** Words that may begin a link written bare (GFM's autolinks, and `mailto:`/`xmpp:`). */
const LINKY = /www|https?|ftp|mailto|xmpp/i;
const NEAR = /[&;@:/.\\_*~=^[\]()<>`$#|\d]/;

/** Whether a range lies in one plain text node, outside any link reference or tag. */
function inText(block: Nodes, from: number, to: number, parsed: string): boolean {
  let found = false;
  const walk = (n: Nodes, risky: boolean): void => {
    if (found) return;
    const a = n.position?.start.offset ?? -1;
    const b = n.position?.end.offset ?? -1;
    if (b < from || a > to) return;
    if (n.type === "text" && a <= from && to <= b && !risky) {
      // Written as it shows: no escape, entity or folded line in the node.
      found = n.value === parsed.slice(a, b);
      return;
    }
    if ("children" in n)
      for (const c of n.children as Nodes[])
        walk(c, risky || c.type === "linkReference" || c.type === "imageReference");
  };
  walk(block, false);
  return found;
}

/** The marker between texts checked together. */
const MARK = /^<!--pompom-check-(\d+)-->$/;
const escapeWords = (s: string) => s.replace(SIGNIFICANT, "\\$&");

/** A link definition's or footnote's identifier, as mdast normalises it. */
type Defs = Map<string, string>;

/** A block's structure: every node's kind and what decides where it leads, never its words. */
function shape(node: Nodes, defs: Defs, out: string[] = []): string[] {
  const n = node as Nodes & Record<string, unknown>;
  let s: string = node.type;
  switch (node.type) {
    case "heading":
      s += node.depth;
      break;
    case "list":
      s += `${node.ordered ? "o" : "u"}${node.spread ? "s" : ""}`;
      break;
    case "code":
      s += `:${node.lang ?? ""}`;
      break;
    case "link":
    case "image":
      s += `>${node.url}`;
      break;
    case "linkReference":
    case "imageReference":
      // Where it leads: its definition, which the new words must not change (`[old]` to `[new]`).
      s += `>${defs.get(node.identifier) ?? "?"}:${node.referenceType}`;
      break;
    case "footnoteReference":
      s += `>${node.identifier}`;
      break;
    default:
      if (n.type === "wikiLink") s += `>${n.target}#${n.anchor ?? ""}${n.embed ? "!" : ""}`;
  }
  out.push(s);
  if ("children" in node) for (const c of node.children as Nodes[]) shape(c, defs, out);
  else out.push(".");
  return out;
}

/** What a block shows, its segments apart, and the place in it of a legal edge in the source. */
interface Shown {
  text: string;
  /** Where a source position is in the shown words, if a change may begin or end there. */
  at(pos: number): number | undefined;
}

/** Where a source position is in one run's shown words, if it is at a legal edge there. */
function inRun(run: ShownRun, q: number): number | undefined {
  const pieces = run.pieces ?? [];
  let p = run.at;
  let k = 0;
  let j = 0;
  let best: number | undefined;
  while (k < run.text.length && p <= q) {
    if (j < pieces.length && pieces[j] === k) {
      const shown = pieces[j + 1] as number;
      const stored = pieces[j + 2] as number;
      const src = sourceLength(stored);
      // A piece that cannot be cut: its edges only, and only where the walk placed it.
      if (stored >= 0) {
        if (q === p) best = k;
        if (q === p + src) best = k + shown;
      }
      p += src;
      k += shown;
      j += 3;
      continue;
    }
    // One character for one, up to the next piece: every place in it is an edge.
    const n = (j < pieces.length ? (pieces[j] as number) : run.text.length) - k;
    if (q >= p && q <= p + n) best = k + (q - p);
    p += n;
    k += n;
  }
  return best;
}

function shownOf(block: Nodes, parsed: string): Shown {
  const runs: ShownRun[] = shownRuns(block, parsed);
  const parts: string[] = [];
  const starts: number[] = [];
  let len = 0;
  for (const run of runs) {
    if (run.seg) {
      parts.push(" ");
      len++;
    }
    starts.push(len);
    parts.push(run.text);
    len += run.text.length;
  }
  return {
    text: parts.join(""),
    // Worked out only for the places asked about: most of a block's words never are.
    at(pos) {
      let lo = 0;
      let hi = runs.length - 1;
      let last = -1;
      while (lo <= hi) {
        const mid = (lo + hi) >> 1;
        if ((runs[mid] as ShownRun).at <= pos) {
          last = mid;
          lo = mid + 1;
        } else hi = mid - 1;
      }
      // A place at one run's end and the next one's start is the later run's.
      for (let i = last; i >= 0 && i >= last - 1; i--) {
        const k = inRun(runs[i] as ShownRun, pos);
        if (k !== undefined) return (starts[i] as number) + k;
      }
      return undefined;
    },
  };
}

/** The note's definitions, as written, and where each leads. */
function definitionsOf(tree: Root, parsed: string): { text: string; defs: Defs } {
  const defs: Defs = new Map();
  const parts: string[] = [];
  for (const c of tree.children) {
    if (c.type === "definition") {
      defs.set(c.identifier, c.url);
      parts.push(parsed.slice(c.position?.start.offset, c.position?.end.offset));
    } else if (c.type === "footnoteDefinition") parts.push(`[^${c.label ?? c.identifier}]: .`);
  }
  return { text: parts.join("\n\n"), defs };
}

const apply = (text: string, base: number, edits: readonly Edit[]) => {
  let out = "";
  let p = 0;
  for (const e of edits) {
    out += text.slice(p, e.from - base) + e.insert;
    p = e.to - base;
  }
  return out + text.slice(p);
};

interface Group {
  block: RootContent;
  from: number;
  to: number;
  source: string;
  readonly shape: string;
  readonly shown: Shown;
  edits: Edit[];
}

/**
 * Checks a set of replacements on a note (the parser's copy) and keeps those that hold. Pure: it
 * writes nothing.
 */
export function checkEdits(
  parsed: string,
  edits: readonly Edit[],
  options: CheckOptions = {},
  /** The note's tree, when it was parsed already (the page has its last render). */
  given?: Root,
): Checked {
  let parses = 0;
  const parse = (t: string) => {
    parses++;
    return parseTree(t);
  };
  const tree = given ?? parse(parsed);
  const { text: defsText, defs } = definitionsOf(tree, parsed);
  const tail = defsText ? `\n\n${defsText}\n` : "\n";
  const tops = tree.children;
  const left: Edit[] = [];
  const groups: Group[] = [];
  const sorted = [...edits].sort((a, b) => a.from - b.from);
  let g: Group | undefined;
  let bi = 0;
  for (const e of sorted) {
    while (bi < tops.length && (tops[bi]?.position?.end.offset ?? 0) < e.to) bi++;
    const block = tops[bi];
    const from = block?.position?.start.offset ?? -1;
    const to = block?.position?.end.offset ?? -1;
    if (!block || e.from < from || e.to > to || block.type === "definition") {
      left.push(e);
      continue;
    }
    if (g?.block !== block) {
      // Worked out only when asked: most blocks of a large Replace all never need them.
      let sh: string | undefined;
      let sn: Group["shown"] | undefined;
      g = {
        block,
        from,
        to,
        source: parsed.slice(from, to),
        get shape() {
          sh ??= shape(block, defs).join(" ");
          return sh;
        },
        get shown() {
          sn ??= shownOf(block, parsed);
          return sn;
        },
        edits: [],
      };
      groups.push(g);
    }
    g.edits.push(e);
  }

  /**
   * Several texts parsed at once, in the note's context: each text's top-level nodes, or null for
   * one that ran into the next (a fence left open swallows the marker after it).
   */
  const batch = (texts: readonly string[]): (RootContent[] | null)[] => {
    if (!texts.length) return [];
    const joined = texts.map((t, i) => `${t}\n\n<!--pompom-check-${i}-->\n\n`).join("") + tail;
    const t = parse(joined);
    const out: (RootContent[] | null)[] = texts.map(() => null);
    let cur: RootContent[] = [];
    let next = 0;
    for (const c of t.children) {
      const m = c.type === "html" ? MARK.exec(c.value) : null;
      if (m) {
        const n = Number(m[1]);
        // A marker out of turn: the texts before it ran together, and stay null.
        if (n === next) out[n] = cur;
        cur = [];
        next = n + 1;
      } else cur.push(c);
    }
    return out;
  };

  /** What a block should show with these edits; null if an edit is not at shown edges. */
  const wanted = (gr: Group, set: readonly Edit[]): string | null => {
    let out = "";
    let p = 0;
    for (const e of set) {
      const a = gr.shown.at(e.from);
      const b = gr.shown.at(e.to);
      if (a === undefined || b === undefined || a < p) return null;
      out += gr.shown.text.slice(p, a) + e.want;
      p = b;
    }
    return out + gr.shown.text.slice(p);
  };

  /** Whether a block holds with these edits: one parse of it alone, in the note's context. */
  const holds = (gr: Group, set: readonly Edit[]): { ok: boolean; diff: number } => {
    const want = wanted(gr, set);
    if (want === null) return { ok: false, diff: -1 };
    const own = apply(gr.source, gr.from, set);
    const nodes = batch([own])[0] ?? null;
    const text = `${own}\n\n<!--pompom-check-0-->\n\n`;
    const first = nodes?.[0];
    if (!first || nodes.length !== 1) return { ok: false, diff: 0 };
    const got = shownOf(first, text).text;
    const ok = shape(first, defs).join(" ") === gr.shape && got === want;
    return { ok, diff: -1 };
  };

  /** The last resort when halves hold apart but not together: add one at a time. */
  const settleOneByOne = (gr: Group, set: Edit[]): Edit[] => {
    const kept: Edit[] = [];
    for (const e of set) {
      if (holds(gr, [...kept, e]).ok) kept.push(e);
      else if (!e.code && e.insert === e.want) {
        const escaped = { ...e, insert: escapeWords(e.want) };
        if (escaped.insert !== e.insert && holds(gr, [...kept, escaped]).ok) kept.push(escaped);
      }
    }
    return kept;
  };

  /** Whether one parsed text shows what was asked, with the block's own structure. */
  const same = (nodes: RootContent[] | null, text: string, shapeWas: string, want: string | null) =>
    !!nodes &&
    nodes.length === 1 &&
    want !== null &&
    shape(nodes[0] as Nodes, defs).join(" ") === shapeWas &&
    shownOf(nodes[0] as Nodes, text).text === want;

  const timing: Record<string, number> = {};
  const lap = (name: string, since: number) => {
    timing[name] = (timing[name] ?? 0) + performance.now() - since;
  };

  const kept: Edit[] = [];
  let t0 = performance.now();
  // 0. Letters for letters: an edit that writes only letters in place of only letters, inside one
  // text node written as it shows, outside a link reference, with neither neighbour able to join
  // them to markup (an entity's `&` or `;`, an address's `@ : / .`, a delimiter that may read them
  // differently, a digit that could begin a list), changes no structure, so it needs no parse.
  // Each neighbour is argued in a test (find/replace.test.ts).
  if (options.inert !== false)
    for (const gr of groups) {
      if (
        gr.block.type !== "paragraph" &&
        gr.block.type !== "heading" &&
        gr.block.type !== "list" &&
        gr.block.type !== "blockquote" &&
        gr.block.type !== "table"
      )
        continue;
      // The whole word the new letters land in, with the letters either side: `hxxp` made `http`
      // would read as a link (Codex review of step 7). A word another edit also reaches is parsed.
      const wordOf = (e: Edit, i: number, edits: Edit[]): string | null => {
        let a = e.from;
        while (a > 0 && WORD_CHAR.test(parsed[a - 1] as string)) a--;
        let b = e.to;
        while (b < parsed.length && WORD_CHAR.test(parsed[b] as string)) b++;
        const before = edits[i - 1];
        const after = edits[i + 1];
        if ((before && before.to >= a) || (after && after.from <= b)) return null;
        return parsed.slice(a, e.from) + e.want + parsed.slice(e.to, b);
      };
      const isInert = (e: Edit, i: number, edits: Edit[]) => {
        if (
          !LETTERS.test(e.want) ||
          !LETTERS.test(parsed.slice(e.from, e.to)) ||
          NEAR.test(parsed[e.from - 1] ?? "") ||
          NEAR.test(parsed[e.to] ?? "")
        )
          return false;
        const word = wordOf(e, i, edits);
        return word !== null && !LINKY.test(word) && inText(gr.block, e.from, e.to, parsed);
      };
      if (gr.edits.every(isInert)) {
        kept.push(...gr.edits);
        gr.edits = [];
      }
    }
  lap("inert", t0);

  // 1. Every changed block at once, with all its edits: most replacements hold here, in one parse.
  t0 = performance.now();
  const pending = groups.filter((gr) => gr.edits.length);
  const texts = pending.map((gr) => apply(gr.source, gr.from, gr.edits));
  const first = batch(texts);
  const joinedText = texts.map((t, i) => `${t}\n\n<!--pompom-check-${i}-->\n\n`).join("") + tail;
  const failing: Group[] = [];
  pending.forEach((gr, i) => {
    const nodes = first[i] ?? null;
    if (same(nodes, joinedText, gr.shape, wanted(gr, gr.edits))) kept.push(...gr.edits);
    else failing.push(gr);
  });
  lap("together", t0);

  // 2. In the blocks that failed: halving, every candidate of a level parsed at once, each in a
  // window of its own lines around its edits (so a level costs about one parse of the blocks), as
  // typed and, for a single edit, then escaped. Windows only narrow: each block's survivors are
  // checked once more whole.
  t0 = performance.now();
  const WINDOW = 24;
  interface Cand {
    gr: Group;
    set: Edit[];
  }
  /** A candidate's window: whole lines where short, else cut to words, with a word before it. */
  const windowOf = (c: Cand): { text: string; base: number; lead: string } => {
    const src = c.gr.source;
    const f = (c.set[0] as Edit).from - c.gr.from;
    const t = (c.set[c.set.length - 1] as Edit).to - c.gr.from;
    let a = src.lastIndexOf("\n", f - 1) + 1;
    let b = src.indexOf("\n", t);
    if (b < 0) b = src.length;
    let lead = "";
    if (f - a > WINDOW) {
      const cut = src.indexOf(" ", f - WINDOW);
      if (cut >= 0 && cut < f) {
        a = cut + 1;
        // Mid-line: a word first, so nothing in the window starts a line that does not.
        lead = "w ";
      }
    }
    if (b - t > WINDOW) {
      const cut = src.lastIndexOf(" ", t + WINDOW);
      if (cut >= t) b = cut;
    }
    return { text: lead + src.slice(a, b), base: c.gr.from + a - lead.length, lead };
  };
  /** Each candidate: whether its window shows what was asked, with the window's own structure. */
  const level = (cands: Cand[]): boolean[] => {
    const wins = cands.map(windowOf);
    const orig = batch(wins.map((w) => w.text));
    const origText = wins.map((w, i) => `${w.text}\n\n<!--pompom-check-${i}-->\n\n`).join("");
    let at = 0;
    const want: (string | null)[] = [];
    const was: string[] = [];
    const changed: string[] = [];
    wins.forEach((w, i) => {
      const c = cands[i] as Cand;
      const nodes = orig[i];
      const sep = `\n\n<!--pompom-check-${i}-->\n\n`.length;
      // Window positions are the note's, less its base, plus where it sits in the batch.
      const leadless = w.base + w.lead.length;
      const edits = c.set.map((e) => ({
        ...e,
        from: e.from - leadless + w.lead.length,
        to: e.to - leadless + w.lead.length,
      }));
      changed.push(apply(w.text, 0, edits));
      if (nodes && nodes.length === 1) {
        const sh = shownOf(nodes[0] as Nodes, origText);
        let out = "";
        let p = 0;
        let ok = true;
        for (const e of edits) {
          const x = sh.at(e.from + at);
          const y = sh.at(e.to + at);
          if (x === undefined || y === undefined || x < p) {
            ok = false;
            break;
          }
          out += sh.text.slice(p, x) + e.want;
          p = y;
        }
        want.push(ok ? out + sh.text.slice(p) : null);
        was.push(shape(nodes[0] as Nodes, defs).join(" "));
      } else {
        want.push(null);
        was.push("");
      }
      at += w.text.length + sep;
    });
    const got = batch(changed);
    const gotText = changed.map((t, i) => `${t}\n\n<!--pompom-check-${i}-->\n\n`).join("");
    return cands.map((_, i) => same(got[i] ?? null, gotText, was[i] as string, want[i] ?? null));
  };
  const survivors = new Map<Group, Edit[]>();
  let cands: Cand[] = [];
  for (const gr of failing) {
    survivors.set(gr, []);
    const mid = gr.edits.length >> 1;
    if (gr.edits.length === 1) cands.push({ gr, set: gr.edits });
    else cands.push({ gr, set: gr.edits.slice(0, mid) }, { gr, set: gr.edits.slice(mid) });
  }
  let escapes: Cand[] = [];
  while (cands.length || escapes.length) {
    const all = [...cands, ...escapes];
    const ok = level(all);
    const next: Cand[] = [];
    const nextEscapes: Cand[] = [];
    all.forEach((c, i) => {
      const isEscape = i >= cands.length;
      if (ok[i]) (survivors.get(c.gr) as Edit[]).push(...c.set);
      else if (c.set.length > 1) {
        const mid = c.set.length >> 1;
        next.push({ gr: c.gr, set: c.set.slice(0, mid) }, { gr: c.gr, set: c.set.slice(mid) });
      } else if (!isEscape) {
        const e = c.set[0] as Edit;
        const escaped = { ...e, insert: escapeWords(e.want) };
        if (!e.code && e.insert === e.want && escaped.insert !== e.insert)
          nextEscapes.push({ gr: c.gr, set: [escaped] });
      }
    });
    cands = next;
    escapes = nextEscapes;
  }
  lap("windows", t0);

  // 3. Each failing block's survivors, checked whole and together; one at a time if not.
  t0 = performance.now();
  const finals = failing.map((gr) =>
    apply(
      gr.source,
      gr.from,
      (survivors.get(gr) as Edit[]).sort((x, y) => x.from - y.from),
    ),
  );
  const fin = batch(finals);
  const finText = finals.map((t, i) => `${t}\n\n<!--pompom-check-${i}-->\n\n`).join("");
  failing.forEach((gr, i) => {
    const set = survivors.get(gr) as Edit[];
    if (!set.length) return;
    if (same(fin[i] ?? null, finText, gr.shape, wanted(gr, set))) kept.push(...set);
    else kept.push(...settleOneByOne(gr, set));
  });
  lap("narrow", t0);
  kept.sort((a, b) => a.from - b.from);
  const keptAt = new Set(kept.map((k) => k.from));
  for (const e of sorted) if (!keptAt.has(e.from)) left.push(e);
  return { kept, left: [...new Set(left)].sort((a, b) => a.from - b.from), parses, timing };
}

/** A note made ready for finding and replacing: its parser's copy, its tree, its shown words. */
export interface NoteWords {
  /** The note as written (the editor's text, or the file's). */
  raw: string;
  /** The parser's copy: NFC, `\n` line ends. */
  parsed: string;
  tree: Root;
  /** Its shown words, as the find bar searches them, in the parser's positions. */
  segments: Segment[];
  /** The parser's positions to the editor's. */
  toEditor: (pos: number) => number;
}

export function noteWords(raw: string): NoteWords {
  // The parser drops one byte order mark and counts its places without it, so its copy has one less:
  // with it, every place was one off and no word of such a note was found (19 December 2026).
  const mark = raw.startsWith("\uFEFF") ? 1 : 0;
  const words = raw.slice(mark);
  const parsed = words.normalize("NFC").replace(/\r\n?/g, "\n");
  // Parsed with its mark: without it, a second mark would go too, and words read as properties.
  const tree = parseTree(mark ? `\uFEFF${parsed}` : parsed);
  const runs: ShownRun[] = [];
  for (const c of tree.children) runs.push(...shownRuns(c, parsed));
  const at = parserToEditor(words);
  return { raw, parsed, tree, segments: segmentsOf(runs), toEditor: (pos) => at(pos) + mark };
}

export { expandReplacement };

/** The most matches a search finds, and a result's largest size against the note's. */
export const MAX_MATCHES = 10_000;
const MAX_GROWTH = 2;

/** Plain words: the matches, in the parser's positions, as the find bar finds them. */
export function findWords(note: NoteWords, find: string, options: FindOptions = {}): Match[] {
  return findInSegments(note.segments, find, options);
}

/** A pattern's hit in a segment's shown words, with its groups (`$1` to `$9`). */
export interface PatternHit {
  segment: number;
  from: number;
  to: number;
  groups?: readonly (string | undefined)[];
}

/** A match found, and the words it is to show. */
export interface Found {
  match: Match;
  with: string;
}

/**
 * A pattern's hits as matches (in the parser's positions), each with its replacement. Whole words
 * is Pompom's own test, never JavaScript's `\b`. A hit that begins or ends inside a piece that
 * cannot be cut is no match.
 */
export function foundByPattern(
  note: NoteWords,
  hits: readonly PatternHit[],
  replace: string,
  options: FindOptions = {},
): Found[] {
  const out: Found[] = [];
  for (const h of hits) {
    const s = note.segments[h.segment];
    if (!s) continue;
    if (options.wholeWords && !wholeAt(s.text, h.from, h.to)) continue;
    const match = placeMatch(s, h.from, h.to);
    if (!match) continue;
    out.push({ match, with: expandReplacement(replace, s.text.slice(h.from, h.to), h.groups) });
  }
  return out.sort((a, b) => a.match.from - b.match.from);
}

/** Why a match is not replaced: left by the rules, or by the check. */
export type NotReplaced = LeftReason | "check";

/** A match, in the editor's positions. */
export interface PlannedMatch {
  from: number;
  to: number;
  left?: NotReplaced;
}

/** One change to the editor's text. */
export interface Change {
  from: number;
  to: number;
  insert: string;
}

export type ReplacePlan =
  | {
      /** Every match (the count), in order, each marked if it is not replaced. */
      matches: PlannedMatch[];
      /** The checked changes, in order, as one step. */
      changes: Change[];
      replaced: number;
      left: number;
      parses: number;
    }
  | { tooMuch: true };

/**
 * Replaces the matches found (all, or only the nth, counted from 0 over every match): each is
 * written where its words sit, checked on a scratch copy, and kept or left. Pure: the changes come
 * back for the editor (one transaction) or the command (one safe write) to make.
 */
export function planReplace(note: NoteWords, found: readonly Found[], only?: number): ReplacePlan {
  if (found.length > MAX_MATCHES) return { tooMuch: true };
  const asked = only === undefined ? found : found.slice(only, only + 1);
  // Only what will be replaced counts: a match not asked for, or left by the rules, changes nothing
  // (Codex review, 17 November 2026).
  let growth = 0;
  for (const f of asked) if (!f.match.left) growth += f.with.length - (f.match.to - f.match.from);
  if (note.parsed.length + growth > MAX_GROWTH * Math.max(note.parsed.length, 1))
    return { tooMuch: true };
  const edits: Edit[] = [];
  for (const f of asked)
    if (!f.match.left)
      edits.push({
        from: f.match.from,
        to: f.match.to,
        insert: f.with,
        want: f.with,
        ...(f.match.code ? { code: true } : {}),
      });
  const checked = checkEdits(note.parsed, edits, {}, note.tree);
  // The check may write more than asked (escapes keep the formatting): the limit holds for what is
  // actually written (Codex recheck, 17 November 2026).
  let written = 0;
  // A match whose ends fall inside letters the note writes another way (composed when read, as
  // `e` and two accents) cannot be written in the file by itself: left, never widened onto the
  // letters round it (Codex review of step 7).
  if (note.raw !== note.parsed) {
    const ed = editorText(note.raw);
    const at = note.toEditor;
    const exact = (e: Edit) =>
      ed.slice(at(e.from), at(e.to)).normalize("NFC").replace(/\r\n?/g, "\n") ===
      note.parsed.slice(e.from, e.to);
    checked.kept = checked.kept.filter(exact);
  }
  for (const e of checked.kept) written += e.insert.length - (e.to - e.from);
  if (note.parsed.length + written > MAX_GROWTH * Math.max(note.parsed.length, 1))
    return { tooMuch: true };
  const kept = new Map(checked.kept.map((e) => [e.from, e]));
  const at = note.toEditor;
  const askedSet = new Set(asked);
  let left = 0;
  const matches: PlannedMatch[] = found.map((f) => {
    const m: PlannedMatch = { from: at(f.match.from), to: at(f.match.to) };
    const why: NotReplaced | undefined =
      f.match.left ?? (askedSet.has(f) && !kept.has(f.match.from) ? "check" : undefined);
    if (why) {
      m.left = why;
      if (askedSet.has(f)) left++;
    }
    return m;
  });
  const changes: Change[] = checked.kept.map((e) => ({
    from: at(e.from),
    to: at(e.to),
    insert: e.insert,
  }));
  return { matches, changes, replaced: changes.length, left, parses: checked.parses };
}

/** The editor's text with the changes made: for the command, and for tests. */
export function applyChanges(raw: string, changes: readonly Change[]): string {
  const text = editorText(raw);
  let out = "";
  let p = 0;
  for (const c of changes) {
    out += text.slice(p, c.from) + c.insert;
    p = c.to;
  }
  out += text.slice(p);
  // A note written only with Windows line ends keeps them.
  return text === raw ? out : out.replace(/\n/g, "\r\n");
}
