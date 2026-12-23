// Nothing breaks out of the page (principle 18, card 12): every note of the rendering test set, in
// Reading and in Live Preview, 390 px wide, must not scroll the page sideways, and no block may reach
// past the note card's edge. Run with the browser tests (see package.json), against the built app.

import { execFileSync } from "node:child_process";
import { cpSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Keychain } from "@pompom/core";
import { type RunningServer, startServer } from "@pompom/server";
import type { Browser, BrowserContext, Page } from "playwright";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { layRenderingVault, type RenderingNote } from "../scripts/rendering-vault.ts";
import { closeAndWait } from "./close-server.ts";
import { launchEngine } from "./engine.ts";
import { PICTURES, writePictures } from "./pictures.ts";

const ROOT = join(import.meta.dirname, "..");
const work = mkdtempSync(join(tmpdir(), "pompom-rendering-test-"));
const vault = join(work, "vault");
cpSync(join(ROOT, "fixtures/sample-vault"), vault, { recursive: true, verbatimSymlinks: true });
const notes: RenderingNote[] = layRenderingVault(vault);

/**
 * Known failures: what breaks out today, as the start of each problem the check reports. They are
 * the rendering work still to do (docs/principles-plan.md, step 3), measured so the suite stays
 * green: a problem not listed here fails the test, and so does a listed one that is no longer seen,
 * so each fix must remove its entry and the list stays true.
 */
const KNOWN_EVERYWHERE: string[] = [];
/** By picture name and mode, as `pnpm screens` names them. */
const KNOWN: Record<string, string[]> = {};

let server: RunningServer;
let browser: Browser;
let context: BrowserContext;
const keychain = {
  get: async () => null,
  set: async () => {},
  delete: async () => false,
};

beforeAll(async () => {
  execFileSync("pnpm", ["--filter", "@pompom/web", "build"], { cwd: ROOT, stdio: "ignore" });
  server = await startServer({
    vault,
    cacheDir: join(work, "cache"),
    port: 0,
    webRoot: join(ROOT, "apps/web/dist"),
    keychain: keychain as unknown as Keychain,
    // A fixed morning, so no reminder comes due while the notes are looked at.
    now: () => new Date(2026, 9, 9, 7, 0).getTime(),
  });
  while (!server.host.status.lastSync) await new Promise((r) => setTimeout(r, 50));
  browser = await launchEngine();
  context = await browser.newContext({
    viewport: { width: 390, height: 844 },
    reducedMotion: "reduce",
  });
  // Each page starts in editing: a Reading choice is kept in the browser and would carry over.
  await context.addInitScript(() => {
    try {
      localStorage.removeItem("pompom.mode");
    } catch {
      // A page with no storage: nothing to clear.
    }
  });
  const page = await context.newPage();
  await page.goto(server.signInUrl());
  await page.close();
}, 60000);
afterAll(async () => {
  await browser?.close();
  await closeAndWait(server);
  rmSync(work, { recursive: true, force: true });
});

/**
 * What breaks out, measured in the page: the page scrolling sideways, the editor scrolling sideways,
 * and every element whose right edge passes the card's inner edge. An element inside a box that
 * clips or scrolls (a code block, a wide table's own scroller) is judged by that box instead.
 * A string, so no bundler helper reaches the page.
 */
const MEASURE = `(() => {
  const out = [];
  const doc = document.scrollingElement;
  if (doc.scrollWidth > doc.clientWidth + 1) {
    // Name the outermost elements that reach past the window, so the cause is plain.
    const wide = [...document.body.querySelectorAll("*")].filter((el) => {
      const right = el.getBoundingClientRect().right;
      const parent = el.parentElement.getBoundingClientRect().right;
      return right > doc.clientWidth + 1 && parent <= doc.clientWidth + 1;
    });
    const names = wide.slice(0, 3).map((el) => el.tagName.toLowerCase() +
      (typeof el.className === "string" && el.className ? "." + el.className.trim().split(/\\s+/)[0] : ""));
    out.push("the page scrolls sideways: " + doc.scrollWidth + " > " + doc.clientWidth +
      (names.length ? " (" + names.join(", ") + ")" : ""));
  }
  const card = document.querySelector(".note-card");
  if (!card) return ["no note card"];
  const scroller = card.querySelector(".cm-scroller");
  if (scroller && scroller.scrollWidth > scroller.clientWidth + 1) {
    // Named as the page's are: the outermost elements reaching past the editor's own edge.
    const right = scroller.getBoundingClientRect().left + scroller.clientWidth;
    const wide = [...scroller.querySelectorAll("*")].filter((el) => {
      const r = el.getBoundingClientRect();
      return r.width && r.right > right + 1 && el.parentElement.getBoundingClientRect().right <= right + 1;
    });
    const names = wide.slice(0, 3).map((el) => el.tagName.toLowerCase() +
      (typeof el.className === "string" && el.className ? "." + el.className.trim().split(/\\s+/).slice(0, 2).join(".") : "") +
      " " + Math.round(el.getBoundingClientRect().right - right));
    out.push("the editor scrolls sideways: " + scroller.scrollWidth + " > " + scroller.clientWidth +
      (names.length ? " (" + names.join(", ") + ")" : ""));
  }
  const c = card.getBoundingClientRect();
  const edge = c.right - parseFloat(getComputedStyle(card).borderRightWidth);
  const editorParts = new Set(["cm-editor", "cm-scroller", "cm-content"]);
  const clipped = (el) => {
    for (let a = el.parentElement; a && a !== card; a = a.parentElement) {
      if ([...a.classList].some((k) => editorParts.has(k))) continue;
      if (getComputedStyle(a).overflowX !== "visible") return true;
    }
    return false;
  };
  const root = card.querySelector(".note-body, .live-editor");
  if (!root) return out.concat("no note body");
  for (const el of root.querySelectorAll("*")) {
    const r = el.getBoundingClientRect();
    if (!r.width || r.right <= edge + 1 || clipped(el)) continue;
    // Only the outermost: what is inside a block that spills is part of the same problem.
    const p = el.parentElement;
    if (p !== root && p.getBoundingClientRect().right > edge + 1) continue;
    const name = el.tagName.toLowerCase() + (el.className && typeof el.className === "string"
      ? "." + el.className.trim().split(/\\s+/).slice(0, 2).join(".") : "");
    const text = (el.textContent || "").replace(/\\s+/g, " ").trim().slice(0, 40);
    out.push(name + " ends at " + Math.round(r.right) + " > " + Math.round(edge) + ": " + text);
  }
  // Text that runs past its own box: a word too long to wrap, in a paragraph that stays in the card.
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const seen = new Set();
  for (let t = walker.nextNode(); t; t = walker.nextNode()) {
    const el = t.parentElement;
    if (!el || seen.has(el) || !t.textContent.trim()) continue;
    const range = document.createRange();
    range.selectNodeContents(t);
    const r = range.getBoundingClientRect();
    if (!r.width || r.right <= edge + 1) continue;
    // Inside a box that clips or scrolls it, or inside an element already reported.
    if (getComputedStyle(el).overflowX !== "visible" || clipped(el)) continue;
    if (el.getBoundingClientRect().right > edge + 1) continue;
    seen.add(el);
    const words = t.textContent.replace(/\\s+/g, " ").trim().slice(0, 40);
    out.push("text in " + el.tagName.toLowerCase() + " ends at " + Math.round(r.right) + " > " +
      Math.round(edge) + ": " + words);
  }
  return out;
})()`;

async function measure(page: Page): Promise<string[]> {
  await page.evaluate("document.fonts.ready");
  // Pictures and diagrams change the layout as they arrive. Vitest's poll gives up after a second;
  // a busy Mac can take longer to decode a note's large pictures.
  // Named when they never arrive, so a failure says which. A picture not drawn (the hidden editor's,
  // behind the server's render) is left out: WebKit never loads a lazy one, and it moves nothing.
  await expect
    .poll(
      () =>
        page.evaluate(
          `[...[...document.images].filter((i) => !i.complete && i.getClientRects().length).map((i) => i.outerHTML.slice(0, 200)), ...(document.querySelector("pre.mermaid:not([data-processed])") ? ["a diagram"] : [])]`,
        ),
      { timeout: 10_000 },
    )
    .toEqual([]);
  await page.waitForTimeout(100);
  // The editor draws only the lines near the window, so the note is measured a screen at a time.
  const found = new Set<string>();
  const height = (await page.evaluate("document.scrollingElement.scrollHeight")) as number;
  for (let y = 0; y < height; y += 700) {
    await page.evaluate(`window.scrollTo(0, ${y})`);
    await page.waitForTimeout(60);
    for (const f of (await page.evaluate(MEASURE)) as string[]) found.add(f);
  }
  return [...found];
}

describe("nothing breaks out of a note 390 px wide", () => {
  for (const n of notes)
    for (const mode of ["reading", "live"] as const) {
      const key = `${n.name} ${mode}`;
      // "reading": the server's render, as previews, versions and the printout show it, put in
      // the note's place for the test (Reading itself went on 18 October 2026).
      test(`${n.path} in ${mode === "live" ? "Live Preview" : "the server's render"}`, async () => {
        const page = await context.newPage();
        try {
          await page.goto(
            `${server.url}/#/note/${n.path.split("/").map(encodeURIComponent).join("/")}`,
          );
          await page.locator(".live-editor .cm-content").waitFor();
          if (mode === "reading") {
            await page.evaluate("window.pompomShowRender?.(true)");
            await page.locator(".note-body").waitFor();
          }
          const found = await measure(page);
          const known = [...KNOWN_EVERYWHERE, ...(KNOWN[key] ?? [])];
          const unexpected = found.filter((f) => !known.some((k) => f.startsWith(k)));
          const fixed = known.filter((k) => !found.some((f) => f.startsWith(k)));
          // The first few, so a failure says what to look at without flooding the log.
          expect(unexpected.slice(0, 8).join("\n"), "breaks out").toBe("");
          expect(fixed.join("\n"), "fixed: remove from the known list").toBe("");
        } finally {
          await page.close();
        }
      });
    }
});

describe("a table's columns keep their alignment (docs/table-editor-plan.md, order of work step 3)", () => {
  for (const mode of ["reading", "live"] as const)
    test(`Wide table.md in ${mode === "live" ? "Live Preview" : "the server's render"}: headers and cells as the alignment row says`, async () => {
      const page = await context.newPage();
      try {
        await page.goto(`${server.url}/#/note/Rendering/${encodeURIComponent("Wide table.md")}`);
        await page.locator(".live-editor .cm-content").waitFor();
        if (mode === "reading") {
          await page.evaluate("window.pompomShowRender?.(true)");
          await page.locator(".note-body").waitFor();
        }
        const root = mode === "reading" ? ".note-body" : ".cm-lp-drawn";
        const table = page.locator(`${root} table`).first();
        await table.waitFor();
        const aligns = (cell: string) =>
          table
            .locator(cell)
            .evaluateAll((cells) =>
              cells.map((c) => getComputedStyle(c).textAlign.replace("start", "left")),
            );
        // | --- | :---: | --- | ---: | ---: | :---: | --- | --- | ---: | ---: | ---: | --- |
        const want = [
          "left",
          "center",
          "left",
          "right",
          "right",
          "center",
          "left",
          "left",
          "right",
          "right",
          "right",
          "left",
        ];
        // Below about 480 px Live Preview draws each row as a card (smart tables, step 11): the header
        // row is hidden and every value starts beside its label, whatever its column's alignment. This
        // page is 390 px wide, so the cards are waited for: they come a frame after the table, and
        // asked once, a busy Safari's engine answered before them (15 December 2026).
        if (mode === "live") {
          await page.locator(".cm-lp-drawn-table.is-cards").first().waitFor();
          expect(await aligns("tbody tr:first-child td")).toEqual(want.map(() => "left"));
          return;
        }
        expect(await aligns("thead th")).toEqual(want);
        expect(await aligns("tbody tr:first-child td")).toEqual(want);
      } finally {
        await page.close();
      }
    });
});

describe("pictures with the code and pictures piece on fit the page", () => {
  const work2 = mkdtempSync(join(tmpdir(), "pompom-pictures-render-"));
  const vault2 = join(work2, "vault");
  let on: RunningServer;
  let ctx: BrowserContext;
  beforeAll(async () => {
    cpSync(join(ROOT, "fixtures/sample-vault"), vault2, {
      recursive: true,
      verbatimSymlinks: true,
    });
    writePictures(vault2);
    writeFileSync(join(vault2, "Picture layout.md"), PICTURES);
    on = await startServer({
      vault: vault2,
      cacheDir: join(work2, "cache"),
      port: 0,
      webRoot: join(ROOT, "apps/web/dist"),
      keychain: keychain as unknown as Keychain,
      features: { "code-and-pictures": true, spelling: true } as NonNullable<
        Parameters<typeof startServer>[0]["features"]
      >,
    });
    while (!on.host.status.lastSync) await new Promise((r) => setTimeout(r, 50));
    ctx = await browser.newContext();
    const p = await ctx.newPage();
    await p.goto(on.signInUrl());
    await p.close();
  }, 120_000);
  afterAll(async () => {
    await ctx?.close();
    await closeAndWait(on);
    rmSync(work2, { recursive: true, force: true });
  });
  for (const width of [1280, 390])
    for (const theme of ["light", "dark"])
      for (const mode of ["live", "reading"])
        test(`${mode} pictures at ${width} px in ${theme}: captions, centring, rows and no overflow`, async () => {
          const p = await ctx.newPage();
          try {
            await p.setViewportSize({ width, height: 1600 });
            await p.emulateMedia({ colorScheme: theme as "light" | "dark" });
            await p.addInitScript((theme) => {
              localStorage.setItem("pompom.theme", theme);
              localStorage.setItem("pompom.left.open", "0");
            }, theme);
            await p.goto(`${on.url}/#/note/Picture%20layout.md`);
            await p.locator(".cm-lp-picture").first().waitFor();
            if (mode === "reading") {
              await p.evaluate("window.pompomShowRender?.(true)");
              await p.locator(".note-body .picture-figure").first().waitFor();
            }
            const root = mode === "live" ? ".live-editor" : ".note-body";
            const img = p.locator(`${root} img:not(.cm-widgetBuffer)`);
            await expect
              .poll(() =>
                img.evaluateAll((imgs) =>
                  imgs.every(
                    (el) =>
                      (el as HTMLImageElement).complete &&
                      (el as HTMLImageElement).naturalWidth > 0,
                  ),
                ),
              )
              .toBe(true);
            const captions = p.locator(`${root} .picture-caption, ${root} figcaption`);
            expect(await captions.allTextContents()).toEqual([
              "A gull over the harbour",
              "海港上的海鸥",
              "A gull in a list",
              "A gull in a quote",
            ]);
            // The caption is heard once, the redundant image description is decorative.
            expect(await img.first().getAttribute("alt")).toBe("");
            const caption = captions.first();
            expect(await caption.textContent()).toBe("A gull over the harbour");
            const rows = p.locator(`${root} .cm-lp-picture-row, ${root} .picture-row`);
            const rowImages = rows.locator("img:not(.cm-widgetBuffer)");
            expect(await rowImages.count()).toBe(2);
            const positions = await rowImages.evaluateAll((els) =>
              els.map((el) => {
                const r = el.getBoundingClientRect();
                return { x: r.x, y: r.y, w: r.width, h: r.height };
              }),
            );
            expect(positions[0]?.w).toBe(220);
            expect(positions[1]?.w).toBe(220);
            if (width === 1280) {
              expect(Math.abs((positions[0]?.y ?? 0) - (positions[1]?.y ?? 0))).toBeLessThan(1);
              expect((positions[1]?.x ?? 0) - (positions[0]?.x ?? 0) - 220).toBeCloseTo(12, 0);
            } else expect(positions[1]?.y).toBeGreaterThan(positions[0]?.y ?? 0);
            const centred = await img.first().evaluate((el) => {
              const image = el.getBoundingClientRect();
              const parent = el.closest(".cm-line") ?? el.closest("figure")?.parentElement;
              if (!parent) return false;
              const box = parent.getBoundingClientRect();
              return Math.abs(image.x + image.width / 2 - box.x - box.width / 2) < 2;
            });
            expect(centred).toBe(true);
            expect(await measure(p)).toEqual([]);
          } finally {
            await p.close();
          }
        });
});

describe("emoji sit at the text's size and never move a line (docs/emoji-plan.md, section 5)", () => {
  const work3 = mkdtempSync(join(tmpdir(), "pompom-emoji-render-"));
  const vault3 = join(work3, "vault");
  let on: RunningServer;
  let ctx: BrowserContext;
  // The same lines with and without emoji: English, Chinese and mixed, in body text, a list and
  // each heading level.
  const LINES = [
    "# Plans E",
    "",
    "A plain line with E and E here, then more words.",
    "",
    "中文句子E混合 text 好的E。",
    "",
    "## Heading two E",
    "",
    "### Heading three E",
    "",
    "- a list item E",
    "- another E item",
    "",
    "Last paragraph E.",
  ];
  const EMOJI = ["🚀", "👍🏽", "🎉", "👨‍👩‍👧", "✅", "💡", "🍎", "🇬🇧", "❤️"];
  const withEmoji = () => {
    let k = 0;
    return LINES.map((l) => l.replace(/E/g, () => EMOJI[k++ % EMOJI.length] as string)).join("\n");
  };
  beforeAll(async () => {
    cpSync(join(ROOT, "fixtures/sample-vault"), vault3, {
      recursive: true,
      verbatimSymlinks: true,
    });
    writeFileSync(join(vault3, "Emoji lines.md"), `${withEmoji()}\n`);
    writeFileSync(join(vault3, "Plain lines.md"), `${LINES.join("\n").replace(/E/g, "Mm")}\n`);
    on = await startServer({
      vault: vault3,
      cacheDir: join(work3, "cache"),
      port: 0,
      webRoot: join(ROOT, "apps/web/dist"),
      keychain: keychain as unknown as Keychain,
      features: { emoji: true } as NonNullable<Parameters<typeof startServer>[0]["features"]>,
    });
    while (!on.host.status.lastSync) await new Promise((r) => setTimeout(r, 50));
    ctx = await browser.newContext();
    const p = await ctx.newPage();
    await p.goto(on.signInUrl());
    await p.close();
  }, 120_000);
  afterAll(async () => {
    await ctx?.close();
    await closeAndWait(on);
    rmSync(work3, { recursive: true, force: true });
  });
  /** Each line's top, from the editor's own top, in order. */
  const tops = (p: Page) =>
    p.locator(".live-editor .cm-line").evaluateAll((lines) => {
      const top = (lines[0] as Element).closest(".cm-content")?.getBoundingClientRect().top ?? 0;
      return lines.map((l) => Math.round((l.getBoundingClientRect().top - top) * 2) / 2);
    });
  const open = async (name: string) => {
    const p = await ctx.newPage();
    await p.setViewportSize({ width: 1280, height: 1400 });
    await p.goto(`${on.url}/#/note/${encodeURIComponent(name)}`);
    await p.locator(".live-editor .cm-line").first().waitFor();
    await p.evaluate(() => document.fonts.ready);
    return p;
  };
  test("at rest and with the caret in each block, the lines' tops are those of the same lines without emoji", async () => {
    const plain = await open("Plain lines.md");
    const p = await open("Emoji lines.md");
    try {
      const want = await tops(plain);
      // Drawn at rest from the render, each emoji in its span, in the emoji font.
      await expect.poll(() => p.locator(".live-editor .pp-emoji").count()).toBeGreaterThan(5);
      expect(await tops(p)).toEqual(want);
      const font = await p
        .locator(".live-editor .pp-emoji")
        .first()
        .evaluate((e) => getComputedStyle(e).fontFamily);
      // WebKit names a family without its quotes, Chromium with them.
      expect(font.replace(/"/g, "").startsWith("Apple Color Emoji")).toBe(true);
      // The caret into each block: the source lines take the same mark, and nothing moves.
      for (const words of [
        "A plain line",
        "中文句子",
        "Heading two",
        "Heading three",
        "a list item",
        "Last paragraph",
      ]) {
        await p.locator(".live-editor .cm-line", { hasText: words }).first().click();
        const line = p.locator(".live-editor .cm-line", { hasText: words }).first();
        await expect.poll(() => line.locator(".pp-emoji").count()).toBeGreaterThan(0);
        expect(await tops(p), words).toEqual(want);
      }
    } finally {
      await p.close();
      await plain.close();
    }
  });
});
