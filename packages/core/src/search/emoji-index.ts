// Emoji found by name in search (docs/emoji-plan.md, section 7). Without changing the file, each
// note's ranking row gains the names and code words of the emoji it holds: `emoji` (every emoji in
// the note, with its English names, short names, Chinese name and code words), `echars` and
// `epairs` (the Chinese names by character and by pair, so 笑 alone finds 😄), and `temoji` (the
// title's and aliases' emoji only, everything in one column, for title search). These columns are
// a search key and never leave the index: passages, hover text and Ask's context are built from
// the note's own text, where the emoji itself is what is marked.
import { codeWord, type Emoji, mayHoldEmoji, tonelessCodeWord, wordsOf } from "@pompom/emoji";
import { emojiNow } from "@pompom/emoji/now";
import { chars, forIndex, HAS_CJK, pairs } from "./text.ts";

/** The four emoji columns of a note's ranking row, in `DOC_COLUMNS` order. */
export type EmojiColumns = [emoji: string, echars: string, epairs: string, temoji: string];

export const NO_EMOJI: EmojiColumns = ["", "", "", ""];

/** The emoji in texts, by what is written (👍🏽 and 👍 apart), each once. */
function distinct(texts: string[]): Map<string, Emoji> {
  const out = new Map<string, Emoji>();
  for (const t of texts) {
    if (!t || !mayHoldEmoji(t)) continue;
    for (const s of emojiNow().scan(t)) if (!out.has(s.text)) out.set(s.text, s.emoji);
  }
  return out;
}

/** The code words of one emoji as written: its own, and the one without its tone when it has one. */
function codeWords(written: string): string[] {
  const exact = codeWord(written);
  const toneless = tonelessCodeWord(written);
  return exact === toneless ? [exact] : [toneless, exact];
}

/** English names and short names, as words for the index. Not the search words (section 7). */
const english = (e: Emoji) => [e.name, ...e.shortNames.map((s) => s.replaceAll(/[_-]/g, " "))];

/**
 * The emoji columns for a note: `names` are its title and aliases, `texts` everything else the note
 * holds as words (headings, paragraphs). The icon joins the title names and has its names counted
 * twice in the full column. A note with no emoji pays one quick test per text.
 */
export function emojiColumns(names: string[], texts: string[], icon?: string | null): EmojiColumns {
  const iconNames = icon ? [iconText(icon)] : [];
  const all = distinct([...names, ...texts, ...iconNames]);
  if (all.size === 0) return NO_EMOJI;
  const words: string[] = [];
  const zh: string[] = [];
  for (const [written, e] of [...all, ...distinct(iconNames)]) {
    words.push(...english(e), ...codeWords(written));
    if (e.zhName) zh.push(e.zhName);
  }
  const zhText = zh.join("\n");
  const titled = distinct([...names, ...iconNames]);
  let temoji = "";
  if (titled.size > 0) {
    const t: string[] = [];
    const tz: string[] = [];
    for (const [written, e] of titled) {
      t.push(...english(e), ...codeWords(written));
      if (e.zhName) tz.push(e.zhName);
    }
    const tzText = tz.join("\n");
    temoji = [
      forIndex(`${t.join("\n")}\n${tzText}`),
      HAS_CJK.test(tzText) ? `${pairs(tzText).join(" ")} ${chars(tzText).join(" ")}` : "",
    ]
      .filter(Boolean)
      .join(" ");
  }
  return [
    forIndex(`${words.join("\n")}\n${zhText}`),
    HAS_CJK.test(zhText) ? chars(zhText).join(" ") : "",
    HAS_CJK.test(zhText) ? pairs(zhText).join(" ") : "",
    temoji,
  ];
}

/** A validated icon as search can scan it, including a text character such as ❤. */
export function iconText(icon: string | null | undefined): string {
  return icon && [...icon].length === 1 && !/\p{Emoji_Presentation}/u.test(icon)
    ? `${icon}\uFE0F`
    : (icon ?? "");
}

/** An emoji in a query, as search looks for it: the code word every tone of it carries. */
export function queryEmoji(text: string): { toneless: string; exact: string }[] {
  if (!mayHoldEmoji(text)) return [];
  const out: { toneless: string; exact: string }[] = [];
  for (const s of emojiNow().scan(text))
    out.push({ toneless: tonelessCodeWord(s.text), exact: codeWord(s.text) });
  return out;
}

/** Text with each emoji put out as spaces, so the words around it are read as before. */
export function withoutEmoji(text: string): string {
  if (!mayHoldEmoji(text)) return text;
  let out = "";
  let from = 0;
  for (const s of emojiNow().scan(text)) {
    out += `${text.slice(from, s.at)} `;
    from = s.at + s.text.length;
  }
  return out + text.slice(from);
}

/** What a query unit is, as the emoji check needs it (search.ts's `Unit`, read only). */
export interface EmojiUnit {
  text: string;
  kind: "latin" | "cjk" | "phrase" | "emoji";
  prefix: boolean;
  typos: string[];
}

/**
 * Where in a text the emoji a unit matched by name are: an English name's or short name's word (as
 * typed, or started when the word is being typed, or one of its typo corrections), a code word, a
 * Chinese name holding the Chinese run, or the same emoji in any tone. These count as occurrences
 * of the unit, so the check that the query really occurs, closeness, the passage and the marking
 * treat the emoji as the word it is named by.
 */
export function emojiOccurrences(text: string, u: EmojiUnit): [number, number][] {
  if (!mayHoldEmoji(text)) return [];
  const out: [number, number][] = [];
  for (const s of emojiNow().scan(text)) {
    const e = s.emoji;
    let hit = false;
    if (u.kind === "emoji") hit = tonelessCodeWord(s.text) === u.text;
    else if (u.kind === "cjk") hit = !!e.zhName && e.zhName.includes(u.text);
    else if (u.kind === "latin") {
      const words = english(e)
        .flatMap(wordsOf)
        .map((w) => w.normalize("NFD").replace(/\p{M}/gu, ""));
      const code = codeWords(s.text);
      hit =
        code.includes(u.text) ||
        words.some(
          (w) => w === u.text || (u.prefix && w.startsWith(u.text)) || u.typos.includes(w),
        );
    } else if (HAS_CJK.test(u.text)) hit = !!e.zhName && e.zhName.includes(u.text);
    else hit = english(e).some((n) => wordsOf(n).join(" ").includes(u.text));
    if (hit) out.push([s.at, s.at + s.text.length]);
  }
  return out;
}
