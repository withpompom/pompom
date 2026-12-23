// The Captures tray's rows say where each capture goes, with a menu for the rest (30 November
// 2026, after "not very obvious that the card can be clicked"): each row has "Goes to Today ·
// Change" under its words, Save to today, Copy and Discard (Copy in the row since capture fixes
// part C), and a ⋯ like the Files rows' holding Save privately and Open its card; Change opens the card with the folder box; a row's
// Save puts the capture in today's note, as the card's does; at a phone's width the ⋯ stays.
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Page } from "playwright";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import {
  editorText,
  type Harness,
  openNote,
  settled,
  startHarness,
  watchedPage,
} from "../shared/harness.ts";

let h: Harness;
beforeAll(async () => {
  h = await startHarness();
}, 180_000);
// Closing takes as long as starting may: on Windows, the browser's own close alone took 28.7 s in a
// busy unit stage (batch Q, 11 December 2026: "Whiskers browser close took 28.7 s"), then the server's
// workers up to 5 s each, past the 30-second hook limit, with every test passed.
afterAll(async () => {
  await h?.close();
}, 180_000);

/** A capture sent as the terminal would, through the page's own session; its id. */
const submit = (page: Page, text: string, marked = false) =>
  page.evaluate(
    async ({ text, marked }) => {
      const r = await fetch("/api/capture/submit", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-pompom-session": localStorage.getItem("pompom.header") ?? "",
        },
        body: JSON.stringify({ kind: "text", text, ...(marked ? { private: true } : {}) }),
      });
      if (!r.ok) throw new Error(`submit ${r.status}`);
      return ((await r.json()) as { id: string }).id;
    },
    { text, marked },
  );

const row = (page: Page, id: string) => page.locator(`.cap-row[data-capture="${id}"]`);

/** The tray open, with this capture's row there and checked (no longer "Checking…"). */
async function trayWith(page: Page, id: string) {
  if (!(await page.locator(".cap-panel").count())) await page.locator(".cap-button").click();
  await row(page, id).waitFor();
  // The row no longer says "Checking" (the check runs behind, capture fixes part C): asked of the
  // server's list instead, so what follows sees the checked capture.
  await expect
    .poll(
      () =>
        page.evaluate(async (id) => {
          const r = await fetch("/api/capture/list", {
            method: "POST",
            headers: {
              "content-type": "application/json",
              "x-pompom-session": localStorage.getItem("pompom.header") ?? "",
            },
            body: "{}",
          });
          const l = (await r.json()) as { captures: { id: string; privacy: string }[] };
          return l.captures.find((c) => c.id === id)?.privacy ?? "checking";
        }, id),
      { timeout: 10_000 },
    )
    .not.toBe("checking");
}

const today = () => {
  const d = new Date();
  const p = (n: number) => String(n).padStart(2, "0");
  return `Daily/${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}.md`;
};

describe("the Captures tray's rows", () => {
  test("say where each goes with Change, save to today, and keep the card's other answers in a ⋯ menu", async () => {
    const { page, problems } = await watchedPage(h);
    await settled(page);
    // On the Graph, so a row's Save goes straight to today's note, not through an open day.
    await page.goto(`${h.server.url}/#/graph`);
    await settled(page);
    const stamp = Date.now();
    const first = await submit(page, `Tray row words ${stamp}`);
    await trayWith(page, first);

    const r = row(page, first);
    expect(await r.locator(".cap-goes").textContent(), "where it goes, under its words").toMatch(
      /^Goes to Today · Change$/,
    );
    expect(await r.getByRole("button", { name: "Save to today" }).count()).toBe(1);
    expect(await r.getByRole("button", { name: "Discard" }).count()).toBe(1);
    // Save privately has moved into the menu: the row keeps two answers and the ⋯.
    expect(await r.getByRole("button", { name: "Save privately" }).count()).toBe(0);
    const more = r.getByRole("button", { name: `More for Tray row words ${stamp}` });
    expect(await more.getAttribute("aria-haspopup")).toBe("menu");

    // The menu: the card's other answers. A click in it keeps the tray open.
    await more.click();
    const menu = page.getByRole("menu", { name: `More for Tray row words ${stamp}` });
    await menu.waitFor();
    const items = await menu.locator('[role="menuitem"] > span:first-child').allTextContents();
    expect(items).toEqual(expect.arrayContaining(["Save privately", "Open its card"]));
    // Copy is the row's own button, between Save and Discard, never in the menu
    // (docs/capture-fixes-plan.md, C; 2 December 2026: "very commonly used").
    expect(items).not.toContain("Copy its text");
    expect(await r.getByRole("button", { name: "Copy its text" }).count()).toBe(1);
    await menu.getByRole("menuitem", { name: /Save privately/ }).click();
    await expect.poll(() => row(page, first).count(), { timeout: 10_000 }).toBe(0);
    expect(await page.locator(".cap-panel").count(), "the tray stays open").toBe(1);
    // In Private/Inbox, with its words (Claude review).
    const inbox = join(h.vault, "Private/Inbox");
    await expect
      .poll(
        () =>
          existsSync(inbox) &&
          readdirSync(inbox).some((f) =>
            readFileSync(join(inbox, f), "utf8").includes(`Tray row words ${stamp}`),
          ),
        { timeout: 10_000 },
      )
      .toBe(true);

    // The row's Save puts it in today's note, as the card's does (Day-first D).
    const second = await submit(page, `Tray today words ${stamp}`);
    await trayWith(page, second);
    await row(page, second).getByRole("button", { name: "Save to today" }).click();
    await expect
      .poll(
        () =>
          existsSync(join(h.vault, today()))
            ? readFileSync(join(h.vault, today()), "utf8").includes(`Tray today words ${stamp}`)
            : false,
        { timeout: 10_000 },
      )
      .toBe(true);

    // From the keys: Enter on the ⋯ puts the focus in the menu; Escape gives it back, tray open.
    const third = await submit(page, `Tray keys words ${stamp}`);
    await trayWith(page, third);
    const thirdMore = row(page, third).getByRole("button", { name: /^More for / });
    await thirdMore.focus();
    await page.keyboard.press("Enter");
    const keysMenu = page.getByRole("menu");
    await keysMenu.waitFor();
    await expect
      .poll(() => keysMenu.evaluate((el) => el.contains(document.activeElement)))
      .toBe(true);
    await page.keyboard.press("Escape");
    await expect.poll(() => keysMenu.count()).toBe(0);
    await expect.poll(() => thirdMore.evaluate((el) => el === document.activeElement)).toBe(true);
    expect(await page.locator(".cap-panel").count()).toBe(1);

    // Change opens the card with its folder box, ready to type.
    await row(page, third)
      .getByRole("button", { name: /^Change where/ })
      .click();
    const card = page.locator(".cap-card");
    await card.waitFor();
    await expect
      .poll(() =>
        card.locator(".cap-folders input").evaluate((el) => el === document.activeElement),
      )
      .toBe(true);
    await page.keyboard.press("Escape");
    expect(problems).toEqual([]);
    await page.close();
  }, 120_000);

  test("with today's note open: P and Save give the focus to the next row, Save goes in as one Cmd-Z step; ⋯ adds to the open note; a private one goes to Private/Inbox with no Save privately", async () => {
    mkdirSync(join(h.vault, "Daily"), { recursive: true });
    if (!existsSync(join(h.vault, today()))) writeFileSync(join(h.vault, today()), "Morning.\n");
    await h.server.host.syncFiles([today()]);
    const { page, problems } = await watchedPage(h);
    await page.goto(`${h.server.url}/#/`);
    await settled(page);
    // The day as it is (the first check may have saved into it already).
    const day = readFileSync(join(h.vault, today()), "utf8");
    await expect.poll(() => editorText(page), { timeout: 10_000 }).toBe(day);
    const stamp = Date.now();
    const older = await submit(page, `Day older words ${stamp}`);
    const newer = await submit(page, `Day newer words ${stamp}`);
    await trayWith(page, older);
    await trayWith(page, newer);

    // P on the newest row saves it privately and the focus goes on to the next row (nit 6).
    await row(page, newer).locator(".cap-open").focus();
    await page.keyboard.press("p");
    await expect.poll(() => row(page, newer).count(), { timeout: 10_000 }).toBe(0);
    await expect
      .poll(() =>
        row(page, older)
          .locator(".cap-open")
          .evaluate((el) => el === document.activeElement),
      )
      .toBe(true);

    // Save with today's note open: through the card, under the note's hold, so the editor has it,
    // and one Cmd-Z in the note takes it out again, the day as it was.
    await row(page, older).getByRole("button", { name: "Save to today" }).click();
    await expect
      .poll(() => editorText(page), { timeout: 10_000 })
      .toContain(`Day older words ${stamp}`);
    await expect
      .poll(() => readFileSync(join(h.vault, today()), "utf8"), { timeout: 10_000 })
      .toContain(`Day older words ${stamp}`);
    await page.locator(".live-editor .cm-content").first().click();
    await page.keyboard.press("ControlOrMeta+z");
    await expect
      .poll(() => editorText(page), { timeout: 10_000 })
      .not.toContain(`Day older words ${stamp}`);
    expect(await editorText(page), "the day as it was").toBe(day);
    await expect
      .poll(() => readFileSync(join(h.vault, today()), "utf8"), { timeout: 10_000 })
      .not.toContain(`Day older words ${stamp}`);

    // Another note open: the ⋯ adds to it.
    await page.keyboard.press("Escape");
    await openNote(h, page, "Tray target.md", "Target.\n");
    const added = await submit(page, `Open note words ${stamp}`);
    await trayWith(page, added);
    await row(page, added)
      .getByRole("button", { name: /^More for / })
      .click();
    await page.getByRole("menuitem", { name: /^Add to Tray target/ }).click();
    await expect
      .poll(() => readFileSync(join(h.vault, "Tray target.md"), "utf8"), { timeout: 10_000 })
      .toContain(`Open note words ${stamp}`);

    // A private capture: it goes to Private/Inbox, and the menu has no Save privately (nor an Add
    // to this public note).
    const marked = await submit(page, `Marked words ${stamp}`, true);
    // Sent as private: the row says so from the start, while its check may still run behind.
    if (!(await page.locator(".cap-panel").count())) await page.locator(".cap-button").click();
    await row(page, marked).locator(".cap-goes").waitFor();
    expect(await row(page, marked).locator(".cap-goes").textContent()).toMatch(
      /^Goes to Private\/Inbox · Change$/,
    );
    await trayWith(page, marked);
    expect(await row(page, marked).locator(".cap-goes").textContent()).toMatch(
      /^Goes to Private\/Inbox · Change$/,
    );
    await row(page, marked)
      .getByRole("button", { name: /^More for / })
      .click();
    const menu = page.getByRole("menu");
    await menu.waitFor();
    const items = await menu.locator('[role="menuitem"] > span:first-child').allTextContents();
    expect(items).not.toContain("Save privately");
    expect(items.some((t) => t.startsWith("Add to"))).toBe(false);
    await page.keyboard.press("Escape");
    expect(problems).toEqual([]);
    await page.close();
  }, 120_000);

  test("at a phone's width the ⋯ stays and Goes to sits under the words, nothing wider than the sheet", async () => {
    const { page, problems } = await watchedPage(h);
    await page.setViewportSize({ width: 390, height: 844 });
    await settled(page);
    const id = await submit(page, `Tray phone words ${Date.now()} with a longer name to fold`);
    await trayWith(page, id);
    const r = row(page, id);
    const box = await page.locator(".cap-panel").boundingBox();
    const more = await r.getByRole("button", { name: /^More for / }).boundingBox();
    const title = await r.locator(".cap-title").boundingBox();
    const goes = await r.locator(".cap-goes").boundingBox();
    if (!box || !more || !title || !goes) throw new Error("row not laid out");
    expect(more.x + more.width, "the ⋯ inside the sheet").toBeLessThanOrEqual(box.x + box.width);
    expect(goes.y, "Goes to under the title").toBeGreaterThanOrEqual(title.y + title.height - 1);
    expect(
      await page.locator(".cap-panel").evaluate((el) => el.scrollWidth <= el.clientWidth),
      "no sideways scroll",
    ).toBe(true);
    expect(problems).toEqual([]);
    await page.close();
  }, 60_000);
});
