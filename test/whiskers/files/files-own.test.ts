// Files matches the disk, and Pompom's own things sit quietly (29 November 2026, through Desk):
// - folders emptied by an outside move showed as "Nothing here yet" rows until a reload (Books/,
//   after a tidy): an emptied folder's row goes at once, whether it was emptied from elsewhere or by
//   a drag in this tab ("drop the keep-in-tab rule entirely");
// - a page and a picture dropped at the top of the vault seemed lost: the tree never lists files,
//   and the top had no row opening its page; now one quiet row, "N files at the top", does;
// - the "Made by Pompom" group goes: no pompom.yaml row in Files; Settings names the file and shows
//   it; the Trash is one quiet row with its bin, under no heading.
// Light and dark.
import { existsSync, renameSync, rmdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Locator, Page } from "playwright";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { type Harness, settled, startHarness, watchedPage } from "../shared/harness.ts";

const SCHEMES = ["light", "dark"] as const;
const notes: Record<string, string> = {};
for (const s of SCHEMES) {
  notes[`Shelf ${s}/Only.md`] = "# Only\n\nWords.\n";
  notes[`Dragged ${s}/Mover.md`] = "# Mover\n\nWords.\n";
  notes[`Target ${s}/Here.md`] = "# Here\n\nWords.\n";
}

let h: Harness;
beforeAll(async () => {
  h = await startHarness({
    notes,
    prepare: (vault) => writeFileSync(join(vault, "Dropped page.html"), "<p>A page.</p>\n"),
  });
}, 180_000);
afterAll(async () => {
  await h?.close();
});

const folderRow = (page: Page, path: string) =>
  page.locator(`.files-row[data-kind="folder"][data-path="${path}"]`);

/** The tree draws only the rows in view: scroll until the row is drawn. */
async function find(page: Page, row: Locator) {
  for (let step = 0; step < 80 && !(await row.count()); step++) {
    await page.locator(".files-scroll").evaluate((s, at) => {
      s.scrollTop = at * s.clientHeight * 0.8;
    }, step);
    await page.waitForTimeout(60);
  }
  await row.scrollIntoViewIfNeeded();
  await row.waitFor();
}

/** Open a folder in the tree by its arrow. */
async function openFolder(page: Page, path: string) {
  const row = folderRow(page, path);
  await find(page, row);
  if ((await row.getAttribute("aria-expanded")) !== "true")
    await row.locator(".files-chev").click();
  await expect.poll(() => row.getAttribute("aria-expanded")).toBe("true");
}

describe("Files matches the disk; Pompom's own things are quiet", () => {
  for (const scheme of SCHEMES)
    test(scheme, async () => {
      const { page, problems } = await watchedPage(h);
      await page.setViewportSize({ width: 1280, height: 2400 });
      await page.emulateMedia({ colorScheme: scheme });
      await page.getByRole("button", { name: "Desk, files and contents" }).click();
      await page.getByRole("tab", { name: "Files" }).click();
      await page.locator(".files-scroll").waitFor();
      await settled(page);

      // No "Made by Pompom" heading and no pompom.yaml row; the AGENTS note keeps its own row.
      const scroll = page.locator(".files-scroll");
      await scroll.evaluate((el) => el.scrollTo(0, el.scrollHeight));
      const trash = page.locator('.files-row[data-kind="trash"]');
      await trash.waitFor();
      const words = await page
        .locator(".files-row, .files-group")
        .evaluateAll((els) => els.map((e) => e.textContent?.trim() ?? ""));
      expect(words).not.toContain("Made by Pompom");
      expect(words.some((w) => w.includes("pompom.yaml"))).toBe(false);
      expect(await page.locator('.files-row[data-path="pompom.yaml"]').count()).toBe(0);
      // The Trash: its bin, muted, last.
      expect(await trash.locator(".files-bin svg").count()).toBe(1);
      expect(words.at(-1)?.startsWith("Trash")).toBe(true);

      // A picture for a look by eye, when asked for (POMPOM_SHOTS=<folder>).
      if (process.env.POMPOM_SHOTS) {
        const panel = await page.locator(".files-panel").boundingBox();
        const end = await trash.boundingBox();
        if (panel && end)
          await page.screenshot({
            path: `${process.env.POMPOM_SHOTS}/files-own-${scheme}.png`,
            clip: { x: panel.x, y: end.y + end.height - 200, width: panel.width, height: 216 },
          });
      }
      // The top's files: one row above the Trash, opening the top's page, which lists them.
      const top = page.locator('.files-row[data-kind="top-files"]');
      await top.waitFor();
      expect(await top.textContent()).toMatch(/^\d+ files? at the top$/);
      expect(words.findIndex((w) => /at the top$/.test(w))).toBe(words.length - 2);
      // The grid remembered folded, so only the address's ask can show it.
      await page.evaluate(() => localStorage.setItem("pompom.folder-files.open", "0"));
      await top.click();
      await expect.poll(() => page.evaluate(() => location.hash)).toBe("#/folder?files");
      await page.locator(`.folder-files [aria-label^="Dropped page.html,"]`).first().waitFor();

      // A folder emptied from elsewhere (another app moved its only note and the folder went): its
      // row goes without a reload.
      const shelf = `Shelf ${scheme}`;
      await openFolder(page, shelf);
      renameSync(join(h.vault, shelf, "Only.md"), join(h.vault, `Only ${scheme}.md`));
      rmdirSync(join(h.vault, shelf));
      await h.server.host.syncFiles([`${shelf}/Only.md`, `Only ${scheme}.md`]);
      await expect.poll(() => folderRow(page, shelf).count(), { timeout: 10_000 }).toBe(0);
      expect(await page.locator(`[data-path^="${shelf}/"]`).count()).toBe(0);

      // A folder emptied by a drag in this tab: its row goes too, as one emptied elsewhere does (the
      // tree lists folders by what they hold; the folder's page still opens it while it is on disk).
      const from = `Dragged ${scheme}`;
      const to = `Target ${scheme}`;
      await openFolder(page, from);
      const mover = page.locator(`.files-row[data-kind="note"][data-path="${from}/Mover.md"]`);
      await mover.waitFor();
      const target = folderRow(page, to);
      await find(page, target);
      const a = await mover.boundingBox();
      const b = await target.boundingBox();
      if (!a || !b) throw new Error("rows not drawn");
      await page.mouse.move(a.x + a.width / 2, a.y + a.height / 2);
      await page.mouse.down();
      await page.mouse.move(a.x + a.width / 2 + 6, a.y + a.height / 2 + 6, { steps: 3 });
      await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2, { steps: 10 });
      await page.mouse.move(b.x + b.width / 2 + 1, b.y + b.height / 2);
      await page.mouse.up();
      await expect
        .poll(() => existsSync(join(h.vault, to, "Mover.md")), { timeout: 10_000 })
        .toBe(true);
      await expect.poll(() => folderRow(page, from).count(), { timeout: 10_000 }).toBe(0);

      // Settings names pompom.yaml and shows it (asked of the server, answered here so no Finder
      // window opens in a test).
      const asked: unknown[] = [];
      await page.route("**/api/file/reveal", async (route) => {
        asked.push(route.request().postDataJSON());
        await route.fulfill({ json: { path: "pompom.yaml", command: "open", opened: true } });
      });
      await page.evaluate(() => {
        location.hash = "#/settings";
      });
      const kept = page.locator(".settings-kept");
      await kept.waitFor();
      expect(await kept.textContent()).toContain("Your settings are kept in pompom.yaml");
      if (process.env.POMPOM_SHOTS)
        await page.screenshot({
          path: `${process.env.POMPOM_SHOTS}/settings-kept-${scheme}.png`,
          clip: { x: 0, y: 0, width: 1280, height: 260 },
        });
      await kept.getByRole("button", { name: /^Show it in (Finder|its folder)$/ }).click();
      await expect.poll(() => asked).toEqual([{ path: "pompom.yaml" }]);
      expect(problems).toEqual([]);
      await page.close();
    }, 120_000);
});
