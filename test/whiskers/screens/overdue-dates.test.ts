// Overdue table dates in To do (23 November 2026; docs/decisions.md): Codex's acceptance tests,
// written from the spec before the build (Desk's trial of an independent test author, 30 November
// 2026), kept as a Whiskers check, with Claude's look check at the end (light and dark, 1280 and
// 390 wide).
// Acceptance contract, before implementation. Follows browser.test.ts's server, watched() and
// day() harness, with a fresh temporary vault per test. Build apps/web/dist before running this
// suite. This file does not launch a build, use a real vault, or open the user's browser.

import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { Keychain } from "@pompom/core";
import { type RunningServer, startServer } from "@pompom/server";
import { type Browser, chromium, type Page } from "playwright";
import { afterAll, afterEach, beforeAll, beforeEach, expect, test } from "vitest";
import { readFeatures } from "../../../packages/core/src/features.ts";
import { closeAndWait } from "../../close-server.ts";

const WEB = join(import.meta.dirname, "../../../apps/web/dist");
let browser: Browser;
let server: RunningServer | undefined;
let work: string;
let clock: Date;
const madeUpDisplay = process.platform === "linux" && process.env.DISPLAY === undefined;
const oldDisplay = process.env.DISPLAY;

const running = () => {
  if (!server) throw new Error("The acceptance server has not started");
  return server;
};
const day = (offset = 0) => {
  const d = new Date(clock);
  d.setDate(d.getDate() + offset);
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
};
const put = async (path: string, text: string) => {
  const file = join(work, "vault", path);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, text);
  await running().host.syncFiles([path]);
};
const renewals = (offsets: number[]) =>
  [
    "# Household papers",
    "",
    "| Name | Recorded | Renewal date |",
    "| --- | --- | --- |",
    ...offsets.map((offset, i) => `| Cover ${i + 1} | ${day(-100 - i)} | ${day(offset)} |`),
    "",
  ].join("\n");

beforeAll(async () => {
  if (!existsSync(join(WEB, "index.html"))) {
    throw new Error("Build apps/web/dist from the implementation before running this suite.");
  }
  // The server requires a desktop session to offer sign-in. Headless Chromium itself must not
  // receive an invented DISPLAY (same arrangement as browser.test.ts).
  if (madeUpDisplay) process.env.DISPLAY = ":0";
  browser = await chromium.launch(
    madeUpDisplay
      ? {
          env: Object.fromEntries(
            Object.entries(process.env).filter(([k, v]) => k !== "DISPLAY" && v !== undefined),
          ) as Record<string, string>,
        }
      : {},
  );
});

beforeEach(async () => {
  work = mkdtempSync(join(tmpdir(), "pompom-overdue-browser-"));
  clock = new Date();
  const vault = join(work, "vault");
  mkdirSync(vault);
  writeFileSync(
    join(vault, "pompom.yaml"),
    'version: 1\nid: 0v3rdv3br0w53rzz\nprivate_tags: []\nmorning_notice: "off"\n',
  );
  const secrets = new Map<string, string>();
  const keychain = {
    get: async (account: string) => secrets.get(account) ?? null,
    set: async (account: string, value: string) => {
      secrets.set(account, value);
    },
    delete: async (account: string) => secrets.delete(account),
  };
  server = await startServer({
    vault,
    cacheDir: join(work, "cache"),
    port: 0,
    webRoot: WEB,
    keychain: keychain as unknown as Keychain,
    now: () => clock.getTime(),
    features: { ...readFeatures({}), tables: true },
    spawnBrowser: () => {},
  });
  // The first index on the Windows lane takes longer than 10 s (1 December 2026); within the 30 s hook.
  await expect.poll(() => running().host.status.lastSync, { timeout: 25_000 }).toBeTruthy();
});

afterEach(async () => {
  for (const context of browser?.contexts() ?? []) await context.close();
  await closeAndWait(server);
  server = undefined;
  if (work) rmSync(work, { recursive: true, force: true });
});
afterAll(async () => {
  await browser?.close();
  if (oldDisplay === undefined) delete process.env.DISPLAY;
  else process.env.DISPLAY = oldDisplay;
});

async function watched(): Promise<{ page: Page; problems: string[] }> {
  // Wide enough for Today's rail beside the note at its 80ch measure (Rail.tsx, RAIL_ROOM): at
  // 1280 the rail folds to its strip and To do is in the drawer.
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  await page.addInitScript(() => {
    try {
      localStorage.setItem("pompom.left.open", "0");
    } catch {
      // A page with no storage.
    }
  });
  const problems: string[] = [];
  page.on("dialog", (d) => {
    problems.push(`dialog: ${d.message()}`);
    void d.dismiss();
  });
  page.on("console", (m) => {
    if (m.type() === "error") problems.push(`console: ${m.text()}`);
  });
  page.on("pageerror", (e) => problems.push(`error: ${e.message}`));
  page.on("request", (r) => {
    if (!r.url().startsWith(running().url)) problems.push(`outside request: ${r.url()}`);
  });
  const settings = page.waitForResponse((r) => r.url().endsWith("/api/settings/show"));
  await Promise.all([page.goto(running().signInUrl()), settings.then((r) => r.finished())]);
  await page.goto(`${running().url}/#/`);
  return { page, problems };
}

test("Overdue puts table rows oldest first after tasks and names both kinds in its fold", async () => {
  await put("Household papers.md", renewals([-2, -20, 7]));
  await put("Chores.md", `# Chores\n\n- [ ] Call the insurer [[Daily/${day(-1)}]]\n`);
  const { page, problems } = await watched();
  const asked = Date.now();
  const list = page.getByRole("list", { name: "Overdue", exact: true });
  const rows = list.locator("li.do-table-date");
  // To do no longer waits for Today's note, but it is read while the page opens: 0.6 s alone on the
  // Windows PC, up to 1.7 s beside other tests (20 December 2026; 2.3 s when it waited). Printed, so
  // the wait never hides a slow one.
  await expect.poll(() => rows.count(), { timeout: 8000 }).toBe(2);
  console.log(
    `overdue-dates on ${process.platform}: the rows shown after ${Date.now() - asked} ms`,
  );
  expect(await rows.locator("a.do-text").allTextContents()).toEqual(["Cover 2", "Cover 1"]);
  for (const row of await rows.all()) expect(await row.textContent()).toContain("Renewal date");
  const items = list.locator(":scope > li");
  expect(await items.count()).toBe(3);
  expect(await items.nth(0).textContent()).toContain("Call the insurer");
  expect(await items.nth(1).getAttribute("class")).toContain("do-table-date");
  expect(await items.nth(2).getAttribute("class")).toContain("do-table-date");
  const fold = page.locator(".do-overdue-head .do-fold");
  expect(await fold.textContent()).toBe("1 overdue task, 2 overdue dates");
  expect(
    await page.getByRole("button", { name: "Move all to today", exact: true }).isVisible(),
  ).toBe(true);
  await fold.click();
  await expect.poll(() => list.count()).toBe(0);
  expect(await fold.textContent()).toBe("1 overdue task, 2 overdue dates");
  await fold.click();
  await expect.poll(() => rows.count()).toBe(2);
  expect(problems).toEqual([]);
});

test("only overdue table dates still show Overdue without Move all to today", async () => {
  // All dates are past: there is no Coming up list or task to keep the To do card visible.
  await put("Household papers.md", renewals([-2, -20, -5]));
  const { page, problems } = await watched();
  const asked = Date.now();
  const list = page.getByRole("list", { name: "Overdue", exact: true });
  // As long as the test above, for the same reason (Linux, 0 rows after 1 s, 17 December 2026).
  await expect.poll(() => list.locator("li.do-table-date").count(), { timeout: 8000 }).toBe(3);
  console.log(
    `overdue-dates alone on ${process.platform}: the rows shown after ${Date.now() - asked} ms`,
  );
  expect(await list.locator("a.do-text").allTextContents()).toEqual([
    "Cover 2",
    "Cover 3",
    "Cover 1",
  ]);
  expect(await page.locator(".do-overdue-head .do-fold").textContent()).toBe("3 overdue dates");
  expect(await page.getByRole("button", { name: "Move all to today", exact: true }).count()).toBe(
    0,
  );
  expect(problems).toEqual([]);
});

test("an overdue link opens its row with the renewal cell already focused", async () => {
  await put("Household papers.md", renewals([-2, -20, 7]));
  const { page, problems } = await watched();
  const link = page.getByRole("list", { name: "Overdue", exact: true }).getByRole("link", {
    name: "Cover 2",
    exact: true,
  });
  await link.waitFor();
  expect(await link.getAttribute("href")).toMatch(/Household%20papers\.md.*L6/);
  await link.click();
  const cell = page.locator(".cm-lp-drawn-table .cm-table-cell .cm-content");
  await expect.poll(() => cell.count(), { timeout: 10_000 }).toBe(1);
  expect(decodeURIComponent(new URL(page.url()).hash)).toContain("Household papers.md");
  expect(await cell.textContent()).toBe(day(-20));
  // No click or focus() on the cell: opening the overdue link must have put the caret here.
  expect(
    await cell.evaluate(
      (el) => el === document.activeElement || el.contains(document.activeElement),
    ),
  ).toBe(true);
  expect(problems).toEqual([]);
});

test("typing a future date in the opened cell saves only that date and removes the overdue row", async () => {
  const text = renewals([-2, 10, 20]);
  await put("Household papers.md", text);
  const { page, problems } = await watched();
  await page
    .getByRole("list", { name: "Overdue", exact: true })
    .getByRole("link", { name: "Cover 1", exact: true })
    .click();
  const cell = page.locator(".cm-lp-drawn-table .cm-table-cell .cm-content");
  // Beside other tests the cell came after more than poll's default 1 s in over half the tries, on
  // main as well (21 December 2026).
  await expect.poll(() => cell.textContent(), { timeout: 10_000 }).toBe(day(-2));
  expect(
    await cell.evaluate(
      (el) => el === document.activeElement || el.contains(document.activeElement),
    ),
  ).toBe(true);
  await page.keyboard.press("ControlOrMeta+a");
  await page.keyboard.type(day(5));
  // Leaving the cell commits it, as in the existing table editor tests.
  await page.keyboard.press("Tab");
  await expect
    .poll(() => readFileSync(join(work, "vault", "Household papers.md"), "utf8"), {
      timeout: 10_000,
    })
    .toBe(text.replace(day(-2), day(5)));
  await page.goBack();
  const coming = page.getByRole("list", { name: "Coming up", exact: true });
  // The list follows the save through the index and a fresh fetch; poll's default 1 s missed it on
  // a loaded Linux runner (2 December 2026), so allow what the save itself is allowed.
  await expect
    .poll(() => coming.getByRole("link", { name: "Cover 1", exact: true }).count(), {
      timeout: 10_000,
    })
    .toBe(1);
  expect(new URL(page.url()).hash).toBe("#/");
  expect(await page.getByRole("list", { name: "Overdue", exact: true }).count()).toBe(0);
  expect(problems).toEqual([]);
});

test("with two columns of one header, the second's date opens its own cell (review r1)", async () => {
  await put(
    "Two dues.md",
    [
      "# Two dues",
      "",
      "| Item | Due | Notes | Due |",
      "| --- | --- | --- | --- |",
      `| Boiler | ${day(9)} | yearly | ${day(-4)} |`,
      `| Gutters | ${day(10)} | spring | ${day(12)} |`,
      `| Chimney | ${day(11)} | autumn | ${day(13)} |`,
      "",
    ].join("\n"),
  );
  const { page, problems } = await watched();
  await page
    .getByRole("list", { name: "Overdue", exact: true })
    .getByRole("link", { name: "Boiler", exact: true })
    .click();
  const cell = page.locator(".cm-lp-drawn-table .cm-table-cell .cm-content");
  await expect.poll(() => cell.textContent(), { timeout: 10_000 }).toBe(day(-4));
  expect(problems).toEqual([]);
});

test("a date in today's own note opens its cell again on a second press, after Escape (review r1)", async () => {
  await put(
    `Daily/${day(0)}.md`,
    [
      "| Name | Renewal date |",
      "| --- | --- |",
      `| Card | ${day(-3)} |`,
      `| Visa | ${day(6)} |`,
      `| Bank | ${day(8)} |`,
      "",
    ].join("\n"),
  );
  const { page, problems } = await watched();
  const link = page
    .getByRole("list", { name: "Overdue", exact: true })
    .getByRole("link", { name: "Card", exact: true });
  const cell = page.locator(".cm-lp-drawn-table .cm-table-cell .cm-content");
  await link.click();
  await expect.poll(() => cell.count(), { timeout: 10_000 }).toBe(1);
  await page.keyboard.press("Escape");
  await expect.poll(() => cell.count()).toBe(0);
  await link.click();
  await expect.poll(() => cell.count(), { timeout: 10_000 }).toBe(1);
  expect(await cell.textContent()).toBe(day(-3));
  expect(problems).toEqual([]);
});

test("the card's heading counts tasks, not table dates; a past year's date says its year; the line is read with the link", async () => {
  await put("Household papers.md", renewals([-2, -400, 7]));
  const { page, problems } = await watched();
  const list = page.getByRole("list", { name: "Overdue", exact: true });
  await expect.poll(() => list.locator("li.do-table-date").count(), { timeout: 8000 }).toBe(2);
  expect(await page.locator(".do-count").textContent()).toBe("2 overdue dates");
  await put("Chores.md", `# Chores\n\n- [ ] Call the insurer [[Daily/${day(-1)}]]\n`);
  // Printed, so the longer wait never hides a slow To do (a saved change shows within a second).
  const put1 = Date.now();
  await expect
    .poll(() => page.locator(".do-count").textContent(), { timeout: 8000 })
    .toBe("1 task");
  console.log(
    `overdue-dates on ${process.platform}: the new task counted after ${Date.now() - put1} ms`,
  );
  const old = list.getByRole("link", { name: "Cover 2", exact: true });
  const meta = list.locator("li.do-table-date .do-meta").first();
  expect(await meta.textContent()).toContain(day(-400).slice(0, 4));
  const described = await old.getAttribute("aria-describedby");
  expect(await page.locator(`[id="${described}"]`).textContent()).toContain(
    "overdue: open to change the date",
  );
  expect(problems).toEqual([]);
});

test.each([
  ["light", 1280],
  ["dark", 1280],
  ["light", 390],
  ["dark", 390],
] as const)(
  "the overdue date row sits in the tasks' column, its words on one line with the day, nothing past the card (%s, %i wide)",
  async (scheme, width) => {
    await put("Household papers.md", renewals([-2, -20, 7]));
    await put(
      "Chores.md",
      `# Chores\n\n- [ ] Call the insurer about the renewal [[Daily/${day(-1)}]]\n`,
    );
    const { page, problems } = await watched();
    await page.emulateMedia({ colorScheme: scheme });
    await page.setViewportSize({ width, height: 900 });
    // Narrow, the rail is folded to a strip: opened as a person would, by its strip. The fold is
    // measured after the resize (a ResizeObserver), so at 390 wait for the strip rather than look
    // once (the cloud Mac looked before it came: Mac lane 30 Nov, light 390).
    const strip = page.locator(".rail-strip");
    await expect.poll(() => page.locator(".rail").count(), { timeout: 10_000 }).toBeGreaterThan(0);
    // At 1280 too: the page opens at 1440, where the rail sits whole, and folds once resized, so
    // wait for its strip rather than look once (the cloud Mac looked before it came, 4 December).
    if (width < 1440) {
      await strip.waitFor({ state: "visible" });
      await strip.click();
      await expect.poll(() => strip.getAttribute("aria-expanded")).toBe("true");
    } else if (await strip.isVisible()) await strip.click();
    const list = page.getByRole("list", { name: "Overdue", exact: true });
    await expect.poll(() => list.locator("li.do-table-date").count()).toBe(2);
    const look = await list.evaluate((ul) => {
      const box = (el: Element | null) => el?.getBoundingClientRect();
      const card = box(ul) as DOMRect;
      const check = box(ul.querySelector("li.do-task:not(.do-table-date) input[type=checkbox]"));
      const rows = [...ul.querySelectorAll("li.do-table-date")].map((li) => {
        const mark = box(li.querySelector(".do-date-mark")) as DOMRect;
        const words = box(li.querySelector(".do-text")) as DOMRect;
        const meta = li.querySelector(".do-meta") as HTMLElement;
        return {
          markLeft: mark.left,
          markWidth: mark.width,
          wordsLeft: words.left,
          right: Math.max(words.right, meta.getBoundingClientRect().right),
          metaColour: getComputedStyle(meta).color,
          danger: getComputedStyle(document.documentElement).getPropertyValue("--danger").trim(),
          wordsColour: getComputedStyle(li.querySelector(".do-text") as Element).color,
        };
      });
      return {
        card: { left: card.left, right: card.right },
        check,
        rows,
        scrollW: document.documentElement.scrollWidth,
      };
    });
    if (process.env.POMPOM_SHOTS)
      await list.screenshot({
        path: join(process.env.POMPOM_SHOTS, `overdue-${scheme}-${width}.png`),
      });
    expect(look.scrollW).toBeLessThanOrEqual(width);
    for (const r of look.rows) {
      // In the checkbox's place: the same left edge and width as a task's box, give or take a pixel.
      expect(Math.abs(r.markLeft - (look.check?.left ?? 0))).toBeLessThanOrEqual(1);
      expect(Math.abs(r.markWidth - (look.check?.width ?? 0))).toBeLessThanOrEqual(1);
      expect(r.wordsLeft).toBeGreaterThan(r.markLeft + r.markWidth);
      // Half a pixel's room: two edges measured apart differ in their last float digits
      // (361.20605 against 361.20604 on the replacement cloud Mac, 1 December 2026), never by a visible amount.
      expect(r.right).toBeLessThanOrEqual(look.card.right + 0.5);
      // Its line quieter than the words, as a task's is.
      expect(r.metaColour).not.toBe(r.wordsColour);
    }
    expect(problems).toEqual([]);
  },
);
