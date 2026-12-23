// A long unbroken task stays inside Today's To do card (a bug found by the user, 28 November 2026,
// through Desk, with a picture): a task that was one bare web address ran past the card's right
// edge. Every rail card wraps such a string inside itself; checked at desktop and phone widths. And
// the overdue fold names what it counts: "1 overdue task", never a bare number.
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { type Harness, settled, startHarness, watchedPage } from "../shared/harness.ts";

const pad = (n: number) => String(n).padStart(2, "0");
const dayOf = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const today = new Date();
const yesterday = new Date(today.getFullYear(), today.getMonth(), today.getDate() - 1);
const URL =
  "https://example.com/a/very/long/path/that/never/breaks/averyveryverylongunbrokenidentifier?q=1&r=2";

let h: Harness;
beforeAll(async () => {
  h = await startHarness({
    notes: {
      [`Daily/${dayOf(today)}.md`]: `# Today\n\n- [ ] 23:59 ${URL}\n- [ ] 23:58 Run \`pnpm exec vitest run test/whiskers/rail/long-words.test.ts --reporter=dot\`\n`,
      [`Daily/${dayOf(yesterday)}.md`]: `# Yesterday\n\n- [ ] ${URL}#yesterday\n`,
    },
  });
}, 180_000);
afterAll(async () => {
  await h?.close();
});

describe("long words wrap inside the rail's cards (28 November 2026)", () => {
  for (const [width, height] of [
    [1280, 900],
    [390, 844],
  ] as const) {
    test(`at ${width} px`, async () => {
      const w = await watchedPage(h);
      const { page } = w;
      try {
        await page.setViewportSize({ width, height });
        await page.goto(`${h.server.url}/#/`);
        await settled(page, 30_000);
        const card = page.locator(".do-card");
        await card
          .getByText("averyveryverylong")
          .first()
          .waitFor({ state: "attached", timeout: 15_000 });
        // On a phone the rail is a drawer: open it.
        const strip = page.locator(".rail-strip");
        if (await strip.isVisible()) {
          await strip.click();
          await card.waitFor({ state: "visible" });
        }
        expect(await card.locator(".do-overdue-head .do-fold").textContent()).toBe(
          "1 overdue task",
        );
        const past = await card.evaluate((c) => {
          const box = c.getBoundingClientRect();
          const out: string[] = [];
          for (const e of c.querySelectorAll<HTMLElement>("*")) {
            const r = e.getBoundingClientRect();
            if (r.width && r.right > box.right + 0.5)
              out.push(`${e.tagName}.${e.className} ${Math.round(r.right - box.right)}px`);
          }
          if (c.scrollWidth > c.clientWidth)
            out.push(`card scrolls ${c.scrollWidth - c.clientWidth}px`);
          return out;
        });
        expect(past).toEqual([]);
        expect(w.problems).toEqual([]);
      } finally {
        await page.close();
      }
    }, 90_000);
  }
});
