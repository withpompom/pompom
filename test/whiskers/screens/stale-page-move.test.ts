// A page left over from before an update draws the next note it opens with the new build (29 November 2026, trying alpha.31: a note with a 20-row table opened with no table; a tab had
// loaded its page from a branch build whose code hid drawn blocks, the server was replaced under
// it, and the old page kept drawing new notes with its old code until Cmd-R). The old build here
// hides every drawn table, as that branch's did; after the swap, a move to the table note loads
// the page afresh (docs/stale-page-plan.md), so the table is drawn by the new build and seen, and
// a peek opened after that move is drawn by the new build too.
import { cpSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { type Harness, settled, startHarness, watchedPage } from "../shared/harness.ts";

const ROOT = join(import.meta.dirname, "../../..");
const rows = Array.from({ length: 20 }, (_, i) => `| Job ${i} | 2031-0${(i % 9) + 1}-01 | Sow |`);
const TABLE = [
  "# Garden jobs",
  "",
  "| Job | When | What |",
  "| --- | --- | --- |",
  ...rows,
  "",
].join("\n");
const HIDE = "<style>.cm-lp-drawn-table{opacity:0 !important}</style>";

let h: Harness;
let web: string;
beforeAll(async () => {
  // The harness builds the web app once; its copy is what this check changes on disk.
  web = mkdtempSync(join(tmpdir(), "pompom-whiskers-web-"));
  h = await startHarness({
    webRoot: web,
    notes: {
      "Start.md": "# Start\n\nWhere the user began.\n",
      "Garden jobs.md": TABLE,
      "Peeked.md": `# Peeked\n\n${TABLE.split("\n").slice(2).join("\n")}`,
    },
    prepare: () => {
      cpSync(join(ROOT, "apps/web/dist"), web, { recursive: true });
      // The old build: the same code, with every drawn table hidden.
      const index = join(web, "index.html");
      writeFileSync(index, readFileSync(index, "utf8").replace("</head>", `${HIDE}</head>`));
    },
  });
}, 180_000);
afterAll(async () => {
  await h?.close();
});

/** A new build put in place under the running server: a new entry, and no hiding rule. */
function swap() {
  const index = join(web, "index.html");
  const html = readFileSync(index, "utf8").replace(HIDE, "");
  const entry = /\/assets\/(index-[\w-]+)\.js/.exec(html)?.[1] as string;
  cpSync(join(web, "assets", `${entry}.js`), join(web, "assets", `${entry}x2.js`));
  writeFileSync(index, html.split(`${entry}.js`).join(`${entry}x2.js`));
}

/** How visible the first element matching `sel` is, through every parent; 0 if there is none. */
const seen = (sel: string) => {
  const t = document.querySelector(sel);
  let o = t ? 1 : 0;
  for (let e: Element | null = t; e; e = e.parentElement) o *= Number(getComputedStyle(e).opacity);
  return o;
};

describe("a page behind its server draws the next note with the new build (29 November 2026)", () => {
  test("the table note opened by a move after a swap is drawn by the new build and seen at 1,280 px, and a peek after it too", async () => {
    const { page, problems } = await watchedPage(h);
    try {
      await page.setViewportSize({ width: 1280, height: 900 });
      await page.evaluate(() => {
        location.hash = "#/note/Start.md";
      });
      await page.waitForFunction(() => document.body.dataset.noteShown === "Start.md");
      await settled(page);
      const old = await page.evaluate(() => document.documentElement.dataset.build);
      swap();
      // The page learns of the swap as it does on taking the focus.
      await page.evaluate(() => window.dispatchEvent(new Event("focus")));
      await page.locator(".reload-line").waitFor({ timeout: 10_000 });
      await page.evaluate(() => {
        location.hash = "#/note/Garden%20jobs.md";
      });
      await page.waitForFunction(() => document.body.dataset.noteShown === "Garden jobs.md", null, {
        timeout: 20_000,
      });
      await settled(page, 20_000);
      expect(await page.evaluate(() => document.documentElement.dataset.build)).not.toBe(old);
      await expect
        .poll(() => page.evaluate(seen, ".cm-content .cm-lp-drawn-table"), { timeout: 5000 })
        .toBeGreaterThan(0.99);
      // A peek after the move: drawn by the same new build.
      await page.evaluate(() => {
        location.hash = "#/note/Garden%20jobs.md?peek=Peeked.md";
      });
      await expect
        .poll(() => page.evaluate(seen, ".peek .peek-body table"), { timeout: 10_000 })
        .toBeGreaterThan(0.99);
      // Still the new build: the peek opened in place, drawn by it.
      expect(await page.evaluate(() => document.documentElement.dataset.build)).not.toBe(old);
      expect(problems.filter((p) => !/WebSocket/i.test(p))).toEqual([]);
    } finally {
      await page.close();
    }
  }, 120_000);
});
