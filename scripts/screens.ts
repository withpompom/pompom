// The screens set: every screen, and every note of the rendering test set in Reading and Live
// Preview, light and dark, wide and narrow, as pictures in design/screens/out/. It works on a
// temporary copy of the sample vault with the rendering test set laid over it, a fixed clock and no
// motion, so two runs on the same build draw the same pictures. No call leaves this Mac: the model is
// a stand-in and the browser may only reach this server. See design/screens/README.md.
//
//   pnpm screens                 everything
//   pnpm screens essay chinese   only pictures whose names start with one of these words
//   pnpm screens --baseline      everything, then copies the chosen baselines to design/screens/
//   pnpm screens --axe           also runs axe on every picture, into design/screens/out/axe.json
//
// A whole run (no names) is also kept in design/screens/history/<commit>/, for pnpm screens:changes.
import {
  copyFileSync,
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { COMMANDS, type Keychain, type ModelTransport } from "@pompom/core";
import type { RunningServer } from "@pompom/server";
import { paperPdf } from "@pompom/testkit";
import type { Browser, BrowserContext, Page } from "playwright";
import { layRenderingVault } from "./rendering-vault.ts";
import { BASELINE } from "./screens-baseline.ts";
import { keepRun, runLabel } from "./screens-history.ts";

const ROOT = join(import.meta.dirname, "..");

/** A report standing in for one read from a real vault, for the Move in pictures. */
const MOVEIN_REPORT = {
  from: "obsidian",
  source: "Obsidian vault, 18 October 2026",
  counts: {
    notes: 4210,
    daily: 612,
    files: 388,
    folders: 41,
    private: 0,
    linksRewritten: 37,
    tasksWithDates: 12,
  },
  tree: [],
  needs: {
    dayClashes: [{ day: "2026-10-01", kept: "Daily/2026-10-01 2.md" }],
    missingLinks: [{ note: "Plan.md", link: "Later" }],
    existingLinks: [{ note: "Inbox/Ideas.md", link: "Taxes", now: null, after: "Tax.md" }],
    unclearLinks: [],
    looksPrivate: { folders: ["Journal", "Health"], tags: ["diary"], wordMatches: 23 },
    tooLarge: [],
    otherDays: [{ note: "Journal/Week 41.md", day: "2026-10-05" }],
    screenshotMarked: [],
  },
  notCarried: [{ why: "Obsidian's trash (14 files)", paths: [".trash"], count: 1 }],
  renamed: [{ from: "CON.md", to: "_CON.md", why: "portable" }],
  inert: [{ from: "AGENTS.md", to: "AGENTS (from Obsidian).md" }],
  bytes: 412 * 1024 * 1024,
  token: "t",
  space: { needed: 1000, free: 10_000_000 },
};
// The stand-in must still be what `import` answers: a field the screen reads and the stand-in lacks
// crashes the panel, and the run then waits 30 s for a button that never comes (settings-movein,
// broken from 7 November 2026 until 3 December by `needs.screenshotMarked`).
const importCommand = COMMANDS.find((c) => c.name === "import");
if (!importCommand) throw new Error("screens: no import command to check MOVEIN_REPORT against");
importCommand.output.parse(MOVEIN_REPORT);
const OUT = join(ROOT, "design/screens/out");
// A short, neutral folder: the screens are published, and macOS's own temporary folder
// (/private/var/folders/<id>/T) names this account in every path a screen shows (3 December 2026).
const work = mkdtempSync(join(process.platform === "win32" ? tmpdir() : "/tmp", "pompom-screens-"));
// What Pompom keeps per machine stays in this throwaway folder, never in Application Support.
process.env.POMPOM_HOME = join(work, "home");
process.env.POMPOM_CACHE = join(work, "cache-root");
// A picture stands in for the system's dialogs; one it misses is refused, never shown on screen.
process.env.POMPOM_NO_DIALOGS = "1";
// Grants too, through the server's own core: the variable is for the test runner alone
// (grants.ts), and the server is told the folder when it starts (serve, below).
const grants = join(work, "home", "grants");
const { startServer } = await import("@pompom/server");
const { chromium } = await import("playwright");

/** The fixed clock: Friday 9 October 2026, 10:00 in this Mac's time zone. */
const NOW = new Date(2026, 9, 9, 10, 0, 0).getTime();
/** Every file in the vault was last changed the evening before, so "edited" reads the same. */
const MTIME = new Date(2026, 9, 8, 18, 0, 0);
const THEMES = ["light", "dark"] as const;
const WIDTHS = [1280, 390] as const;
const HEIGHT: Record<number, number> = { 1280: 900, 390: 844 };
/** Cmd on a Mac, Ctrl elsewhere: Pompom's chords follow the system it runs on. */
const MOD = process.platform === "darwin" ? "Meta" : "Control";
const baseline = process.argv.includes("--baseline");
const axe = process.argv.includes("--axe");
const only = process.argv.slice(2).filter((a) => a !== "--baseline" && a !== "--axe");
/** WCAG 2.2 A and AA, as axe tags its rules (each version's own tags, since 2.2 adds to 2.1 and 2.0). */
const AXE_TAGS = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22a", "wcag22aa"];
/**
 * What axe found, per picture: each rule's id, impact and number of nodes. No page text, no HTML
 * and no selectors (a selector can carry a note's words, in an id or an address).
 */
const axeFound: Record<string, { rule: string; impact: string | null; nodes: number }[]> = {};
const AxeBuilder = axe ? (await import("@axe-core/playwright")).AxeBuilder : undefined;
const wanted = (name: string) => !only.length || only.some((w) => name.startsWith(w));

const secrets = new Map<string, string>([
  ["provider.anthropic", ["sk-ant", "SCREENSKEYabcdefghijklmnopqrstuvwxyz"].join("-")],
]);
const keychain = {
  get: async (a: string) => secrets.get(a) ?? null,
  set: async (a: string, v: string) => void secrets.set(a, v),
  delete: async (a: string) => secrets.delete(a),
};
/** The model stand-in: Ask shows an answer without any call leaving this Mac. */
const model: ModelTransport = {
  async send({ purpose }) {
    const text =
      purpose === "ask.searches"
        ? "world model\nlearned simulator"
        : purpose === "ask.answer"
          ? "A world model is a simulator learned from experience instead of written by hand [1]. Planners search inside it, so its errors compound over long horizons [2]."
          : "OK";
    return { text, tokensIn: 120, tokensOut: 40, stop: "finished" };
  },
};

function touchAll(dir: string) {
  for (const n of readdirSync(dir)) {
    const p = join(dir, n);
    const s = lstatSync(p);
    if (s.isSymbolicLink()) continue;
    if (s.isDirectory()) touchAll(p);
    utimesSync(p, MTIME, MTIME);
  }
}

/** Stops transitions and animations at their end, and hides the caret. */
const STILL = `*, *::before, *::after {
  transition-duration: 0s !important; transition-delay: 0s !important;
  animation-duration: 0s !important; animation-delay: 0s !important;
  animation-iteration-count: 1 !important; caret-color: transparent !important;
  scroll-behavior: auto !important; }`;

/**
 * A server on a fresh copy of the vaults, so every theme and width starts from the same state:
 * what one run's visits leave behind (history checkpoints, reminders answered) never shows in the next.
 */
async function serve(n: number) {
  // Each run's own home: every copy of the vault has the same id, and captures (kept outside the
  // vault, by its id) refuse a second vault with it.
  process.env.POMPOM_HOME = join(work, `home-${n}`);
  const vault = join(work, `vault-${n}`);
  cpSync(join(ROOT, "fixtures/sample-vault"), vault, { recursive: true, verbatimSymlinks: true });
  const notes = layRenderingVault(vault);
  touchAll(vault);
  const server = await startServer({
    vault,
    cacheDir: join(work, `cache-${n}`),
    port: 0,
    webRoot: join(ROOT, "apps/web/dist"),
    keychain: keychain as unknown as Keychain,
    transport: model,
    now: () => NOW,
    notifyMac: async () => {},
    notifierProgram: join(work, "no-notifier"),
    scriptGrantsDir: grants,
    log: () => {},
  });
  while (!server.host.status.lastSync) await new Promise((r) => setTimeout(r, 50));
  // Any Markdown file: a folder and a file opened from outside the vault, for Settings and its page.
  await openOutside(vault);
  // The reminders due by the fixed clock come now, before any picture, not halfway through.
  await server.remindNow();
  await rememberOpens(join(work, `cache-${n}`), vault);
  return { server, notes };
}

/**
 * At hand's record (docs/at-hand-plan.md, section 3) as a week of reading leaves it, so the bar,
 * the Files column's group and Often next have something to show by the fixed clock.
 */
async function rememberOpens(cacheDir: string, vault: string) {
  const { OpenRecord } = await import("../packages/core/src/athand/record.ts");
  const r = OpenRecord.open(cacheDir, vault);
  if (!r) return;
  const HOUR = 3_600_000;
  try {
    const opens: [string, number, string][] = [];
    // Most days this week: World models, then Diffusion policies next, in one tab.
    for (let d = 1; d <= 5; d++) {
      opens.push(["World models.md", NOW - d * 24 * HOUR, `screens-tab-${d}0000`]);
      opens.push(["Diffusion policies.md", NOW - d * 24 * HOUR + 120_000, `screens-tab-${d}0000`]);
    }
    for (const h of [1, 2, 3])
      opens.push(["Sim-to-real transfer.md", NOW - h * HOUR, "screens-tab-90000"]);
    opens.push(["机器人.md", NOW - 5 * HOUR, "screens-tab-90001"]);
    opens.push(["Reading list.md", NOW - 26 * HOUR, "screens-tab-90002"]);
    opens.push(["Transformer.md", NOW - 50 * HOUR, "screens-tab-90003"]);
    opens.sort((a, b) => a[1] - b[1]);
    for (const [path, at, tab] of opens) r.record({ kind: "note", path, at, tab });
    r.record({ kind: "folder", path: "Projects", at: NOW - 4 * HOUR, tab: "screens-tab-90004" });
  } finally {
    r.close();
  }
}

/** The opened folder's grant, for the opened page's picture. */
let outsideGrant = "";
async function openOutside(vault: string) {
  const { Vault } = await import("../packages/core/src/vault/vault.ts");
  const { readSettings } = await import("../packages/core/src/vault/settings.ts");
  const { makeGrant } = await import("../packages/core/src/opened/grants.ts");
  const id = readSettings(new Vault(vault)).settings.id as string;
  const outside = join(work, "Projects", "Field guide");
  mkdirSync(join(outside, "docs"), { recursive: true });
  writeFileSync(
    join(outside, "README.md"),
    "# Field guide\n\nNotes for the spring walks, kept beside the maps.\n",
  );
  writeFileSync(
    join(outside, "docs", "Birds.md"),
    "# Birds\n\nBlackcaps arrive in April; listen for the song before you see them.\n\n- Chiffchaff\n- Willow warbler\n- Blackcap\n",
  );
  mkdirSync(join(outside, "docs", "Spring walks"), { recursive: true });
  writeFileSync(
    join(outside, "docs", "Spring walks", "Hedgerows.md"),
    "# Hedgerows\n\nHawthorn first, then blackthorn.\n",
  );
  const loose = join(work, "Desktop", "Shopping.md");
  mkdirSync(join(work, "Desktop"), { recursive: true });
  writeFileSync(loose, "# Shopping\n\n- Bread\n- Tea\n");
  const { realpathSync } = await import("node:fs");
  outsideGrant = makeGrant(id, { kind: "folder", path: realpathSync(outside), by: "cli" }, NOW)
    .grant.id;
  makeGrant(id, { kind: "file", path: realpathSync(loose), by: "finder" }, NOW - 3_600_000);
}

let server: RunningServer | undefined;
let browser: Browser | undefined;
let taken = 0;
try {
  rmSync(OUT, { recursive: true, force: true });
  mkdirSync(OUT, { recursive: true });
  browser = await chromium.launch();
  let run = 0;
  for (const theme of THEMES)
    for (const width of WIDTHS) {
      const served = await serve(run++);
      server = served.server;
      const context = await setUp(browser, theme, width);
      const page = await context.newPage();
      await page.goto(server.signInUrl());
      await page.waitForURL((u) => !u.pathname.startsWith("/signin"));
      await screens(page, theme, width);
      for (const n of served.notes) await note(page, n, theme, width);
      await context.close();
      await server.close();
      server = undefined;
    }
  process.stdout.write(`${taken} pictures in ${OUT}\n`);
  if (axe) reportAxe();
  if (baseline) {
    for (const f of BASELINE) copyFileSync(join(OUT, f), join(OUT, "..", f));
    process.stdout.write(`${BASELINE.length} baselines copied to design/screens/\n`);
  }
  // Keeping the run is a convenience: if git or the copy fails, the pictures still stand.
  if (!only.length)
    try {
      const kept = keepRun(join(ROOT, "design/screens/history"), OUT, runLabel(ROOT));
      process.stdout.write(`kept in ${kept}\n`);
    } catch (e) {
      process.stderr.write(
        `The run was not kept for pnpm screens:changes: ${(e as Error).message.split("\n")[0]}\n`,
      );
    }
} finally {
  await browser?.close();
  await server?.close();
  try {
    // Said, so a run shows its grants stayed in its own folder.
    const kept = existsSync(grants) ? readdirSync(grants).length : 0;
    process.stdout.write(`${kept} grant files kept in the run's own folder\n`);
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

/** The server now running. */
function here() {
  return (server as RunningServer).url;
}

async function setUp(browser: Browser, theme: string, width: number): Promise<BrowserContext> {
  const context = await browser.newContext({
    viewport: { width, height: HEIGHT[width] as number },
    deviceScaleFactor: 1,
    colorScheme: theme as "light" | "dark",
    reducedMotion: "reduce",
    locale: "en-GB",
  });
  await context.clock.setFixedTime(NOW);
  // Only this server: a picture from the web in a clipped note stays unloaded, as it would offline.
  await context.route(
    (u) => !u.href.startsWith(here()),
    (r) => r.abort(),
  );
  // A string, as in settle(): the theme before the first paint, and the stillness style.
  await context.addInitScript(`(() => {
    try { localStorage.setItem("pompom.theme", ${JSON.stringify(theme)}); } catch {}
    document.documentElement.dataset.theme = ${JSON.stringify(theme)};
    const s = document.createElement("style");
    s.textContent = ${JSON.stringify(STILL)};
    if (document.head) document.head.append(s);
    else document.addEventListener("DOMContentLoaded", () => document.head.append(s));
  })()`);
  return context;
}

/** Wait for what makes a picture differ: fonts, pictures, diagrams, then a settled frame. */
async function settle(page: Page) {
  // A string, so the bundler's helpers for named functions never reach the page. Date is fixed
  // there, so the wait counts rounds instead of reading the clock: at most about 8 seconds.
  await page.evaluate(`(async () => {
    await document.fonts.ready;
    for (let i = 0; i < 400; i++) {
      const busy =
        document.querySelector("pre.mermaid:not([data-processed])") !== null ||
        [...document.images].some((img) => !img.complete);
      if (!busy) break;
      await new Promise((r) => setTimeout(r, 20));
    }
    await document.fonts.ready;
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
  })()`);
  await page.waitForTimeout(150);
}

async function shoot(page: Page, name: string, mode: string, theme: string, width: number) {
  const file = `${name}-${mode}-${theme}-${width}.png`;
  await settle(page);
  // The theme again, in case the page set its own as it loaded.
  await page.evaluate((t) => {
    document.documentElement.dataset.theme = t;
  }, theme);
  // The editor draws only the lines in the window, so for a whole page the window is made as tall
  // as the page, until the page stops growing. An open panel covers only the window, so it is
  // pictured as the window shows it.
  const full = mode !== "panel";
  const view = page.viewportSize() as { width: number; height: number };
  if (full)
    for (let i = 0, last = 0; i < 6; i++) {
      const height = (await page.evaluate("document.scrollingElement.scrollHeight")) as number;
      if (height === last) break;
      last = height;
      await page.setViewportSize({ width, height: Math.max(height, view.height) });
      await settle(page);
    }
  await page.screenshot({
    path: join(OUT, file),
    fullPage: full,
    animations: "disabled",
    caret: "hide",
    // The history list shows when each commit was made, by the real clock git keeps.
    mask: [page.locator(".history-when")],
    maskColor: theme === "dark" ? "#3a3a3a" : "#e4e4e4",
  });
  if (AxeBuilder) {
    // On the page as pictured, before the window goes back to its size.
    const r = await new AxeBuilder({ page }).withTags(AXE_TAGS).analyze();
    axeFound[file] = r.violations.map((v) => ({
      rule: v.id,
      impact: v.impact ?? null,
      nodes: v.nodes.length,
    }));
  }
  if (full) await page.setViewportSize(view);
  taken++;
  process.stdout.write(`  ${file}\n`);
}

/** Writes axe.json and prints, per rule, how many pictures and nodes break it. It fails nothing. */
function reportAxe() {
  writeFileSync(join(OUT, "axe.json"), `${JSON.stringify(axeFound, null, 2)}\n`);
  const rules = new Map<string, { impact: string | null; pictures: number; nodes: number }>();
  for (const found of Object.values(axeFound))
    for (const f of found) {
      const r = rules.get(f.rule) ?? { impact: f.impact, pictures: 0, nodes: 0 };
      r.pictures++;
      r.nodes += f.nodes;
      rules.set(f.rule, r);
    }
  process.stdout.write(`axe, WCAG 2.2 A and AA, ${Object.keys(axeFound).length} pictures:\n`);
  if (!rules.size) process.stdout.write("  nothing found\n");
  for (const [rule, r] of [...rules].sort((a, b) => b[1].nodes - a[1].nodes))
    process.stdout.write(
      `  ${rule} (${r.impact ?? "no impact"}): ${r.nodes} nodes in ${r.pictures} pictures\n`,
    );
}

/** A fresh page load each time, so nothing open on one screen (the command bar) stays for the next. */
async function go(page: Page, hash: string) {
  await page.goto("about:blank");
  await page.goto(`${here()}/${hash}`);
}
function openNote(page: Page, path: string) {
  return go(page, `#/note/${path.split("/").map(encodeURIComponent).join("/")}`);
}

async function screens(page: Page, theme: string, width: number) {
  const s = async (name: string, show: () => Promise<void>, mode = "screen") => {
    if (!wanted(name)) return;
    await show();
    // No field keeps focus, so no ring or caret depends on timing.
    await shoot(page, name, mode, theme, width);
  };
  await s("today", async () => {
    await go(page, "#/");
    await page.locator(".day-heading").waitFor();
    await blur(page);
  });
  // Windows on plain HTTP after a background update (docs/windows-https-plan.md, section 4):
  // the offer stood in for, since this Mac has nothing to offer.
  await s("today-safe-address", async () => {
    await page.route("**/api/https/offer", (r) =>
      r.fulfill({ json: { offer: "offer", today: true } }),
    );
    await go(page, "#/");
    // Where the page is too narrow for the rail beside the note (Rail.tsx), the card is in the
    // folded rail: its strip opens the drawer, as a person would, so the card is in the picture.
    await page.locator(".safe-address").waitFor({ state: "attached" });
    const strip = page.locator(".rail-strip");
    if (await strip.isVisible()) await strip.click();
    await page.locator(".safe-address").waitFor();
    await blur(page);
    await page.unroute("**/api/https/offer");
  });
  await s("day", async () => {
    await go(page, "#/day/2026-10-01");
    await page.locator(".day-heading").waitFor();
    await blur(page);
  });
  await s("note", async () => {
    await openNote(page, "World models.md");
    await page.locator(".live-editor .cm-content").waitFor();
    await blur(page);
  });
  // The block cursor at rest (docs/keyboard-plan.md): two blocks down, then one more selected.
  await s(
    "note-keys",
    async () => {
      await openNote(page, "World models.md");
      await page.locator(".live-editor .cm-content").waitFor();
      await toRest(page);
      for (const k of ["ArrowDown", "ArrowDown", "Shift+ArrowDown"]) await page.keyboard.press(k);
    },
    "panel",
  );
  // The block menu at rest, opened by Space on the second block: letters, chords and the footer.
  await s(
    "note-menu",
    async () => {
      await openNote(page, "World models.md");
      await page.locator(".live-editor .cm-content").waitFor();
      await toRest(page);
      for (const k of ["ArrowDown", "ArrowDown", "Space"]) await page.keyboard.press(k);
      await page.locator(".block-menu").waitFor();
    },
    "panel",
  );
  // The selection bar's Turn into and Copy's menu (3 November 2026): a line selected while
  // writing, each menu open in turn.
  for (const [name, button] of [
    ["note-turn-into", "Turn into"],
    ["note-copy-menu", "More ways to copy"],
  ] as const)
    await s(
      name,
      async () => {
        await openNote(page, "World models.md");
        await page.locator(".live-editor .cm-content").waitFor();
        await page
          .locator(".live-editor .cm-line", { hasText: "A world model is a learned simulator" })
          .click({ clickCount: 3 });
        await page.locator(".sel-bar").getByRole("button", { name: button }).click();
        await page.locator(".sel-menu").waitFor();
      },
      "panel",
    );
  // Jump labels, G at rest (docs/keyboard-plan.md, step 5): on every block and link in view.
  await s(
    "note-labels",
    async () => {
      await openNote(page, "World models.md");
      await page.locator(".live-editor .cm-content").waitFor();
      await toRest(page);
      for (const k of ["ArrowDown", "ArrowDown", "g"]) await page.keyboard.press(k);
      await page.locator(".kb-label").first().waitFor();
    },
    "panel",
  );
  // Dim the rest (docs/keyboard-plan.md, step 6): writing in a block, the others faded. Chosen in
  // the note's menu, as a person does, and put back off after the picture.
  if (wanted("note-dim")) {
    const dim = async () => {
      await page.locator(".note-menu-button").click();
      await page.locator('.note-menu-item[data-row="dim-the-rest"]').click();
      await page.waitForTimeout(150);
    };
    await openNote(page, "World models.md");
    await page.locator(".live-editor .cm-content").waitFor();
    await dim();
    await s("note-dim", async () => {
      // Writing in the second paragraph; the fade has its moment to finish.
      const lines = page.locator(".live-editor .cm-content > .cm-line");
      await lines.nth(Math.min(4, (await lines.count()) - 1)).click();
      await page.keyboard.press("End");
      await page.waitForTimeout(450);
    });
    await page.keyboard.press("Escape");
    await dim();
  }
  // Go to a heading, Cmd-Shift-O (or Ctrl-Shift-O): the command bar's panel over the note.
  await s(
    "note-headings",
    async () => {
      await openNote(page, "World models.md");
      await page.locator(".live-editor .cm-content").waitFor();
      await toRest(page);
      await page.keyboard.press("ArrowDown");
      await page.keyboard.press(`${MOD}+Shift+o`);
      await page.locator(".heading-jump .heading-row").first().waitFor();
    },
    "panel",
  );
  await s("graph", async () => {
    await go(page, "#/graph");
    await page.locator(".graph-canvas canvas").first().waitFor();
    // The layout runs in a worker with a seeded start; give it time to finish.
    await page.waitForTimeout(2500);
  });
  await s("settings", async () => {
    await go(page, "#/settings");
    await page.locator("#setting-notifications").waitFor();
  });
  // At hand's switch and Forget (docs/at-hand-plan.md, section 7), with Forget's question open.
  await s("settings-remembered", async () => {
    await go(page, "#/settings/at-hand-remember");
    await page.getByRole("switch", { name: "Remember what you open" }).waitFor();
    await page.getByRole("button", { name: "Clear", exact: true }).click();
    await page.locator(".settings-confirm", { hasText: "cannot be undone" }).waitFor();
    await page.locator("#setting-remembered").scrollIntoViewIfNeeded();
    await blur(page);
  });
  // Search narrowing the page in place, and nothing found (docs/settings-plan.md, section 3).
  // Any Markdown file (docs/markdown-reader-step3-plan.md): Settings' Markdown files section.
  await s("settings-markdown-files", async () => {
    await go(page, "#/settings/opened-grants");
    await page.locator('[data-setting-id="opened-grants"] li').first().waitFor();
    await blur(page);
  });
  // An opened file's page: not in the vault, said where it lives.
  await s("opened", async () => {
    await go(page, `#/opened/${outsideGrant}/docs/Birds.md`);
    await page.locator(".opened-steps").waitFor();
    await blur(page);
  });
  // A folder below an opened folder: its own page, the place line as steps (outside files, step 0).
  await s("opened-subfolder", async () => {
    await go(page, `#/opened/${outsideGrant}/docs/`);
    await page.locator(".opened-files .folder-note").first().waitFor();
    await blur(page);
  });
  // A file shown from Finder while the user writes: the quiet line, with a notice above it.
  await s("show-line", async () => {
    await openNote(page, "Proximity.md");
    await page.locator(".live-editor .cm-content").waitFor();
    await page.evaluate((grant) => {
      window.dispatchEvent(
        new CustomEvent("pompom-notice", { detail: { kind: "left out", count: 3 } }),
      );
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "a" }));
      window.dispatchEvent(
        new CustomEvent("pompom-show", {
          detail: { landing: `#/opened/${grant}/README.md`, name: "README.md" },
        }),
      );
    }, outsideGrant);
    await page.locator(".show-line:not(.is-notice)").waitFor();
    await blur(page);
  });
  await s("settings-search", async () => {
    await go(page, "#/settings");
    await page.locator("#setting-notifications").waitFor();
    await page.getByRole("searchbox", { name: "Find a setting" }).fill("spell");
    await page.locator(".settings-mark").first().waitFor();
  });
  await s("settings-nothing", async () => {
    await go(page, "#/settings");
    await page.locator("#setting-notifications").waitFor();
    await page.getByRole("searchbox", { name: "Find a setting" }).fill("gpu");
    await page.locator(".settings-nothing").waitFor();
  });
  // Needs you: a program asking to connect, stood in for.
  await s("settings-needs", async () => {
    await page.route("**/api/client/list", (r) =>
      r.fulfill({
        json: {
          clients: [
            {
              id: "c1",
              name: "Claude Code",
              scope: "read",
              state: "waiting",
              private: false,
              asked: 1,
            },
          ],
        },
      }),
    );
    // And pompom.yaml with a problem in one setting and one in the whole file.
    await page.route("**/api/settings/show", async (r) => {
      const json = await (await r.fetch()).json();
      // The page may be gone by the time the answer comes; nothing then waits for it.
      await r
        .fulfill({
          json: {
            ...json,
            problems: [
              '"theme" makes no sense as written (it can be system, light or dark); the usual value is used until it is fixed.',
              '"colour" is not a setting Pompom knows; it is left as it is and ignored.',
            ],
          },
        })
        .catch(() => {});
    });
    await go(page, "#/settings");
    await page
      .locator(".settings-needs")
      .getByText(/"colour" is not a setting/)
      .waitFor();
    await page.unroute("**/api/client/list");
    await page.unrouteAll({ behavior: "ignoreErrors" });
  });
  await s("settings-safe-address", async () => {
    await page.route("**/api/https/offer", (r) =>
      r.fulfill({ json: { offer: "finish", today: false } }),
    );
    await go(page, "#/settings");
    await page.locator(".safe-address-need").waitFor();
    await page.unroute("**/api/https/offer");
  });
  await s("settings-feedback", async () => {
    await go(page, "#/settings");
    await page.getByRole("button", { name: "Copy report" }).click();
    await page.getByLabel("The report").waitFor();
    await page.locator("#setting-feedback").scrollIntoViewIfNeeded();
  });
  await s("settings-movein", async () => {
    // The system's dialog cannot be drawn here: its answer and the report are stood in for.
    await page.route("**/api/import/pick", (r) =>
      r.fulfill({ json: { pick: "stand-in", name: "Research vault" } }),
    );
    await page.route("**/api/import", (r) => r.fulfill({ json: MOVEIN_REPORT }));
    await go(page, "#/settings");
    await page.getByRole("button", { name: "Choose an Obsidian vault…" }).click();
    await page.getByRole("button", { name: /^Copy in/ }).waitFor();
    await page.locator("#setting-import").scrollIntoViewIfNeeded();
    await page.unroute("**/api/import/pick");
    await page.unroute("**/api/import");
  });
  await s("settings-movein-progress", async () => {
    // Moving in under way: the apply is held open and its progress stood in for.
    await page.route("**/api/import/pick", (r) =>
      r.fulfill({ json: { pick: "stand-in", name: "Research vault" } }),
    );
    await page.route("**/api/import", (r) => r.fulfill({ json: MOVEIN_REPORT }));
    await page.route("**/api/import/apply", () => {});
    await page.route("**/api/import/status", (r) =>
      r.fulfill({
        json: { runs: [], moving: { id: "x", done: 1240, total: 4598, phase: "writing" } },
      }),
    );
    await go(page, "#/settings");
    await page.getByRole("button", { name: "Choose an Obsidian vault…" }).click();
    await page.getByRole("checkbox", { name: /I have read these/ }).check();
    await page.getByRole("button", { name: /^Copy in/ }).click();
    await page.locator(".movein-progress").waitFor();
    await page.locator("#setting-import").scrollIntoViewIfNeeded();
    // The stand-ins stay until the picture is taken; no later picture asks for these.
  });
  await s(
    "command-bar",
    async () => {
      await go(page, "#/");
      await page.locator(".day-heading").waitFor();
      await page.keyboard.press(`${MOD}+k`);
      await page.locator(".bar-input").fill("world model");
      await page.locator(".bar-result").first().waitFor();
      await page.waitForTimeout(400);
    },
    "panel",
  );
  await s(
    "files",
    async () => {
      // The Files tab, opened at the note's folder with the note marked; only wide windows show it beside the note.
      await openNote(page, "World models.md");
      await page.locator(".live-editor .cm-content").waitFor();
      if (width < 1280) return;
      // Below 1,440 px the column waits to be asked (14 October 2026): open it as the user would.
      if (!(await page.locator(".left-col").count()))
        await page.getByRole("button", { name: "Files and contents" }).click();
      await page.locator("#left-tab-files").click();
      await page.locator(".files-row.cur").waitFor();
      await blur(page);
    },
    "panel",
  );
  // At hand (docs/at-hand-plan.md, sections 1 and 7): the bar opened empty, from the record laid in
  // serve(); the tab follows.
  await s(
    "bar-at-hand",
    async () => {
      await go(page, "#/");
      await page.locator(".day-heading").waitFor();
      await page.keyboard.press(`${MOD}+k`);
      await page.locator(".bar-hand").first().waitFor();
      await page.waitForTimeout(400);
    },
    "panel",
  );
  // Text pasted into the bar (3 November 2026): the title a new note would have, to change.
  await s(
    "bar-pasted",
    async () => {
      await go(page, "#/");
      await page.locator(".day-heading").waitFor();
      await page.keyboard.press(`${MOD}+k`);
      await page.locator(".bar-input").waitFor();
      await page.evaluate(() => {
        const data = new DataTransfer();
        data.setData(
          "text/plain",
          "The pads arrived today, and the grip is much better than before.\nWe tried them on the wet table too: no slips in twenty grasps.",
        );
        document
          .querySelector(".bar-input")
          ?.dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true }));
      });
      await page.locator(".bar-pasted-title input").waitFor();
    },
    "panel",
  );
  // The At hand tab (docs/at-hand-tab-plan.md, section 5): Pinned, Next and Recent beside a note,
  // with two pins made here.
  await s(
    "at-hand-tab",
    async () => {
      await openNote(page, "World models.md");
      await page.locator(".live-editor .cm-content").waitFor();
      await page.evaluate(async () => {
        for (const path of ["Transformer.md", "Reinforcement learning.md"])
          await fetch("/api/pin/add", {
            method: "POST",
            headers: {
              "content-type": "application/json",
              "x-pompom-session": localStorage.getItem("pompom.header") ?? "",
            },
            body: JSON.stringify({ path }),
          });
      });
      if (!(await page.locator(".left-col").count()))
        await page.locator(".left-toggle").first().click();
      await page.locator("#left-tab-at-hand").click();
      await page.locator(".hand-tab-row").first().waitFor();
      await page.waitForTimeout(400);
      await blur(page);
    },
    "panel",
  );
  await s(
    "files-hover",
    async () => {
      // A folder row under the pointer: its Rename and More controls, as on a note's row.
      await openNote(page, "World models.md");
      await page.locator(".live-editor .cm-content").waitFor();
      if (width < 1280) return;
      if (!(await page.locator(".left-col").count()))
        await page.getByRole("button", { name: "Files and contents" }).click();
      await page.locator("#left-tab-files").click();
      await page.locator(".files-row.cur").waitFor();
      await blur(page);
      // The tree draws only the rows in view: back to its top, where the folders are.
      await page.locator(".files-row.cur").hover();
      await page.mouse.wheel(0, -10_000);
      await page.locator('.files-row[data-kind="folder"][data-path="Projects"]').hover();
    },
    "panel",
  );
  await s(
    "bell",
    async () => {
      await go(page, "#/");
      await page.locator(".day-heading").waitFor();
      await page.locator(".bell-button").click();
      await page.locator(".bell-panel").waitFor();
    },
    "panel",
  );
  await s(
    "captures-empty",
    async () => {
      await go(page, "#/");
      await page.locator(".day-heading").waitFor();
      await page.locator(".cap-button").click();
      await page.locator(".cap-empty").waitFor();
    },
    "panel",
  );
  await s(
    "ask",
    async () => {
      await go(page, "#/");
      await page.locator(".day-heading").waitFor();
      await page.keyboard.press(`${MOD}+k`);
      await page.locator(".bar-input").fill("What is a world model?");
      await page.keyboard.press(`Shift+${MOD}+Enter`);
      await page.locator(".ask-answer, .ask-body .edit-notice").first().waitFor();
    },
    "panel",
  );
  // A PDF's page among the bar's results and on the search page (docs/capture-step4-1b-plan.md,
  // step 5): the hit stood in for, beside the notes the words find.
  const pdfHit = {
    kind: "pdf",
    page: 17,
    path: "Papers/Grasp benchmarks 2025.pdf",
    title: "Grasp benchmarks 2025",
    aliases: [],
    folder: "Papers",
    private: false,
    score: 0.5,
    passage: {
      text: "A world model trained on 40 hours of teleoperation predicted slips 300 ms ahead.",
      highlights: [[2, 13]],
      headingPath: [],
      line: 0,
    },
    matches: 3,
    why: "pdf",
  };
  const withPdfHit = () =>
    page.route("**/api/search", async (r) => {
      const body = JSON.parse(r.request().postData() ?? "{}");
      if (body.inside || !body.pdfs) return r.fallback();
      const json = await (await r.fetch()).json();
      await r.fulfill({ json: { results: [...json.results.slice(0, 3), pdfHit] } }).catch(() => {});
    });
  await s(
    "command-bar-pdf",
    async () => {
      await withPdfHit();
      await go(page, "#/");
      await page.locator(".day-heading").waitFor();
      await page.keyboard.press(`${MOD}+k`);
      await page.locator(".bar-input").fill("world model");
      await page.locator(".bar-result", { hasText: "Grasp benchmarks 2025" }).waitFor();
      await page.waitForTimeout(400);
      await page.unroute("**/api/search");
    },
    "panel",
  );
  // Close in meaning (docs/search-by-meaning-plan.md, section 3): words no note has, the notes close
  // in meaning under them while the first reading goes on; and the file's offer when it is not here.
  const meaningStatus = {
    model: "here",
    got: 0,
    size: 585_000_000,
    wanted: false,
    warm: true,
    reading: true,
    read: 1240,
    total: 5310,
    pieces: 9000,
    complete: false,
    unreadable: 0,
    offer: false,
    counted: true,
  };
  const meaningFound = [
    {
      path: "世界模型综述.md",
      title: "世界模型综述",
      line: 3,
      words: "世界模型让机器人在想象中先试一试，再在真实世界里动手。",
    },
    {
      path: "Sim-to-real transfer.md",
      title: "Sim-to-real transfer",
      line: 5,
      words: "Policies trained in simulation often fail on the real robot until the gap is closed.",
    },
  ].map((f) => ({ ...f, private: false, score: 0.7, why: "meaning" }));
  await s(
    "bar-meaning",
    async () => {
      await page.route("**/api/meaning/status", (r) => r.fulfill({ json: meaningStatus }));
      await page.route("**/api/search-meaning", (r) =>
        r.fulfill({
          json: { state: "ready", results: meaningFound, complete: false, read: 1240, total: 5310 },
        }),
      );
      await go(page, "#/");
      await page.locator(".day-heading").waitFor();
      await page.keyboard.press(`${MOD}+k`);
      await page.locator(".bar-input").fill("imagined rehearsal");
      await page.locator(".bar-meaning-head").waitFor();
      await page.waitForTimeout(400);
      // The stand-ins stay until the picture is taken; the next picture takes them away.
    },
    "panel",
  );
  await s(
    "bar-meaning-offer",
    async () => {
      await page.unroute("**/api/meaning/status");
      await page.unroute("**/api/search-meaning");
      await page.route("**/api/meaning/status", (r) =>
        r.fulfill({
          json: { ...meaningStatus, model: "missing", warm: false, reading: false, offer: true },
        }),
      );
      await go(page, "#/");
      await page.locator(".day-heading").waitFor();
      await page.keyboard.press(`${MOD}+k`);
      await page.locator(".bar-input").fill("imagined rehearsal");
      await page.locator(".bar-meaning-offer").waitFor();
      await page.waitForTimeout(400);
    },
    "panel",
  );
  // Typed, the file is offered whatever was said before (step 8): here after a no this week.
  await s(
    "bar-meaning-get",
    async () => {
      await page.keyboard.press("Escape");
      await page.unroute("**/api/meaning/status");
      await page.route("**/api/meaning/status", (r) =>
        r.fulfill({
          json: { ...meaningStatus, model: "missing", warm: false, reading: false, offer: false },
        }),
      );
      await page.keyboard.press(`${MOD}+k`);
      await page.locator(".bar-input").fill("search by meaning");
      await page.getByRole("button", { name: /Search by meaning: get the file/ }).waitFor();
      await page.waitForTimeout(300);
    },
    "panel",
  );
  // Settings' line for the file (step 8), while it comes.
  await s("settings-meaning", async () => {
    await page.keyboard.press("Escape");
    await page.unroute("**/api/meaning/status");
    await page.route("**/api/meaning/status", (r) =>
      r.fulfill({
        json: { ...meaningStatus, model: "getting", got: 212_000_000, warm: false, reading: false },
      }),
    );
    await go(page, "#/settings");
    await page.locator("#setting-meaning-file .settings-button", { hasText: "Stop" }).waitFor();
    await page.locator("#setting-meaning").scrollIntoViewIfNeeded();
  });
  await s("search-pdf", async () => {
    await page.unroute("**/api/meaning/status");
    await withPdfHit();
    await go(page, "#/search?q=world%20model");
    await page.locator(".search-pdf").waitFor();
    await page.unroute("**/api/search");
  });
  // Files dragged over Today from outside (docs/capture-step4-plan.md, part C.1): the outline and
  // its line, kept up by a dragover every 100 ms, as a real drag sends them; go() ends it.
  await s("drop-capture", async () => {
    await go(page, "#/");
    await page.locator(".day-heading").waitFor();
    await blur(page);
    await page.evaluate(`(() => {
      const data = new DataTransfer();
      data.items.add(new File([new Uint8Array(8)], "Paper.pdf", { type: "application/pdf" }));
      const over = () => document.body.dispatchEvent(new DragEvent("dragover", {
        dataTransfer: data, clientX: 40, clientY: 300, bubbles: true, cancelable: true }));
      over();
      setInterval(over, 100);
    })()`);
    await page.locator(".drop-capture").waitFor();
  });
  // Files captured by a drop: the card for a PDF (its first page, pages and size) and for a kind
  // Pompom does not read (kept as private).
  const dropFile = (name: string, type: string, b64: string) =>
    page.evaluate(
      `(() => {
        const data = new DataTransfer();
        const bytes = Uint8Array.from(atob(${JSON.stringify(b64)}), (c) => c.charCodeAt(0));
        data.items.add(new File([bytes], ${JSON.stringify(name)}, { type: ${JSON.stringify(type)} }));
        for (const kind of ["dragover", "drop"])
          document.body.dispatchEvent(new DragEvent(kind, {
            dataTransfer: data, clientX: 40, clientY: 300, bubbles: true, cancelable: true }));
      })()`,
    );
  await s(
    "capture-pdf",
    async () => {
      await go(page, "#/");
      await page.locator(".cap-button").waitFor();
      await dropFile("Grasp success.pdf", "application/pdf", paperPdf().toString("base64"));
      await page.locator(".cap-card").waitFor();
      await page
        .locator(".cap-card .cap-meta", { hasText: "pages" })
        .first()
        .waitFor({ timeout: 60_000 });
    },
    "panel",
  );
  await s(
    "capture-other-file",
    async () => {
      await go(page, "#/");
      await page.locator(".cap-button").waitFor();
      const zip = Buffer.from("PK\u0003\u0004\u0014\u0000\u0006\u0000".padEnd(2048, "x"), "latin1");
      await dropFile("Budget.docx", "", zip.toString("base64"));
      await page
        .locator(".cap-card .cap-private", { hasText: "Pompom does not read" })
        .waitFor({ timeout: 30_000 });
    },
    "panel",
  );
  // Link titles (docs/link-titles-plan.md): a site's icon, the button after a pasted address and
  // the link card's row. Last, since the last two write to Reading list. The icon is a stand-in
  // answered here; nothing leaves this Mac.
  const ADDRESS = "https://example.com/article";
  const editorAtEnd = async () => {
    await openNote(page, "Reading list.md");
    await page.locator(".live-editor .cm-content").waitFor();
    // The last picture's words, never saved before the page went, are offered back: not wanted here.
    const discard = page.getByRole("button", { name: "Discard it" });
    if (await discard.count()) await discard.click();
    await page.locator(".live-editor .cm-content").click();
    await page.keyboard.press("ControlOrMeta+End");
  };
  await page.route("**/api/link/icons", (r) =>
    r.fulfill({
      json: { sites: [{ host: "example.com", name: Buffer.from("example.com").toString("hex") }] },
    }),
  );
  await page.route("**/site-icon/**", (r) =>
    r.fulfill({
      contentType: "image/svg+xml",
      body: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16"><rect width="16" height="16" rx="3" fill="#3b5bdb"/><circle cx="8" cy="8" r="3.5" fill="#fff"/></svg>',
    }),
  );
  await s("note-link-icon", async () => {
    await openNote(page, "Reading list.md");
    await page.locator(".live-editor .cm-lp-external").first().waitFor();
    await blur(page);
  });
  await s("note-link-offer", async () => {
    await editorAtEnd();
    await page.keyboard.press("Enter");
    await page.keyboard.type("See ");
    await page.evaluate((address) => {
      const data = new DataTransfer();
      data.setData("text/plain", address);
      document
        .querySelector(".live-editor .cm-content")
        ?.dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true }));
    }, ADDRESS);
    await page.locator(".title-offer").waitFor();
  });
  await s("note-link-card", async () => {
    await editorAtEnd();
    // Put in whole, as a saved note would hold it, so no bracket pairing changes it.
    await page.evaluate((line) => {
      const v = (
        document.querySelector(".live-editor") as HTMLElement & {
          liveView: {
            state: { doc: { length: number } };
            dispatch(spec: {
              changes: { from: number; insert: string };
              selection: { anchor: number };
            }): void;
          };
        }
      ).liveView;
      // The cursor at the end of the new line: a click on a drawn link in the block being written
      // puts the cursor there and opens its card, where elsewhere it would open the page.
      const end = v.state.doc.length + line.length;
      v.dispatch({
        changes: { from: v.state.doc.length, insert: line },
        selection: { anchor: end },
      });
    }, `\n\nRead [${ADDRESS}](${ADDRESS}) later.`);
    await page.locator(".live-editor .cm-lp-external").last().click();
    await page.locator(".link-card button", { hasText: "Use page title" }).waitFor();
  });
  await page.unroute("**/api/link/icons");
  await page.unroute("**/site-icon/**");
}

async function note(page: Page, n: { path: string; name: string }, theme: string, width: number) {
  if (!wanted(n.name)) return;
  await openNote(page, n.path);
  await page.locator(".live-editor .cm-content").waitFor();
  await blur(page);
  await shoot(page, n.name, "live", theme, width);
  // Reading went as a mode (docs/one-page-plan.md, step 7): where there is no Reading button, the
  // `reading` picture is the note at rest. The names stay as they were.
  const reading = page.locator(".mode-switch").getByRole("button", { name: "Reading" });
  if (await reading.count()) {
    await reading.click();
    await page.locator(".note-body").waitFor();
  }
  await blur(page);
  await shoot(page, n.name, "reading", theme, width);
}

/**
 * Put the note just opened at rest, as Escape does: a note opens ready to write (21 October 2026),
 * and the keys at rest act only once it is at rest.
 */
async function toRest(page: Page) {
  await page.waitForFunction(() => !!document.activeElement?.closest(".live-editor .cm-content"));
  await page.keyboard.press("Escape");
  await page.waitForFunction(
    () =>
      document.querySelector(".live-editor .cm-content")?.getAttribute("contenteditable") ===
      "false",
  );
}

async function blur(page: Page) {
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await page.mouse.move(0, 0);
}
