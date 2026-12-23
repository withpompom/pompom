// Make things fail on purpose (7 December 2026, through Desk, after an outside review found
// Today stuck on "Opening…" when its first ask failed; a-fail-walk, part a). Each screen is opened
// afresh while the server is out of reach: in one mode every request is refused for a moment as the
// screen first loads; in the other the first few answers come and then the server drops out
// mid-load. Then it comes back. Every screen must show its own sign of being loaded, or a visible
// Try again: never a lasting "Opening…" or "Loading the graph…", never a wrong answer such as
// "There is no folder". A working load proves each sign first. The known list names the screens that do not yet, each
// with its owner and date; a screen that recovers must come off it.
// Found-by: desk 2026-12-07 product today-opening-stuck.
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Page } from "playwright";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { type Harness, startHarness } from "../shared/harness.ts";

let h: Harness;
beforeAll(async () => {
  h = await startHarness({
    prepare: (vault) => {
      mkdirSync(join(vault, "Projects"), { recursive: true });
      writeFileSync(
        join(vault, "Projects", "Gripper 抓手.md"),
        "Two fingers, then three. 先试两指。\n",
      );
      writeFileSync(join(vault, "Start.md"), "Where the walk begins. [[Gripper 抓手]]\n");
      mkdirSync(join(vault, "Daily"), { recursive: true });
      writeFileSync(join(vault, "Daily", "2026-12-01.md"), "- [ ] Water the plants\n");
    },
  });
}, 180_000);
afterAll(async () => {
  await h?.close();
});

/** Each screen, its address, and what shows it has loaded: a selector, and words in it if given. */
const SCREENS: Array<[string, string, string, string?]> = [
  ["Today", "#/", "div.today, .note-layout.today"],
  ["a past day", "#/day/2026-12-01", ".live-editor .cm-content", "Water the plants"],
  ["a note", "#/note/Start.md", ".live-editor .cm-content", "Where the walk begins"],
  ["a folder", "#/folder/Projects", ".folder-card", "Gripper 抓手"],
  ["Graph", "#/graph", ".graph-stage canvas"],
  ["search", "#/search?q=fingers", ".search-page .meta"],
  ["Settings", "#/settings", "[data-setting-id]"],
  ["a new note", "#/new", ".new-note-card"],
];

/** Screens that ask again by themselves (apps/web/src/again.tsx): once the server is back they must
 * load, a "Try again now" button alone is not enough (review, 8 December 2026: with the retry timer
 * broken, the walk still passed on the button). */
const ASKS_AGAIN = new Set(["Today", "a past day", "a folder", "Graph"]);

type Mode = "working" | "refused at first" | "dropped mid-load";
// "working" first: each screen's sign of being loaded is proved on a healthy load, so a failing
// walk is the screen's fault, not the check's.
const MODES: Mode[] = ["working", "refused at first", "dropped mid-load"];
/** How long the server stays out of reach. */
const OUT_MS = 1_500;
/** How long a screen has to come back once the server is there again: a retry with backoff
 * (1 s, 2 s, 4 s) has had three tries by then. */
const BACK_MS = 12_000;

/** Screens that do not recover yet, "<screen> · <mode>", with owner and date. Each comes off when
 * fixed; one that recovers while listed fails the walk. */
const KNOWN: Record<string, string> = {};

/** What is on screen that should not stay: "Opening…" or another waiting word, or nothing. */
async function stuck(
  page: Page,
  loaded: string,
  words: string | undefined,
  mustLoad: boolean,
): Promise<string | undefined> {
  return page.evaluate(
    ([loaded, words, mustLoad]) => {
      const visible = (e: Element) => {
        const s = getComputedStyle(e);
        const r = e.getBoundingClientRect();
        return s.visibility !== "hidden" && s.display !== "none" && r.width > 0 && r.height > 0;
      };
      const waiting = [...document.querySelectorAll("p, div, span")].find(
        (e) =>
          e.children.length === 0 &&
          /^(Opening|Loading|Searching)…$/.test(e.textContent?.trim() ?? "") &&
          visible(e),
      );
      if (waiting) return `still says "${waiting.textContent?.trim()}"`;
      // Loaded: the screen's own content is there. Or a way out: a visible Try again.
      const there = [...document.querySelectorAll(loaded)].some(
        (e) => visible(e) && (!words || (e as HTMLElement).innerText.includes(words)),
      );
      if (there) return undefined;
      if (mustLoad) return `not loaded (no ${loaded}${words ? ` with "${words}"` : ""})`;
      const way = [...document.querySelectorAll("button, a")].some(
        (e) => /Try again|Reload/.test(e.textContent ?? "") && visible(e),
      );
      if (way) return undefined;
      const main = document.querySelector("main") ?? document.body;
      if ((main as HTMLElement).innerText.trim().length < 2) return "blank";
      return `not loaded (no ${loaded}${words ? ` with "${words}"` : ""}) and no Try again`;
    },
    [loaded, words, mustLoad] as const,
  );
}

async function walk(
  [name, hash, loaded, words]: (typeof SCREENS)[number],
  mode: Mode,
): Promise<string | undefined> {
  const page = await h.context.newPage();
  try {
    // Signed in and settled on a working page first, as a person is.
    await page.goto(`${h.server.url}/`);
    await page.waitForFunction(() => "pompomSettled" in window, null, { timeout: 60_000 });
    // Refused at first: nothing gets through. Dropped mid-load: the first three answers come,
    // then the server is gone.
    let out = mode !== "working";
    let refused = 0;
    let budget = mode === "refused at first" ? 0 : 3;
    await page.route("**/api/**", (route) => {
      if (!out) return route.continue();
      if (budget > 0) {
        budget--;
        return route.continue();
      }
      refused++;
      return route.abort("connectionrefused");
    });
    // A first load of the screen: its address, read afresh, not a change of hash.
    await page.goto("about:blank");
    await page.goto(`${h.server.url}/${hash}`, { waitUntil: "domcontentloaded" });
    await page.waitForTimeout(OUT_MS);
    out = false;
    // Back: the screen recovers, or shows a way out, within BACK_MS.
    const deadline = Date.now() + BACK_MS;
    let last: string | undefined = "not looked at";
    while (Date.now() < deadline) {
      last = await stuck(page, loaded, words, ASKS_AGAIN.has(name));
      if (!last) {
        // The walk is only worth something if the server really failed this screen.
        if (refused === 0 && mode !== "working")
          return `${name} · ${mode}: nothing was refused, so nothing was tested`;
        return undefined;
      }
      await page.waitForTimeout(250);
    }
    return `${name} · ${mode}: ${last} ${BACK_MS / 1000} s after the server came back`;
  } finally {
    await page.unrouteAll({ behavior: "ignoreErrors" });
    await page.close();
  }
}

describe("every screen recovers when the server fails as it loads", () => {
  for (const mode of MODES)
    for (const screen of SCREENS)
      test(`${screen[0]} · ${mode}`, async () => {
        const key = `${screen[0]} · ${mode}`;
        const problem = await walk(screen, mode);
        if (KNOWN[key]) {
          expect(problem, `${key} recovers now: take it off KNOWN`).toBeDefined();
          return;
        }
        expect(problem).toBeUndefined();
      }, 90_000);
});
