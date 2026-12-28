// A reminder set by itself from your own words says how it read them, where it is set (1 December
// 2026: "remind me 2 hours before" typed on a 22:56 line was set for 20:56, right, but
// the confirmation said only "Set", so the time looked wrong). Typed as a person types, at rest.
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import {
  editorText,
  type Harness,
  openNote,
  placeCursor,
  settled,
  startHarness,
  watchedPage,
} from "../shared/harness.ts";

const p2 = (n: number) => String(n).padStart(2, "0");
const ymd = (t: Date) => `${t.getFullYear()}-${p2(t.getMonth() + 1)}-${p2(t.getDate())}`;
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

let h: Harness;
beforeAll(async () => {
  h = await startHarness();
}, 180_000);
afterAll(async () => {
  await h?.close();
});

describe("a reminder set by itself says how it read your words (1 December 2026)", () => {
  const later = new Date();
  later.setDate(later.getDate() + 2);
  const day = ymd(later);
  const cases = [
    {
      name: "2 hours before a time on the line",
      typed: "- [ ] Codex quota reset at 22:56 remind me 2 hours before",
      written: `- [ ] Codex quota reset at 22:56 (@${day} 20:56)`,
      said: "✓ Reminder 20:56, 2 hours before 22:56",
    },
    {
      name: "as the user wrote it: the day and time in words, then the ask",
      typed: `- [ ] Codex quota reset Expires ${later.getDate()} ${MONTHS[later.getMonth()]}, 22:56 remind me 2 hours before`,
      written: `- [ ] Codex quota reset Expires ${later.getDate()} ${MONTHS[later.getMonth()]}, 22:56 (@${day} 20:56)`,
      said: "✓ Reminder 20:56, 2 hours before 22:56",
    },
    {
      name: "1 hour 30 minutes before",
      typed: "- [ ] Call the vet at 15:00 remind me 90 minutes before",
      written: `- [ ] Call the vet at 15:00 (@${day} 13:30)`,
      said: "✓ Reminder 13:30, 1 hour 30 minutes before 15:00",
    },
  ];
  for (const c of cases) {
    test(c.name, async () => {
      const w = await watchedPage(h);
      const { page } = w;
      try {
        await page.setViewportSize({ width: 1280, height: 900 });
        await openNote(h, page, `Daily/${day}.md`, "");
        await placeCursor(page, 0);
        await page.keyboard.type(c.typed);
        await page.keyboard.press("Escape");
        await expect.poll(() => editorText(page), { timeout: 8_000 }).toBe(c.written);
        const set = page.locator(".cm-offer-set");
        await expect.poll(() => set.count()).toBe(1);
        expect(await set.textContent()).toBe(c.said);
        const label = (await set.getAttribute("aria-label")) ?? "";
        expect(label.startsWith(c.said.slice(2))).toBe(true);
        expect(label).toMatch(/ · due /);
        if (process.env.POMPOM_SHOTS)
          await page.locator(".cm-line", { has: set }).screenshot({
            path: `${process.env.POMPOM_SHOTS}/reminder-reading-${c.said.length}.png`,
          });
        await settled(page);
        expect(w.problems).toEqual([]);
      } finally {
        await page.close();
      }
    }, 60_000);
  }
});
