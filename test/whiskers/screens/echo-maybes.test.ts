// Echoes by meaning on the card (docs/filing-meaning-plan.md, section 1; conditions for the
// default, 24 November 2026, through Desk): Maybes found by meaning listed apart, each answered on
// its own and never taken by Echo N; the passages still to be read said plainly with Look again;
// and with the model not on this computer the card says so, with Get it, never a silent nothing.
// The look's answers are routed, so the card's words and requests are checked exactly.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { Page } from "playwright";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { type Harness, startHarness, watchedPage } from "../shared/harness.ts";

let h: Harness;
beforeAll(async () => {
  h = await startHarness();
}, 180_000);
afterAll(async () => {
  await h?.close();
});

const today = () => {
  const d = new Date();
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
};

async function open(page: Page) {
  await page.goto(`${h.server.url}/#/`);
  const card = page.locator(".filing-card:has(#filing-heading)");
  await card.getByRole("button", { name: "Suggest echoes" }).click();
  return card;
}

describe("Echoes by meaning: Maybes apart, never in Echo N, and the card says why meaning is quiet", () => {
  test("Maybes are their own group with evidence and two answers; Echo N leaves them, the card stays open on them, and one Undo takes the whole pass out", async () => {
    const d = today();
    const base = { day: d, from: `Daily/${d}.md`, line: 3, also: [], private: false };
    const accepted: unknown[] = [];
    const kept: unknown[] = [];
    const undone: unknown[] = [];
    let changes = 0;
    const w = await watchedPage(h);
    const { page } = w;
    try {
      await page.route("**/api/file/run", (route) =>
        route.fulfill({
          json: {
            run: "abcdefabcdef",
            suggestions: [
              {
                ...base,
                id: "aaaaaaaaaaa1",
                text: "Linked to [[Gripper]] today.",
                to: "Gripper.md",
                because: "It links to Gripper",
              },
              {
                ...base,
                id: "bbbbbbbbbbb2",
                text: "Tried the softer pads; the grip held on the glass but slipped on the tin.",
                to: "Gripper.md",
                because: "Close in meaning",
                maybe: true,
                evidence: "Soft pads hold glass better than",
              },
              {
                ...base,
                id: "ccccccccccc3",
                text: "The arm rig wobbled again when it reached past the shelf edge.",
                to: "Arm rig.md",
                because: "Close in meaning",
                maybe: true,
                evidence: "The rig sways at full reach",
              },
            ],
            questions: [],
            repairs: [],
            earlier: 0,
            byMeaning: true,
            meaningUnread: 3,
          },
        }),
      );
      await page.route("**/api/meaning/status", (route) =>
        route.fulfill({
          json: {
            model: "here",
            got: 0,
            size: 0,
            wanted: true,
            warm: true,
            reading: true,
            read: 1,
            total: 4,
            pieces: 0,
            complete: false,
            unreadable: 0,
            paused: "writing",
            offer: false,
          },
        }),
      );
      await page.route("**/api/file/accept", (route) => {
        const body = route.request().postDataJSON() as { all?: boolean; ids?: string[] };
        accepted.push(body);
        const ids = body.all ? ["aaaaaaaaaaa1"] : (body.ids ?? []);
        const to = (id: string) => (id === "ccccccccccc3" ? "Arm rig.md" : "Gripper.md");
        changes++;
        return route.fulfill({
          json: {
            filed: ids.map((id) => ({ id, to: to(id), from: base.from, anchor: `a-${id}` })),
            lapsed: [],
            waiting: [],
            change: changes,
          },
        });
      });
      await page.route("**/api/file/undo", (route) => {
        undone.push(route.request().postDataJSON());
        return route.fulfill({ json: { left: [] } });
      });
      await page.route("**/api/file/keep", (route) => {
        kept.push(route.request().postDataJSON());
        return route.fulfill({ json: {} });
      });
      const card = await open(page);
      await expect
        .poll(() => card.locator(".filing-summary").textContent(), { timeout: 15_000 })
        .toBe("1 paragraph from this week could echo in your notes · 2 more by meaning");
      // Short enough to stay within two lines at the side rail's width (4 December 2026).
      // Measured on a copy holding the user's own case, the longest window and a two-digit count.
      const lines = await card.locator(".filing-summary").evaluate((e) => {
        const copy = e.cloneNode() as HTMLElement;
        copy.textContent =
          "16 paragraphs from the last 30 days could echo in your notes · 13 more by meaning";
        e.after(copy);
        const r = document.createRange();
        r.selectNodeContents(copy);
        const tops = new Set([...r.getClientRects()].map((b) => Math.round(b.top)));
        const width = Math.round(copy.getBoundingClientRect().width);
        copy.remove();
        return { lines: tops.size, width };
      });
      expect(lines.width).toBeLessThan(420);
      expect(lines.lines).toBeLessThanOrEqual(2);
      // Echo N counts only what links, tags and names found.
      expect(await card.locator(".filing-offer .filing-button").textContent()).toBe(
        "Echo 1 in its note",
      );
      // Passages not read yet, in plain words, with why reading waits and Look again.
      const unread = card.locator(".filing-unread");
      expect(await unread.textContent()).toContain(
        "3 passages are still to be read for meaning; reading waits while you write.",
      );
      expect(await unread.getByRole("button", { name: "Look again" }).count()).toBe(1);
      // Echo N answers only the sure one, by the run.
      await card.locator(".filing-offer .filing-button").click();
      await expect.poll(() => accepted.length).toBe(1);
      expect(accepted[0]).toEqual({ all: true, run: "abcdefabcdef" });
      // The card stays open on the Maybes, with what Echo N did and its Undo.
      await expect
        .poll(() => card.locator(".filing-summary").textContent())
        .toContain("1 paragraph now echoes in 1 note.");
      expect(await card.locator(".filing-summary").textContent()).toContain(
        "2 found by meaning still wait for you.",
      );
      expect(await card.getByRole("button", { name: "Undo" }).count()).toBe(1);
      expect(await card.locator(".filing-maybe-title").textContent()).toBe(
        "Maybe · found by meaning",
      );
      const pads = card.locator(".filing-maybe", { hasText: "softer pads" });
      expect(await pads.locator(".filing-where").textContent()).toContain("In Gripper");
      expect(await pads.locator(".filing-evidence").textContent()).toBe(
        "Soft pads hold glass better than",
      );
      // A Maybe has its two answers only.
      expect(await pads.locator(".filing-row-actions button").allTextContents()).toEqual([
        "Echo in Gripper",
        "Keep it only here",
      ]);
      // Its head in agent blue over a dashed line (the visual rule).
      const head = await card.locator(".filing-maybes-head").evaluate((li) => ({
        line: getComputedStyle(li).borderTopStyle,
        colour: getComputedStyle(li.querySelector(".filing-maybe-title") as Element).color,
        target: getComputedStyle(document.querySelector(".filing-maybe .filing-target") as Element)
          .color,
      }));
      expect(head.line).toBe("dashed");
      expect(head.colour).toBe(head.target);
      // Pictures for a look by eye, light and dark, when asked for (POMPOM_SHOTS=<folder>).
      const shots = process.env.POMPOM_SHOTS;
      if (shots) {
        for (const scheme of ["light", "dark"] as const) {
          await page.emulateMedia({ colorScheme: scheme });
          await card.screenshot({ path: `${shots}/maybes-${scheme}.png` });
        }
        await page.emulateMedia({ colorScheme: "light" });
      }
      // Echo in on a Maybe, by its key: the pass's line counts it with Echo N's (Claude review: a
      // Maybe echoed partway through dropped out of the line and of the last Undo).
      await pads.focus();
      await page.keyboard.press("e");
      await expect.poll(() => accepted.length).toBe(2);
      expect(accepted[1]).toEqual({ ids: ["bbbbbbbbbbb2"] });
      await expect.poll(() => card.locator(".filing-maybe").count()).toBe(1);
      const summary = card.locator(".filing-summary");
      expect(await summary.textContent()).toContain("2 paragraphs now echo in 1 note.");
      expect(await summary.textContent()).toContain("1 found by meaning still waits for you.");
      // Keep it only here on the last one, by its key: the card says all the pass did.
      await card.locator(".filing-maybe").focus();
      await page.keyboard.press("k");
      await expect.poll(() => kept.length).toBe(1);
      expect(kept[0]).toEqual({ id: "ccccccccccc3" });
      const said = card.locator(".filing-lead[role=status]");
      await expect.poll(() => said.textContent()).toContain("2 paragraphs now echo in 1 note");
      // One Undo takes out every change of the pass, the newest first.
      await said.getByRole("button", { name: "Undo" }).click();
      await expect.poll(() => said.textContent()).toContain("Taken out again.");
      expect(undone).toEqual([{ change: 2 }, { change: 1 }]);
      expect(w.problems).toEqual([]);
    } finally {
      await page.close();
    }
  }, 120_000);

  test("a Maybe echoed before Echo N stays in the pass: the line counts both and one Undo takes both out (Claude review, round 2)", async () => {
    const d = today();
    const base = { day: d, from: `Daily/${d}.md`, line: 3, also: [], private: false };
    const accepted: unknown[] = [];
    const undone: unknown[] = [];
    let changes = 0;
    const w = await watchedPage(h);
    const { page } = w;
    try {
      await page.route("**/api/file/run", (route) =>
        route.fulfill({
          json: {
            run: "r-before",
            suggestions: [
              {
                ...base,
                id: "sure00000001",
                text: "Linked to [[Gripper]].",
                to: "Gripper.md",
                because: "It links to Gripper",
              },
              {
                ...base,
                id: "maybe0000002",
                text: "The rig sways at full reach again today.",
                to: "Arm rig.md",
                because: "Close in meaning",
                maybe: true,
                evidence: "The rig sways",
              },
            ],
            questions: [],
            repairs: [],
            earlier: 0,
            byMeaning: true,
          },
        }),
      );
      await page.route("**/api/file/accept", (route) => {
        const body = route.request().postDataJSON() as { all?: boolean; ids?: string[] };
        accepted.push(body);
        const ids = body.all ? ["sure00000001"] : (body.ids ?? []);
        changes++;
        return route.fulfill({
          json: {
            filed: ids.map((id) => ({
              id,
              to: id.startsWith("sure") ? "Gripper.md" : "Arm rig.md",
              from: base.from,
              anchor: `a-${id}`,
            })),
            lapsed: [],
            waiting: [],
            change: changes,
          },
        });
      });
      await page.route("**/api/file/undo", (route) => {
        undone.push(route.request().postDataJSON());
        return route.fulfill({ json: { left: [] } });
      });
      const card = await open(page);
      // One sure, one found by meaning: the line names the second as the list does.
      await expect
        .poll(() => card.locator(".filing-summary").textContent(), { timeout: 15_000 })
        .toBe("1 paragraph from this week could echo in your notes · 1 more by meaning");
      await card.getByRole("button", { name: "Choose one by one" }).click({ timeout: 15_000 });
      await card.locator(".filing-maybe").getByRole("button", { name: "Echo in Arm rig" }).click();
      await expect.poll(() => accepted.length).toBe(1);
      await card.locator(".filing-offer .filing-button").click();
      await expect.poll(() => accepted.length).toBe(2);
      expect(accepted[1]).toEqual({ all: true, run: "r-before" });
      const said = card.locator(".filing-lead[role=status]");
      await expect.poll(() => said.textContent()).toContain("2 paragraphs now echo in 2 notes");
      await said.getByRole("button", { name: "Undo" }).click();
      await expect.poll(() => said.textContent()).toContain("Taken out again.");
      expect(undone).toEqual([{ change: 2 }, { change: 1 }]);
      expect(w.problems).toEqual([]);
    } finally {
      await page.close();
    }
  }, 60_000);

  test("only echoes found by meaning: the line says they might echo, found by meaning (screenshot, 4 December 2026)", async () => {
    const d = today();
    const base = { day: d, from: `Daily/${d}.md`, line: 3, also: [], private: false };
    const w = await watchedPage(h);
    const { page } = w;
    try {
      await page.route("**/api/file/run", (route) =>
        route.fulfill({
          json: {
            run: "r-only-maybes",
            suggestions: [1, 2].map((k) => ({
              ...base,
              id: `maybe000000${k}`,
              text: `The rig sways at full reach, day ${k}.`,
              to: "Arm rig.md",
              because: "Close in meaning",
              maybe: true,
              evidence: "The rig sways",
            })),
            questions: [],
            repairs: [],
            earlier: 0,
            byMeaning: true,
          },
        }),
      );
      const card = await open(page);
      await expect
        .poll(() => card.locator(".filing-summary").textContent(), { timeout: 15_000 })
        .toBe("2 paragraphs from this week might echo in your notes, found by meaning");
      expect(w.problems).toEqual([]);
    } finally {
      await page.close();
    }
  }, 60_000);

  test("with the model not on this computer the card says so and offers Get it, never a silent nothing (condition 5)", async () => {
    const w = await watchedPage(h);
    const { page } = w;
    const got: unknown[] = [];
    try {
      await page.route("**/api/file/run", (route) =>
        route.fulfill({
          json: {
            run: "r-missing",
            suggestions: [],
            questions: [],
            repairs: [],
            earlier: 0,
            meaningMissing: "file",
          },
        }),
      );
      await page.route("**/api/meaning/get", (route) => {
        got.push(route.request().postDataJSON());
        return route.fulfill({ json: {} });
      });
      const card = await open(page);
      const line = card.locator(".filing-unread");
      await expect
        .poll(() => line.textContent(), { timeout: 15_000 })
        .toContain(
          "Echoes by meaning need the meaning model on this computer, a one-time download.",
        );
      await line.getByRole("button", { name: "Get it" }).click();
      await expect.poll(() => got.length).toBe(1);
      await expect
        .poll(() => line.textContent())
        .toContain(
          "The meaning model is downloading; echoes by meaning start once your notes are read.",
        );
      expect(await line.getByRole("button").count()).toBe(0);
      expect(w.problems).toEqual([]);
    } finally {
      await page.close();
    }
  }, 60_000);

  test("with the notes not read for meaning yet the card says so with Look again", async () => {
    const w = await watchedPage(h);
    const { page } = w;
    let looks = 0;
    try {
      await page.route("**/api/file/run", (route) => {
        looks++;
        return route.fulfill({
          json: {
            run: `r-reading-${looks}`,
            suggestions: [],
            questions: [],
            repairs: [],
            earlier: 0,
            meaningMissing: "reading",
          },
        });
      });
      const card = await open(page);
      const line = card.locator(".filing-unread");
      await expect
        .poll(() => line.textContent(), { timeout: 15_000 })
        .toContain(
          "Pompom is still reading your notes for meaning; echoes by meaning start when it has.",
        );
      await line.getByRole("button", { name: "Look again" }).click();
      await expect.poll(() => looks).toBe(2);
      expect(w.problems).toEqual([]);
    } finally {
      await page.close();
    }
  }, 60_000);

  test("Maybes have no switch of their own in Settings (25 November 2026: the row dropped)", async () => {
    const w = await watchedPage(h);
    const { page } = w;
    try {
      await page.goto(`${h.server.url}/#/settings`);
      await expect
        .poll(() => page.locator("#setting-meaning").count(), { timeout: 15_000 })
        .toBe(1);
      expect(await page.getByRole("switch", { name: "Echoes by meaning" }).count()).toBe(0);
      expect(w.problems).toEqual([]);
    } finally {
      await page.close();
    }
  }, 60_000);

  // Codex review, round 3: two Maybes, both by meaning, so the card lists them one by one.
  const twoMaybes = (run: string) => {
    const d = today();
    const base = { day: d, from: `Daily/${d}.md`, line: 3, also: [], private: false };
    return {
      run,
      suggestions: [
        {
          ...base,
          id: "maybe0000001",
          text: "Tried the softer pads; the grip held on the glass but slipped on the tin.",
          to: "Gripper.md",
          because: "Close in meaning",
          maybe: true,
          evidence: "Soft pads hold glass",
        },
        {
          ...base,
          id: "maybe0000002",
          text: "The arm rig wobbled again when it reached past the shelf edge.",
          to: "Arm rig.md",
          because: "Close in meaning",
          maybe: true,
          evidence: "The rig sways",
        },
      ],
      questions: [],
      repairs: [],
      earlier: 0,
      byMeaning: true,
    };
  };
  const filedOf = (ids: string[], change: number) => ({
    filed: ids.map((id) => ({
      id,
      to: id.endsWith("1") ? "Gripper.md" : "Arm rig.md",
      from: "Daily/x.md",
      anchor: `a-${id}`,
    })),
    lapsed: [],
    waiting: [],
    change,
  });
  /** What the page met, less the failures a test asked the routes for. */
  const unasked = (problems: string[]) =>
    problems.filter((p) => !/status (409|500)|Failed to load resource/.test(p));

  async function choose(page: Page) {
    const card = await open(page);
    // Only Maybes: nothing sure to echo, so the list is "Choose for each".
    await card.getByRole("button", { name: "Choose for each" }).click({ timeout: 15_000 });
    return card;
  }

  test("one answer at a time: while the first is out the answers are disabled and a key is not sent, so neither drops out of the pass or its Undo (Codex review, round 3)", async () => {
    const accepted: unknown[] = [];
    const undone: unknown[] = [];
    let release = () => {};
    const held = new Promise<void>((r) => {
      release = r;
    });
    const w = await watchedPage(h);
    const { page } = w;
    try {
      await page.route("**/api/file/run", (route) => route.fulfill({ json: twoMaybes("r-two") }));
      await page.route("**/api/file/accept", async (route) => {
        const body = route.request().postDataJSON() as { ids: string[] };
        accepted.push(body);
        const n = accepted.length;
        if (n === 1) await held;
        return route.fulfill({ json: filedOf(body.ids, n) });
      });
      await page.route("**/api/file/undo", (route) => {
        undone.push(route.request().postDataJSON());
        return route.fulfill({ json: { left: [] } });
      });
      const card = await choose(page);
      await card.getByRole("button", { name: "Echo in Gripper" }).click();
      await expect.poll(() => accepted.length).toBe(1);
      // While the first is out the answers are disabled, and a key pressed is not sent.
      expect(await card.getByRole("button", { name: "Echo in Arm rig" }).isDisabled()).toBe(true);
      await card.locator(".filing-maybe", { hasText: "arm rig wobbled" }).focus();
      await page.keyboard.press("e");
      await page.waitForTimeout(300);
      expect(accepted.length).toBe(1);
      release();
      await expect.poll(() => card.locator(".filing-maybe").count()).toBe(1);
      await card.getByRole("button", { name: "Echo in Arm rig" }).click();
      await expect.poll(() => accepted.length).toBe(2);
      const said = card.locator(".filing-lead[role=status]");
      await expect.poll(() => said.textContent()).toContain("2 paragraphs now echo in 2 notes");
      await said.getByRole("button", { name: "Undo" }).click();
      await expect.poll(() => said.textContent()).toContain("Taken out again.");
      expect(undone).toEqual([{ change: 2 }, { change: 1 }]);
      expect(w.problems).toEqual([]);
    } finally {
      release();
      await page.close();
    }
  }, 60_000);

  test("an Undo that fails partway goes on from where it stopped when pressed again (Codex review, round 3)", async () => {
    const undone: unknown[] = [];
    let changes = 0;
    let failOnce = true;
    const w = await watchedPage(h);
    const { page } = w;
    try {
      await page.route("**/api/file/run", (route) => route.fulfill({ json: twoMaybes("r-undo") }));
      await page.route("**/api/file/accept", (route) => {
        const body = route.request().postDataJSON() as { ids: string[] };
        changes++;
        return route.fulfill({ json: filedOf(body.ids, changes) });
      });
      await page.route("**/api/file/undo", (route) => {
        const body = route.request().postDataJSON() as { change: number };
        undone.push(body);
        // The older change fails once, after the newer one was taken out.
        if (body.change === 1 && failOnce) {
          failOnce = false;
          return route.fulfill({
            status: 409,
            json: { error: { code: "conflict", message: "Gripper changed. Try again." } },
          });
        }
        return route.fulfill({ json: { left: [] } });
      });
      const card = await choose(page);
      await card.getByRole("button", { name: "Echo in Gripper" }).click();
      await expect.poll(() => card.locator(".filing-maybe").count()).toBe(1);
      await card.getByRole("button", { name: "Echo in Arm rig" }).click();
      const said = card.locator(".filing-lead[role=status]");
      await expect.poll(() => said.textContent()).toContain("2 paragraphs now echo in 2 notes");
      await said.getByRole("button", { name: "Undo" }).click();
      await expect
        .poll(() => card.locator(".filing-problem").textContent())
        .toContain("Gripper changed");
      // Again: only the change still in, never the one already taken out.
      await said.getByRole("button", { name: "Undo" }).click();
      await expect.poll(() => said.textContent()).toContain("Taken out again.");
      expect(undone).toEqual([{ change: 2 }, { change: 1 }, { change: 1 }]);
      expect(unasked(w.problems)).toEqual([]);
    } finally {
      await page.close();
    }
  }, 60_000);

  test("Undo says what it left because the user wrote around it, never 'Taken out again' for all (Codex review, round 3)", async () => {
    const w = await watchedPage(h);
    const { page } = w;
    try {
      await page.route("**/api/file/run", (route) => route.fulfill({ json: twoMaybes("r-left") }));
      await page.route("**/api/file/accept", (route) => {
        const body = route.request().postDataJSON() as { ids: string[] };
        return route.fulfill({ json: filedOf(body.ids, 1) });
      });
      await page.route("**/api/file/keep", (route) => route.fulfill({ json: {} }));
      await page.route("**/api/file/undo", (route) =>
        route.fulfill({
          json: { left: [{ note: "Gripper.md", entry: "Daily/x#a-maybe0000001" }] },
        }),
      );
      const card = await choose(page);
      await card.getByRole("button", { name: "Echo in Gripper" }).click();
      await expect.poll(() => card.locator(".filing-maybe").count()).toBe(1);
      await card.getByRole("button", { name: "Keep it only here" }).click();
      const said = card.locator(".filing-lead[role=status]");
      await expect.poll(() => said.textContent()).toContain("now echo");
      await said.getByRole("button", { name: "Undo" }).click();
      await expect
        .poll(() => said.textContent())
        .toContain("Left in Gripper: you wrote around it.");
      expect(await said.textContent()).not.toContain("Your days are as you wrote them");
      expect(w.problems).toEqual([]);
    } finally {
      await page.close();
    }
  }, 60_000);

  test("a waiting echo whose retry fails stops promising: the card says it is not echoed, with Try again and Done (Codex review, round 3)", async () => {
    let asks = 0;
    const w = await watchedPage(h);
    const { page } = w;
    try {
      await page.route("**/api/file/run", (route) => route.fulfill({ json: twoMaybes("r-wait") }));
      await page.route("**/api/file/accept", (route) => {
        asks++;
        if (asks === 1)
          return route.fulfill({
            json: { filed: [], lapsed: [], waiting: ["Gripper.md"] },
          });
        if (asks === 2)
          return route.fulfill({
            status: 500,
            json: { error: { code: "internal", message: "Something went wrong." } },
          });
        const body = route.request().postDataJSON() as { ids: string[] };
        return route.fulfill({ json: filedOf(body.ids, 1) });
      });
      const card = await choose(page);
      await card.getByRole("button", { name: "Echo in Gripper" }).click();
      const said = card.locator(".filing-lead[role=status]");
      await expect.poll(() => said.textContent()).toContain("echoed as soon as it is");
      // The retry fails: no promise left standing.
      await expect
        .poll(() => said.textContent(), { timeout: 10_000 })
        .toContain("Not echoed yet: Gripper has words not saved.");
      expect(await said.getByRole("button", { name: "Done" }).count()).toBe(1);
      await said.getByRole("button", { name: "Try again" }).click();
      await expect.poll(() => asks).toBe(3);
      await expect.poll(() => card.locator(".filing-maybe").count()).toBe(1);
      expect(unasked(w.problems)).toEqual([]);
    } finally {
      await page.close();
    }
  }, 60_000);
  test("an Undo resumed after a failure still says what an earlier step left (Codex recheck, round 3)", async () => {
    const undone: unknown[] = [];
    let changes = 0;
    let failOnce = true;
    const w = await watchedPage(h);
    const { page } = w;
    try {
      await page.route("**/api/file/run", (route) => route.fulfill({ json: twoMaybes("r-left2") }));
      await page.route("**/api/file/accept", (route) => {
        const body = route.request().postDataJSON() as { ids: string[] };
        changes++;
        return route.fulfill({ json: filedOf(body.ids, changes) });
      });
      await page.route("**/api/file/undo", (route) => {
        const body = route.request().postDataJSON() as { change: number };
        undone.push(body);
        // The newer change leaves Arm rig's entry; the older one fails once.
        if (body.change === 2)
          return route.fulfill({
            json: { left: [{ note: "Arm rig.md", entry: "Daily/x#a-maybe0000002" }] },
          });
        if (failOnce) {
          failOnce = false;
          return route.fulfill({
            status: 409,
            json: { error: { code: "conflict", message: "Gripper changed. Try again." } },
          });
        }
        return route.fulfill({ json: { left: [] } });
      });
      const card = await choose(page);
      await card.getByRole("button", { name: "Echo in Gripper" }).click();
      await expect.poll(() => card.locator(".filing-maybe").count()).toBe(1);
      await card.getByRole("button", { name: "Echo in Arm rig" }).click();
      const said = card.locator(".filing-lead[role=status]");
      await expect.poll(() => said.textContent()).toContain("2 paragraphs now echo in 2 notes");
      await said.getByRole("button", { name: "Undo" }).click();
      await expect
        .poll(() => card.locator(".filing-problem").textContent())
        .toContain("Gripper changed");
      await said.getByRole("button", { name: "Undo" }).click();
      await expect
        .poll(() => said.textContent())
        .toContain("Left in Arm rig: you wrote around it.");
      expect(undone).toEqual([{ change: 2 }, { change: 1 }, { change: 1 }]);
      expect(unasked(w.problems)).toEqual([]);
    } finally {
      await page.close();
    }
  }, 60_000);

  test("while Try again is out, Done waits too, so an old answer never lands on a newer card (Codex recheck, round 3)", async () => {
    let asks = 0;
    let release = () => {};
    const held = new Promise<void>((r) => {
      release = r;
    });
    const w = await watchedPage(h);
    const { page } = w;
    try {
      await page.route("**/api/file/run", (route) => route.fulfill({ json: twoMaybes("r-again") }));
      await page.route("**/api/file/accept", async (route) => {
        asks++;
        if (asks === 1)
          return route.fulfill({ json: { filed: [], lapsed: [], waiting: ["Gripper.md"] } });
        if (asks === 2)
          return route.fulfill({
            status: 500,
            json: { error: { code: "internal", message: "Something went wrong." } },
          });
        await held;
        const body = route.request().postDataJSON() as { ids: string[] };
        return route.fulfill({ json: filedOf(body.ids, 1) });
      });
      const card = await choose(page);
      // The card's buttons keep their own shape (the fieldset's rule once took it: Codex recheck).
      const shape = await card.evaluate((c) =>
        ["filing-button", "filing-secondary"].map((k) => {
          const b = document.createElement("button");
          b.className = k;
          c.append(b);
          const st = getComputedStyle(b);
          const got = [st.borderRadius, st.paddingLeft];
          b.remove();
          return got;
        }),
      );
      expect(shape).toEqual([
        ["8px", "14px"],
        ["8px", "14px"],
      ]);
      await card.getByRole("button", { name: "Echo in Gripper" }).click();
      const said = card.locator(".filing-lead[role=status]");
      await expect
        .poll(() => said.textContent(), { timeout: 10_000 })
        .toContain("Not echoed yet: Gripper has words not saved.");
      await said.getByRole("button", { name: "Try again" }).click();
      await expect.poll(() => asks).toBe(3);
      expect(await said.getByRole("button", { name: "Done" }).isDisabled()).toBe(true);
      expect(await said.getByRole("button", { name: "Try again" }).isDisabled()).toBe(true);
      release();
      await expect.poll(() => card.locator(".filing-maybe").count()).toBe(1);
      expect(unasked(w.problems)).toEqual([]);
    } finally {
      release();
      await page.close();
    }
  }, 60_000);
  test("an older look answering late never replaces the newer card (Codex follow-up)", async () => {
    let looks = 0;
    let release = () => {};
    const held = new Promise<void>((r) => {
      release = r;
    });
    const w = await watchedPage(h);
    const { page } = w;
    try {
      await page.route("**/api/file/run", async (route) => {
        looks++;
        if (looks === 1) {
          await held;
          return route.fulfill({
            json: { run: "r-old", suggestions: [], questions: [], repairs: [], earlier: 0 },
          });
        }
        return route.fulfill({ json: twoMaybes("r-new") });
      });
      await page.goto(`${h.server.url}/#/`);
      const card = page.locator(".filing-card:has(#filing-heading)");
      await card.getByRole("button", { name: "Suggest echoes" }).click();
      await expect.poll(() => looks).toBe(1);
      // File my days again from the command bar while the first look is out.
      await page.evaluate(() => window.dispatchEvent(new Event("pompom-file-days")));
      await expect
        .poll(() => card.getByRole("button", { name: "Choose for each" }).count())
        .toBe(1);
      const before = await card.textContent();
      release();
      await page.waitForTimeout(500);
      expect(await card.textContent()).toBe(before);
      expect(w.problems).toEqual([]);
    } finally {
      release();
      await page.close();
    }
  }, 60_000);
});
