// Random testing in the browser (test coverage, step 4), against the built app. Run on its own in
// `pnpm test`, like the other browser suites.
//
// 1. Generated keyboard sessions on a note: typing in English and Chinese (through an input
//    method), Enter, Backspace, Tab and Shift-Tab, Cmd-Z and Cmd-Shift-Z, arrows and selection,
//    `[[`, task toggles, paste of plain text and of markdown. After each session, once saved, the
//    file holds the editor's text; Cmd-Z back to the start gives the original bytes; no page error
//    and no console error.
// 2. gremlins.js on Today, a note, the Graph and Settings: no page error or console error, and the
//    vault's notes all still read, with no words lost from a note gremlins never had open.
//
// A fixed seed and short runs in `pnpm test`; `RANDOM_RUNS=<n>` runs n sessions and 30 seconds of
// gremlins on each screen with a new seed, printed, and `RANDOM_SEED=<seed> RANDOM_PATH=<path>`
// replays a session as fast-check reported it.

import { execFileSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import type { Keychain } from "@pompom/core";
import { type RunningServer, startServer } from "@pompom/server";
import fc from "fast-check";
import { type Browser, type BrowserContext, chromium, type Page } from "playwright";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { parseNote } from "../packages/core/src/markdown/parse.ts";
import { closeAndWait } from "./close-server.ts";

// A real keyboard sends "Z" with Shift and Ctrl, and "z" with Shift and Cmd on a Mac.
const REDO = process.platform === "darwin" ? "Meta+Shift+z" : "Control+Shift+Z";

const RUNS = Number(process.env.RANDOM_RUNS ?? 0);
const SEED = process.env.RANDOM_SEED
  ? Number(process.env.RANDOM_SEED)
  : RUNS
    ? (Date.now() ^ (Math.random() * 0x7fffffff)) | 0
    : 20261019;
if (RUNS) console.log(`random.test: seed ${SEED}, ${RUNS} sessions`);
/** How long gremlins run on each screen: 30 seconds in a long run, a short taste in `pnpm test`. */
const GREMLINS_MS = RUNS ? 30_000 : 5_000;

const ROOT = join(import.meta.dirname, "..");
const GREMLINS = join(
  createRequire(import.meta.url).resolve("gremlins.js/package.json"),
  "../dist/gremlins.min.js",
);
const GREMLINS_SOURCE = readFileSync(GREMLINS, "utf8");
const work = mkdtempSync(join(tmpdir(), "pompom-random-test-"));
const vault = join(work, "vault");
cpSync(join(ROOT, "fixtures/sample-vault"), vault, { recursive: true, verbatimSymlinks: true });

let server: RunningServer;
let browser: Browser;
let context: BrowserContext;
const keychain = { get: async () => null, set: async () => {}, delete: async () => false };

beforeAll(async () => {
  execFileSync("pnpm", ["--filter", "@pompom/web", "build"], { cwd: ROOT, stdio: "ignore" });
  server = await startServer({
    vault,
    cacheDir: join(work, "cache"),
    port: 0,
    webRoot: join(ROOT, "apps/web/dist"),
    keychain: keychain as unknown as Keychain,
    notifyMac: async () => {},
    remindEvery: 3_600_000,
  });
  while (!server.host.status.lastSync) await new Promise((r) => setTimeout(r, 50));
  browser = await chromium.launch();
  context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  // Nothing leaves this computer, whatever gremlins click.
  const own = new URL(server.url).host;
  await context.route(
    (url) => url.host !== own && url.protocol !== "data:" && url.protocol !== "blob:",
    (route) => route.abort(),
  );
  await context.addInitScript(() => {
    try {
      localStorage.removeItem("pompom.mode");
      localStorage.setItem("pompom.left.open", "0");
    } catch {
      // A page with no storage: nothing to clear.
    }
  });
  const first = await context.newPage();
  await first.goto(server.signInUrl());
  await first.close();
}, 120_000);
afterAll(async () => {
  await browser?.close();
  await closeAndWait(server);
  rmSync(work, { recursive: true, force: true });
}, 60_000);

interface Watched {
  page: Page;
  problems: string[];
  /** Requests Pompom refused (4xx): its own refusals, said apart from errors. */
  refused: string[];
}
async function watched(): Promise<Watched> {
  const page = await context.newPage();
  const w: Watched = { page, problems: [], refused: [] };
  page.on("console", (m) => {
    if (m.type() !== "error") return;
    // The browser's own line for a refused request; the response below says which.
    if (/^Failed to load resource: the server responded with a status of 4\d\d/.test(m.text()))
      return;
    w.problems.push(`console: ${m.text()}`);
  });
  page.on("pageerror", (e) =>
    w.problems.push(`error: ${(e.stack ?? e.message).split("\n").slice(0, 3).join(" | ")}`),
  );
  page.on("response", (r) => {
    if (r.status() >= 500) w.problems.push(`status ${r.status()}: ${r.url()}`);
    else if (r.status() >= 400) w.refused.push(`${r.status()} ${new URL(r.url()).pathname}`);
  });
  return w;
}

const disk = (path: string) =>
  existsSync(join(vault, path)) ? readFileSync(join(vault, path), "utf8") : "";
const hashOf = (path: string) => `#/note/${path.split("/").map(encodeURIComponent).join("/")}`;

/** The editor's text, with the note's own line breaks: what a save writes. */
const editorText = (page: Page) =>
  page.evaluate(() => {
    const v = (
      document.querySelector(".live-editor") as
        | (HTMLElement & {
            liveView?: { state: { doc: { toString(): string }; lineBreak: string } };
          })
        | null
    )?.liveView;
    return v ? v.state.doc.toString().split("\n").join(v.state.lineBreak) : null;
  });

/** Save now, and wait until the file holds what the editor holds; false if it never does. */
async function saved(page: Page, path: string, timeout = 5000): Promise<boolean> {
  await page.keyboard.press("ControlOrMeta+s");
  const until = Date.now() + timeout;
  while (Date.now() < until) {
    const text = await editorText(page);
    if (text !== null && disk(path) === text) return true;
    await page.waitForTimeout(100);
  }
  return false;
}

/**
 * Why the editor's text did not reach the file, said when it fails (gremlins 'a note' on Linux,
 * 30 November 2026): both lengths, where they first differ, the save state shown, the page and
 * the notes on disk with the same name elsewhere (moved, renamed or in the trash).
 */
async function notSaved(page: Page, path: string): Promise<string> {
  const text = (await editorText(page)) ?? "";
  const onDisk = disk(path);
  let at = 0;
  while (at < text.length && at < onDisk.length && text[at] === onDisk[at]) at++;
  const state = await page
    .evaluate(() => document.querySelector(".live-state")?.className ?? "no save state shown")
    .catch(() => "the page did not answer");
  const name = path.split("/").pop() ?? path;
  const alike = [...files().keys()].filter((p) => p !== path && p.endsWith(name));
  return [
    `exists on disk: ${existsSync(join(vault, path))}; page: ${page.url()}; ${state}`,
    `editor ${text.length} characters, disk ${onDisk.length}; first difference at ${at}`,
    `editor there: ${JSON.stringify(text.slice(Math.max(0, at - 40), at + 80))}`,
    `disk there:   ${JSON.stringify(onDisk.slice(Math.max(0, at - 40), at + 80))}`,
    `same name elsewhere: ${alike.join(", ") || "none"}`,
  ].join("\n");
}

/** Open a note just written, and wait until the editor holds it. */
async function openNote(page: Page, path: string, text: string) {
  writeFileSync(join(vault, path), text);
  await server.host.syncFiles([path]);
  await page.goto("about:blank");
  await page.goto(`${server.url}/${hashOf(path)}`);
  await expect.poll(() => editorText(page), { timeout: 10_000 }).toBe(text);
}

// ---------------------------------------------------------------------------------------------
// 1. Keyboard sessions.

/** A note with a paragraph, a list, tasks, numbers and Chinese: room for every key to matter. */
const ORIGINAL = [
  "# Gripper notes",
  "",
  "The gripper slipped on the dusty table.",
  "",
  "- Pads to try",
  "\t- silicone, the stock ones",
  "- [ ] Call the supplier",
  "- [x] Order M3 screws",
  "",
  "1. Take the pads off",
  "2. Clean them",
  "",
  "抓取失败的原因是桌面太滑。用 rubber pads 之后好多了。",
  "",
].join("\n");

const key = fc.constantFrom(
  "Enter",
  "Backspace",
  "Delete",
  "Tab",
  "Shift+Tab",
  "ArrowLeft",
  "ArrowRight",
  "ArrowUp",
  "ArrowDown",
  "Home",
  "End",
  "Shift+ArrowLeft",
  "Shift+ArrowRight",
  "Shift+ArrowUp",
  "Shift+ArrowDown",
  "Shift+Home",
  "Shift+End",
  "ControlOrMeta+a",
  // Moving a block up and down, as people do while tidying a list.
  "Alt+Shift+ArrowUp",
  "Alt+Shift+ArrowDown",
);
const keyAction = fc.oneof(
  {
    weight: 4,
    arbitrary: fc.record({
      kind: fc.constant("type" as const),
      text: fc.constantFrom("robot ", "the arm", "a", " ", "2.4 N", "x"),
    }),
  },
  {
    weight: 2,
    arbitrary: fc.record({
      kind: fc.constant("chinese" as const),
      word: fc.constantFrom(
        ["lvcha", "绿茶"],
        ["jiqiren", "机器人"],
        ["shijie", "世界"],
        ["hao", "好。"],
      ),
    }),
  },
  { weight: 5, arbitrary: fc.record({ kind: fc.constant("key" as const), key }) },
  fc.record({ kind: fc.constant("undo" as const) }),
  fc.record({ kind: fc.constant("redo" as const) }),
  fc.record({ kind: fc.constant("link" as const), text: fc.constantFrom("Wor", "机器", "") }),
  fc.record({ kind: fc.constant("task" as const) }),
  fc.record({
    kind: fc.constant("paste" as const),
    text: fc.constantFrom(
      "plain words pasted",
      "two\nlines",
      "- [ ] a pasted task\n- [ ] and another",
      "## A pasted heading\n\nWith **bold** and [[World models]].",
      "粘贴的中文",
    ),
  }),
);
type KeyAction = typeof keyAction extends fc.Arbitrary<infer A> ? A : never;

/** Compose Chinese as an input method does: the pinyin grows, then the characters are chosen. */
async function compose(page: Page, pinyin: string, chosen: string) {
  const cdp = await page.context().newCDPSession(page);
  for (let i = 1; i <= pinyin.length; i++)
    await cdp.send("Input.imeSetComposition", {
      text: pinyin.slice(0, i),
      selectionStart: i,
      selectionEnd: i,
    });
  await cdp.send("Input.insertText", { text: chosen });
  await cdp.detach();
}

async function act(page: Page, a: KeyAction) {
  switch (a.kind) {
    case "type":
      return page.keyboard.type(a.text);
    case "chinese":
      return compose(page, a.word[0], a.word[1]);
    case "key":
      return page.keyboard.press(a.key);
    case "undo":
      return page.keyboard.press("ControlOrMeta+z");
    case "redo":
      return page.keyboard.press(REDO);
    case "link":
      return page.keyboard.type(`[[${a.text}`);
    case "task":
      return page.keyboard.press("ControlOrMeta+Enter");
    case "paste":
      return page.evaluate((text) => {
        const data = new DataTransfer();
        data.setData("text/plain", text);
        document.activeElement?.dispatchEvent(
          new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }),
        );
      }, a.text);
  }
}

let session = 0;
/** One session: the keys on a fresh note, then the rules. A broken rule throws, so it shrinks. */
async function runSession(actions: KeyAction[]) {
  const path = `Random session ${++session}.md`;
  const w = await watched();
  try {
    await openNote(w.page, path, ORIGINAL);
    await w.page.locator(".live-editor .cm-content").click();
    for (const a of actions) await act(w.page, a);
    // Whatever menu the keys left open, the words are what is checked.
    const written = await editorText(w.page);
    if (!(await saved(w.page, path)))
      throw new Error(
        `the file does not hold the editor's text after a save:\n${JSON.stringify(disk(path))}\n${JSON.stringify(written)}`,
      );
    // Cmd-Z back to the start gives the original, and the save writes its bytes.
    let back = false;
    for (let i = 0; i < actions.length * 3 + 20 && !back; i++) {
      await w.page.keyboard.press("ControlOrMeta+z");
      back = (await editorText(w.page)) === ORIGINAL;
    }
    if (!back)
      throw new Error(
        `Cmd-Z never came back to the start: ${JSON.stringify(await editorText(w.page))}`,
      );
    if (
      !(await saved(w.page, path)) ||
      !readFileSync(join(vault, path)).equals(Buffer.from(ORIGINAL))
    )
      throw new Error(`after Cmd-Z to the start the file is ${JSON.stringify(disk(path))}`);
    if (w.problems.length) throw new Error(`errors on the page: ${w.problems.join("\n")}`);
  } finally {
    await w.page.close();
  }
}

describe("random keyboard sessions on a note", () => {
  test("the file holds the editor's text, Cmd-Z gives back the original bytes, no errors", {
    timeout: RUNS ? 0 : 90_000,
  }, async () => {
    await fc.assert(
      fc.asyncProperty(fc.array(keyAction, { minLength: 10, maxLength: 60 }), runSession),
      {
        seed: SEED,
        numRuns: RUNS || 3,
        ...(process.env.RANDOM_PATH ? { path: process.env.RANDOM_PATH } : {}),
        ...(RUNS ? {} : { endOnFailure: true }),
      },
    );
  });
});

// ---------------------------------------------------------------------------------------------
// 2. Gremlins.

/** Every file in the vault, hidden folders (the trash) included, by path. */
function files(): Map<string, Buffer> {
  const out = new Map<string, Buffer>();
  const walk = (d: string) => {
    for (const e of readdirSync(d, { withFileTypes: true })) {
      const p = join(d, e.name);
      if (e.isDirectory()) {
        if (e.name !== ".git") walk(p);
      } else if (e.isFile()) out.set(relative(vault, p).split("\\").join("/"), readFileSync(p));
    }
  };
  walk(vault);
  return out;
}

/** A note's words outside links, which a rename may rewrite. */
const wordsOf = (text: string) =>
  text.replace(/\[\[[^\]\n]*\]\]/g, " ").match(/[\p{L}\p{N}]+/gu) ?? [];

const isNote = (path: string) => /\.md$/i.test(path) && !path.startsWith(".");

/** The note a screen's address shows in an editor, if any. */
function noteIn(url: string): string | null {
  const hash = new URL(url).hash;
  const note = /^#\/note\/(.+?)(?:[?#]|$)/.exec(hash);
  if (note?.[1]) return note[1].split("/").map(decodeURIComponent).join("/");
  const day = /^#\/(?:day\/(\d{4}-\d{2}-\d{2}))?(?:[?]|$)/.exec(hash);
  if (day) return `Daily/${day[1] ?? localDay()}.md`;
  return null;
}

/**
 * Today on this computer's clock, as Today's daily note is named: not the UTC date, which is
 * another day for an hour or more around midnight away from London (the cloud Mac is in Paris).
 */
function localDay(): string {
  const d = new Date();
  const two = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`;
}

/** The parts of gremlins.js used here, as its bundle puts them on the page. */
type Make = (o?: Record<string, unknown>) => unknown;
interface Gremlins {
  createHorde(o: Record<string, unknown>): { unleash(): Promise<void>; stop(): void };
  Chance: new (seed: number) => unknown;
  species: Record<"clicker" | "toucher" | "formFiller" | "scroller" | "typer", Make>;
  mogwais: Record<"alert", Make>;
  strategies: Record<"distribution", Make>;
}

const TIMED_OUT = Symbol("timed out");
/** A page's answer, or TIMED_OUT if it gives none in 10 seconds. */
const answers = <T>(p: Promise<T>): Promise<T | typeof TIMED_OUT> =>
  Promise.race([p, new Promise<typeof TIMED_OUT>((r) => setTimeout(() => r(TIMED_OUT), 10_000))]);

const OUTSIDE =
  /\/api\/(notifier\/install|notifications\/settings|service\/|file\/reveal|import\/|ask)/;

const SCREENS: [string, string][] = [
  ["Today", "#/"],
  ["a note", hashOf("World models.md")],
  ["the Graph", "#/graph"],
  ["Settings", "#/settings"],
];

// Faults random testing found, each fixed on main by 19 October 2026 and held fixed here.
describe("faults random testing found, kept fixed", () => {
  // Fixed in 48adb7e. Found by gremlins.js (seed 20261019, 19 October 2026): a keydown event with no `key`
  // throws "Cannot read properties of undefined (reading 'length')" in the keys of a note at rest
  // (`apps/web/src/live/restKey.ts` line 51, `e.key.length`), on Today and on a note. gremlins'
  // typer sends such events; so, it is said, does Chrome's autofill, a plain keydown Event.
  test("a keydown event without a key raises no page error on a note", async () => {
    const w = await watched();
    try {
      await openNote(w.page, "Keydown without a key.md", "Some words.\n");
      await w.page.evaluate(() =>
        document.body.dispatchEvent(new Event("keydown", { bubbles: true })),
      );
      await w.page.waitForTimeout(300);
      expect(w.problems).toEqual([]);
    } finally {
      await w.page.close();
    }
  });
  // Fixed in 48adb7e. Found by gremlins.js on a note (19 October 2026), narrowed by hand: Backspace at the
  // start of a note's first line reaches into its properties, which are hidden while writing. The
  // first press takes the blank line after them; the second joins the first line to their closing
  // `---`, so the note has no properties any more: `tags: [research]`, its alias and its id are
  // gone from what Pompom reads (the Private rule, cautious, then counts the note as unknown).
  // Nothing on screen shows it. Steps: open the note below, click in it, Cmd-Home, Backspace,
  // Backspace, save.
  test("Backspace at the top of a note never reaches its hidden properties", async () => {
    const w = await watched();
    const text =
      "---\nid: rl6gh2\naliases: [RL]\ntags: [research]\n---\n\n# Reinforcement learning\n\nLearning by trial.\n";
    try {
      await openNote(w.page, "Backspace at the top.md", text);
      await w.page.locator(".live-editor .cm-content").click();
      await w.page.keyboard.press("ControlOrMeta+Home");
      await w.page.keyboard.press("Backspace");
      await w.page.keyboard.press("Backspace");
      expect(await saved(w.page, "Backspace at the top.md")).toBe(true);
      const now = disk("Backspace at the top.md");
      expect(now).toContain("Learning by trial.");
      expect(now.startsWith("---\nid: rl6gh2\naliases: [RL]\ntags: [research]\n---\n")).toBe(true);
      expect(parseNote("Backspace at the top.md", now).tags).toEqual(["research"]);
    } finally {
      await w.page.close();
    }
  });
});

describe("gremlins on every screen", () => {
  for (const [name, hash] of SCREENS)
    test(`${name}: no errors, every note still reads, no words lost from notes gremlins never opened`, {
      timeout: GREMLINS_MS + 60_000,
    }, async () => {
      const before = files();
      const w = await watched();
      // Every note the page showed in an editor while the gremlins ran: their words may go.
      const opened = new Set<string>();
      w.page.on("framenavigated", (f) => {
        if (f === w.page.mainFrame()) {
          const n = noteIn(f.url());
          if (n) opened.add(n);
        }
      });
      // What the horde did, said in a long run: the screens it reached and the commands it ran.
      const screens = new Set<string>();
      const commands: string[] = [];
      w.page.on("framenavigated", (f) => {
        if (f === w.page.mainFrame()) screens.add(new URL(f.url()).hash.replace(/\?.*$/, ""));
      });
      w.page.on("request", (r) => {
        if (r.method() === "POST") commands.push(new URL(r.url()).pathname.replace(/^\/api\//, ""));
      });
      // Commands that reach beyond the test's folders (building and opening the Mac's notifier,
      // System Settings, the login service, Finder, a file dialog) are refused, as Pompom refuses.
      await w.page.route(OUTSIDE, (route) =>
        route.fulfill({
          status: 400,
          contentType: "application/json",
          body: JSON.stringify({ error: { code: "refused", message: "Not in a random test." } }),
        }),
      );
      // A page that opens another goes nowhere: popups are closed at once.
      w.page.on("popup", (p) => void p.close());
      try {
        await w.page.goto(`${server.url}/${hash}`);
        await w.page.locator("main, #root > *").first().waitFor();
        await w.page.waitForTimeout(500);
        const unleash = async () => {
          // Evaluated rather than added as a script tag, which Pompom's content policy refuses.
          await w.page.evaluate(GREMLINS_SOURCE);
          await w.page.evaluate((seed) => {
            const g = (window as unknown as { gremlins: Gremlins }).gremlins;
            const quiet = { log() {}, info() {}, warn() {}, error() {} };
            const horde = g.createHorde({
              randomizer: new g.Chance(seed),
              species: [
                g.species.clicker({ showAction: () => {} }),
                // Taps only: gremlins' gestures send touch lists no screen ever sends.
                g.species.toucher({ showAction: () => {}, touchTypes: ["tap", "doubletap"] }),
                g.species.formFiller({ showAction: () => {} }),
                g.species.scroller({ showAction: () => {} }),
                // gremlins' own typer sends keydown events with no key, a fault of its own below
                // (KNOWN): this one sends keys as a keyboard does, so the horde goes on finding others.
                ({ randomizer: random }: { randomizer: { pick<T>(a: T[]): T } }) =>
                  () => {
                    const keys = [
                      "a",
                      "Z",
                      "7",
                      " ",
                      "Enter",
                      "Backspace",
                      "Delete",
                      "Tab",
                      "Escape",
                      "ArrowDown",
                      "ArrowUp",
                      "ArrowLeft",
                      "ArrowRight",
                      "[",
                      "#",
                      "好",
                    ];
                    const key = random.pick(keys);
                    const target = document.activeElement ?? document.body;
                    for (const type of ["keydown", "keyup"])
                      target.dispatchEvent(
                        new KeyboardEvent(type, {
                          key,
                          bubbles: true,
                          cancelable: true,
                          shiftKey: key === "Z",
                        }),
                      );
                  },
              ],
              mogwais: [g.mogwais.alert()],
              strategies: [g.strategies.distribution({ nb: 1_000_000, delay: 10 })],
              logger: quiet,
            });
            (window as unknown as { horde: unknown }).horde = horde;
            horde.unleash().catch(() => {});
          }, SEED);
        };
        // A gremlin may take the page to another document (a file opened in place): it is let
        // loose again there until the time is up.
        const until = Date.now() + GREMLINS_MS;
        await unleash();
        while (Date.now() < until) {
          await w.page.waitForTimeout(250);
          // A page that stops answering is a fault of its own: said, with where it was.
          const loose = await answers(w.page.evaluate(() => "horde" in window)).catch(() => false);
          if (loose === TIMED_OUT) {
            w.problems.push(`the page stopped answering at ${w.page.url()}`);
            break;
          }
          if (!loose && Date.now() < until) {
            await w.page.waitForLoadState().catch(() => {});
            if (new URL(w.page.url()).host !== new URL(server.url).host)
              await w.page.goto(`${server.url}/${hash}`);
            await unleash().catch(() => {});
          }
        }
        await answers(
          w.page.evaluate(() => (window as unknown as { horde?: { stop(): void } }).horde?.stop()),
        ).catch(() => {});
        await w.page.waitForTimeout(500);
        const n = noteIn(w.page.url());
        if (n) opened.add(n);
        expect(w.problems.filter((p) => p.startsWith("the page stopped"))).toEqual([]);
        // What the editor holds reaches the file.
        if (n && (await editorText(w.page)) !== null) {
          const ok = await saved(w.page, n, 10_000);
          const why = ok ? "" : `\n${await notSaved(w.page, n)}`;
          expect(ok, `${n} holds the editor's text${why}`).toBe(true);
        }
        expect(w.problems).toEqual([]);
      } finally {
        await w.page.close();
      }
      const after = files();
      // Every note still reads as text, and its properties still parse if they did.
      for (const [path, bytes] of after) {
        if (!isNote(path) && !path.startsWith(".trash/")) continue;
        if (!/\.md$/i.test(path)) continue;
        const text = bytes.toString("utf8");
        expect(Buffer.from(text, "utf8").equals(bytes), `${path} is still UTF-8`).toBe(true);
        const was = before.get(path);
        // In a note gremlins had open, keys may have reached its properties: a known fault (the
        // Backspace test above), or a gremlin editing them where they are shown. Said, not failed.
        const broken = was && !parseNote(path, was.toString("utf8")).propertyError;
        if (broken && opened.has(path)) {
          if (RUNS && parseNote(path, text).propertyError)
            console.log(`${name}: the properties of ${path}, open, no longer parse (KNOWN)`);
        } else if (broken)
          expect(
            parseNote(path, text).propertyError,
            `${path} still parses (opened: ${[...opened].join(", ")})\nwas: ${JSON.stringify(was.toString("utf8").slice(0, 400))}\nnow: ${JSON.stringify(text.slice(0, 400))}`,
          ).toBeUndefined();
      }
      // No words lost from a note gremlins never had open: each is still somewhere in the vault,
      // moved, renamed or in the trash.
      const everywhere = new Map<string, number>();
      for (const [path, bytes] of after)
        if (/\.md$/i.test(path))
          for (const word of wordsOf(bytes.toString("utf8")))
            everywhere.set(word, (everywhere.get(word) ?? 0) + 1);
      const needed = new Map<string, number>();
      for (const [path, bytes] of before)
        if (isNote(path) && !opened.has(path))
          for (const word of wordsOf(bytes.toString("utf8")))
            needed.set(word, (needed.get(word) ?? 0) + 1);
      const lost = [...needed]
        .filter(([word, n]) => (everywhere.get(word) ?? 0) < n)
        .map(([word]) => word);
      expect(lost, `words lost; notes opened: ${[...opened].join(", ")}`).toEqual([]);
      if (RUNS)
        console.log(
          `${name}: opened ${[...opened].join(", ") || "no note"}; screens ${[...screens].join(" ")}; ran ${[...new Set(commands)].join(", ")}; ${[...after].filter(([p, b]) => !before.get(p)?.equals(b)).length} files changed; refused ${w.refused.join(", ") || "none"}`,
        );
    });
});
