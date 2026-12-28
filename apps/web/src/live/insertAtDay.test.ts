// Enter after an @word waits for the date reader only when the word may name a day (rule 15,
// 4 December 2026): @alice and Enter is a new line at once. Held to the reader itself, both ways.
import { describe, expect, it } from "vitest";
import { readWhen } from "../../../../packages/core/src/tasks/dates.ts";
import { mayNameDay } from "./insert.ts";

const NOW = { now: new Date("2026-12-17T10:00:00Z"), timeZone: "Europe/London" };
/** Whether the date reader reads the whole word as a day, which is what makes its row exact. */
function readsWhole(word: string): boolean {
  const r = readWhen(word, NOW);
  if (!r) return false;
  return ("ambiguous" in r ? r.choices : [r]).some(
    (c) => c.matched.toLowerCase() === word.toLowerCase(),
  );
}

const DAYS = `today Tomorrow yesterday tonight tmrw tmr 2moro now noon weekend
  mon Tues wed Weds thurs sat Sunday wednesday nextweek nextmonday thisfriday lastfriday
  dec24 December24 24dec 24-dec 24-dec-2026 dec24th 2026-12-24 24/12 24/12/2026 24.12.2026 3 24
  5pm 17:00 5d in3days
  今天 明天 明晚 今早 后天 大后天 前天 昨天 周末 下周末 下周 下周一 下个周一 下下周一 这周五 本周一
  周三 星期天 礼拜二 下月 下个月 月底 本月底 下月3号 三天后 3天后 两周后 十天后
  三月五号 12月24日 十二月二十四号 2026年12月24日 五号 24号 明天下午三点 明天3点 周三上午九点`
  .split(/\s+/)
  .filter(Boolean);
const OTHERS = `alice mark Monica marta April's augustine june-lee sunny t to tom Decker satya next
  Nextcloud nextdoor 7zip 3rd-party 24th may january
  小王 上海 周杰伦 明明 三叔 老周 张三 明日科技 今日头条 今天天气 周一见 三月花 五号线 星期六乐队 下周刊 Pompom`
  .split(/\s+/)
  .filter(Boolean);

describe("the @ menu's Enter waits only for a day", () => {
  it.each(DAYS)("%s may name a day, and the reader reads it", (word) => {
    expect(readsWhole(word)).toBe(true);
    expect(mayNameDay(word)).toBe(true);
  });
  it.each(OTHERS)("%s does not, nor does the reader take it whole", (word) => {
    expect(readsWhole(word)).toBe(false);
    expect(mayNameDay(word)).toBe(false);
  });
});
