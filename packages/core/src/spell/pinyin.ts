// Chinese names from Pinyin typed in Latin letters (docs/completion-plan.md, section 15.3): the
// keys a term is found by. Each term's readings are worked out once, when it first enters the
// index, by pinyin-pro (MIT), which reads whole words for the right reading of a character with
// several. A person's name is read in surname mode as well (曾 zeng, 单 shan, 解 xie, 区 ou).

import { pinyin, polyphonic } from "pinyin-pro";
import { COMPLETION_RULES } from "./rules.ts";

/** At most this many readings are kept for one term (the plan's cap). */
export const MAX_READINGS = 8;

/** One way of finding a term: its letters, and where its last syllable begins in them. */
export interface PinyinKey {
  /** Lowercase Latin letters, no tones, no separators: "yewenjie", or initials "ywj". */
  key: string;
  /** Where the last syllable starts in `key`, so a typed start must reach past it ("yewenj"). */
  last: number;
  /** "f" for full Pinyin, "i" for initials. */
  kind: "f" | "i";
}

const NO_TONE = { toneType: "none", type: "array" } as const;
const ONLY_HAN = /^\p{Script=Han}+$/u;

/** A term's readings as syllables, the word's own reading first, at most `MAX_READINGS`. */
export function readingsOf(term: string, o: { person?: boolean } = {}): string[][] {
  if (!ONLY_HAN.test(term)) return [];
  const out: string[][] = [];
  const seen = new Set<string>();
  const add = (syllables: string[]) => {
    if (out.length >= MAX_READINGS || syllables.length !== [...term].length) return;
    if (syllables.some((s) => !/^[a-zü]+$/.test(s))) return;
    const k = syllables.join(" ");
    if (seen.has(k)) return;
    seen.add(k);
    out.push(syllables);
  };
  add(pinyin(term, NO_TONE));
  if (o.person) add(pinyin(term, { ...NO_TONE, surname: "head" }));
  // Every other reading each character can have, in order, until the cap: 重庆 by zhong as well.
  const each = polyphonic(term, NO_TONE) as string[][];
  const walk = (i: number, acc: string[]) => {
    if (out.length >= MAX_READINGS) return;
    if (i === each.length) return add(acc);
    for (const s of each[i] ?? []) walk(i + 1, [...acc, s]);
  };
  if (each.length === [...term].length) walk(0, []);
  return out;
}

/** ü typed as v or as u. */
function spellings(syllable: string): string[] {
  return syllable.includes("ü")
    ? [syllable.replaceAll("ü", "v"), syllable.replaceAll("ü", "u")]
    : [syllable];
}

/** zh, ch and sh may be written as one letter or two. */
function initialsOf(syllable: string): string[] {
  const two = syllable.slice(0, 2);
  return two === "zh" || two === "ch" || two === "sh"
    ? [two[0] as string, two]
    : [syllable[0] ?? ""];
}

/** Every combination of one choice from each list, in order, up to `cap`. */
function combos(lists: string[][], cap: number): string[][] {
  let acc: string[][] = [[]];
  for (const l of lists) {
    const next: string[][] = [];
    for (const a of acc) for (const x of l) if (next.length < cap) next.push([...a, x]);
    acc = next;
  }
  return acc;
}

/**
 * The keys a term is found by: the full Pinyin of a term of two to four characters, and the
 * initials of one of three or four (two-letter initials never count: too many terms share them).
 */
export function pinyinKeys(term: string, o: { person?: boolean } = {}): PinyinKey[] {
  const n = [...term].length;
  if (n < 2 || n > 4) return [];
  const out = new Map<string, PinyinKey>();
  const put = (parts: string[], kind: "f" | "i") => {
    const key = parts.join("");
    const last = key.length - (parts.at(-1)?.length ?? 0);
    const id = `${kind}:${key}`;
    if (key.length >= 3 && key.length <= 16 && !out.has(id)) out.set(id, { key, last, kind });
  };
  for (const r of readingsOf(term, o)) {
    for (const parts of combos(r.map(spellings), 4)) put(parts, "f");
    if (n >= 3) for (const parts of combos(r.map(initialsOf), 8)) put(parts, "i");
  }
  return [...out.values()];
}

/**
 * The Pinyin a table's choice value is found by while typing in its column (docs/smart-table-plan.md,
 * 2): for a value of one to eight Chinese characters, its full Pinyin and its initials, each reading
 * the word may have, ü as v and as u, zh, ch and sh as one letter or two. Empty for anything else.
 */
export function valuePinyin(value: string): string[] {
  const term = value.trim();
  const n = [...term].length;
  if (n < 1 || n > 8) return [];
  const out = new Set<string>();
  for (const r of readingsOf(term)) {
    for (const parts of combos(r.map(spellings), 4)) out.add(parts.join(""));
    for (const parts of combos(r.map(initialsOf), 8)) out.add(parts.join(""));
  }
  return [...out];
}

// ---------------------------------------------------------------------------------------------
// Letters typed as Pinyin (15.3): which run of letters before the cursor is read, and whether it
// can be Pinyin at all.

/** Every Mandarin syllable without tones, ü written v (and, where it reads the same, u). */
const SYLLABLE_LIST = `a o e ai ei ao ou an en ang eng er
ba bo bai bei bao ban ben bang beng bi bie biao bian bin bing bu
pa po pai pei pao pou pan pen pang peng pi pie piao pian pin ping pu
ma mo me mai mei mao mou man men mang meng mi mie miao miu mian min ming mu
fa fo fei fou fan fen fang feng fu
da de dai dei dao dou dan den dang deng dong di dia die diao diu dian ding du duo dui duan dun
ta te tai tei tao tou tan tang teng tong ti tie tiao tian ting tu tuo tui tuan tun
na ne nai nei nao nou nan nen nang neng nong ni nie niao niu nian nin niang ning nu nuo nuan nun nv nve nue
la lo le lai lei lao lou lan lang leng long li lia lie liao liu lian lin liang ling lu luo luan lun lv lve lue
ga ge gai gei gao gou gan gen gang geng gong gu gua guo guai gui guan gun guang
ka ke kai kei kao kou kan ken kang keng kong ku kua kuo kuai kui kuan kun kuang
ha he hai hei hao hou han hen hang heng hong hu hua huo huai hui huan hun huang
ji jia jie jiao jiu jian jin jiang jing jiong ju jue juan jun
qi qia qie qiao qiu qian qin qiang qing qiong qu que quan qun
xi xia xie xiao xiu xian xin xiang xing xiong xu xue xuan xun
zha zhe zhi zhai zhei zhao zhou zhan zhen zhang zheng zhong zhu zhua zhuo zhuai zhui zhuan zhun zhuang
cha che chi chai chao chou chan chen chang cheng chong chu chua chuo chuai chui chuan chun chuang
sha she shi shai shei shao shou shan shen shang sheng shu shua shuo shuai shui shuan shun shuang
re ri rao rou ran ren rang reng rong ru rua ruo rui ruan run
za ze zi zai zei zao zou zan zen zang zeng zong zu zuo zui zuan zun
ca ce ci cai cao cou can cen cang ceng cong cu cuo cui cuan cun
sa se si sai sao sou san sen sang seng song su suo sui suan sun
ya yo ye yao you yan yin yang ying yong yi yu yue yuan yun
wa wo wai wei wan wen wang weng wu`;

export const SYLLABLES: ReadonlySet<string> = new Set(SYLLABLE_LIST.split(/\s+/));
/** Every start of a syllable ("zhu" of "zhuang"), the syllable itself included. */
const BEGUN: ReadonlySet<string> = new Set(
  [...SYLLABLES].flatMap((s) => [...s].map((_, i) => s.slice(0, i + 1))),
);
const LONGEST = 6;

/**
 * Whether `letters` is whole syllables one after another, the last of them allowed to be only
 * begun: a walk over the places a syllable can end, never longer than six letters.
 */
export function wholeSyllables(letters: string, lastBegun = false): boolean {
  const n = letters.length;
  if (!n) return false;
  const reach = new Array<boolean>(n + 1).fill(false);
  reach[0] = true;
  for (let i = 0; i < n; i++) {
    if (!reach[i]) continue;
    for (let k = 1; k <= LONGEST && i + k <= n; k++) {
      const part = letters.slice(i, i + k);
      if (SYLLABLES.has(part) || (lastBegun && i + k === n && BEGUN.has(part))) reach[i + k] = true;
    }
  }
  return reach[n] === true;
}

/** What was typed, as read for Pinyin. */
export interface PinyinTyped {
  /** The characters as they stand in the note, apostrophes included: what Tab replaces. */
  typed: string;
  /** The letters alone, apostrophes taken out: what is looked up. */
  letters: string;
  /** An apostrophe marked the syllables, so only full Pinyin can match. */
  full: boolean;
}

/** What may stand just before the letters: a line's start, a space, Chinese, or punctuation. */
const JOINS = /[\p{L}\p{N}_\-./@#\\~+=&%'’]/u;
const HAN = /\p{Script=Han}/u;

/**
 * The run of letters that ends the text before the cursor, when it can be Pinyin: 3 to 16
 * lowercase letters, alone (after a line's start, a space, a Chinese character or punctuation
 * that does not join words), with an apostrophe (straight or curly) allowed only between two
 * whole syllables. Null otherwise, so `don't` and `e.g` are never read.
 */
export function pinyinTyped(before: string): PinyinTyped | null {
  const m = /[a-z'’]+$/.exec(before);
  if (!m) return null;
  const typed = m[0];
  const prev = before.slice(0, m.index).slice(-1);
  if (prev && !/\s/u.test(prev) && !HAN.test(prev) && JOINS.test(prev)) return null;
  const parts = typed.split(/['’]/);
  const letters = parts.join("");
  if (letters.length < 3 || letters.length > 16) return null;
  if (parts.length === 1) return { typed, letters, full: false };
  if (parts.some((p) => !p)) return null;
  const last = parts.length - 1;
  for (const [i, p] of parts.entries()) if (!wholeSyllables(p, i === last)) return null;
  return { typed, letters, full: true };
}

/** The winner among terms the letters found, by weight: at least `pinyinLead` times the next. */
export function pinyinWinner<T extends { weight: number }>(rows: readonly T[]): T | null {
  const sorted = [...rows].sort((a, b) => b.weight - a.weight);
  const [first, second] = sorted;
  if (!first || first.weight <= 0) return null;
  if (second && first.weight < second.weight * COMPLETION_RULES.pinyinLead) return null;
  return first;
}
