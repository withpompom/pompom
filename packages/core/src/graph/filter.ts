// The Graph's one filter box. It recognises a phrase only when it names something real: a tag
// that exists (#robotics), a folder that exists (Projects), a period ("since March", "本周"),
// "private" or "not private", or a way in by name. Everything else is words, matched as Search
// matches them. Each phrase recognised is a chip that can be taken back as words.
import type { FactNote, Facts } from "./facts.ts";
import { findPeriods, type Period } from "./period.ts";
import { WAY_NAMES, WAY_WORDS, type WayId, way } from "./ways.ts";

export type ChipKind = "tag" | "folder" | "date" | "private" | "way";

export interface Chip {
  kind: ChipKind;
  /** The words in the box it was read from, as typed: give them back to take it as words. */
  text: string;
  /** What it means, as the box shows it: "tagged #film", "in Cameras". */
  label: string;
}

export interface FilterResult {
  chips: Chip[];
  /** What is left over, searched as Search does; empty when nothing is. */
  words: string;
  /** Every note it lights, most linked first. */
  lit: FactNote[];
  sentence: string;
}

const norm = (s: string) => s.normalize("NFC").toLowerCase();

interface Token {
  text: string;
  start: number;
  end: number;
}

/** Words, "quoted phrases" and folder:"a quoted path" (\" for a quote in it), with where each sits. */
function tokens(text: string): Token[] {
  const out: Token[] = [];
  const re = /folder:"(?:[^"\\]|\\.)*"?|"[^"]*"?|\S+/gi;
  for (let m = re.exec(text); m; m = re.exec(text))
    out.push({ text: m[0], start: m.index, end: m.index + m[0].length });
  return out;
}

const PRIVATE_WORDS: [RegExp, boolean][] = [
  [/^(?:not\s+private|public)$/i, false],
  [/^(?:非私密|不私密|公开)$/, false],
  [/^private$/i, true],
  [/^私密$/, true],
];

const vocabularies = new WeakMap<
  Map<string, FactNote>,
  { tags: Map<string, string>; folders: Map<string, Set<string>> }
>();

/** The tags and folders that exist, as this route sees them, by name in any case. */
function vocabulary(f: Facts) {
  const kept = vocabularies.get(f.notes);
  if (kept) return kept;
  const tags = new Map<string, string>();
  const folders = new Map<string, Set<string>>();
  for (const n of f.notes.values()) {
    // A nested tag names its parents too: #projects finds #projects/robots.
    for (const t of n.tags) {
      const parts = t.split("/");
      for (let k = 1; k <= parts.length; k++) {
        const name = parts.slice(0, k).join("/");
        if (name !== "" && !tags.has(norm(name))) tags.set(norm(name), name);
      }
    }
    for (let folder = n.folder; folder !== ""; ) {
      for (const key of [norm(folder), norm(folder.slice(folder.lastIndexOf("/") + 1))])
        (folders.get(key) ?? folders.set(key, new Set()).get(key))?.add(folder);
      const cut = folder.lastIndexOf("/");
      folder = cut < 0 ? "" : folder.slice(0, cut);
    }
  }
  const v = { tags, folders };
  vocabularies.set(f.notes, v);
  return v;
}

/** Read the box. `asWords` holds the text of chips to take as words instead. */
export function readFilter(f: Facts, text: string, asWords: string[] = []): FilterResult {
  const words = new Set(asWords.map((w) => norm(w.trim())));
  const keep = (t: string) => !words.has(norm(t.trim()));
  const placed: { at: number; chip: Chip }[] = [];
  const { tags, folders } = vocabulary(f);

  // Quoted phrases are words, and a #word is a tag when the tag exists; neither is read for a
  // period, so #2025 stays a tag. Runs of up to four other words may be private, a way in or a
  // folder (Projects/2025 stays a folder). Periods are read in what is left, and what is still
  // left is words, Chinese written with no spaces included (本周机器人).
  const toks = tokens(text);
  const left: { text: string; start: number; end: number; fixed: boolean }[] = [];
  const tagChips: string[] = [];
  const folderChips: Set<string>[] = [];
  let privacy: boolean | undefined;
  /** A folder: named in the box that has no notes here. */
  let emptyFolder: string | undefined;
  const ways: WayId[] = [];
  const plain = (t: Token) => !t.text.startsWith('"') && !t.text.startsWith("#");
  for (let i = 0; i < toks.length; i++) {
    const tok = toks[i] as Token;
    // folder:Projects/Robots, or folder:"Projects/My robots": that folder exactly, as a click on
    // a folder in the Graph's Files tab puts it in the box (docs/graph-column-plan.md). Always read
    // as a folder: one with no notes (or none this route may see) lights nothing and says so, the
    // same whether or not it exists, so the answer tells an outside client nothing.
    if (/^folder:/i.test(tok.text)) {
      const raw = tok.text.slice("folder:".length);
      const path = (
        raw.startsWith('"') ? raw.replace(/^"|"$/g, "").replace(/\\(.)/g, "$1") : raw
      ).replace(/\/+$/, "");
      if (path === "" || !keep(tok.text)) {
        left.push({ ...tok, fixed: true });
        continue;
      }
      const named = folders.get(norm(path));
      const exact = [...(named ?? [])].filter((x) => norm(x) === norm(path));
      // That folder exactly: never another folder of the same last name (Codex).
      const found = new Set(exact);
      if (found.size === 0) emptyFolder ??= path;
      folderChips.push(found);
      const shown = found.size ? [...found].sort() : [path];
      placed.push({
        at: tok.start,
        chip: { kind: "folder", text: tok.text, label: `in ${shown.join(" or ")}` },
      });
      continue;
    }
    if (tok.text.startsWith('"')) {
      left.push({ ...tok, fixed: true });
      continue;
    }
    if (tok.text.startsWith("#")) {
      const tag = tags.get(norm(tok.text.slice(1)));
      if (tag !== undefined && keep(tok.text)) {
        tagChips.push(norm(tag));
        placed.push({
          at: tok.start,
          chip: { kind: "tag", text: tok.text, label: `tagged #${tag}` },
        });
      } else left.push({ ...tok, fixed: true });
      continue;
    }
    let taken = 0;
    for (let n = 4; n >= 1 && taken === 0; n--) {
      const run = toks.slice(i, i + n);
      if (run.length < n || !run.every(plain)) continue;
      const said = text.slice(tok.start, (run[n - 1] as Token).end);
      if (!keep(said)) continue;
      const chip = (c: Chip) => {
        placed.push({ at: tok.start, chip: c });
        taken = n;
      };
      const priv = PRIVATE_WORDS.find(([re]) => re.test(said));
      if (priv) {
        privacy = priv[1];
        chip({
          kind: "private",
          text: said,
          label: priv[1] ? "private notes only" : "not private",
        });
        continue;
      }
      const w = WAY_WORDS.find(([re]) => re.exec(said)?.[0].length === said.length);
      if (w) {
        ways.push(w[1]);
        chip({ kind: "way", text: said, label: WAY_NAMES[w[1]] });
        continue;
      }
      const bare = said.replace(/\/+$/, "");
      const found = bare !== "" ? folders.get(norm(bare)) : undefined;
      if (found) {
        folderChips.push(found);
        const shown = [...found].sort();
        chip({
          kind: "folder",
          text: said,
          label: `in ${shown.length === 1 ? shown[0] : shown.join(" or ")}`,
        });
      }
    }
    if (taken > 0) {
      i += taken - 1;
      continue;
    }
    // A word with a slash is a path, never read for a period.
    left.push({ ...tok, fixed: tok.text.includes("/") });
  }

  // Periods, in each stretch of words left that sit next to each other in the box.
  const periods: Period[] = [];
  const cut: [number, number][] = [];
  for (let i = 0; i < left.length; ) {
    let j = i;
    if (!(left[i] as (typeof left)[0]).fixed)
      while (
        j + 1 < left.length &&
        !(left[j + 1] as (typeof left)[0]).fixed &&
        /^\s*$/.test(
          text.slice((left[j] as (typeof left)[0]).end, (left[j + 1] as (typeof left)[0]).start),
        )
      )
        j++;
    const first = left[i] as (typeof left)[0];
    if (!first.fixed) {
      const from = first.start;
      const stretch = text.slice(from, (left[j] as (typeof left)[0]).end);
      for (const p of findPeriods(stretch, { now: f.now, timeZone: f.timeZone })) {
        const said = stretch.slice(p.start, p.end);
        if (!keep(said)) continue;
        periods.push(p);
        cut.push([from + p.start, from + p.end]);
        placed.push({
          at: from + p.start,
          chip: {
            kind: "date",
            text: said,
            label: `${p.kind === "before" ? "made" : "made or changed"} ${p.phrase}`,
          },
        });
      }
    }
    i = j + 1;
  }
  // What no chip took, as words: each word with any period cut out of it.
  const rest = left
    .flatMap((piece) => {
      if (piece.fixed) return [piece.text];
      let out = "";
      for (let k = piece.start; k < piece.end; k++)
        out += cut.some(([a, b]) => k >= a && k < b) ? " " : text[k];
      return out.split(/\s+/).filter(Boolean);
    })
    .join(" ")
    .trim();
  const chips = placed.sort((a, b) => a.at - b.at).map((p) => p.chip);

  let lit = [...f.notes.values()];
  const inPeriod = (n: FactNote, p: Period) => {
    const from = p.from ?? Number.NEGATIVE_INFINITY;
    const to = p.to ?? Number.POSITIVE_INFINITY;
    if (p.kind === "before") return n.made < to;
    // Made in it, or last changed in it. A note changed again since may have been changed in it
    // too, but only its last change is known until the time slider reads every commit.
    return (n.made >= from && n.made < to) || (n.edited >= from && n.edited < to);
  };
  for (const p of periods) lit = lit.filter((n) => inPeriod(n, p));
  for (const t of tagChips)
    lit = lit.filter((n) => n.tags.some((x) => norm(x) === t || norm(x).startsWith(`${t}/`)));
  if (folderChips.length > 0)
    lit = lit.filter((n) =>
      folderChips.some((set) =>
        [...set].some((folder) => n.folder === folder || n.folder.startsWith(`${folder}/`)),
      ),
    );
  if (privacy !== undefined) lit = lit.filter((n) => n.private === privacy);
  for (const id of ways) {
    const set = new Set(way(f, id).notes);
    lit = lit.filter((n) => set.has(n.path));
  }
  if (rest !== "") {
    const match = f.matching(rest);
    lit = lit.filter((n) => match.has(n.path));
  }
  const empty = chips.length === 0 && rest === "";
  if (empty) lit = [];
  lit.sort((a, b) => b.backlinks - a.backlinks || (a.path < b.path ? -1 : 1));
  const named = [...chips.map((c) => c.label), ...(rest ? [`with the words "${rest}"`] : [])];
  return {
    chips,
    words: rest,
    lit,
    sentence: empty
      ? "Type a tag, a folder, a time such as “since March”, or words, to light the notes they name."
      : lit.length === 0 && emptyFolder !== undefined
        ? `No notes in this folder: ${emptyFolder}.`
        : lit.length === 0
          ? `No notes match: ${named.join(", ")}.`
          : `${lit.length === 1 ? "1 note" : `${lit.length.toLocaleString("en-GB")} notes`}: ${named.join(", ")}.`,
  };
}
