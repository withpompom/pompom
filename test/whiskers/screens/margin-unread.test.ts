// An agent's change stays marked until its own card is opened (found 17 December 2026: any save after
// it, the user's or Pompom's own, hid every unread agent mark in the note, and opening one card marked
// the whole note seen). Real saves and checkpoints by an agent, the user and Pompom, made before the
// app starts; then the marks as drawn, one card opened, and the page loaded again.
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Page } from "playwright";
import { afterAll, beforeAll, expect, test } from "vitest";
import { COMMANDS, Context } from "../../../packages/core/src/index.ts";
import { sha256 } from "../../../packages/core/src/write/records.ts";
import { editorText, type Harness, settled, startHarness, watchedPage } from "../shared/harness.ts";

const TEXT =
  "# Lab\n\nThe review is on Thursday.\n\nBring the blue folder.\n\nMeet in the library.\n";
type Save = [from: string, to: string, author?: string];
/** Each note's saves in order, each in a checkpoint of its own. */
const SAVES: Record<string, Save[]> = {
  "Yours after": [
    ["blue", "green", "Folio"],
    ["library", "gallery", "Folio"],
    ["Thursday", "Friday"],
  ],
  "Yours between": [
    ["blue", "green", "Folio"],
    ["Thursday", "Friday"],
    ["library", "gallery", "Folio"],
  ],
  "Pompom's after": [
    ["blue", "green", "Folio"],
    ["library", "gallery", "Folio"],
    ["Thursday", "Friday", "pompom"],
  ],
  "Two windows": [
    ["blue", "green", "Folio"],
    ["library", "gallery", "Folio"],
    ["Thursday", "Friday"],
  ],
  "Card open": [
    ["blue", "green", "Folio"],
    ["library", "gallery", "Folio"],
    ["Thursday", "Friday"],
  ],
};
const textOf = (note: string) =>
  (SAVES[note] as Save[]).reduce((t, [from, to]) => t.replace(from, to), TEXT);

async function makeHistory(vault: string) {
  const cacheDir = mkdtempSync(join(tmpdir(), "pompom-margin-unread-"));
  const run = async (name: string, input: Record<string, unknown>, author?: string) => {
    const ctx = new Context({ vault, cacheDir });
    try {
      const command = COMMANDS.find((c) => c.name === name);
      if (!command) throw new Error(`no command ${name}`);
      if (author) {
        const w = ctx.writer();
        w.write = ((o: Parameters<typeof w.write>[0]) =>
          Object.getPrototypeOf(w).write.call(w, { ...o, author })) as typeof w.write;
      }
      await command.run(ctx, command.input.parse(input));
      await ctx.finish();
    } finally {
      ctx.close();
    }
  };
  try {
    for (const note of Object.keys(SAVES)) writeFileSync(join(vault, `${note}.md`), TEXT);
    await run("history checkpoint", {});
    for (const [note, saves] of Object.entries(SAVES)) {
      let text = TEXT;
      for (const [from, to, author] of saves) {
        const next = text.replace(from, to);
        await run(
          "note write",
          { note, text: next, expected: sha256(Buffer.from(text, "utf8")) },
          author,
        );
        await run("history checkpoint", {});
        text = next;
      }
    }
  } finally {
    rmSync(cacheDir, { recursive: true, force: true });
  }
}

let h: Harness;
beforeAll(async () => {
  h = await startHarness({ prepare: makeHistory });
}, 240_000);
afterAll(async () => {
  await h?.close();
});

const blue = (page: Page) => page.locator(".live-editor .margin-layer .margin-change.is-agent");
async function open(page: Page, note: string) {
  await page.evaluate(
    (hash) => {
      location.hash = hash;
    },
    `#/note/${encodeURIComponent(`${note}.md`)}`,
  );
  await expect.poll(() => editorText(page), { timeout: 15_000 }).toBe(textOf(note));
  await settled(page);
}
/** The words of the lines the blue marks stand beside, once the count is right. */
async function marked(page: Page, count: number) {
  await expect.poll(() => blue(page).count(), { timeout: 10_000 }).toBe(count);
  return page.evaluate(() => {
    const lines = [...document.querySelectorAll(".live-editor .cm-line")];
    return [...document.querySelectorAll(".live-editor .margin-layer .margin-change.is-agent")].map(
      (m) => {
        const top = m.getBoundingClientRect().top;
        return lines
          .map((l) => ({ off: Math.abs(l.getBoundingClientRect().top - top), text: l.textContent }))
          .sort((a, b) => a.off - b.off)[0]?.text;
      },
    );
  });
}

for (const note of Object.keys(SAVES).filter((n) => !["Two windows", "Card open"].includes(n)))
  test(`${note}: both changes of an agent's wait, one card opened leaves the other, and a reload keeps it so`, async () => {
    const { page, problems } = await watchedPage(h);
    const FOLDER = "Bring the green folder.";
    const GALLERY = "Meet in the gallery.";
    await open(page, note);
    expect(await marked(page, 2)).toEqual([FOLDER, GALLERY]);
    await blue(page).first().click();
    const card = page.locator(".margin-card");
    await card.waitFor();
    expect(await card.textContent()).toContain("Folio changed it");
    expect(await card.locator(".margin-card-was").textContent()).toBe("Bring the blue folder.");
    await page.keyboard.press("Escape");
    expect(await marked(page, 1)).toEqual([GALLERY]);
    await page.reload();
    await open(page, note);
    expect(await marked(page, 1)).toEqual([GALLERY]);
    // The last one looked at: none after a reload.
    await blue(page).first().click();
    await card.waitFor();
    await page.keyboard.press("Escape");
    await expect.poll(() => blue(page).count()).toBe(0);
    const asked = page.waitForResponse((r) => r.url().includes("/api/margin"));
    await page.reload();
    await open(page, note);
    await asked;
    await settled(page);
    expect(await blue(page).count()).toBe(0);
    expect(problems).toEqual([]);
    await page.close();
  }, 120_000);

test("Two windows: both changes of an agent's wait in each, one opened in each, and neither comes back", async () => {
  const note = "Two windows";
  const a = await watchedPage(h);
  const b = await watchedPage(h);
  // Both hold both marks before either card is opened: each knows nothing of the other's.
  for (const { page } of [a, b]) {
    await open(page, note);
    expect(await marked(page, 2)).toEqual(["Bring the green folder.", "Meet in the gallery."]);
  }
  for (const [{ page }, nth] of [
    [a, 0],
    [b, 1],
  ] as const) {
    await page.bringToFront();
    await blue(page).nth(nth).click();
    await page.locator(".margin-card").waitFor();
    await page.keyboard.press("Escape");
  }
  const asked = a.page.waitForResponse((r) => r.url().includes("/api/margin"));
  await a.page.reload();
  await open(a.page, note);
  await asked;
  await settled(a.page);
  expect(await blue(a.page).count()).toBe(0);
  expect([...a.problems, ...b.problems]).toEqual([]);
  await a.page.close();
  await b.page.close();
}, 120_000);

test("Card open: both changes of an agent's stay when the note grows above while a card is open, and its Put it back touches no other block", async () => {
  const note = "Card open";
  const { page, problems } = await watchedPage(h);
  await open(page, note);
  await marked(page, 2);
  await blue(page).nth(1).click();
  const card = page.locator(".margin-card");
  await card.waitFor();
  const grown = textOf(note).replace("# Lab\n", "# Lab\n\nIntro.\n");
  const asked = page.waitForResponse((r) => r.url().includes("/api/margin"));
  writeFileSync(join(h.vault, `${note}.md`), grown);
  await expect.poll(() => editorText(page), { timeout: 15_000 }).toBe(grown);
  await asked;
  await settled(page);
  // The card may have closed by itself. Still open, it is of the text before: refused, never the
  // block that now stands on its old lines.
  const back = card.getByRole("button", { name: "Put it back" });
  if (await back.isVisible()) await back.click();
  await settled(page);
  expect(await editorText(page)).toBe(grown);
  expect(readFileSync(join(h.vault, `${note}.md`), "utf8")).toBe(grown);
  expect(problems).toEqual([]);
  await page.close();
}, 120_000);
