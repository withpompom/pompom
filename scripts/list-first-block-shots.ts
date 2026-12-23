// A list item whose first block is not words (30 November 2026: a nested item holding one tall
// picture drew its marker alone at the picture's middle, the picture far to the right). Notes on a
// temporary copy of the sample vault, at 1,280 and 390 px, light and dark; prints where each marker
// sits against its block. WEB_ROOT names the built bundle to show (the installed one).
// Usage: pnpm exec tsx --conditions=source scripts/list-first-block-shots.ts (SHOTS_OUT=<folder>)
import { cpSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Keychain } from "@pompom/core";
import { memoryKeychain } from "@pompom/testkit";
import { PNG } from "pngjs";

import { outRoot } from "./out-dir.ts";

const ROOT = join(import.meta.dirname, "..");
const work = mkdtempSync(join(tmpdir(), "pp-listblock-"));
process.env.POMPOM_HOME = join(work, "home");
process.env.POMPOM_CACHE = join(work, "cache-root");
process.env.POMPOM_NO_DIALOGS = "1";
const { startServer } = await import("@pompom/server");
const { chromium } = await import("playwright");

const out = process.env.SHOTS_OUT ?? join(outRoot(), "screens", "list-first-block");
mkdirSync(out, { recursive: true });
const vault = join(work, "vault");
cpSync(join(ROOT, "fixtures/sample-vault"), vault, { recursive: true });
const picture = (name: string, w: number, h: number) => {
  const png = new PNG({ width: w, height: h });
  for (let i = 0; i < png.data.length; i += 4) {
    const y = Math.floor(i / 4 / w);
    png.data[i] = 120 + (y % 60);
    png.data[i + 1] = 150;
    png.data[i + 2] = 190;
    png.data[i + 3] = 255;
  }
  writeFileSync(join(vault, name), PNG.sync.write(png));
};
picture("Tall screenshot.png", 590, 1270);
picture("Wide picture.png", 1600, 500);
const notes: Record<string, string> = {
  "Nested picture.md": "- Order the parts\n  - ![[Tall screenshot.png]]\n\nAfter.\n",
  "Table item.md": "- | Part | Price |\n  | --- | --- |\n  | Mini | 1 |\n\nAfter.\n",
  "Code item.md": "- ```js\n  const a = 1;\n  ```\n\nAfter.\n",
  "Callout item.md": "- > [!note] A callout\n  > With words.\n\nAfter.\n",
  "Quote picture.md": "> ![[Tall screenshot.png]]\n\nAfter.\n",
  "Task picture.md": "- [ ] ![[Tall screenshot.png]]\n\nAfter.\n",
  "Embed item.md": "- ![[Attention]]\n\nAfter.\n",
};
for (const [n, t] of Object.entries(notes)) writeFileSync(join(vault, n), t);
const server = await startServer({
  keychain: memoryKeychain() as unknown as Keychain,
  vault,
  cacheDir: join(work, "cache"),
  port: 0,
  webRoot: process.env.WEB_ROOT ?? join(ROOT, "apps/web/dist"),
});
const browser = await chromium.launch();
try {
  while (!server.host.status.lastSync) await new Promise((r) => setTimeout(r, 50));
  for (const scheme of (process.env.SCHEMES ?? "light,dark").split(",") as Array<"light" | "dark">)
    for (const width of (process.env.WIDTHS ?? "1280,390").split(",").map(Number)) {
      const context = await browser.newContext({
        viewport: { width, height: 900 },
        colorScheme: scheme,
        deviceScaleFactor: 2,
        reducedMotion: "reduce",
      });
      const page = await context.newPage();
      await page.goto(server.signInUrl());
      await page.waitForFunction(() => document.body.dataset.homeShown, null, { timeout: 60000 });
      const base = page.url().replace(/#.*$/, "");
      for (const name of Object.keys(notes)) {
        await page.goto(`${base}#/note/${encodeURIComponent(name)}`);
        await page.locator(".live-editor .cm-line").first().waitFor();
        await page.waitForTimeout(500);
        await page.evaluate(() => document.fonts.ready);
        await page.mouse.move(5, 890);
        await page.waitForTimeout(800);
        const where = await page.evaluate(() =>
          [...document.querySelectorAll(".live-editor .cm-line")].flatMap((l) => {
            const m = l.querySelector(".cm-lp-bullet, .cm-lp-dot, .cm-lp-hangmark");
            const b = l.querySelector(".cm-lp-picture, .cm-lp-drawn, img:not(.cm-widgetBuffer)");
            if (!m || !b) return [];
            const r = m.getBoundingClientRect();
            const q = b.getBoundingClientRect();
            return [
              `line "${l.className}" marker ${Math.round(r.left)},${Math.round(r.top)}-${Math.round(r.bottom)} block ${Math.round(q.left)},${Math.round(q.top)} ${Math.round(q.width)}x${Math.round(q.height)}`,
            ];
          }),
        );
        // A marker beside a drawn block or a code box: its middle against the first line of words
        // the block shows (a table's header, a callout's title, the code's language).
        const middles = await page.evaluate(() =>
          [
            ...document.querySelectorAll<HTMLElement>(
              ".live-editor :is(.cm-lp-drawn-mark, .cm-lp-codeblock .cm-lp-listmark)",
            ),
          ].map((m) => {
            const r = m.getBoundingClientRect();
            const lh = Number.parseFloat(getComputedStyle(m).lineHeight);
            const holder = m.closest(".cm-lp-drawn, .cm-lp-codeblock");
            const first = holder?.querySelector("th, .callout-title, .cm-lp-code-lang");
            const walker = first && document.createTreeWalker(first, NodeFilter.SHOW_TEXT);
            let t = walker?.nextNode();
            while (t && !t.textContent?.trim()) t = walker?.nextNode();
            if (!t) return "no words in the block";
            const range = document.createRange();
            range.selectNodeContents(t);
            const w = range.getClientRects()[0];
            if (!w) return "no words in the block";
            return `marker middle ${Math.round(r.top + lh / 2 - (w.top + w.height / 2))} px from the block's first words' middle`;
          }),
        );
        console.log(`${scheme} ${width} ${name}:\n  ${[...where, ...middles].join("\n  ")}`);
        if (process.env.DUMP)
          console.log(
            await page.evaluate(() =>
              [...document.querySelectorAll(".live-editor .cm-line")]
                .map((l) => l.outerHTML.replace(/src="[^"]*"/g, "src=…").slice(0, 900))
                .join("\n"),
            ),
          );
        const file = join(
          out,
          `${name.replace(/\.md$/, "").replace(/\W+/g, "-")}-${scheme}-${width}.png`,
        );
        await page.locator(".live-editor").first().screenshot({ path: file });
      }
      await context.close();
    }
} finally {
  await browser.close();
  await server.close();
}
