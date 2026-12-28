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
      // A crowded row: ordinary words beside a long note name in the row's meta. Only the long
      // string may break mid-word, never a short word (bug hunt r8, finding 8, 4 December 2026).
      "Plans/A rather long note name that crowds its row.md": `# Plans\n\n- [ ] Call the insurer about the renewal before Friday [[${dayOf(yesterday)}]]\n`,
      // A name with no place to break, wider than the card, in the row's meta (17 December 2026).
      [`Plans/${"W".repeat(80)}.md`]: `# Plans\n\n- [ ] 核对 invoice [[${dayOf(yesterday)}]]\n`,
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
          "3 overdue tasks",
        );
        await card.getByText("Call the insurer").first().waitFor();
        // No word of 12 letters or fewer is split over two lines in a row: the wrap anywhere is
        // for the long strings in a task's words, not the whole rail (bug hunt r8, finding 8). A
        // piece of such a string is no word of its own: an address breaks wherever its line ends.
        const split = await card.evaluate((c) => {
          const out: string[] = [];
          for (const row of c.querySelectorAll(".do-task")) {
            const walk = document.createTreeWalker(row, NodeFilter.SHOW_TEXT);
            for (let n = walk.nextNode(); n; n = walk.nextNode()) {
              const text = n.textContent ?? "";
              for (const m of text.matchAll(/\p{L}+/gu)) {
                if (m[0].length > 12) continue;
                const before = /\S*$/.exec(text.slice(0, m.index))?.[0] ?? "";
                const after = /^\S*/.exec(text.slice(m.index))?.[0] ?? "";
                if (before.length + after.length > 24) continue;
                const r = document.createRange();
                r.setStart(n, m.index);
                r.setEnd(n, m.index + m[0].length);
                const tops = new Set([...r.getClientRects()].map((b) => Math.round(b.top)));
                if (tops.size > 1) out.push(`${m[0]} in "${text.slice(0, 80)}"`);
              }
            }
          }
          return out;
        });
        expect(split).toEqual([]);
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
