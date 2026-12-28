// The browser sweep (docs/browser-test-design.md, checks 1 and 2): every note of the sample vault
// and the rendering test set, and every screen, looked at as the user first sees them, and every key the
// screens promise, pressed. Generated from the vault and the screens, so a new note or a new hint is
// covered without a new test. Run with the browser tests (see package.json), against the built app.
//
// 1. First view: open and touch nothing. No raw markdown in what is drawn, nothing internal, no
//    cursor in the text, N opens the bell, every key line inside the window, no console error and
//    no failed request.
// 2. Promises kept: every key a screen names (a key line, a <kbd>, a title such as "Reminders (N)")
//    is pressed, and every button naming one clicked, each on a fresh copy of the screen with the
//    vault put back; the address, the focus, an open panel, the words on screen, the clipboard or
//    the files must change. A letter that only types into the note does not count. The list of
//    what was tried, and what each changed, is printed at the end.
//
// What runs, and what is sampled: every note in Live Preview and in the server's render (Reading until 18 October 2026), each pair in one of
// the four looks (light or dark, 1280 or 390 wide), taken in turn by the note's place in the list,
// so every look sees a quarter of the notes and every note is read in both modes. What is drawn
// does not depend on the look; the look's own faults (layout, colour) are the overflow check's and
// the pictures'. Every screen runs in all four looks. Promises run at 1280, light, where every key
// line has room.
//
// A real problem stays checked as it should be and is listed below as a known failure with a
// "BUG:" comment; a listed problem no longer seen fails too, so each fix removes its entry.

import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  cpSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import type { Keychain, ModelTransport } from "@pompom/core";
import { type RunningServer, startServer } from "@pompom/server";
import { type Browser, type BrowserContext, chromium, type Page, type Request } from "playwright";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { layRenderingVault } from "../scripts/rendering-vault.ts";
import { closeAndWait } from "./close-server.ts";
import { sampleVault } from "./sample-vault.ts";

const ROOT = join(import.meta.dirname, "..");
const work = mkdtempSync(join(tmpdir(), "pompom-sweep-test-"));
const vault = join(work, "vault");
const cacheDir = join(work, "cache");
cpSync(sampleVault(), vault, { recursive: true, verbatimSymlinks: true });
layRenderingVault(vault);

/** The morning the sweep happens: the rendering test set's own day. */
const TODAY = "2026-10-09";
const NOW = new Date(2026, 9, 9, 7, 0).getTime();
const PAST = "2026-09-29";
const FUTURE = "2031-01-15";
const EMPTY = "2031-02-03";
const put = (path: string, text: string) => {
  mkdirSync(dirname(join(vault, path)), { recursive: true });
  writeFileSync(join(vault, path), text);
};
// A day still to come with its own tasks, and a task elsewhere due today, so the Do card has rows.
put(
  `Daily/${FUTURE}.md`,
  "---\nid: sweepfut01\n---\n\n- [ ] 10:00 Review the gripper drawings\n- [ ] Book the workshop room\n\nNotes for the day.\n",
);
put("Sweep plans.md", `# Sweep plans\n\n- [ ] Send the torque numbers to Sam [[Daily/${TODAY}]]\n`);

/** Every note in the vault, Pompom's own folders left out, in a stable order. */
function notesIn(dir: string, rel = ""): string[] {
  return readdirSync(dir, { withFileTypes: true })
    .filter((e) => !e.name.startsWith("."))
    .sort((a, b) => (a.name < b.name ? -1 : 1))
    .flatMap((e) => {
      const p = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) return notesIn(join(dir, e.name), p);
      return e.isFile() && e.name.endsWith(".md") ? [p] : [];
    });
}
const NOTES = notesIn(vault);

interface Look {
  name: string;
  theme: "light" | "dark";
  width: number;
}
const LOOKS: Look[] = [
  { name: "light 1280", theme: "light", width: 1280 },
  { name: "dark 1280", theme: "dark", width: 1280 },
  { name: "light 390", theme: "light", width: 390 },
  { name: "dark 390", theme: "dark", width: 390 },
];

// ---------------------------------------------------------------------------------------------
// What may show, and what is known to be wrong.

/**
 * What is right to show though it looks raw or internal: the note's own words, drawn as Obsidian
 * draws them. By note (a path, or "*" for any), mode, and a pattern for the finding.
 */
const ALLOWED: { note: string; mode?: "live" | "reading"; finding: RegExp; why: string }[] = [
  // Around this note's empty state names what to type, as the Graph's does (Codex's diagnosis).
  {
    note: "*",
    finding: /^raw \[\[: No links in or out yet\. Link a note with \[\[ /,
    why: "the empty state names what to type to link a note",
  },
  // Written broken on purpose: what never closes is literal text in any renderer.
  { note: "Rendering/Broken markdown.md", finding: /^raw (\*\*|\[\[): /, why: "unclosed marks" },
  {
    note: "Rendering/Broken markdown.md",
    finding: /^raw heading: (####Not a heading|#also not)/,
    why: "no space after the marks: not a heading in markdown",
  },
  // A comment that never closes runs to the end of the note: Reading hides it all, and Live
  // Preview shows its source, marks included, as Obsidian does. They are not headings or lists.
  {
    note: "Rendering/Broken markdown.md",
    mode: "live",
    finding:
      /^raw [^:]+: (## A heading after|### Headings with no space|\* list|- with|\+ three markers|- and a tab|> quote|> > nested quote|## An unclosed fence|```python|# Everything below is inside)/,
    why: "inside an unclosed HTML comment",
  },
  // Maths that does not parse is shown as its source, on purpose, so it can be mended.
  {
    note: "Rendering/Maths.md",
    finding: /^raw \$\$: Maths that does not parse/,
    why: "broken maths, shown as written",
  },
  // A passage quoted in the side rail is plain text: what was code in its note shows as written.
  {
    note: "*",
    finding: /^raw (\[\[|\]\]): (\/\/ A wikilink inside code|Inline code is not a link either)/,
    why: "Tables and code.md's code, quoted in a backlink or mention",
  },
  // The note is about long words: a commit hash and a path are its own text.
  {
    note: "Rendering/Long words and addresses.md",
    finding:
      /^internal (hash|cache path): A (commit hash|file path|link with a long URL|list item with a hash)/,
    why: "the note's own words",
  },
];

/**
 * Known failures of the first view: where (note paths or screen names), the mode if only one,
 * and the start of the finding. Each is a "BUG:" to fix; the fix removes the entry.
 */
const KNOWN_FIRST_VIEW: { where: string[]; mode?: "live" | "reading"; finding: string[] }[] = [];

const allowedOut = (found: string[], note: string, mode: "live" | "reading") =>
  found.filter(
    (f) =>
      !ALLOWED.some(
        (a) =>
          (a.note === "*" || a.note === note) && (!a.mode || a.mode === mode) && a.finding.test(f),
      ),
  );
/** The known failures for a note or screen, in one look ("a note (light 1280)", or just "a note"). */
const knownFor = (where: string, look: string, mode?: "live" | "reading") =>
  KNOWN_FIRST_VIEW.filter(
    (k) =>
      (k.where.includes(where) || k.where.includes(`${where} (${look})`)) &&
      (!k.mode || !mode || k.mode === mode),
  ).flatMap((k) => k.finding);

/** Known broken promises, by screen and key, as "screen: key label". */
const KNOWN_PROMISES: string[] = [];

// ---------------------------------------------------------------------------------------------
// The server, the browser and a watched page.

let server: RunningServer;
let browser: Browser;
const contexts = new Map<string, BrowserContext>();
const keychain = { get: async () => null, set: async () => {}, delete: async () => false };
const fakeModel: ModelTransport = {
  async send() {
    return { text: "OK", tokensIn: 1, tokensOut: 1, stop: "finished" };
  },
};

beforeAll(async () => {
  execFileSync("pnpm", ["--filter", "@pompom/web", "build"], { cwd: ROOT, stdio: "ignore" });
  const started = Date.now();
  server = await startServer({
    vault,
    cacheDir,
    port: 0,
    webRoot: join(ROOT, "apps/web/dist"),
    keychain: keychain as unknown as Keychain,
    transport: fakeModel,
    // A fixed morning, running on from there, the same as the browser's clock.
    now: () => NOW + (Date.now() - started),
    notifyMac: async () => {},
    remindEvery: 3_600_000,
  });
  while (!server.host.status.lastSync) await new Promise((r) => setTimeout(r, 50));
  browser = await chromium.launch();
}, 120_000);
afterAll(async () => {
  await browser?.close();
  await closeAndWait(server);
  rmSync(work, { recursive: true, force: true });
});

async function contextFor(look: Look): Promise<BrowserContext> {
  const had = contexts.get(look.name);
  if (had) return had;
  const context = await browser.newContext({
    viewport: { width: look.width, height: 844 },
    colorScheme: look.theme,
    reducedMotion: "reduce",
  });
  // Each page starts in editing: a Reading choice is kept in the browser and would carry over.
  await context.addInitScript(() => {
    try {
      localStorage.removeItem("pompom.mode");
    } catch {
      // A page with no storage: nothing to clear.
    }
  });
  // Copy is a promise too: what it puts on the clipboard is looked at.
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await context.clock.install({ time: NOW });
  const first = await context.newPage();
  await first.goto(server.signInUrl());
  await first.close();
  contexts.set(look.name, context);
  return context;
}

interface Watched {
  page: Page;
  /** Console errors, uncaught errors and failed requests since the last `take()`. */
  problems: string[];
  take(): string[];
  tasksDone(): Promise<void>;
}

async function watchedPage(look: Look): Promise<Watched> {
  const page = await (await contextFor(look)).newPage();
  const tasks = new Set<Request>();
  const w: Watched = {
    page,
    problems: [],
    take() {
      const p = w.problems;
      w.problems = [];
      return p;
    },
    async tasksDone() {
      await expect.poll(() => tasks.size, { timeout: 10_000 }).toBe(0);
    },
  };
  // A task's optimistic change can show before its write finishes. Put the vault back only once
  // that write is answered, so an earlier M cannot remove a task from the fresh screen.
  page.on("request", (r) => {
    if (/\/api\/task\/(tick|move)(\/|$)/.test(r.url())) tasks.add(r);
  });
  page.on("requestfinished", (r) => tasks.delete(r));
  page.on("console", (m) => {
    if (m.type() === "error") w.problems.push(`console: ${m.text()}`);
  });
  page.on("pageerror", (e) => w.problems.push(`error: ${e.message}`));
  page.on("dialog", (d) => {
    w.problems.push(`dialog: ${d.message()}`);
    void d.dismiss();
  });
  page.on("requestfailed", (r) => {
    tasks.delete(r);
    // A page left while its requests were on their way: not a fault.
    if (/ERR_ABORTED/.test(r.failure()?.errorText ?? "")) return;
    w.problems.push(`failed: ${r.url()} ${r.failure()?.errorText}`);
  });
  page.on("response", (r) => {
    if (r.status() >= 400) w.problems.push(`status ${r.status()}: ${r.url()}`);
  });
  return w;
}

const noteHash = (path: string) => `#/note/${path.split("/").map(encodeURIComponent).join("/")}`;

/** Two frames: whatever the last change set off is drawn. */
const frames = (page: Page) =>
  page.evaluate(
    () => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r(null)))),
  );

/** Pictures, diagrams and fonts in, nothing still opening, and the words on screen still. */
async function settle(page: Page) {
  await page.evaluate("document.fonts.ready");
  await expect
    .poll(
      () =>
        page.evaluate(
          `[...document.images].every((i) => i.complete) &&
           !document.querySelector("pre.mermaid:not([data-processed])") &&
           ![...document.querySelectorAll(".status, .rail-empty, .trash-note")].some((e) => e.textContent === "Opening…")`,
        ),
      { timeout: 10_000 },
    )
    .toBe(true);
  let last = "";
  await expect
    .poll(
      async () => {
        await frames(page);
        const now = (await page.evaluate("document.body.innerText")) as string;
        const same = now === last;
        last = now;
        return same;
      },
      { timeout: 10_000, interval: 100 },
    )
    .toBe(true);
}

// ---------------------------------------------------------------------------------------------
// What the first view is measured by. Strings, so no bundler helper reaches the page.

/**
 * Every block of drawn text in `root`, as [block, text]: text nodes that are visible and not code,
 * maths or a drawing, gathered by the nearest block around them. Code is left out because there
 * the marks are the note's own text, shown on purpose.
 */
const BLOCKS = `((rootSel) => {
  const SKIP = "pre, code, .cm-lp-codeblock, .cm-lp-code, .katex, .katex-mathml, .cm-lp-math, svg, " +
    "script, style, textarea, .mermaid, .cm-gutters, .cm-tooltip, .sel-bar";
  const out = new Map();
  for (const root of document.querySelectorAll(rootSel)) {
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    for (let t = walker.nextNode(); t; t = walker.nextNode()) {
      const el = t.parentElement;
      if (!el || !t.textContent.trim() || el.closest(SKIP)) continue;
      if (!el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) continue;
      // Only what is in the window: the editor keeps the cursor's line in the page even when it
      // is scrolled far away, undrawn, and no one sees it there.
      const box = el.getBoundingClientRect();
      if (box.bottom <= 0 || box.top >= innerHeight) continue;
      let block = el;
      while (block !== root && block.parentElement) {
        if (block.classList.contains("cm-line")) break;
        const d = getComputedStyle(block).display;
        if (d !== "inline" && d !== "contents") break;
        block = block.parentElement;
      }
      out.set(block, (out.get(block) || "") + t.textContent);
    }
  }
  return [...out.values()].map((s) => s.replace(/\\u00a0/g, " ").replace(/[ \\t]+/g, " ").trim()).filter(Boolean);
})`;

/** Where notes' words are drawn: the note, its side rail, and the lists of tasks, reminders and results. */
const DRAWN = ".live-editor .cm-content, .note-body, .rail, .do-zone, .bell-panel, .bar-panel";

/** Raw markdown, by name: what a typeset page never shows outside code. */
const RAW: [string, RegExp][] = [
  ["- [ ]", /(^|\s)[-*+] \[[ xX]\]( |$)/],
  ["**", /\*\*/],
  ["heading", /^#{1,6}(\s|$)/],
  ["---", /^(-{3,}|\*{3,}|_{3,})$/],
  ["[[", /\[\[/],
  ["]]", /\]\]/],
  ["$$", /\$\$/],
  ["fence", /^(```|~~~)/],
  [">", /^>/],
  ["- ", /^[-*+] /],
];

/** Pompom's own data, never for the user's eyes. */
const INTERNAL: [string, RegExp][] = [
  ["id:", /(^|\s)id:(\s|$)/],
  ["hash", /\b(?=[0-9a-f]*\d)(?=[0-9a-f]*[a-f])[0-9a-f]{12,}\b/],
  ["cache path", /Application Support\/Pompom|pompom-sweep-test-|\/vaults\/[0-9a-f]{8,}/],
  ["undefined", /\bundefined\b/],
  ["null", /\bnull\b/],
  ["NaN", /\bNaN\b/],
  ["[object Object]", /\[object Object\]/],
];

/** The key lines and hints on screen, each with its box: all must be inside the window, but for
 * the capture key's row in Settings, which may lie below the fold. */
const HINTS = `(() => {
  const out = [];
  for (const el of document.querySelectorAll(".bar-keys, .bar-key, kbd, .sel-bar, .ask-hint, .day-starts, .command-bar-hint")) {
    if (!el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) continue;
    const r = el.getBoundingClientRect();
    if (!r.width && !r.height) continue;
    // The capture key in its own Settings row lies as far down the page as the row does.
    const below = !!el.closest(".capture-key-control");
    if (r.top < -1 || r.left < -1 || r.right > innerWidth + 1 || (!below && r.bottom > innerHeight + 1))
      out.push("outside the window: " + (el.className || el.tagName.toLowerCase()) + " " +
        JSON.stringify((el.textContent || "").trim().slice(0, 40)) + " at " +
        [r.left, r.top, r.right, r.bottom].map(Math.round).join(","));
  }
  return out;
})()`;

/** Whether the focus is in a note's text. */
const IN_TEXT = `!!document.activeElement?.closest(".cm-content")`;

function rawIn(blocks: string[]): string[] {
  const out: string[] = [];
  for (const b of blocks)
    for (const [name, re] of RAW) if (re.test(b)) out.push(`raw ${name}: ${b.slice(0, 60)}`);
  return out;
}
function internalIn(texts: string[]): string[] {
  const out: string[] = [];
  for (const b of texts)
    for (const [name, re] of INTERNAL)
      if (re.test(b)) out.push(`internal ${name}: ${b.slice(0, 60)}`);
  return out;
}

/**
 * What the first view shows wrong in the page as it is: raw marks and internal words in the
 * drawn text (the whole note, a screen at a time, as the editor draws only what is near the
 * window), the focus in the text, and key lines outside the window.
 */
async function firstView(
  page: Page,
  opts: { scroll: boolean; focusFree: boolean },
): Promise<string[]> {
  const found = new Set<string>();
  if (opts.focusFree && (await page.evaluate(IN_TEXT))) found.add("the cursor is in the text");
  for (const h of (await page.evaluate(HINTS)) as string[]) found.add(h);
  const title = await page.title();
  for (const f of internalIn([title])) found.add(`title ${f}`);
  const look = async () => {
    const drawn = (await page.evaluate(`${BLOCKS}(${JSON.stringify(DRAWN)})`)) as string[];
    for (const f of rawIn(drawn)) found.add(f);
    const all = (await page.evaluate(`${BLOCKS}("body")`)) as string[];
    for (const f of internalIn(all)) found.add(f);
  };
  await look();
  if (opts.scroll) {
    const height = (await page.evaluate("document.scrollingElement.scrollHeight")) as number;
    const step = ((await page.evaluate("innerHeight")) as number) - 100;
    for (let y = step; y < height; y += step) {
      await page.evaluate(`window.scrollTo(0, ${y})`);
      await frames(page);
      await look();
    }
    await page.evaluate("window.scrollTo(0, 0)");
  }
  return [...found];
}

/** N opens the bell and N again, or Escape, closes it: the page's own keys work. */
async function bellOpens(page: Page): Promise<string[]> {
  // N is the page's key at rest: a note opened ready to write is put at rest first, by Escape.
  if (await page.evaluate(IN_TEXT)) {
    await page.keyboard.press("Escape");
    await expect.poll(() => page.evaluate(IN_TEXT), { timeout: 2000 }).toBe(false);
  }
  const bell = page.locator(".bell-panel");
  const was = await bell.count();
  await page.keyboard.press("n");
  try {
    await expect.poll(() => bell.count(), { timeout: 2000 }).toBe(was ? 0 : 1);
  } catch {
    return [was ? "N does not close the bell" : "N does not open the bell"];
  }
  await page.keyboard.press("Escape");
  await expect.poll(() => bell.count(), { timeout: 2000 }).toBe(0);
  return [];
}

function sortOut(found: string[], known: string[]): { unexpected: string[]; fixed: string[] } {
  return {
    unexpected: found.filter((f) => !known.some((k) => f.startsWith(k))),
    fixed: known.filter((k) => !found.some((f) => f.startsWith(k))),
  };
}

// ---------------------------------------------------------------------------------------------
// Check 1 over every note.

const disk = (path: string) => readFileSync(join(vault, path), "utf8");

/** Open a note on a page already signed in, as following a link does, and wait until it is drawn. */
async function openNote(w: Watched, path: string, mode: "live" | "reading") {
  const { page } = w;
  // Nothing of the last note keeps the focus.
  await page.evaluate("document.activeElement?.blur?.()");
  await page.evaluate((h) => {
    location.hash = h;
  }, noteHash(path));
  const want = disk(path).replace(/\r\n/g, "\n");
  await expect
    .poll(
      () =>
        page.evaluate(
          () =>
            (
              document.querySelector(".live-editor") as
                | (HTMLElement & { liveView?: { state: { doc: { toString(): string } } } })
                | null
            )?.liveView?.state.doc.toString() ?? null,
        ),
      { timeout: 10_000 },
    )
    .toBe(want);
  if (mode === "reading") {
    // The server's render (previews, versions, the printout), shown in the note's place: Reading
    // itself went on 18 October 2026.
    await page.evaluate("window.pompomShowRender?.(true)");
    await page.locator(".note-body").waitFor();
    await page.evaluate("document.activeElement?.blur?.()");
  }
  await settle(page);
}

describe("check 1, first view: every note", () => {
  const pages = new Map<string, Watched>();
  afterAll(async () => {
    for (const w of pages.values()) await w.page.close();
  });
  const pageFor = async (look: Look) => {
    let w = pages.get(look.name);
    if (!w) {
      w = await watchedPage(look);
      await w.page.goto(`${server.url}/#/graph`);
      pages.set(look.name, w);
    }
    return w;
  };
  let turn = 0;
  for (const path of NOTES)
    for (const mode of ["live", "reading"] as const) {
      const look = LOOKS[turn++ % LOOKS.length] as Look;
      test(`${path} in ${mode === "live" ? "Live Preview" : "the server's render"} (${look.name})`, async () => {
        const w = await pageFor(look);
        w.take();
        await openNote(w, path, mode);
        // A note opens ready to write (21 October 2026): the cursor is in it.
        const found = await firstView(w.page, { scroll: true, focusFree: false });
        found.push(...(await bellOpens(w.page)));
        found.push(...w.take());
        const { unexpected, fixed } = sortOut(
          allowedOut(found, path, mode),
          knownFor(path, look.name, mode),
        );
        expect(unexpected.length, `first view:\n${unexpected.slice(0, 12).join("\n")}`).toBe(0);
        expect(fixed.length, `fixed, remove from the known list:\n${fixed.join("\n")}`).toBe(0);
      });
    }
});

// ---------------------------------------------------------------------------------------------
// The screens: how to reach each, from a fresh load.

interface Screen {
  name: string;
  /** Whether the text editor may have the focus here (the command bar's box has it, say). */
  focusFree: boolean;
  /** Whether N is the page's key here (not while typing in the command bar). */
  bell: boolean;
  open(page: Page): Promise<void>;
}

const day = (d: string) => `#/day/${d}`;
async function load(page: Page, hash: string, ready: string) {
  await page.goto("about:blank");
  await page.goto(`${server.url}/${hash}`);
  await page.locator(ready).first().waitFor({ timeout: 10_000 });
}
const openBar = async (page: Page, query?: string) => {
  await page.keyboard.press("ControlOrMeta+k");
  await page.locator(".bar-input").waitFor();
  if (query) {
    await page.locator(".bar-input").fill(query);
    await page.locator(".bar-result").first().waitFor({ timeout: 10_000 });
  }
};

const SCREENS: Screen[] = [
  {
    name: "Today",
    // Its note opens ready to write (21 October 2026).
    focusFree: false,
    bell: true,
    open: (p) => load(p, "#/", ".live-editor .cm-content"),
  },
  {
    name: "a past day",
    // Its note opens ready to write (21 October 2026).
    focusFree: false,
    bell: true,
    open: (p) => load(p, day(PAST), ".live-editor .cm-content"),
  },
  {
    name: "a future day",
    // Its note opens ready to write (21 October 2026).
    focusFree: false,
    bell: true,
    open: (p) => load(p, day(FUTURE), ".live-editor .cm-content"),
  },
  {
    name: "an empty day",
    // Its note opens ready to write (21 October 2026).
    focusFree: false,
    bell: true,
    open: (p) => load(p, day(EMPTY), ".day-start"),
  },
  {
    name: "a note",
    // Its note opens ready to write (21 October 2026).
    focusFree: false,
    bell: true,
    open: (p) => load(p, noteHash("World models.md"), ".live-editor .cm-content"),
  },
  { name: "Graph", focusFree: true, bell: true, open: (p) => load(p, "#/graph", "canvas") },
  {
    name: "Settings",
    focusFree: true,
    bell: true,
    open: (p) => load(p, "#/settings", ".settings-section"),
  },
  {
    name: "the command bar, empty",
    focusFree: true,
    bell: false,
    open: async (p) => {
      await load(p, "#/", ".live-editor .cm-content");
      await openBar(p);
    },
  },
  {
    name: "the command bar, with a query",
    focusFree: true,
    bell: false,
    open: async (p) => {
      await load(p, "#/", ".live-editor .cm-content");
      await openBar(p, "world model");
    },
  },
  {
    name: "the command bar over a note, with a query",
    focusFree: true,
    bell: false,
    open: async (p) => {
      await load(p, noteHash("World models.md"), ".live-editor .cm-content");
      await openBar(p, "world model");
    },
  },
  {
    name: "the bell, open",
    focusFree: true,
    bell: true,
    open: async (p) => {
      const tasks = p.waitForResponse((r) => r.url().endsWith("/api/today"));
      await Promise.all([
        load(p, "#/", ".live-editor .cm-content"),
        tasks.then((r) => r.finished()),
      ]);
      // In a narrow window the side rail, and its tasks, are folded behind its strip: there.
      await p
        .locator('.do-task [title="Move to another day (Shift-M)"]')
        .first()
        .waitFor({ state: "attached" });
      // N is the page's key at rest: Today's note opens ready to write (21 October 2026).
      await expect.poll(() => p.evaluate(IN_TEXT), { timeout: 5000 }).toBe(true);
      await p.keyboard.press("Escape");
      await expect.poll(() => p.evaluate(IN_TEXT), { timeout: 2000 }).toBe(false);
      await p.keyboard.press("n");
      await p.locator(".bell-panel").waitFor();
    },
  },
  {
    name: "a note with the block menu open",
    focusFree: false,
    bell: false,
    open: async (p) => {
      await load(p, noteHash("World models.md"), ".live-editor .cm-content");
      const line = p.locator(".live-editor .cm-line", { hasText: "Data efficiency" });
      await line.hover({ position: { x: 40, y: 8 } });
      await p.locator(".live-editor .block-handle").click();
      await p.locator(".block-menu").waitFor();
    },
  },
  {
    name: "a note with words selected",
    focusFree: false,
    bell: false,
    open: async (p) => {
      await load(p, noteHash("World models.md"), ".live-editor .cm-content");
      await p
        .locator(".live-editor .cm-line", { hasText: "A world model is a learned simulator" })
        .click({ clickCount: 3 });
      await p.locator(".sel-bar").waitFor();
    },
  },
];

describe("check 1, first view: every screen", () => {
  for (const s of SCREENS)
    for (const look of LOOKS)
      test(`${s.name} (${look.name})`, async () => {
        const w = await watchedPage(look);
        try {
          await s.open(w.page);
          await settle(w.page);
          const found = await firstView(w.page, { scroll: false, focusFree: s.focusFree });
          if (s.bell) found.push(...(await bellOpens(w.page)));
          found.push(...w.take());
          const { unexpected, fixed } = sortOut(
            allowedOut(found, "", "live"),
            knownFor(s.name, look.name),
          );
          expect(unexpected.length, `first view:\n${unexpected.slice(0, 12).join("\n")}`).toBe(0);
          expect(fixed.length, `fixed, remove from the known list:\n${fixed.join("\n")}`).toBe(0);
        } finally {
          await w.page.close();
        }
      });
});

// ---------------------------------------------------------------------------------------------
// Check 2: promises kept.

/**
 * Everything on screen that names a key, marked with data-sweep so it can be found again on a
 * fresh copy of the screen: the command bar's key line, every <kbd>, every title naming a key in
 * brackets ("Reminders (N)") or after a colon ("The day before: ["), and a button that is a key.
 */
const PROMISES = `(() => {
  const KEY = /^(?:(?:Shift|Cmd|Ctrl|Alt|Option)[- ])*(?:[A-Z0-9]|Esc|ESC|Enter|Tab|Up|Down|Left|Right|Space|[←→↑↓\\[\\]+-])$/;
  // Seen and in reach: not hidden, and not under a panel open over it (the command bar's own
  // button, under the open bar, is not a promise the open bar makes).
  const visible = (el) => {
    if (!el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) return false;
    const r = el.getBoundingClientRect();
    if (!r.width || !r.height) return false;
    const top = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
    return !!top && (el.contains(top) || top.contains(el));
  };
  const words = (el) => (el.textContent || "").replace(/\\s+/g, " ").trim();
  const out = [];
  let n = 0;
  const add = (el, kind, key, label, clickable) => {
    el.dataset.sweep = String(n);
    out.push({ n: n++, kind, key, label, clickable });
  };
  for (const el of document.querySelectorAll(".bar-key")) {
    if (!visible(el)) continue;
    const key = words(el.querySelector("kbd") || el);
    add(el, "key line", key, words(el).slice(key.length).trim(), el.tagName === "BUTTON");
  }
  for (const el of document.querySelectorAll("kbd")) {
    if (!visible(el) || el.closest(".bar-key")) continue;
    const host = el.closest("button, a") || el;
    add(host, "kbd", words(el), words(host).replace(words(el), "").trim(), host !== el);
  }
  // The browser's title, and the page's own tip (tooltip.ts), which buttons in the editor use.
  for (const el of document.querySelectorAll("[title], [data-tooltip]")) {
    if (!visible(el)) continue;
    const title = el.getAttribute("title") || el.getAttribute("data-tooltip") || "";
    const keys = [
      ...[...title.matchAll(/\\(([^()]+)\\)/g)].map((m) => m[1].trim()),
      ...[...title.matchAll(/:\\s(\\S+)(?=\\s|$)/g)].map((m) => m[1]),
    ].filter((k) => KEY.test(k));
    for (const key of keys) add(el, "title", key, title, el.matches("button, a"));
  }
  for (const el of document.querySelectorAll("button")) {
    if (!visible(el) || el.dataset.sweep) continue;
    const t = words(el);
    if (/^(ESC|Esc|Enter|Tab)$/.test(t)) add(el, "button", t, t, true);
  }
  return out;
})()`;

interface Promised {
  n: number;
  kind: string;
  key: string;
  label: string;
  clickable: boolean;
}

/** A key as written on screen, as Playwright presses it: "Shift-Cmd-Enter" is Shift+ControlOrMeta+Enter. */
function pressable(key: string): string {
  const parts = key.split(/[- ](?=.)/);
  const last = parts.pop() as string;
  const mods = parts.map((m) =>
    m === "Cmd" ? "ControlOrMeta" : m === "Ctrl" ? "Control" : m === "Option" ? "Alt" : m,
  );
  const names: Record<string, string> = {
    Esc: "Escape",
    ESC: "Escape",
    Up: "ArrowUp",
    Down: "ArrowDown",
    Left: "ArrowLeft",
    Right: "ArrowRight",
    "←": "ArrowLeft",
    "→": "ArrowRight",
    "↑": "ArrowUp",
    "↓": "ArrowDown",
  };
  let k = names[last] ?? last;
  // A letter is written in capitals; without Shift it is the small one that is typed.
  if (/^[A-Z]$/.test(k) && !mods.includes("Shift")) k = k.toLowerCase();
  return [...mods, k].join("+");
}

/** The vault's files and their bytes, Pompom's own folders left out. */
function vaultFiles(): Map<string, Buffer> {
  const out = new Map<string, Buffer>();
  const walk = (dir: string) => {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      if (e.name.startsWith(".")) continue;
      const p = join(dir, e.name);
      if (e.isDirectory()) walk(p);
      else if (e.isFile()) out.set(p, readFileSync(p));
    }
  };
  walk(vault);
  return out;
}

/** The vault as one hash: a change on disk changes it. */
function vaultHash(): string {
  const h = createHash("sha256");
  for (const [p, b] of [...vaultFiles()].sort((x, y) => (x[0] < y[0] ? -1 : 1)))
    h.update(p).update(b);
  return h.digest("hex");
}

/**
 * Put the vault back as it was, so each promise is tried on the same notes: a task moved by M
 * comes back, a note made by Cmd-Enter goes. The index is brought up to date before going on.
 */
async function restoreVault(was: Map<string, Buffer>) {
  const now = vaultFiles();
  const touched: string[] = [];
  for (const [p, b] of was)
    if (!now.get(p)?.equals(b)) {
      mkdirSync(dirname(p), { recursive: true });
      writeFileSync(p, b);
      touched.push(p);
    }
  for (const p of now.keys())
    if (!was.has(p)) {
      rmSync(p, { force: true });
      touched.push(p);
    }
  if (touched.length) await server.host.syncFiles(touched.map((p) => relative(vault, p)));
}

/** What a person could see change: the address, the focus, what is open, the words, the files. */
async function state(page: Page): Promise<Record<string, string>> {
  const seen = (await page.evaluate(`(() => {
    const a = document.activeElement;
    const sel = getSelection();
    return {
      address: location.href,
      focus: a ? a.tagName + "." + (typeof a.className === "string" ? a.className : "") +
        (a.getAttribute("aria-label") ? "[" + a.getAttribute("aria-label") + "]" : "") : "",
      panels: [...document.querySelectorAll("[role=dialog], .bell-panel, .bar-panel, .sel-bar, .month, .peek, .do-when, .bar-inside")]
        .map((e) => e.className).join(" "),
      words: document.body.innerText,
      selection: sel ? String(sel) : "",
      editor: document.querySelector(".live-editor")?.liveView?.state.doc.toString() ?? "",
    };
  })()`)) as Record<string, string>;
  const clipboard = (await page
    .evaluate(() => navigator.clipboard.readText())
    .catch(() => "")) as string;
  return { ...seen, clipboard, files: vaultHash() };
}

/** What changed between two looks, by name; none is a broken promise. */
const changed = (a: Record<string, string>, b: Record<string, string>) =>
  Object.keys(a).filter((k) => a[k] !== b[k]);

/** Wait up to two seconds for something to change. */
async function changeAfter(page: Page, before: Record<string, string>): Promise<string[]> {
  let what: string[] = [];
  try {
    await expect
      .poll(
        async () => {
          what = changed(before, await state(page));
          return what.length;
        },
        { timeout: 2000, interval: 100 },
      )
      .toBeGreaterThan(0);
  } catch {}
  return what;
}

/**
 * Problems a promise is right to cause: Ask with no model key set is refused (403), and the bar
 * says so in a sentence, "No model key is set. Add one in Settings."; the browser logs the 403.
 */
const EXPECTED_PROBLEMS = [
  /: Shift-(?:Cmd|Ctrl)-Enter .*: status 403: \S+\/api\/ask$/,
  /: Shift-(?:Cmd|Ctrl)-Enter .*: console: Failed to load resource: the server responded with a status of 403/,
];

const sameAs = (a: Promised, b: Promised) =>
  a.kind === b.kind && a.key === b.key && a.label === b.label;

/** The list of what was tried, printed at the end. */
const tried: string[] = [];
/** Pages whose fresh copies start with no cursor kept from before. */
const clearsCursor = new WeakSet<Page>();
/** The top bar's controls, clicked once. */
const clickedTopBar = new Set<string>();
afterAll(() => {
  if (tried.length) console.log(`Promises tried (${tried.length}):\n${tried.join("\n")}`);
});

describe("check 2, promises kept: every key a screen names does something", () => {
  const look = LOOKS[0] as Look;
  for (const s of SCREENS)
    test(s.name, async () => {
      const w = await watchedPage(look);
      const broken: string[] = [];
      const problems: string[] = [];
      let notes: ReturnType<typeof vaultFiles> | undefined;
      try {
        await s.open(w.page);
        await settle(w.page);
        const all = (await w.page.evaluate(PROMISES)) as Promised[];
        const promised = all.filter((p, i) => all.findIndex((q) => sameAs(p, q)) === i);
        notes = vaultFiles();
        const saved = notes;
        /** A fresh copy of the screen on the vault as it was, and the promise found on it again. */
        const fresh = async (p: Promised) => {
          await restoreVault(saved);
          // And the browser's copies of unsaved text, which a key pressed before may have left:
          // the vault as it was has none.
          await w.page
            .evaluate(() => {
              // The cursor kept from a visit (a note opens there) is the browser's, not the vault's.
              for (const k of Object.keys(localStorage))
                if (k.startsWith("pompom.draft") || k.startsWith("pompom.cursor"))
                  localStorage.removeItem(k);
            })
            .catch(() => {});
          // The page writes the cursor again as it is left (the copy's load goes to a blank page
          // first), after the clearing above: so it is cleared again as each fresh copy starts.
          // Without this, a key that moved the cursor down the note (Move to bottom, say) had the
          // next copy open scrolled down, the header's Find out of view (15 November 2026).
          if (!clearsCursor.has(w.page)) {
            clearsCursor.add(w.page);
            await w.page.addInitScript(() => {
              for (const k of Object.keys(localStorage))
                if (k.startsWith("pompom.cursor")) localStorage.removeItem(k);
            });
          }
          await s.open(w.page);
          await settle(w.page);
          await w.page.evaluate(() => navigator.clipboard.writeText("")).catch(() => {});
          let again: Promised | undefined;
          let seen: Promised[] = [];
          try {
            await expect
              .poll(
                async () => {
                  seen = (await w.page.evaluate(PROMISES)) as Promised[];
                  again = seen.find((q) => sameAs(p, q));
                  return again !== undefined;
                },
                { timeout: 10_000 },
              )
              .toBe(true);
          } catch (e) {
            // Linux, now and then on "the bell, open": which promise went missing, and what the
            // fresh copy showed instead (a label that changed, or a screen not yet there).
            const showed = seen.map((q) => `${q.kind} ${q.key} ${q.label}`);
            throw new Error(
              `${p.kind} ${p.key} "${p.label}" not on a fresh copy; it showed ${JSON.stringify(showed)}`,
              { cause: e },
            );
          }
          return again ? w.page.locator(`[data-sweep="${again.n}"]`).first() : undefined;
        };
        /** Keys already pressed on this screen, and what they did. */
        const pressed = new Map<string, string>();
        for (const p of promised) {
          const name = `${s.name}: ${p.key} ${p.label}`;
          const results: string[] = [];
          // One key named twice on a screen (Cmd-E on both halves of the mode switch) is pressed
          // once; the top bar's controls are clicked on the first screen only, and pressed on all.
          const again = pressed.get(pressable(p.key));
          const topBar = p.label.startsWith("Find or create a note") || p.label === "Reminders (N)";
          if (again !== undefined) {
            results.push(`pressed ${pressable(p.key)} (as before: ${again || "NOTHING CHANGED"})`);
            if (!again) broken.push(`${name}: pressing does nothing`);
            tried.push(`${name} [${p.kind}]: ${results.join("; ")}`);
            continue;
          }
          // Pressed: as the screen is, then with the focus on the thing that names it, then on the
          // first control in its row (a task's box, where M moves the task).
          const ways = ["as it is", "on it", "in its row"] as const;
          let kept = "";
          for (const way of ways) {
            const el = await fresh(p);
            if (!el) {
              broken.push(`${name}: not on a fresh copy of the screen`);
              break;
            }
            if (way === "on it") await el.focus();
            if (way === "in its row") {
              const row = el.locator(
                "xpath=ancestor::*[self::li or self::tr or contains(@class,'do-task')][1]",
              );
              if (!(await row.count())) continue;
              await row.locator("input, button, a, [tabindex]").first().focus();
            }
            w.take();
            const before = await state(w.page);
            // In the text before the key, or it was a menu's letter, whatever it changed (Codex).
            const wasInText = await w.page.evaluate(IN_TEXT);
            await w.page.keyboard.press(pressable(p.key));
            const what = await changeAfter(w.page, before);
            await w.tasksDone();
            problems.push(...w.take().map((x) => `${name}: ${x}`));
            // A character typed into the text is typing, not the promise (N while writing, say):
            // then the next way is tried.
            const typed =
              wasInText &&
              what.includes("editor") &&
              !what.includes("address") &&
              /^(Shift\+)?.$/.test(pressable(p.key));
            if (what.length && !typed) {
              kept = `${way}: ${what.join(", ")}`;
              break;
            }
          }
          pressed.set(pressable(p.key), kept);
          results.push(`pressed ${pressable(p.key)} ${kept ? `(${kept})` : "NOTHING CHANGED"}`);
          if (!kept) broken.push(`${name}: pressing does nothing`);
          if (p.clickable && !(topBar && clickedTopBar.has(p.label))) {
            if (topBar) clickedTopBar.add(p.label);
            const el = await fresh(p);
            if (el) {
              w.take();
              const before = await state(w.page);
              await el.click();
              const what = await changeAfter(w.page, before);
              await w.tasksDone();
              problems.push(...w.take().map((x) => `${name}: ${x}`));
              results.push(`clicked ${what.length ? `(${what.join(", ")})` : "NOTHING CHANGED"}`);
              if (!what.length) broken.push(`${name}: clicking does nothing`);
            }
          }
          tried.push(`${name} [${p.kind}]: ${results.join("; ")}`);
        }
        if (!promised.length) tried.push(`${s.name}: no keys named`);
      } finally {
        try {
          await w.tasksDone();
        } finally {
          try {
            await w.page.close();
          } finally {
            if (notes) await restoreVault(notes);
          }
        }
      }
      const known = KNOWN_PROMISES.filter((k) => k.startsWith(`${s.name}: `));
      const { unexpected, fixed } = sortOut(
        broken.concat(problems.filter((x) => !EXPECTED_PROBLEMS.some((e) => e.test(x)))),
        known,
      );
      expect(unexpected.length, `broken promises:\n${unexpected.join("\n")}`).toBe(0);
      expect(fixed.length, `fixed, remove from the known list:\n${fixed.join("\n")}`).toBe(0);
    }, 120_000);
});
