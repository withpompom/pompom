// A note an agent made says so under its title, in the agent's blue with dashed lines, with Undo
// (30 November 2026, after the site's section 5 pictures showed an agent's new note in ink with
// nothing to say who wrote it): "Written by Claude · Undo" while the note is as the agent left it;
// Undo takes the note away; written in, Undo says it no longer can and the note stays; opened again
// after that, no line. The user's own notes have none.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { Page } from "playwright";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { approveClient, requestClient } from "../../../packages/core/src/privacy/clients.ts";
import { readSettings } from "../../../packages/core/src/vault/settings.ts";
import { Vault } from "../../../packages/core/src/vault/vault.ts";
import {
  editorText,
  type Harness,
  placeCursor,
  settled,
  startHarness,
  watchedPage,
} from "../shared/harness.ts";

let h: Harness;
let token: string;
beforeAll(async () => {
  h = await startHarness();
  const vaultId = readSettings(new Vault(h.vault)).settings.id as string;
  const made = requestClient(vaultId, { name: "Claude", scope: "append" });
  approveClient(vaultId, made.client.id);
  token = made.token;
}, 180_000);
afterAll(async () => {
  await h?.close();
});

/** A note added as Claude Desktop adds one, through the guest route; its path. */
async function agentAdds(name: string, text: string): Promise<string> {
  const res = await fetch(`${h.server.url}/guest/note/add`, {
    method: "POST",
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    body: JSON.stringify({ name, text }),
  });
  expect(res.status).toBe(200);
  return ((await res.json()) as { path: string }).path;
}

const hashOf = (path: string) => `#/note/${path.split("/").map(encodeURIComponent).join("/")}`;

async function open(page: Page, path: string) {
  await page.evaluate((hash) => {
    location.hash = hash;
  }, hashOf(path));
  await expect.poll(() => editorText(page), { timeout: 10_000 }).not.toBeNull();
  await settled(page);
}

const line = (page: Page) => page.locator(".agent-note");

describe("a note an agent made", () => {
  test("says Written by Claude with Undo in the agent's blue dashed line; Undo takes the note away", async () => {
    const { page, problems } = await watchedPage(h);
    await page.goto(`${h.server.url}/#/`);
    await settled(page);
    const path = await agentAdds(`Key points ${Date.now()}`, "The key points of the chat.");
    await open(page, path);
    await line(page).waitFor({ timeout: 10_000 });
    expect((await line(page).locator(".agent-properties-line").textContent())?.trim()).toBe(
      "Written by Claude · Undo",
    );
    // The visual rule: an agent's words are blue with dashed lines.
    const style = await line(page)
      .locator(".agent-properties-line")
      .evaluate((el) => {
        const s = getComputedStyle(el);
        return { top: s.borderTopStyle, colour: s.color };
      });
    expect(style.top).toBe("dashed");
    const agent = await page.evaluate(() =>
      getComputedStyle(document.documentElement).getPropertyValue("--agent").trim(),
    );
    expect(agent).not.toBe("");
    // Pictures for a look, light and dark, when asked for.
    const shots = process.env.POMPOM_SHOTS;
    if (shots)
      for (const scheme of ["light", "dark"] as const) {
        await page.emulateMedia({ colorScheme: scheme });
        await settled(page);
        await page.screenshot({ path: join(shots, `agent-note-line-${scheme}.png`) });
      }
    await page.emulateMedia({ colorScheme: "light" });

    // The user's own note: no line.
    await open(page, "Attention.md");
    expect(await line(page).count()).toBe(0);

    // Back on the agent's note, Undo: the note is gone and the page goes on to Today.
    await open(page, path);
    await line(page).waitFor();
    await line(page).getByRole("button", { name: "Undo" }).click();
    await expect.poll(() => existsSync(join(h.vault, path)), { timeout: 10_000 }).toBe(false);
    await expect.poll(() => page.evaluate(() => location.hash)).toBe("#/");
    expect(problems).toEqual([]);
    await page.close();
  }, 90_000);

  test("written in, its Undo says it no longer can and the note stays; opened again, no line", async () => {
    const { page, problems } = await watchedPage(h);
    await page.goto(`${h.server.url}/#/`);
    await settled(page);
    const path = await agentAdds(`Draft ${Date.now()}`, "An agent's draft.");
    await open(page, path);
    await line(page).waitFor({ timeout: 10_000 });
    const text = (await editorText(page)) ?? "";
    await placeCursor(page, text.length);
    await page.keyboard.type(" Mine.");
    await expect
      .poll(() => readFileSync(join(h.vault, path), "utf8"), { timeout: 10_000 })
      .toContain("Mine.");
    // The line stays while the note is open, so nothing moves above the words being written.
    expect(await line(page).count()).toBe(1);
    await line(page).getByRole("button", { name: "Undo" }).click();
    await expect
      .poll(() => line(page).locator(".agent-properties-refused").textContent())
      .toMatch(/^Not undone: you have written in this note since/);
    expect(readFileSync(join(h.vault, path), "utf8")).toContain("Mine.");
    // To another note and Back, in the same page: no line is ever drawn for the earlier opening,
    // not even for a moment while the answer comes (Claude review).
    await open(page, "Attention.md");
    expect(await line(page).count()).toBe(0);
    await page.evaluate(() => {
      const w = window as unknown as { agentLineSeen: boolean };
      w.agentLineSeen = false;
      new MutationObserver(() => {
        if (document.querySelector(".agent-note")) w.agentLineSeen = true;
      }).observe(document.body, { childList: true, subtree: true });
    });
    await page.goBack();
    await expect.poll(() => page.evaluate(() => location.hash)).toBe(hashOf(path));
    await expect.poll(() => editorText(page), { timeout: 10_000 }).toContain("Mine.");
    await settled(page);
    await page.waitForTimeout(500);
    expect(await line(page).count()).toBe(0);
    expect(
      await page.evaluate(() => (window as unknown as { agentLineSeen: boolean }).agentLineSeen),
    ).toBe(false);
    expect(problems).toEqual([]);
    await page.close();
  }, 90_000);
});
