// Pictures of the Graph on a vault shaped like the user's (about ten topics of different sizes with links
// inside each, a large set of loose notes, long and Chinese names, hubs), light and dark, at several
// widths, with and without a note's panel open, and with the left column on each tab, in
// design/screens/out/graph-look-*. Taken at twice
// the pixels, as on a Mac's own screen. Writes only to the system temp folder and there.
//
//   pnpm graph-look [loose=222] [widths=1280,1440,1600] [pixel ratio=2]
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { Keychain } from "@pompom/core";
import { Random } from "@pompom/testkit";

const ROOT = join(import.meta.dirname, "..");
const looseCount = Number(process.argv[2] ?? 222);
const widths = (process.argv[3] ?? "1280,1440,1600").split(",").map(Number);
const deviceScaleFactor = Number(process.argv[4] ?? 2);
const OUT = join(ROOT, "design/screens/out");
const work = mkdtempSync(join(tmpdir(), "pgl-"));
process.env.POMPOM_HOME = join(work, "home");
process.env.POMPOM_CACHE = join(work, "cache-root");
process.env.POMPOM_GRANTS_DIR = join(work, "home", "grants");
const { startServer } = await import("@pompom/server");
const { chromium } = await import("playwright");

/** Topics like the user's: a hub note, a folder, how many notes, and the names its notes take. */
const TOPICS: { hub: string; folder: string; size: number; names: string[] }[] = [
  {
    hub: "Pompom",
    folder: "Pompom",
    size: 60,
    names: ["Design notes", "Release plan", "Graph ideas", "LEAP", "World map", "Gate review"],
  },
  {
    hub: "Travel Checklist",
    folder: "Travel",
    size: 42,
    names: ["Lisbon weekend", "Train times", "Sun cream", "Packing list"],
  },
  { hub: "Elena", folder: "Family", size: 45, names: ["依琳 周末", "Elena school run", "绘画课"] },
  {
    hub: "园艺入门30讲",
    folder: "Reading/数学",
    size: 38,
    names: ["第12讲 无穷的悖论", "第3讲 数学的边界", "概率 笔记"],
  },
  {
    hub: "Pet Insurance",
    folder: "Admin",
    size: 24,
    names: ["Renewal 2025", "Claim letter draft", "No claims bonus"],
  },
  {
    hub: "Running Shoes",
    folder: "Shopping",
    size: 18,
    names: ["Trail shoes", "Returns", "Sizes"],
  },
  { hub: "Shed", folder: "Money", size: 30, names: ["Shed plans", "Position notes", "Options"] },
  {
    hub: "Andrej Karpathy",
    folder: "Reading/AI",
    size: 26,
    names: ["Zero to Hero", "Software 2.0", "LLM OS talk"],
  },
  {
    hub: "Stephen Wolfram",
    folder: "Reading/AI",
    size: 16,
    names: ["What Is ChatGPT Doing and Why Does It Work", "Ruliad"],
  },
  {
    hub: "The Singularity Is Nearer",
    folder: "Reading/Books",
    size: 14,
    names: ["Chapter notes", "Kurzweil interview"],
  },
  { hub: "Thesaurus", folder: "Writing", size: 9, names: ["近义词", "Word list"] },
];

const vault = join(work, "vault");
const rng = new Random(7);
const put = (path: string, body: string) => {
  const full = join(vault, path);
  mkdirSync(dirname(full), { recursive: true });
  writeFileSync(full, body);
};
let total = 0;
for (const t of TOPICS) {
  const titles = [t.hub];
  for (let i = 1; i < t.size; i++)
    titles.push(`${t.names[i % t.names.length]}${i >= t.names.length ? ` ${i}` : ""}`);
  titles.forEach((title, i) => {
    const links = new Set<string>();
    if (i > 0) links.add(t.hub);
    for (let k = 0; k < 3; k++) links.add(titles[rng.int(0, titles.length - 1)] as string);
    links.delete(title);
    put(
      `${t.folder}/${title}.md`,
      `# ${title}\n\nNotes on ${title}. ${[...links].map((l) => `[[${l}]]`).join(", ")}.\n`,
    );
    total++;
  });
}
for (let i = 0; i < looseCount; i++) {
  const kind = i % 4;
  const title =
    kind === 0
      ? `SCR-2024${String((i % 12) + 1).padStart(2, "0")}${String((i % 27) + 1).padStart(2, "0")}-${i.toString(36)}`
      : kind === 1
        ? `随手记 ${i} 关于周末的想法`
        : kind === 2
          ? `2024.0${(i % 9) + 1}.1${i % 10} meeting`
          : `A loose thought about something ${i}`;
  put(`Inbox/${title}.md`, `# ${title}\n\nA note on its own.\n`);
  total++;
}

const secrets = new Map<string, string>();
const keychain = {
  get: async (a: string) => secrets.get(a) ?? null,
  set: async (a: string, v: string) => void secrets.set(a, v),
  delete: async (a: string) => secrets.delete(a),
};
mkdirSync(OUT, { recursive: true });
const server = await startServer({
  vault,
  cacheDir: join(work, "cache"),
  port: 0,
  webRoot: join(ROOT, "apps/web/dist"),
  keychain: keychain as unknown as Keychain,
  notifyMac: async () => {},
  notifierProgram: join(work, "no-notifier"),
  log: () => {},
});
while (!server.host.status.lastSync) await new Promise((r) => setTimeout(r, 50));
const browser = await chromium.launch();
try {
  process.stdout.write(`${total} notes\n`);
  for (const theme of ["light", "dark"] as const)
    for (const width of widths) {
      const context = await browser.newContext({
        viewport: { width, height: 900 },
        deviceScaleFactor,
        colorScheme: theme,
        reducedMotion: "reduce",
        locale: "en-GB",
      });
      await context.addInitScript(
        `try { localStorage.setItem("pompom.theme", ${JSON.stringify(theme)}); } catch {}`,
      );
      const page = await context.newPage();
      page.on("pageerror", (e) => process.stdout.write(`page error: ${e.message}\n`));
      page.on("console", (m) => {
        if (m.type() === "error") process.stdout.write(`console: ${m.text()}\n`);
      });
      await page.goto(server.signInUrl());
      await page.waitForURL((u) => !u.pathname.startsWith("/signin"));
      await page.goto(`${server.url}/#/graph`);
      await page.waitForFunction(() => Number(document.body.dataset.graphDrawn ?? 0) > 0, null, {
        timeout: 120_000,
      });
      await page.waitForTimeout(1500);
      await page.screenshot({ path: join(OUT, `graph-look-map-${theme}-${width}.png`) });
      if (process.env.DEBUG)
        process.stdout.write(
          `${await page.evaluate(() => {
            const covers = [...document.querySelectorAll("body *")].filter((e) => {
              const c = getComputedStyle(e);
              const r = e.getBoundingClientRect();
              return (
                (c.position === "fixed" &&
                  r.width > innerWidth / 2 &&
                  r.height > innerHeight / 2) ||
                c.opacity !== "1" ||
                c.filter !== "none" ||
                c.backdropFilter !== "none" ||
                c.mixBlendMode !== "normal"
              );
            });
            return JSON.stringify({
              covers: covers.map(
                (e) => `${e.tagName}.${e.className} ${getComputedStyle(e).opacity}`,
              ),
              names: (
                document.querySelector(".graph-canvas") as unknown as { drawnNames?: unknown }
              ).drawnNames,
            });
          })}\n`,
        );
      await page.locator(".graph-canvas").focus();
      await page.keyboard.press("ArrowRight");
      await page.locator(".graph-panel").waitFor();
      await page.waitForTimeout(1200);
      await page.screenshot({ path: join(OUT, `graph-look-panel-${theme}-${width}.png`) });
      // The left column on each of its tabs, with the note's panel open (docs/graph-column-plan.md).
      // Below 1,280 px it slides over the map and starts closed: opened by the top bar's button.
      const toggle = page.locator(".topbar .left-toggle");
      for (const tab of ["Files", "Contents", "Map"]) {
        if ((await toggle.getAttribute("aria-pressed")) !== "true") await toggle.click();
        await page.locator(".left-tabs").getByRole("tab", { name: tab }).click();
        await page.waitForTimeout(1200);
        await page.screenshot({
          path: join(OUT, `graph-look-${tab.toLowerCase()}-${theme}-${width}.png`),
        });
      }
      await context.close();
    }
} finally {
  await browser.close();
  await server.close();
  rmSync(work, { recursive: true, force: true });
}
