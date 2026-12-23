// Shared date vocabulary. WEEKDAYS is Monday-first, as used by the Graph.

export const MONTHS = [
  "january",
  "february",
  "march",
  "april",
  "may",
  "june",
  "july",
  "august",
  "september",
  "october",
  "november",
  "december",
];
export const MONTH_NAMES = MONTHS.map((m) => m[0]?.toUpperCase() + m.slice(1));
export const WEEKDAYS = [
  "monday",
  "tuesday",
  "wednesday",
  "thursday",
  "friday",
  "saturday",
  "sunday",
];

/** Month words: the full name, or its first three letters ("sept" too). */
export const MONTH_RE = `(?:${MONTHS.map((m) => (m === "may" ? "may" : `${m.slice(0, 3)}(?:${m.slice(3)}|${m === "september" ? "t" : ""})?`)).join("|")})\\.?`;
export const monthOf = (word: string): number => {
  const w = word.toLowerCase().replace(/\.$/, "");
  return MONTHS.findIndex((m) => m.startsWith(w.slice(0, 3))) + 1;
};

const CN_DIGITS: Record<string, number> = {
  零: 0,
  〇: 0,
  一: 1,
  二: 2,
  两: 2,
  三: 3,
  四: 4,
  五: 5,
  六: 6,
  七: 7,
  八: 8,
  九: 9,
};

/** 3, 十二, 二十一, 三十: the numbers a month, a day or a count needs. */
export function cnNumber(s: string): number | null {
  if (/^\d+$/.test(s)) return Number(s);
  if (!/^[零〇一二两三四五六七八九十]+$/.test(s)) return null;
  if (!s.includes("十")) {
    let n = 0;
    for (const ch of s) n = n * 10 + (CN_DIGITS[ch] ?? 0);
    return n;
  }
  const [tens, ones] = s.split("十") as [string, string];
  const t = tens === "" ? 1 : (CN_DIGITS[tens] ?? Number.NaN);
  const o = ones === "" ? 0 : (CN_DIGITS[ones] ?? Number.NaN);
  const n = t * 10 + o;
  return Number.isFinite(n) ? n : null;
}
export const CN_NUM = "[\\d零〇一二两三四五六七八九十]+";
