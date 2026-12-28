// A note's file actions are the same in its "…" menu and on its row in Files (25 November 2026):
// Move to…, Make private | Copy link, Copy path, Show in Finder, Show in Graph | Icon…, Pin | Move to
// the trash, with the same names, the same keys and the same order in both (noteFileRows.ts). Copy
// link and Copy path copy what they say, from the menu and from the key, and the line says so.
// Show in Finder is never pressed here: it would open the system's file manager on this machine.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Page } from "playwright";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { WEBKIT } from "../../engine.ts";
import { fetched, fulfilled } from "../../shared/route-guard.ts";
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
afterAll(async () => {
  await h?.close();
});

/** The rows both menus share, by the start of their names (Show in names this system's file manager). */
const SHARED = [
  /^Move to…$/,
  /^Make private$/,
  /^Copy link$/,
  /^Copy path$/,
  /^Show in /,
  /^Show in Graph$/,
  /^Icon…$/,
  /^(Pin to Desk|Unpin)$/,
  /^Move to the trash$/,
];

interface Row {
  name: string;
  key: string;
  /** Which group of the menu it is in, counted by its separators. */
  group: number;
}

async function rowsOf(page: Page, menu: string, label: string, key: string): Promise<Row[]> {
  return page.locator(menu).evaluate(
    (el, sel) => {
      const out: { name: string; key: string; group: number }[] = [];
      let group = 0;
      for (const c of Array.from(el.children)) {
        if (c.tagName === "HR") {
          group++;
          continue;
        }
        if (!c.matches("[role=menuitem], [role=menuitemcheckbox]")) continue;
        const name = c.querySelector(sel.label)?.textContent?.trim() ?? "";
        const key = c.querySelector(sel.key)?.textContent?.trim() ?? "";
        out.push({ name, key, group });
      }
      return out;
    },
    { label, key },
  );
}

/** Each shared row with its key, and where the groups break between shared rows. */
function shape(rows: Row[]) {
  const mine = rows.filter((r) => SHARED.some((s) => s.test(r.name)));
  return mine.map((r, i) => ({
    name: r.name,
    key: r.key,
    newGroup: i > 0 && r.group !== (mine[i - 1] as Row).group,
  }));
}

describe("a note's file actions, the same in its menu and on its Files row", () => {
  test("names, keys, order and groups match; Copy link and Copy path copy", async () => {
    const { page, problems } = await watchedPage(h);
    if (!WEBKIT) await h.context.grantPermissions(["clipboard-read", "clipboard-write"]);
    mkdirSync(join(h.vault, "Plans"), { recursive: true });
    await openNote(h, page, "Plans/Garden plan.md", "Beds by the wall, 种子 in March.\n");
    const mac = await page.evaluate(() => /Mac/.test(navigator.platform));

    // The note's "…" menu.
    await page.locator(".note-menu-button").click({ timeout: 8000 });
    await page.locator(".note-menu-list").waitFor({ timeout: 8000 });
    const fromNote = await rowsOf(
      page,
      ".note-menu-list",
      ".note-menu-label",
      "kbd:not(.note-menu-letter)",
    );
    await page.keyboard.press("Escape");

    // The same note's row in Files.
    // The left column, by its key (as browser.test.ts opens it), then its Files tab.
    if ((await page.locator("#left-tab-files").count()) === 0)
      await page.keyboard.press("ControlOrMeta+\\");
    await page.locator("#left-tab-files").click({ timeout: 8000 });
    const row = page.locator('.files-row[data-kind="note"][data-path="Plans/Garden plan.md"]');
    await row.waitFor({ timeout: 8000 });
    await row.click({ button: "right", timeout: 8000 });
    await page.locator(".files-menu").waitFor({ timeout: 8000 });
    const fromFiles = await rowsOf(page, ".files-menu", "span", "kbd");
    // The two menus look alike (26 November 2026): hairlines, not a rule's own heavy border,
    // and Move to the trash red with a bin before it.
    const looks = await page.locator(".files-menu").evaluate((el) => {
      const hr = el.querySelector("hr");
      const bin = Array.from(el.querySelectorAll("[role=menuitem]")).find((b) =>
        /Move to the trash/.test(b.textContent ?? ""),
      );
      return {
        border: hr ? getComputedStyle(hr).borderTopWidth : "none",
        danger: bin?.classList.contains("danger") ?? false,
        icon: bin?.querySelector("svg") !== null && bin?.querySelector("svg") !== undefined,
      };
    });
    expect(looks).toEqual({ border: "0px", danger: true, icon: true });
    await page.keyboard.press("Escape");

    const a = shape(fromNote);
    const b = shape(fromFiles);
    // Every shared row is in both (Icon… with the emoji piece, which is on by default).
    expect(a.map((r) => r.name)).toEqual(b.map((r) => r.name));
    expect(a.length).toBe(SHARED.length);
    // The same keys, but for Move to the trash: Delete is its key in the tree only, since in a note
    // it deletes words, and a single key never throws a note away from its own page.
    const noTrashKey = (rows: typeof a) =>
      rows.map((r) => (r.name === "Move to the trash" ? { ...r, key: "" } : r));
    expect(noTrashKey(a)).toEqual(noTrashKey(b));
    expect(b.at(-1)?.key).toBe("Delete");
    expect(a.find((r) => r.name === "Copy path")?.key).toBe(
      mac ? "Shift-Opt-Cmd-C" : "Shift-Alt-C",
    );
    expect(a.find((r) => r.name.startsWith("Show in ") && r.name !== "Show in Graph")?.key).toBe(
      mac ? "Shift-Opt-Cmd-R" : "Shift-Alt-R",
    );

    // Copy link, from the note's menu: the note's link, said on the line.
    await page.locator(".note-menu-button").click({ timeout: 8000 });
    await page.getByRole("menuitem", { name: /Copy link/ }).click({ timeout: 8000 });
    await page
      .locator(".show-line", { hasText: "Link to Garden plan copied" })
      .waitFor({ timeout: 8000 });
    if (!WEBKIT)
      expect(await page.evaluate(() => navigator.clipboard.readText())).toBe("[[Garden plan]]");

    // Copy path, by its key with the note on screen: its full path on this computer.
    await page.locator(".live-editor .cm-content").click({ timeout: 8000 });
    // Built from its parts: a key name written whole after a "Key" reads to a secret scan as a key.
    const chord = `Shift+Alt+${mac ? "Meta+" : ""}KeyC`;
    await page.keyboard.press(chord);
    await page
      .locator(".show-line", { hasText: "Path of Garden plan copied" })
      .waitFor({ timeout: 8000 });
    if (!WEBKIT) {
      const copied = await page.evaluate(() => navigator.clipboard.readText());
      expect(copied.replaceAll("\\", "/")).toMatch(/\/Plans\/Garden plan\.md$/);
    }
    // The key typed nothing into the note.
    expect(await page.locator(".live-editor .cm-content").innerText()).not.toMatch(/ç|Ç/);
    const clear = () =>
      WEBKIT ? Promise.resolve() : page.evaluate(() => navigator.clipboard.writeText("-"));
    const clipboard = () => page.evaluate(() => navigator.clipboard.readText());

    // The key with the note's own "…" menu open: it acts on the note, and the menu closes.
    await clear();
    await page.locator(".note-menu-button").click({ timeout: 8000 });
    await page.locator(".note-menu-list").waitFor({ timeout: 8000 });
    await page.keyboard.press(chord);
    await page.locator(".note-menu-list").waitFor({ state: "detached", timeout: 8000 });
    if (!WEBKIT)
      await expect
        .poll(async () => (await clipboard()).replaceAll("\\", "/"), { timeout: 8000 })
        .toMatch(/\/Plans\/Garden plan\.md$/);

    // The key in a Files row's menu opened by the keys: it acts on that row, never the note on
    // screen (Codex review, 26 November 2026).
    writeFileSync(join(h.vault, "Plans/Other plan.md"), "Another plan.\n");
    await h.server.host.syncFiles(["Plans/Other plan.md"]);
    const other = page.locator('.files-row[data-kind="note"][data-path="Plans/Other plan.md"]');
    await other.waitFor({ timeout: 8000 });
    await clear();
    // The tree keeps the focus and marks its active row; typing a name's start moves to it.
    await page.locator("[role=tree]").focus();
    await page.keyboard.type("Other");
    await expect
      .poll(() =>
        page
          .locator("[role=tree]")
          .evaluate(
            (t) =>
              document
                .getElementById(t.getAttribute("aria-activedescendant") ?? "")
                ?.getAttribute("data-path") ?? "",
          ),
      )
      .toBe("Plans/Other plan.md");
    await page.keyboard.press("Shift+F10");
    await page.locator(".files-menu").waitFor({ timeout: 8000 });
    await page.keyboard.press(chord);
    await page.locator(".files-menu").waitFor({ state: "detached", timeout: 8000 });
    await page.getByText("Path of Other plan copied").waitFor({ timeout: 8000 });
    if (!WEBKIT)
      expect((await clipboard()).replaceAll("\\", "/")).toMatch(/\/Plans\/Other plan\.md$/);

    // The same key in a Files row's menu opened by the pointer while writing: the caret stays in
    // the note, and the key still acts on the row, not the note on screen (Stream E's review,
    // 4 December 2026).
    await page.locator(".live-editor .cm-content").click({ timeout: 8000 });
    await clear();
    await other.click({ button: "right", timeout: 8000 });
    await page.locator(".files-menu").waitFor({ timeout: 8000 });
    const focusNow = () =>
      page.evaluate(() => {
        const a = document.activeElement;
        return a?.closest(".live-editor") ? "editor" : `${a?.tagName}.${a?.className}`;
      });
    await expect.poll(focusNow, { timeout: 2000 }).toBe("editor");
    await page.keyboard.press(chord);
    await page.locator(".files-menu").waitFor({ state: "detached", timeout: 8000 });
    // Said on the Files panel's own line (FilesPanel copyPathOf), as for the tree's key above.
    if (!WEBKIT)
      await expect
        .poll(async () => (await clipboard()).replaceAll("\\", "/"), { timeout: 8000 })
        .toMatch(/\/Plans\/Other plan\.md$/);
    await page
      .locator(".files-notice-text", { hasText: "Path of Other plan copied" })
      .waitFor({ timeout: 8000 });
    expect(await page.locator(".live-editor .cm-content").innerText()).not.toMatch(/ç|Ç/);
    expect(problems).toEqual([]);
    await page.close();
  });

  test("Make private from the note's menu keeps words just typed and follows the note; not offered where it cannot apply", async () => {
    const { page, problems } = await watchedPage(h);
    mkdirSync(join(h.vault, "Plans"), { recursive: true });
    await openNote(h, page, "Plans/Seeds.md", "Seeds list.\n");
    await page.locator(".live-editor .cm-content").click({ timeout: 8000 });
    await page.keyboard.press("ControlOrMeta+End");
    await page.keyboard.type("Beans and 豆子.");
    // At once, before the save would come by itself.
    await page.locator(".note-menu-button").click({ timeout: 8000 });
    await page.getByRole("menuitem", { name: /Make private/ }).click({ timeout: 8000 });
    const moved = join(h.vault, "Private", "Seeds.md");
    await expect
      .poll(() => (existsSync(moved) ? readFileSync(moved, "utf8") : ""), { timeout: 10_000 })
      .toContain("Beans and 豆子.");
    expect(existsSync(join(h.vault, "Plans", "Seeds.md"))).toBe(false);
    await expect.poll(() => decodeURIComponent(page.url())).toContain("Private/Seeds.md");
    // Private now: no Make private.
    await page.locator(".note-menu-button").click({ timeout: 8000 });
    await page.getByRole("menuitem", { name: /Move to…/ }).waitFor({ timeout: 8000 });
    expect(await page.getByRole("menuitem", { name: /Make private/ }).count()).toBe(0);
    await page.keyboard.press("Escape");
    // The Guidelines note stays where AI tools look: no Make private either.
    await openNote(h, page, "AGENTS.md", "# Guidelines\n\nBe kind.\n");
    await page.locator(".note-menu-button").click({ timeout: 8000 });
    await page.getByRole("menuitem", { name: /Copy link/ }).waitFor({ timeout: 8000 });
    expect(await page.getByRole("menuitem", { name: /Make private/ }).count()).toBe(0);
    // Move to… says why it stays, under its name, as the note's Files row does (Stream E's review,
    // 4 December 2026: the two menus read alike).
    await expect
      .poll(() => page.getByRole("menuitem", { name: /Move to…/ }).innerText())
      .toMatch(/Stays at the top, where AI tools look/);
    await page.keyboard.press("Escape");
    expect(problems).toEqual([]);
    await page.close();
  });

  // The nightly's stray 404 (20 December 2026, on the PC and the cloud Mac): the render of words just
  // typed was asked at the note's old path as Make private moved it, and was "no note".
  /** A note open with its Make private made on the disk and the answer kept back until `letGo`. */
  const slowMove = async (page: Page, path: string) => {
    let letGo = () => {};
    const kept = new Promise<void>((r) => {
      letGo = r;
    });
    await page.route("**/api/note/move", async (route) => {
      const answer = await fetched(route);
      await kept;
      if (answer) await fulfilled(route, { response: answer });
    });
    return {
      letGo,
      make: async () => {
        await page.locator(".note-menu-button").click({ timeout: 8000 });
        await page.getByRole("menuitem", { name: /Make private/ }).click({ timeout: 8000 });
        await expect.poll(() => existsSync(join(h.vault, path)), { timeout: 10_000 }).toBe(true);
      },
    };
  };
  const TABLE = "\n| Seed | 种子 |\n| --- | --- |\n| Beans | 豆子 |\n\nAfter.";
  const writeTable = async (page: Page) => {
    await page.locator(".live-editor .cm-content").click({ timeout: 8000 });
    await page.keyboard.press("ControlOrMeta+End");
    await page.keyboard.insertText(TABLE);
  };
  /** The path of a render of the table's words, if the request is one. */
  const tableAskedAt = (data: string | null) => {
    const body = JSON.parse(data ?? "{}") as { note?: string; text?: string };
    return body.text?.includes("| Beans | 豆子 |") ? (body.note ?? "") : undefined;
  };

  test("words typed while Make private is being answered are rendered where the note went, never at its old path (fails without the wait: asked at the old path, a 404)", async () => {
    const { page, problems } = await watchedPage(h);
    mkdirSync(join(h.vault, "Plans"), { recursive: true });
    await openNote(h, page, "Plans/Slow seeds.md", "Slow seeds.\n");
    const asked: string[] = [];
    page.on("request", (r) => {
      const at = r.url().endsWith("/api/render") ? tableAskedAt(r.postData()) : undefined;
      if (at !== undefined) asked.push(at);
    });
    const move = await slowMove(page, "Private/Slow seeds.md");
    await move.make();
    await writeTable(page);
    // Longer than the pause before a render (drawn.ts): one would have been asked by now.
    await page.waitForTimeout(1500);
    expect(asked).toEqual([]);
    move.letGo();
    await expect.poll(() => asked[0], { timeout: 10_000 }).toBe("Private/Slow seeds.md");
    await page.locator(".live-editor td", { hasText: "豆子" }).waitFor({ timeout: 10_000 });
    expect(asked).not.toContain("Plans/Slow seeds.md");
    expect(problems).toEqual([]);
    await page.close();
  });

  test("a render already on its way as Make private moves the note, and refused, is made again where it went", async () => {
    const { page } = await watchedPage(h);
    mkdirSync(join(h.vault, "Plans"), { recursive: true });
    await openNote(h, page, "Plans/Early seeds.md", "Early seeds.\n");
    let send = () => {};
    const sent = new Promise<void>((r) => {
      send = r;
    });
    const asked: string[] = [];
    await page.route("**/api/render", async (route) => {
      const at = tableAskedAt(route.request().postData());
      if (at === undefined || asked.push(at) > 1) return route.continue();
      await sent;
      // As the server answers once its index has seen the note go.
      await route.fulfill({
        status: 404,
        contentType: "application/json",
        body: JSON.stringify({ error: { code: "not_found", message: "No note there." } }),
      });
    });
    const move = await slowMove(page, "Private/Early seeds.md");
    await writeTable(page);
    await expect.poll(() => asked, { timeout: 10_000 }).toEqual(["Plans/Early seeds.md"]);
    await move.make();
    const refused = page.waitForResponse(
      (r) => r.url().endsWith("/api/render") && r.status() === 404,
      { timeout: 10_000 },
    );
    send();
    await refused;
    move.letGo();
    await expect.poll(() => asked[1], { timeout: 10_000 }).toBe("Private/Early seeds.md");
    await page.locator(".live-editor td", { hasText: "豆子" }).waitFor({ timeout: 10_000 });
    await page.close();
  });

  test("a daily note on Today: the same rows as its Files row; Move to… opens under the menu, and leaving Daily asks first", async () => {
    // 26 November 2026: Today's "…" menu had no Move to… or Make private while the day's row in
    // Files had both. One rule: the same rows in both, with the move out of Daily asked first.
    const { page, problems } = await watchedPage(h);
    // Today's date by the page's own clock, which Today itself goes by.
    const day = await page.evaluate(() => {
      const now = new Date();
      const pad = (n: number) => String(n).padStart(2, "0");
      return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
    });
    const path = `Daily/${day}.md`;
    const text = "Morning walk, 散步 by the river.\n";
    mkdirSync(join(h.vault, "Daily"), { recursive: true });
    writeFileSync(join(h.vault, path), text);
    await h.server.host.syncFiles([path]);
    await page.evaluate(() => {
      location.hash = "#/";
    });
    await expect.poll(() => editorText(page), { timeout: 10_000 }).toBe(text);
    await settled(page);

    await page.locator(".note-menu-button").click({ timeout: 8000 });
    await page.locator(".note-menu-list").waitFor({ timeout: 8000 });
    const fromNote = await rowsOf(
      page,
      ".note-menu-list",
      ".note-menu-label",
      "kbd:not(.note-menu-letter)",
    );
    await page.keyboard.press("Escape");

    if ((await page.locator("#left-tab-files").count()) === 0)
      await page.keyboard.press("ControlOrMeta+\\");
    await page.locator("#left-tab-files").click({ timeout: 8000 });
    const row = page.locator(`.files-row[data-kind="note"][data-path="${path}"]`);
    await row.waitFor({ timeout: 8000 });
    await row.click({ button: "right", timeout: 8000 });
    await page.locator(".files-menu").waitFor({ timeout: 8000 });
    const fromFiles = await rowsOf(page, ".files-menu", "span", "kbd");
    await page.keyboard.press("Escape");
    const noKey = (rows: Row[]) => shape(rows).map((r) => ({ ...r, key: "" }));
    expect(noKey(fromNote)).toEqual(noKey(fromFiles));
    expect(shape(fromNote).map((r) => r.name)).toContain("Move to…");
    expect(shape(fromNote).map((r) => r.name)).toContain("Make private");

    // Move to… opens the box under the menu's button; Escape closes it, the focus back on the button.
    await page.locator(".note-menu-button").click({ timeout: 8000 });
    await page.getByRole("menuitem", { name: /Move to…/ }).click({ timeout: 8000 });
    const box = page.locator(".day-heading form[aria-label='Move to a folder']");
    await box.waitFor({ timeout: 8000 });
    const [menuBox, formBox] = await Promise.all([
      page.locator(".note-menu-button").boundingBox(),
      box.boundingBox(),
    ]);
    expect(formBox && menuBox && formBox.y >= menuBox.y + menuBox.height).toBe(true);
    await page.keyboard.press("Escape");
    await box.waitFor({ state: "detached", timeout: 8000 });
    await expect
      .poll(() =>
        page.evaluate(() => document.activeElement?.classList.contains("note-menu-button")),
      )
      .toBe(true);

    // Make private: it would leave Daily, so it asks first; answered, the day's note is private.
    await page.locator(".note-menu-button").click({ timeout: 8000 });
    await page.getByRole("menuitem", { name: /Make private/ }).click({ timeout: 8000 });
    const answer = page.getByRole("button", { name: "Move it out of Daily" });
    await answer.waitFor({ timeout: 8000 });
    expect(existsSync(join(h.vault, path))).toBe(true);
    await answer.click();
    await expect
      .poll(() => existsSync(join(h.vault, "Private", `${day}.md`)), { timeout: 10_000 })
      .toBe(true);
    expect(readFileSync(join(h.vault, "Private", `${day}.md`), "utf8")).toBe(text);
    // The page goes with the note, never left on an empty day, and offers its Undo there.
    await expect
      .poll(() => decodeURIComponent(page.url()), { timeout: 10_000 })
      .toContain(`Private/${day}.md`);
    await page.getByRole("button", { name: "Undo the move" }).waitFor({ timeout: 10_000 });
    await expect.poll(() => editorText(page), { timeout: 10_000 }).toBe(text);
    // The move's question comes back as a 409, which is how the server asks: that one only.
    const asked = (p: string) =>
      /^status 409: \S+\/api\/note\/move$/.test(p) ||
      /^console: Failed to load resource: .*status of 409 \(Conflict\)$/.test(p);
    expect(problems.filter((p) => !asked(p))).toEqual([]);
    await page.close();
  });
});
