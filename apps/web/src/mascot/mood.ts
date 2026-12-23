// Which mood Pompom shows, from what is on screen. Plain rules on the note's text, read in the
// browser: no model, nothing sent anywhere. The first rule that holds wins, so what needs you
// (a save that failed) comes before what is merely nice to see.
import type { Mood } from "./Mascot.tsx";

export interface Signals {
  screen: "today" | "note" | "graph" | "search" | "settings" | "other";
  /** The note on screen, as written, and its title. */
  text?: string;
  title?: string;
  private?: boolean;
  /**
   * Since when the note on screen has been at rest (ms), while the window has the focus; unset
   * while it is written in (docs/one-page-plan.md, section 5).
   */
  restingSince?: number;
  /** When you last scrolled the note yourself (wheel, keys), not when Pompom scrolled it. */
  scrolledAt?: number;
  /** A save was refused and is waiting on you. */
  conflict?: boolean;
  /** When you last typed, and when a change came in from elsewhere (ms). */
  typedAt?: number;
  changedAt?: number;
  /** The command bar is open with something typed. */
  searching?: boolean;
  /** Reminders open now, waiting on an answer. */
  reminders?: number;
  /** A Focus session is on. */
  focusing?: boolean;
  /** Settings' search finds nothing (docs/settings-plan.md, section 3). */
  settingsNothing?: boolean;
}

const TYPING_MS = 2500;
/** On screen at rest this long, the note is being read. */
const READING_MS = 8000;
const CHANGED_MS = 3000;

const TEA = [
  "tea",
  "coffee",
  "café",
  "cafe",
  "latte",
  "matcha",
  "espresso",
  "cappuccino",
  "cake",
  "biscuit",
  "biscuits",
  "scone",
  "pastry",
  "breakfast",
  "brunch",
  "lunch",
  "dinner",
  "supper",
  "recipe",
  "recipes",
  "cook",
  "cooking",
  "baking",
  "bake",
  "restaurant",
  "snack",
  "dessert",
  "茶",
  "咖啡",
  "早餐",
  "午餐",
  "晚餐",
  "早饭",
  "午饭",
  "晚饭",
  "做饭",
  "菜谱",
  "食谱",
  "点心",
  "下午茶",
  "蛋糕",
  "甜点",
  "烘焙",
  "餐厅",
  "奶茶",
];
const GLAD = [
  "happy",
  "glad",
  "great",
  "wonderful",
  "excited",
  "delighted",
  "joy",
  "joyful",
  "thrilled",
  "grateful",
  "thankful",
  "celebrate",
  "celebrated",
  "lovely",
  "proud",
  "relieved",
  "fantastic",
  "excellent",
  "brilliant",
  "pleased",
  "cheerful",
  "love",
  "loved",
  "fun",
  "success",
  "开心",
  "高兴",
  "快乐",
  "太好了",
  "幸福",
  "感恩",
  "喜欢",
  "满意",
  "兴奋",
  "骄傲",
  "顺利",
  "成功",
  "庆祝",
  "愉快",
  "欣慰",
  "棒",
];
const LOW = [
  "sad",
  "tired",
  "upset",
  "anxious",
  "lonely",
  "frustrated",
  "exhausted",
  "stressed",
  "worried",
  "unhappy",
  "depressed",
  "miserable",
  "angry",
  "disappointed",
  "overwhelmed",
  "afraid",
  "scared",
  "hurt",
  "grief",
  "sick",
  "awful",
  "terrible",
  "bad",
  "cried",
  "crying",
  "难过",
  "伤心",
  "很累",
  "好累",
  "太累",
  "累了",
  "焦虑",
  "担心",
  "失望",
  "沮丧",
  "孤独",
  "压力",
  "生气",
  "害怕",
  "疲惫",
  "痛苦",
  "烦",
  "崩溃",
  "难受",
  "哭",
  "生病",
  "糟糕",
];

const HAN = /^[\p{Script=Han}]+$/u;
/** Words just before that turn a word round: "not happy", "never great", 不开心, 没有高兴. */
const NOT_BEFORE =
  /(?:\b(?:not|never|no|hardly|barely|isn't|wasn't|aren't|weren't|don't|didn't|doesn't|won't|can't|cannot|nor)\s+(?:\w+\s+)?(?:\w+\s+)?|n't\s+(?:\w+\s+)?)$/i;
const NOT_BEFORE_HAN = /(?:不|没|没有|别|不太|并不|一点也不|一点都不)$/u;

/** Words from a list in the text, each said plainly or turned round by a negation just before. */
function find(text: string, words: string[]): { plain: number; negated: number } {
  let plain = 0;
  let negated = 0;
  for (const w of words) {
    const re = HAN.test(w)
      ? new RegExp(w, "gu")
      : new RegExp(`(?<![\\p{L}\\p{N}'])${w}(?![\\p{L}\\p{N}])`, "giu");
    for (const m of text.matchAll(re)) {
      const before = text.slice(Math.max(0, (m.index ?? 0) - 30), m.index);
      if ((HAN.test(w) ? NOT_BEFORE_HAN : NOT_BEFORE).test(before)) negated++;
      else plain++;
    }
  }
  return { plain, negated };
}

/** How many words a text has: Latin words, plus each Chinese character as one. */
const wordCount = (text: string) =>
  (text.match(/[\p{L}\p{N}]+/gu) ?? []).reduce(
    (n, w) => n + (/\p{Script=Han}/u.test(w) ? w.length : 1),
    0,
  );

/**
 * The words that are yours and set the mood: no properties, no code, no link targets, no quoted
 * lines (a quote is someone else's words), and nothing at all from a clipped note.
 */
function yourWords(text: string): string {
  const fm = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/.exec(text);
  if (fm && /^source:\s*\S/m.test(fm[1] ?? "")) return "";
  return text
    .replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n?/, "")
    .replace(/```[\s\S]*?(```|$)/g, "")
    .replace(/^\s*>.*$/gm, "")
    .replace(/\[\[[^\]|]*\|?/g, "");
}

export function moodFor(s: Signals, now: number, hour: number): Mood {
  if (s.conflict) return "worried";
  if (s.changedAt !== undefined && now - s.changedAt < CHANGED_MS) return "surprised";
  if (s.typedAt !== undefined && now - s.typedAt < TYPING_MS) return "writing";
  if (s.focusing) return "focusing";
  if ((s.reminders ?? 0) > 0) return "alert";
  if (s.searching || s.screen === "search") return "searching";
  if (s.screen === "graph") return "exploring";
  if (s.screen === "settings") return s.settingsNothing ? "curious" : "tinkering";
  if ((s.screen === "note" || s.screen === "today") && s.text !== undefined) {
    if (s.private) return "secret";
    const text = s.text;
    const tasks = text.match(/^\s*[-*+] \[[ xX]\]/gm) ?? [];
    if (tasks.length > 0 && tasks.every((t) => /\[[xX]\]$/.test(t))) return "celebrating";
    // Maths as Obsidian reads it: no space just inside either $, no digit after the closing one.
    if (/```|\$\$|(^|[^\\$])\$[^$\s](?:[^$\n]*[^$\s])?\$(?!\d)/m.test(text)) return "studying";
    const words = yourWords(text);
    const questions = words.split(/\r?\n/).filter((l) => /[?？]\s*$/.test(l)).length;
    if (questions >= 2) return "curious";
    // A topic shows when the title names it, or when it is a real part of the note: at least two
    // mentions, and at least one in every 150 words. One passing "lunch" is not tea.
    const size = Math.max(1, wordCount(words));
    const tea = find(words, TEA).plain;
    if (find(s.title ?? "", TEA).plain > 0 || (tea >= 2 && tea * 150 >= size)) return "tea";
    // Glad or low: "not happy" counts as low, "not tired" as neither; one kind must clearly lead.
    const glad = find(words, GLAD);
    const low = find(words, LOW);
    const up = glad.plain;
    const down = low.plain + glad.negated;
    if (down >= 2 && down - up >= 2) return "gentle";
    if (up >= 2 && up - down >= 2) return "happy";
    // Reading: at rest with words to read, and scrolled by you or on screen for a while; a
    // clipping, there to be read, at once.
    const bodyText = text.replace(/^\uFEFF?---\r?\n[\s\S]*?\r?\n---\r?\n?/, "").trim();
    const clipping = /^\uFEFF?---\r?\n[\s\S]*?^source:\s*\S/m.test(text);
    if (
      s.restingSince !== undefined &&
      bodyText &&
      (clipping ||
        (s.scrolledAt !== undefined && s.scrolledAt >= s.restingSince) ||
        now - s.restingSince >= READING_MS)
    )
      return "reading";
    if (words.replace(/^#+ .*$/gm, "").trim() === "" && !/^source:/m.test(text)) return "sleepy";
  }
  if (hour >= 23 || hour < 5) return "sleepy";
  return "content";
}

/** When the mood may next change on its own, as a typing or change moment passes. */
export function nextChange(s: Signals, now: number): number | undefined {
  const at = [
    s.typedAt === undefined ? undefined : s.typedAt + TYPING_MS,
    s.changedAt === undefined ? undefined : s.changedAt + CHANGED_MS,
    s.restingSince === undefined ? undefined : s.restingSince + READING_MS,
  ].filter((t): t is number => t !== undefined && t > now);
  return at.length ? Math.min(...at) : undefined;
}
