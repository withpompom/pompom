// Links to notes not written yet (25 November 2026, through Desk, on Stream A's check of them):
// a click, or Enter on a link reached by Tab, makes the note and opens it, and Back comes home to
// the note with the link; a link whose note is in the trash makes nothing and its card offers it
// back (Put back, Look at it, Make a new note; docs/trash-plan.md, 4.6); the `[[` list's Create row
// writes the link and makes the note at once, the writer staying where they were, and Cmd-Z takes
// the link back while the note stays ("a, make it right away").
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Page } from "playwright";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import {
  editorText,
  type Harness,
  openNote,
  placeCursor,
  settled,
  startHarness,
  watchedPage,
} from "../shared/harness.ts";

let h: Harness;
beforeAll(async () => {
  h = await startHarness();
}, 180_000);
afterAll(async () => {
  await h?.close();
});

/** The note the page shows, from its address. */
const shown = (page: Page) =>
  page.evaluate(() =>
    decodeURIComponent(location.hash.replace(/^#\/note\//, "").replace(/\?.*$/, "")),
  );

/** A command through the page's own session, as the screens send it. */
const api = (page: Page, command: string, input: Record<string, unknown>) =>
  page.evaluate(
    async ([cmd, body]) => {
      const r = await fetch(`/api/${cmd}`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-pompom-session": localStorage.getItem("pompom.header") ?? "",
        },
        body: JSON.stringify(body),
      });
      return (await r.json()) as Record<string, unknown>;
    },
    [command.split(" ").join("/"), input] as const,
  );

const tabTo = async (page: Page, words: string) => {
  for (let i = 0; i < 60; i++) {
    await page.keyboard.press("Tab");
    if ((await page.evaluate(() => document.activeElement?.textContent)) === words) return;
  }
  throw new Error(`Tab never reached ${words}`);
};

const link = (page: Page, words: string) =>
  page.locator(".live-editor .cm-lp-wikilink", { hasText: words }).first();

const allowed = (problems: string[]) =>
  // A refused `note new` (the trash's answer) is a 4xx the screen expects.
  problems.filter((p) => !/status of 40[49]|status 40[49]/.test(p));

describe("a link to a note not written yet", () => {
  test("a click makes the note and opens it; Back comes home to the link", async () => {
    const w = await watchedPage(h);
    try {
      const text = "Home one.\n\nSee [[Clicked idea]] next.\n";
      await openNote(h, w.page, "Unwritten home click.md", text);
      await link(w.page, "Clicked idea").click();
      await expect.poll(() => shown(w.page), { timeout: 10_000 }).toBe("Clicked idea.md");
      expect(existsSync(join(h.vault, "Clicked idea.md"))).toBe(true);
      await w.page.goBack();
      await expect.poll(() => shown(w.page), { timeout: 10_000 }).toBe("Unwritten home click.md");
      await expect.poll(() => editorText(w.page)).toBe(text);
      expect(allowed(w.problems)).toEqual([]);
    } finally {
      await w.page.close();
    }
  }, 60_000);

  test("a click on a date opens that day's page and makes no note; Back comes home", async () => {
    const w = await watchedPage(h);
    try {
      await openNote(h, w.page, "Unwritten home day.md", "Home day.\n\nSee [[2033-02-03]] next.\n");
      await w.page.locator(".live-editor .cm-lp-wikilink").first().click();
      await w.page.getByRole("button", { name: "Start this day's note" }).waitFor();
      expect(await w.page.evaluate(() => location.hash)).toBe("#/day/2033-02-03");
      for (const p of ["2033-02-03.md", "Daily/2033-02-03.md"])
        expect(existsSync(join(h.vault, p))).toBe(false);
      await w.page.goBack();
      await expect.poll(() => shown(w.page), { timeout: 10_000 }).toBe("Unwritten home day.md");
      expect(allowed(w.problems)).toEqual([]);
    } finally {
      await w.page.close();
    }
  }, 60_000);

  // An outside check, 16 December 2026: the date test above clicks a future day only.
  test("a click on today's date opens Today and makes the day's one note, in Daily; Back comes home", async () => {
    const w = await watchedPage(h);
    try {
      const today = await w.page.evaluate(() => {
        const d = new Date();
        return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
      });
      const daily = join(h.vault, "Daily", `${today}.md`);
      const named = () =>
        readdirSync(h.vault, { recursive: true, encoding: "utf8" }).filter(
          (f) => !/^\.(git|pompom)\b/.test(f) && f.includes(today),
        );
      const text = `Home today.\n\nSee [[${today}]] next.\n`;
      await openNote(h, w.page, "Unwritten home today.md", text);
      // Opening Pompom opened Today, which made the note. Taken away, and the page loaded afresh on
      // the note with the link, since a day's note gone since Today was open is left gone.
      rmSync(daily, { force: true });
      await expect
        .poll(
          async () => JSON.stringify(await api(w.page, "note read", { path: `Daily/${today}.md` })),
          { timeout: 10_000 },
        )
        .toMatch(/not_found|no note/i);
      await w.page.reload();
      // The note with the link again, not Today (said by name when it is not).
      await expect
        .poll(async () => `${await w.page.evaluate(() => location.hash)} ${await shown(w.page)}`, {
          timeout: 10_000,
        })
        .toMatch(/ Unwritten home today\.md$/);
      await w.page.locator(".live-editor .cm-lp-wikilink").first().waitFor({ timeout: 10_000 });
      expect(named()).toEqual([]);
      await w.page.locator(".live-editor .cm-lp-wikilink").first().click();
      await expect.poll(() => existsSync(daily), { timeout: 10_000 }).toBe(true);
      await w.page.locator(".live-editor .cm-content").waitFor();
      expect(named()).toEqual([join("Daily", `${today}.md`)]);
      // The day's note on screen, not the one left, whose editor is still there for a moment.
      await expect
        .poll(() => w.page.evaluate(() => document.body.dataset.noteShown), { timeout: 10_000 })
        .toBe(`Daily/${today}.md`);
      // Today itself, not the day's note as a plain page.
      expect(await w.page.evaluate(() => location.hash)).toBe("#/");
      await w.page.keyboard.type("First words.");
      await expect
        .poll(() => readFileSync(daily, "utf8"), { timeout: 10_000 })
        .toContain("First words.");
      await w.page.goBack();
      await expect.poll(() => shown(w.page), { timeout: 10_000 }).toBe("Unwritten home today.md");
      await expect.poll(() => editorText(w.page)).toBe(text);
      expect(named()).toEqual([join("Daily", `${today}.md`)]);
      // This vault has no id, so Today's list of captures is refused (403, and its console line).
      const captures = w.problems.filter((p) => /status 403: .*\/api\/capture\/list$/.test(p));
      const others = allowed(w.problems).filter((p) => !captures.includes(p));
      expect(others.filter((p) => !/^console: .* status of 403/.test(p))).toEqual([]);
      expect(others.length).toBe(captures.length);
    } finally {
      await w.page.close();
    }
  }, 60_000);

  test("Enter on the link reached by Tab makes it and opens it; Back comes home", async () => {
    const w = await watchedPage(h);
    try {
      const text = "Home two.\n\nSee [[Entered idea]] next.\n";
      await openNote(h, w.page, "Unwritten home enter.md", text);
      // At rest, the page's keys: Tab steps through its links rather than typing a tab.
      if (await w.page.evaluate(() => document.activeElement?.classList.contains("cm-content")))
        await w.page.keyboard.press("Escape");
      await tabTo(w.page, "Entered idea");
      await w.page.keyboard.press("Enter");
      await expect.poll(() => shown(w.page), { timeout: 10_000 }).toBe("Entered idea.md");
      expect(existsSync(join(h.vault, "Entered idea.md"))).toBe(true);
      await w.page.goBack();
      await expect.poll(() => shown(w.page), { timeout: 10_000 }).toBe("Unwritten home enter.md");
      await expect.poll(() => editorText(w.page)).toBe(text);
      expect(allowed(w.problems)).toEqual([]);
    } finally {
      await w.page.close();
    }
  }, 60_000);
});

/** Notes made and moved to the trash in one action, then a note linking to the first, opened. */
async function trashedLink(page: Page, name: string, home: string, ...with_: string[]) {
  const files = [name, ...with_].map((n) => `${n}.md`);
  for (const f of files) writeFileSync(join(h.vault, f), `Words of ${f.slice(0, -3)}.\n`);
  await h.server.host.syncFiles(files);
  const r = await api(page, "note trash", {
    note: files[0],
    ...(with_.length ? { also: files.slice(1) } : {}),
  });
  expect(r.error, JSON.stringify(r)).toBeUndefined();
  for (const f of files) expect(existsSync(join(h.vault, f))).toBe(false);
  await openNote(h, page, home, `A home.\n\nSee [[${name}]] here.\n`);
  await link(page, name).click();
  const card = page.locator(".trash-card");
  await card.waitFor({ timeout: 10_000 });
  return card;
}

describe("a link whose note is in the trash (trash plan 4.6)", () => {
  /** A note made and moved to the trash, then a note linking to it, opened. */

  test("the click makes nothing; the card says so; Put back brings it back and opens it", async () => {
    const w = await watchedPage(h);
    try {
      const card = await trashedLink(w.page, "Gripper plan", "Trash home put.md");
      await expect
        .poll(() => card.locator(".link-card-text").textContent())
        .toMatch(/^Gripper plan is in the trash, removed just now\.$/);
      expect(await shown(w.page)).toBe("Trash home put.md");
      expect(existsSync(join(h.vault, "Gripper plan.md")), "nothing made by the click").toBe(false);
      await card.getByRole("button", { name: "Put back", exact: true }).click();
      await expect.poll(() => shown(w.page), { timeout: 10_000 }).toBe("Gripper plan.md");
      expect(readFileSync(join(h.vault, "Gripper plan.md"), "utf8")).toBe(
        "Words of Gripper plan.\n",
      );
      expect(allowed(w.problems)).toEqual([]);
    } finally {
      await w.page.close();
    }
  }, 60_000);

  test("Look at it, for a note removed with others, chooses that note: Put back there brings back it alone", async () => {
    const w = await watchedPage(h);
    try {
      const card = await trashedLink(
        w.page,
        "Blue boat",
        "Trash home one.md",
        "Red boat",
        "Green boat",
      );
      await card.getByRole("button", { name: "Look at it" }).click();
      const asked = w.page.locator(".trash-sheet .trash-row.is-active");
      await expect
        .poll(async () => (await asked.getAttribute("data-key"))?.startsWith("e:"), {
          timeout: 10_000,
        })
        .toBe(true);
      expect(await asked.textContent()).toContain("Blue boat");
      // Its key is e:<the group's id>:<its path>.
      const id = (await asked.getAttribute("data-key"))?.split(":")[1];
      await expect
        .poll(() => w.page.evaluate(() => document.activeElement?.className))
        .toBe("trash-list");
      await w.page.keyboard.press("Enter");
      await expect
        .poll(() => existsSync(join(h.vault, "Blue boat.md")), { timeout: 10_000 })
        .toBe(true);
      // The others stay in the trash: asked of it, not only of the folder. The list gives a group's
      // numbers only; what it holds is read from the group itself.
      // Asked until it says so: the note is back on the disk a moment before the group is written.
      const left = async () => {
        const r = (await api(w.page, "trash show", { id })) as { entries?: { path: string }[] };
        return r.entries?.map((e) => e.path).sort();
      };
      await expect.poll(left, { timeout: 10_000 }).toEqual(["Green boat.md", "Red boat.md"]);
      for (const f of ["Red boat.md", "Green boat.md"])
        expect(existsSync(join(h.vault, f)), f).toBe(false);
      expect(allowed(w.problems)).toEqual([]);
    } finally {
      await w.page.close();
    }
  }, 60_000);

  test("Look at it opens the trash at it; Make a new note makes a fresh one", async () => {
    const w = await watchedPage(h);
    try {
      let card = await trashedLink(w.page, "Old sketch", "Trash home look.md");
      // Another removed since, so the row asked for is not the list's first, chosen anyway.
      writeFileSync(join(h.vault, "Newer sketch.md"), "Words of Newer sketch.\n");
      await h.server.host.syncFiles(["Newer sketch.md"]);
      expect((await api(w.page, "note trash", { note: "Newer sketch.md" })).error).toBeUndefined();
      await card.getByRole("button", { name: "Look at it" }).click();
      const asked = w.page.locator(".trash-sheet .trash-row.is-active");
      await expect.poll(() => asked.textContent(), { timeout: 10_000 }).toContain("Old sketch");
      // The keys go on there: the list has the focus at its row, never the page's body (Stream E's
      // recheck), so Enter would put it back.
      await expect
        .poll(() => w.page.evaluate(() => document.activeElement?.className))
        .toBe("trash-list");
      expect(await w.page.locator(".trash-sheet .trash-row").first().textContent()).toContain(
        "Newer sketch",
      );
      await w.page.keyboard.press("Escape");
      await w.page.locator(".trash-sheet").waitFor({ state: "detached" });
      // Escape gives the focus back to the note, never to the page's body.
      await expect
        .poll(() => w.page.evaluate(() => document.activeElement?.tagName))
        .not.toBe("BODY");
      await link(w.page, "Old sketch").click();
      card = w.page.locator(".trash-card");
      await card.waitFor({ timeout: 10_000 });
      await card.getByRole("button", { name: "Make a new note" }).click();
      await expect.poll(() => shown(w.page), { timeout: 10_000 }).toBe("Old sketch.md");
      // A fresh note, not the one in the trash.
      expect(readFileSync(join(h.vault, "Old sketch.md"), "utf8")).not.toContain("Words of");
      expect(allowed(w.problems)).toEqual([]);
    } finally {
      await w.page.close();
    }
  }, 60_000);
});

describe("a link whose note is in the trash, more ways", () => {
  test("Put back on a note removed with another brings back that note alone", async () => {
    const w = await watchedPage(h);
    try {
      const card = await trashedLink(w.page, "Pair one", "Trash home pair.md", "Pair two");
      await card.getByRole("button", { name: "Put back", exact: true }).click();
      await expect.poll(() => shown(w.page), { timeout: 10_000 }).toBe("Pair one.md");
      expect(existsSync(join(h.vault, "Pair one.md"))).toBe(true);
      expect(existsSync(join(h.vault, "Pair two.md")), "the other stays in the trash").toBe(false);
      expect(allowed(w.problems)).toEqual([]);
    } finally {
      await w.page.close();
    }
  }, 60_000);

  test("opened by a click the card leaves the focus be; opened by Enter it takes it: Tab steps on, Escape closes it and only it", async () => {
    const w = await watchedPage(h);
    try {
      const card = await trashedLink(w.page, "Keyed sketch", "Trash home keys.md");
      const focused = () => w.page.evaluate(() => document.activeElement?.textContent ?? "");
      const inCard = () => w.page.evaluate(() => !!document.activeElement?.closest(".trash-card"));
      expect(await card.getAttribute("role")).toBe("dialog");
      // By a click: words typed on are never the card's.
      expect(await inCard()).toBe(false);
      await w.page.keyboard.press("Escape");
      await card.waitFor({ state: "detached" });
      // By keys: the link reached by Tab at rest, then Enter.
      if (await w.page.evaluate(() => document.activeElement?.classList.contains("cm-content")))
        await w.page.keyboard.press("Escape");
      await tabTo(w.page, "Keyed sketch");
      await w.page.keyboard.press("Enter");
      await w.page.locator(".trash-card").waitFor();
      await expect.poll(focused).toBe("Put back");
      await w.page.keyboard.press("Tab");
      await expect.poll(focused).toBe("Look at it");
      await w.page.keyboard.press("Tab");
      await expect.poll(focused).toBe("Make a new note");
      await w.page.keyboard.press("Tab");
      await expect.poll(focused).toBe("Put back");
      await w.page.keyboard.press("Shift+Tab");
      await expect.poll(focused).toBe("Make a new note");
      await w.page.keyboard.press("Escape");
      await w.page.locator(".trash-card").waitFor({ state: "detached" });
      expect(await shown(w.page)).toBe("Trash home keys.md");
      expect(await inCard()).toBe(false);
      // At rest, the focus is back on the link the card was about (Stream E's recheck).
      await expect.poll(focused).toBe("Keyed sketch");
      // Again by keys, and Enter on Make a new note.
      await tabTo(w.page, "Keyed sketch");
      await w.page.keyboard.press("Enter");
      await w.page.locator(".trash-card").waitFor();
      await w.page.keyboard.press("Shift+Tab");
      await expect.poll(focused).toBe("Make a new note");
      await w.page.keyboard.press("Enter");
      await expect.poll(() => shown(w.page), { timeout: 10_000 }).toBe("Keyed sketch.md");
      expect(allowed(w.problems)).toEqual([]);
    } finally {
      await w.page.close();
    }
  }, 60_000);
});

describe("the [[ list's Create row", () => {
  test("writes the link, makes the note at once, keeps the writer here; Cmd-Z takes the link back, the note stays", async () => {
    const w = await watchedPage(h);
    try {
      const text = "Writing on.\n";
      await openNote(h, w.page, "Create row home.md", text);
      await placeCursor(w.page, text.length - 1);
      await w.page.keyboard.type(" [[Brand new idea");
      const row = w.page.locator(".cm-tooltip-autocomplete li", {
        hasText: 'Create "Brand new idea"',
      });
      await row.waitFor({ timeout: 10_000 });
      // The last row of the list.
      expect(await w.page.locator(".cm-tooltip-autocomplete li").last().textContent()).toContain(
        'Create "Brand new idea"',
      );
      await row.click();
      await expect.poll(() => editorText(w.page)).toBe("Writing on. [[Brand new idea]]\n");
      await expect
        .poll(() => existsSync(join(h.vault, "Brand new idea.md")), { timeout: 10_000 })
        .toBe(true);
      expect(await shown(w.page)).toBe("Create row home.md");
      // Writing goes on after the link.
      await w.page.keyboard.type(" and on.");
      await expect.poll(() => editorText(w.page)).toBe("Writing on. [[Brand new idea]] and on.\n");
      // One Cmd-Z for the words typed after, one for the link: none that changes nothing.
      await w.page.keyboard.press("ControlOrMeta+z");
      await expect.poll(() => editorText(w.page)).toBe("Writing on. [[Brand new idea]]\n");
      await w.page.keyboard.press("ControlOrMeta+z");
      await expect.poll(() => editorText(w.page)).toBe("Writing on.\n");
      expect(existsSync(join(h.vault, "Brand new idea.md")), "the note stays").toBe(true);
      expect(allowed(w.problems)).toEqual([]);
    } finally {
      await w.page.close();
    }
  }, 60_000);

  test("is not offered for a name a note already has", async () => {
    const w = await watchedPage(h);
    try {
      writeFileSync(join(h.vault, "Robot arm.md"), "An arm.\n");
      await h.server.host.syncFiles(["Robot arm.md"]);
      const text = "Writing.\n";
      await openNote(h, w.page, "Create row none.md", text);
      await placeCursor(w.page, text.length - 1);
      await w.page.keyboard.type(" [[Robot arm");
      await w.page
        .locator(".cm-tooltip-autocomplete li", { hasText: "Robot arm" })
        .first()
        .waitFor({ timeout: 10_000 });
      await settled(w.page);
      expect(
        await w.page.locator(".cm-tooltip-autocomplete li", { hasText: "Create" }).count(),
      ).toBe(0);
      expect(allowed(w.problems)).toEqual([]);
    } finally {
      await w.page.close();
    }
  }, 60_000);
});

// Stream E's review and Stream A's hunt (4 December 2026).
describe("links not written yet: the review's cases", () => {
  /** Write notes and move the first to the trash, as one action. */
  async function trash(page: Page, ...files: string[]) {
    for (const f of files) writeFileSync(join(h.vault, f), `Words of ${f.slice(0, -3)}.\n`);
    await h.server.host.syncFiles(files);
    const r = await api(page, "note trash", { note: files[0] });
    expect(r.error, JSON.stringify(r)).toBeUndefined();
    expect(existsSync(join(h.vault, files[0] as string))).toBe(false);
  }

  test("a link in a table cell whose note is in the trash shows its card there, with Put back", async () => {
    const w = await watchedPage(h);
    try {
      await trash(w.page, "Cell sketch.md");
      const text =
        "# Table home\n\n| Name | See |\n| --- | --- |\n| Tea | [[Cell sketch]] and more |\n\nAfter.\n";
      await openNote(h, w.page, "Trash home cell.md", text);
      if (await w.page.evaluate(() => document.activeElement?.classList.contains("cm-content")))
        await w.page.keyboard.press("Escape");
      const cell = w.page
        .locator(".cm-lp-drawn-table table")
        .first()
        .locator("tbody tr")
        .first()
        .locator("td")
        .nth(1);
      await cell.waitFor({ timeout: 10_000 });
      // The cell's editor, opened by a press in its room after its words.
      const box = await cell.boundingBox();
      if (!box) throw new Error("no cell");
      await w.page.mouse.click(box.x + box.width - 3, box.y + box.height / 2);
      await w.page.locator(".cm-table-cell").waitFor({ timeout: 10_000 });
      await w.page.locator(".cm-table-cell .cm-lp-wikilink", { hasText: "Cell sketch" }).click();
      const card = w.page.locator(".trash-card");
      await card.waitFor({ timeout: 10_000 });
      await expect
        .poll(() => card.locator(".link-card-text").textContent())
        .toMatch(/^Cell sketch is in the trash/);
      expect(existsSync(join(h.vault, "Cell sketch.md")), "nothing made by the click").toBe(false);
      await card.getByRole("button", { name: "Put back", exact: true }).click();
      await expect.poll(() => shown(w.page), { timeout: 10_000 }).toBe("Cell sketch.md");
      expect(readFileSync(join(h.vault, "Cell sketch.md"), "utf8")).toBe("Words of Cell sketch.\n");
      expect(allowed(w.problems)).toEqual([]);
    } finally {
      await w.page.close();
    }
  }, 60_000);

  test("keys typed after a click, before the answer comes, are writing: the card never takes the focus", async () => {
    const w = await watchedPage(h);
    try {
      await trash(w.page, "Slow sketch.md");
      const text = "Home slow.\n\nSee [[Slow sketch]] here.\n";
      await openNote(h, w.page, "Trash home slow.md", text);
      await placeCursor(w.page, 3);
      // A busy server: `note new` answers late.
      await w.page.route("**/api/note/new", async (route) => {
        await new Promise((r) => setTimeout(r, 600));
        await route.continue();
      });
      await link(w.page, "Slow sketch").click();
      // Writing on at once, before the answer: a click while writing leaves the cursor where it
      // was (clicks.ts, press), so to that line's end, above the link, then words that move it.
      await w.page.keyboard.press("End");
      await w.page.keyboard.type(" ok");
      const card = w.page.locator(".trash-card");
      await card.waitFor({ timeout: 10_000 });
      await w.page.waitForTimeout(100);
      expect(
        await w.page.evaluate(() => !!document.activeElement?.closest(".trash-card")),
        "the focus stays in the note",
      ).toBe(false);
      // The next Space is a space in the note, never Put back.
      await w.page.keyboard.type(" on");
      await expect
        .poll(() => editorText(w.page))
        .toBe("Home slow. ok on\n\nSee [[Slow sketch]] here.\n");
      expect(await shown(w.page)).toBe("Trash home slow.md");
      expect(existsSync(join(h.vault, "Slow sketch.md")), "still in the trash").toBe(false);
      await w.page.unroute("**/api/note/new");
      expect(allowed(w.problems)).toEqual([]);
    } finally {
      await w.page.close();
    }
  }, 60_000);

  test("Put back into Private says it is private there", async () => {
    const w = await watchedPage(h);
    try {
      mkdirSync(join(h.vault, "Private"), { recursive: true });
      await trash(w.page, "Private/Quiet plan.md");
      await openNote(h, w.page, "Private/Quiet home.md", "A home.\n\nSee [[Quiet plan]] here.\n");
      await link(w.page, "Quiet plan").click();
      const card = w.page.locator(".trash-card");
      await card.waitFor({ timeout: 10_000 });
      await card.getByRole("button", { name: "Put back", exact: true }).click();
      await expect.poll(() => shown(w.page), { timeout: 10_000 }).toBe("Private/Quiet plan.md");
      await w.page.locator(".show-line", { hasText: "private there" }).waitFor({ timeout: 10_000 });
      expect(allowed(w.problems)).toEqual([]);
    } finally {
      await w.page.close();
    }
  }, 60_000);

  test("from a note in Private, Create and a click make the note in Private, never at the top", async () => {
    const w = await watchedPage(h);
    try {
      mkdirSync(join(h.vault, "Private"), { recursive: true });
      const text = "Quiet words.\n\nSee [[Hidden errand]] later.\n";
      await openNote(h, w.page, "Private/Secret home.md", text);
      await placeCursor(w.page, "Quiet words.".length);
      await w.page.keyboard.type(" [[Secret scheme");
      const row = w.page.locator(".cm-tooltip-autocomplete li", {
        hasText: 'Create "Secret scheme"',
      });
      await row.waitFor({ timeout: 10_000 });
      await row.click();
      await expect
        .poll(() => existsSync(join(h.vault, "Private/Secret scheme.md")), { timeout: 10_000 })
        .toBe(true);
      expect(existsSync(join(h.vault, "Secret scheme.md")), "nothing public").toBe(false);
      await link(w.page, "Hidden errand").click();
      await expect.poll(() => shown(w.page), { timeout: 10_000 }).toBe("Private/Hidden errand.md");
      expect(existsSync(join(h.vault, "Hidden errand.md")), "nothing public").toBe(false);
      expect(allowed(w.problems)).toEqual([]);
    } finally {
      await w.page.close();
    }
  }, 60_000);

  test("a private tag typed a moment ago, not saved yet: Create makes the note in Private", async () => {
    const w = await watchedPage(h);
    const settings = join(h.vault, "pompom.yaml");
    const before = readFileSync(settings, "utf8");
    try {
      writeFileSync(settings, before.replace(/private_tags: \[\]/, "private_tags: [health]"));
      await h.server.host.syncFiles(["pompom.yaml"]);
      await openNote(h, w.page, "Open home soon.md", "Open words.\n");
      await placeCursor(w.page, "Open words.".length);
      // Typed and chosen at once, inside the second before the page saves.
      await w.page.keyboard.type(" #health [[Secret soon");
      const row = w.page.locator(".cm-tooltip-autocomplete li", {
        hasText: 'Create "Secret soon"',
      });
      await row.waitFor({ timeout: 10_000 });
      await row.click();
      await expect
        .poll(() => existsSync(join(h.vault, "Private/Secret soon.md")), { timeout: 10_000 })
        .toBe(true);
      expect(existsSync(join(h.vault, "Secret soon.md")), "nothing public").toBe(false);
      expect(allowed(w.problems)).toEqual([]);
    } finally {
      writeFileSync(settings, before);
      await h.server.host.syncFiles(["pompom.yaml"]);
      await w.page.close();
    }
  }, 60_000);

  test("no Create row for a name a note answers to (an alias, a file name), a .md name, or an embed's file", async () => {
    const w = await watchedPage(h);
    try {
      writeFileSync(join(h.vault, "Garden scheme.md"), "---\naliases: [Allotment]\n---\nBeds.\n");
      writeFileSync(join(h.vault, "orchard.md"), "---\ntitle: Fruit trees notes\n---\nApples.\n");
      writeFileSync(join(h.vault, "Seed list.md"), "Seeds.\n");
      await h.server.host.syncFiles(["Garden scheme.md", "orchard.md", "Seed list.md"]);
      const text = "Writing.\n";
      await openNote(h, w.page, "Create row reach.md", text);
      const none = async (typed: string, wait: string | undefined) => {
        await placeCursor(w.page, text.length - 1);
        await w.page.keyboard.type(typed);
        if (wait)
          await w.page
            .locator(".cm-tooltip-autocomplete li", { hasText: wait })
            .first()
            .waitFor({ timeout: 10_000 });
        await settled(w.page);
        await w.page.waitForTimeout(300);
        expect(
          await w.page.locator(".cm-tooltip-autocomplete li", { hasText: "Create" }).count(),
          typed,
        ).toBe(0);
        await w.page.keyboard.press("Escape");
        // Back to the note's words as they were, for the next case.
        await w.page.evaluate((t) => {
          const v = (
            document.querySelector(".live-editor") as HTMLElement & {
              liveView: {
                state: { doc: { length: number } };
                dispatch(t: unknown): void;
              };
            }
          ).liveView;
          v.dispatch({ changes: { from: 0, to: v.state.doc.length, insert: t } });
        }, text);
      };
      await none(" [[Allotment", undefined);
      await none(" [[orchard", undefined);
      await none(" [[Seed list.md", undefined);
      await none(" ![[holiday.png", undefined);
      expect(existsSync(join(h.vault, "Allotment.md"))).toBe(false);
      expect(allowed(w.problems)).toEqual([]);
    } finally {
      await w.page.close();
    }
  }, 90_000);
});
