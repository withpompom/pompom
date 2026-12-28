// The Trash sheet (docs/trash-plan.md, step 4; design/mockups/trash-sheet-*.png): opened from the
// top bar and the Files panel, a sheet over the page that a click outside does not close and Escape
// closes back to the cursor; day headings, the note read beside the list, search in English and
// Chinese with the words marked and the Private chip, a folder opened and one note put back, several
// put back as one with one Undo, Cmd-Z in the sheet, the clash card's new name and a daily note's
// other folder, the empty trash's dozing hamster, and no sideways scroll at 390 px. Every write goes
// through the commands, checked on disk.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Page } from "playwright";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { passedOn } from "../../shared/route-guard.ts";
import {
  editorText,
  type Harness,
  openNote,
  placeCursor,
  settled,
  startHarness,
  watchedPage,
} from "../shared/harness.ts";

const MOD = process.platform === "darwin" ? "Meta" : "Control";

const NOTES: Record<string, string> = {
  "Projects/Robots/Gripper plan.md":
    "# Gripper plan\n\nThe force sensor reads 2 N too high when the gripper closes on soft objects. Calibrate against the [[bench scale]] before the next run.\n\n## Next\n\n- Swap the 5 kg cell for the 2 kg one\n- Log ten closes on the sponge, ten on the egg\n\nTalk to Mei about the 夹爪 drawings on Thursday.\n",
  "Reading/Thinking in Systems.md": "# Thinking in Systems\n\nStocks and flows.\n",
  "Reading/The Overstory.md": "# The Overstory\n\nTrees talk.\n",
  "Reading/一九八四.md": "# 一九八四\n\n老大哥在看着你。\n",
  "Work/周五 会议记录.md":
    "# 周五 会议记录\n\n和设计组对了一下新版首页的配色，周一前给出两个方案。\n",
  "Old ideas/Gripper drawings.md":
    "# Gripper drawings\n\nThe gripper jaw, second version, with the rubber pads.\n",
  "Old ideas/Other.md": "# Other\n\nSomething else entirely.\n",
  "Private/Bank letters.md": "# Bank letters\n\nThe account number is in the drawer.\n",
  "bench scale.md": "# Bench scale\n\nGood to half a gram.\n",
  "Weekly plan.md": "# Weekly plan\n\nMonday: the sensor write-up.\n",
  "Shopping.md": "# Shopping\n\n- Bread\n- Tea\n",
  "Clash.md": "# Clash\n\nThe one that went to the trash.\n",
  "Daily/2026-11-20.md": "# Fri 20 Nov\n\nA day's note.\n",
  "Weekly review.md":
    "# Weekly review\n\nThree things moved this week. The gripper tests are back on track.\n",
};

let h: Harness;
let page: Page;
let problems: string[];

const disk = (path: string) => readFileSync(join(h.vault, path), "utf8");
const exists = (path: string) => existsSync(join(h.vault, path));
const sheet = () => page.locator(".trash-sheet");
const row = (text: string) => page.locator(".trash-sheet .trash-row", { hasText: text });
const foot = () => page.locator(".trash-sheet .trash-foot");

async function call(name: string, input: Record<string, unknown>) {
  return page.evaluate(
    async ({ name, input }) => {
      const response = await fetch(`/api/${name.replaceAll(" ", "/")}`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-pompom-session": localStorage.getItem("pompom.header") ?? "",
        },
        body: JSON.stringify(input),
      });
      const out = await response.json();
      if (!response.ok) throw new Error(JSON.stringify(out));
      return out;
    },
    { name, input },
  );
}

async function openSheet() {
  if (!(await sheet().isVisible())) await page.locator(".trash-button").click();
  await sheet().waitFor();
  await settled(page);
}
async function closeSheet() {
  if (!(await sheet().isVisible())) return;
  await page.locator(".trash-sheet .trash-search").focus();
  await page.locator(".trash-sheet .trash-search").fill("");
  await page.keyboard.press("Escape");
  await expect.poll(() => sheet().count()).toBe(0);
}

beforeAll(async () => {
  h = await startHarness({ notes: NOTES });
  ({ page, problems } = await watchedPage(h));
  await page.emulateMedia({ reducedMotion: "reduce" });
}, 180_000);
afterAll(async () => {
  await h?.close();
});

describe("the Trash sheet", () => {
  test("empty: the dozing hamster and what the trash is for", async () => {
    await openSheet();
    await page.locator(".trash-sheet .trash-empty").waitFor();
    expect(await page.locator(".trash-sheet .trash-say").textContent()).toBe(
      "The trash is empty. Notes you remove stay here for 30 days, so you can put them back.",
    );
    expect(await page.locator('.trash-sheet .mascot[data-mood="sleepy"]').count()).toBe(1);
    // With no search box to hold the focus, the sheet has it, so Escape is still heard.
    await expect
      .poll(() => page.evaluate(() => !!document.activeElement?.closest(".trash-sheet")))
      .toBe(true);
    await page.keyboard.press("Escape");
    await expect.poll(() => sheet().count()).toBe(0);
    // Now fill it: notes, notes removed together, a folder, a private note, a picture-less day.
    await call("note trash", { note: "Projects/Robots/Gripper plan.md" });
    await call("note trash", {
      note: "Reading/Thinking in Systems.md",
      also: ["Reading/The Overstory.md", "Reading/一九八四.md"],
    });
    await call("note trash", { note: "Work/周五 会议记录.md" });
    await call("note trash", { note: "Private/Bank letters.md" });
    const folder = await call("folder trash", { folder: "Old ideas", preview: true });
    await call("folder trash", { folder: "Old ideas", confirm: folder.token });
    for (const note of ["Weekly plan.md", "Shopping.md"]) await call("note trash", { note });
  });

  test("opens over the note under the top bar: list and preview side by side, day headings; a click outside leaves it open; Escape closes back to the cursor", async () => {
    await openNote(h, page, "Weekly review.md", NOTES["Weekly review.md"] as string);
    await placeCursor(page, 20);
    await openSheet();
    const box = await sheet().boundingBox();
    const bar = await page.locator(".topbar").boundingBox();
    expect(Math.round(box?.width ?? 0)).toBe(760);
    expect(Math.round(box?.y ?? 0)).toBe(Math.round((bar?.y ?? 0) + (bar?.height ?? 0)));
    expect(await page.locator(".trash-sheet .trash-sub").textContent()).toBe(
      "Removed notes stay here for 30 days, and in history after that.",
    );
    // The search box has the focus as the sheet opens.
    expect(await page.evaluate(() => document.activeElement?.className)).toContain("trash-search");
    expect(await page.locator(".trash-sheet .trash-day").first().textContent()).toBe("Today");
    // Notes removed together, and a folder: one row each, with their counts.
    await row("3 notes, removed together").waitFor();
    await expect
      .poll(() => row("3 notes, removed together").locator(".trash-excerpt").textContent())
      .toContain("一九八四");
    expect(await row("Old ideas").locator(".trash-sign").textContent()).toBe("folder, 2 notes");
    expect(await row("Bank letters").locator(".files-lock").count()).toBe(1);
    // The note read beside the list, as a note at rest is drawn.
    await row("Gripper plan").click();
    await expect
      .poll(() => page.locator(".trash-preview-title").textContent())
      .toBe("Gripper plan");
    await page.locator(".trash-preview-body", { hasText: "force sensor" }).waitFor();
    expect(await page.locator(".trash-where").textContent()).toBe(
      "In the trash, removed today from Projects/Robots",
    );
    // A link in it is drawn but not followed.
    const before = page.url();
    await page.locator(".trash-preview-body a", { hasText: "bench scale" }).click();
    expect(page.url()).toBe(before);
    // A click on the page under it does not close it.
    await page.mouse.click(120, 400);
    expect(await sheet().isVisible()).toBe(true);
    // Escape from the sheet closes it, and the focus goes back to the note, its words untouched.
    await page.locator(".trash-sheet .trash-search").focus();
    await page.keyboard.press("Escape");
    await expect.poll(() => sheet().count()).toBe(0);
    await expect
      .poll(() => page.evaluate(() => !!document.activeElement?.closest(".live-editor")))
      .toBe(true);
    expect(await editorText(page)).toBe(NOTES["Weekly review.md"]);
  });

  test("opens from the Files panel's Trash row", async () => {
    if ((await page.locator(".left-toggle").getAttribute("aria-pressed")) === "false")
      await page.locator(".left-toggle").click();
    await page.getByRole("tab", { name: "Files" }).click();
    await page.locator('.files-row[data-id="trash"]').click();
    await sheet().waitFor();
    await closeSheet();
    await page.locator(".left-toggle").click();
  });

  test("search in English and Chinese marks the words found, a note inside a folder says so, and the foot counts; the Private chip keeps what was private", async () => {
    await openSheet();
    const search = page.locator(".trash-sheet .trash-search");
    await search.fill("gripper");
    await row("Gripper drawings").waitFor();
    expect(await row("Gripper plan").locator(".trash-title mark").first().textContent()).toBe(
      "Gripper",
    );
    expect(await row("Gripper drawings").locator(".trash-meta").textContent()).toMatch(
      /^in Old ideas, removed with the folder · today \d\d:\d\d$/,
    );
    await expect.poll(() => foot().textContent()).toMatch(/^\d+ in the trash match(es)?$/);
    // No headings while searching.
    expect(await page.locator(".trash-sheet .trash-day").count()).toBe(0);
    await search.fill("会议");
    await row("周五 会议记录").waitFor();
    expect(await row("周五 会议记录").locator("mark").first().textContent()).toBe("会议");
    // Nothing found: two ways on, never a dead end.
    await search.fill("zebrafish");
    await page
      .locator(".trash-none", { hasText: "Nothing in the trash matches zebrafish" })
      .waitFor();
    await page.locator(".trash-none").getByRole("button", { name: "Search all notes" }).waitFor();
    // The Private chip, with nothing typed: only what was private.
    await search.fill("");
    await page.locator(".trash-chip", { hasText: "Private" }).click();
    await row("Bank letters").waitFor();
    await expect.poll(() => page.locator(".trash-sheet .trash-row").count()).toBe(1);
    await page.locator(".trash-chip", { hasText: "Private" }).click();
    await closeSheet();
  });

  test("a folder opened and one note put back alone; Undo on the line takes it back", async () => {
    await openSheet();
    await row("Old ideas").locator(".trash-arrow").click();
    const other = page.locator(".trash-sheet .trash-row.is-inside", { hasText: "Other" });
    await other.waitFor();
    await other.hover();
    await other.getByRole("button", { name: "Put back" }).click();
    await expect.poll(() => exists("Old ideas/Other.md")).toBe(true);
    expect(disk("Old ideas/Other.md")).toBe(NOTES["Old ideas/Other.md"]);
    expect(exists("Old ideas/Gripper drawings.md")).toBe(false);
    await expect.poll(() => foot().textContent()).toContain("Put back Other");
    await foot().getByRole("button", { name: "Undo" }).click();
    await expect.poll(() => exists("Old ideas/Other.md")).toBe(false);
    await closeSheet();
  });

  test("several chosen with Cmd are put back as one, and one Undo takes them all back", async () => {
    await openSheet();
    await row("Weekly plan").click();
    await row("Shopping").click({ modifiers: [MOD] });
    await expect.poll(() => foot().textContent()).toContain("2 chosen");
    await foot().getByRole("button", { name: "Put back 2" }).click();
    await expect.poll(() => exists("Weekly plan.md") && exists("Shopping.md")).toBe(true);
    await expect.poll(() => foot().textContent()).toContain("Put back 2 notes");
    await foot().getByRole("button", { name: "Undo" }).click();
    await expect.poll(() => exists("Weekly plan.md") || exists("Shopping.md")).toBe(false);
    await closeSheet();
  });

  test("the keys: Down from the box into the list, Enter puts back, Cmd-Z in the sheet undoes", async () => {
    await openSheet();
    await page.locator(".trash-sheet .trash-search").fill("Weekly plan");
    await row("Weekly plan").waitFor();
    await page.keyboard.press("ArrowDown");
    expect(await page.evaluate(() => document.activeElement?.className)).toContain("trash-list");
    await page.keyboard.press("Enter");
    await expect.poll(() => exists("Weekly plan.md")).toBe(true);
    // At once, before the put-back has been answered: it is waited for, then undone.
    await page.keyboard.press(`${MOD}+z`);
    await expect.poll(() => exists("Weekly plan.md"), { timeout: 5000 }).toBe(false);
    // Typing from the list goes to the box.
    await page.locator(".trash-sheet .trash-list").focus();
    await page.keyboard.type("x");
    expect(await page.locator(".trash-sheet .trash-search").inputValue()).toBe("Weekly planx");
    await closeSheet();
  });

  test("Right opens a folder's row and Left closes it; Shift-F10 opens the row's menu", async () => {
    await openSheet();
    await page.locator(".trash-sheet .trash-search").fill("");
    await row("Old ideas").click();
    await page.locator(".trash-sheet .trash-list").focus();
    await page.keyboard.press("ArrowRight");
    await page.locator(".trash-sheet .trash-row.is-inside").first().waitFor();
    await page.keyboard.press("ArrowLeft");
    await expect.poll(() => page.locator(".trash-sheet .trash-row.is-inside").count()).toBe(0);
    await page.keyboard.press("Shift+F10");
    await page.getByRole("menuitem", { name: "Remove from the trash…" }).waitFor();
    await page.keyboard.press("Escape");
    await expect.poll(() => page.getByRole("menu").count()).toBe(0);
    await closeSheet();
  });

  test("a name taken: nothing is replaced; Put back as a new name keeps the words; a daily note is offered another folder only", async () => {
    await call("note trash", { note: "Clash.md" });
    writeFileSync(join(h.vault, "Clash.md"), "# Clash\n\nA new note at the same place.\n");
    await h.server.host.syncFiles(["Clash.md"]);
    await openSheet();
    await page.locator(".trash-sheet .trash-search").fill("");
    const clash = row("Clash");
    await clash.hover();
    await clash.getByRole("button", { name: "Put back" }).click();
    const card = page.locator(".trash-ask", { hasText: "A note called Clash is there now" });
    await card.waitFor();
    expect(disk("Clash.md")).toBe("# Clash\n\nA new note at the same place.\n");
    await card.getByRole("button", { name: 'Put back as "Clash 2"' }).click();
    await expect.poll(() => exists("Clash 2.md")).toBe(true);
    expect(disk("Clash 2.md")).toBe(NOTES["Clash.md"]);
    expect(disk("Clash.md")).toBe("# Clash\n\nA new note at the same place.\n");

    await call("note trash", { note: "Daily/2026-11-20.md" });
    mkdirSync(dirname(join(h.vault, "Daily/2026-11-20.md")), { recursive: true });
    writeFileSync(join(h.vault, "Daily/2026-11-20.md"), "# Fri 20 Nov\n\nWritten again.\n");
    await h.server.host.syncFiles(["Daily/2026-11-20.md"]);
    await page.locator(".trash-sheet .trash-search").fill("");
    // The day's note, by where it was.
    const day = page.locator('.trash-sheet .trash-row[aria-label*="Daily ·"]').first();
    await day.waitFor();
    await day.hover();
    await day.getByRole("button", { name: "Put back" }).click();
    const dayCard = page.locator(".trash-ask", { hasText: "is there now" });
    await dayCard.waitFor();
    expect(await dayCard.getByRole("button", { name: /^Put back as/ }).count()).toBe(0);
    await dayCard.getByRole("button", { name: "Put back in another folder…" }).waitFor();
    await page.keyboard.press("Escape");
    await closeSheet();
  });

  test("on a phone the sheet takes the whole width, a row opens its preview with Back, and nothing scrolls sideways", async () => {
    await page.setViewportSize({ width: 390, height: 760 });
    try {
      await openSheet();
      const box = await sheet().boundingBox();
      expect(Math.round(box?.width ?? 0)).toBe(390);
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
        390,
      );
      await page.locator(".trash-sheet .trash-search").fill("");
      await row("周五 会议记录").click();
      await page.locator(".trash-preview-title", { hasText: "周五 会议记录" }).waitFor();
      await page.getByRole("button", { name: "Back to the list" }).click();
      await row("周五 会议记录").waitFor();
      await closeSheet();
    } finally {
      await page.setViewportSize({ width: 1280, height: 900 });
    }
  });

  test("while the trash is still being read the sheet waits quietly, never drawing itself again and again (25 December 2026)", async () => {
    // The list held at the server, as on a slow machine, and a clock that moves at each look, so a
    // drawing that sets off the next one never ends on a fast machine either.
    let answer = () => {};
    const held = new Promise<void>((r) => {
      answer = r;
    });
    await page.route("**/api/trash/list", async (route) => {
      await held;
      await passedOn(route);
    });
    const looks = () =>
      page.evaluate(() => (globalThis as { __clockLooks?: number }).__clockLooks ?? -1);
    await page.evaluate(() => {
      const w = globalThis as { __clockLooks?: number; __clock?: () => number };
      const real = Date.now.bind(Date);
      w.__clock = real;
      w.__clockLooks = 0;
      Date.now = () => {
        w.__clockLooks = (w.__clockLooks ?? 0) + 1;
        return real() + w.__clockLooks;
      };
    });
    try {
      await page.locator(".trash-button").click();
      await sheet().waitFor();
      await page.waitForTimeout(300);
      const before = await looks();
      await page.waitForTimeout(700);
      const more = (await looks()) - before;
      console.log(`the sheet waiting for its list: ${before} looks at the clock, then ${more}`);
      expect(more).toBeLessThan(20);
      // Read, it shows what the trash holds.
      answer();
      await row("Weekly plan").waitFor();
    } finally {
      answer();
      await page.evaluate(() => {
        Date.now = (globalThis as { __clock?: () => number }).__clock ?? Date.now;
      });
      await page.unroute("**/api/trash/list");
    }
    await closeSheet();
  });

  test("no page error", () => {
    // A name taken and a day's note are refused first (403), and asked about on a card; the browser
    // says each refusal a second time without its address, so only the line with it is read.
    const expected = (p: string) =>
      /status 404/.test(p) ||
      /^status 403: .*\/api\/trash\/restore$/.test(p) ||
      /^console: Failed to load resource: .* status of 40[34]/.test(p);
    expect(problems.filter((p) => !expected(p))).toEqual([]);
  });
});
