// Pictures for withpompom.com: Pompom on the realistic vault (fixtures/realistic-vault, an invented
// researcher's 1,494 notes in English and Chinese), light and dark, at 1440 by 900 drawn at twice
// the pixels, into site/public/shots/. Like scripts/screens.ts it works on a temporary copy with a
// fixed clock, a stand-in model and a browser that may reach only this server.
//
//   pnpm --filter @pompom/web build && pnpm exec tsx --conditions=source scripts/site-shots.ts [names...]
import {
  cpSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ModelTransport } from "@pompom/core";
import { memoryKeychain } from "@pompom/testkit";
import { WAY_NAMES } from "../packages/core/src/graph/ways.ts";

const ROOT = join(import.meta.dirname, "..");
const OUT = join(ROOT, "site/public/shots");
const sharp = createRequire(join(ROOT, "packages/core/package.json"))("sharp");

// Use the original capture for both widths. Today's text compresses best losslessly.
const webps = {
  today: { small: 1440, largeOptions: { lossless: true }, smallQuality: 87 },
  "graph-meet": { small: 1440, largeOptions: { quality: 90 }, smallQuality: 87 },
  map: { small: 1298, largeOptions: { quality: 87 }, smallQuality: 81 },
};

async function saveShot(name: string, theme: string, png: Buffer) {
  const stem = join(OUT, `${name}-${theme}`);
  if (name !== "graph-meet" && name !== "map") {
    writeFileSync(`${stem}.png`, png);
    process.stdout.write(`  ${stem}.png\n`);
  }
  if (name !== "today" && name !== "graph-meet" && name !== "map") return;

  const { small, largeOptions, smallQuality } = webps[name];
  const options = { effort: 6, smartSubsample: true };
  await sharp(png)
    .webp({ ...options, ...largeOptions })
    .toFile(`${stem}.webp`);
  await sharp(png)
    .resize(small)
    .webp({ ...options, quality: smallQuality })
    .toFile(`${stem}-${small}.webp`);
  process.stdout.write(`  ${stem}.webp\n  ${stem}-${small}.webp\n`);
}

const only = process.argv.slice(2);
const work = mkdtempSync(join(tmpdir(), "pss-"));
process.env.POMPOM_HOME = join(work, "home");
process.env.POMPOM_CACHE = join(work, "cache-root");
process.env.POMPOM_GRANTS_DIR = join(work, "home", "grants");
const { startServer } = await import("@pompom/server");
const { chromium } = await import("playwright");

/**
 * Today is pictured on its own (`site-shots.ts today`, or `today-wide` for the README's one window of it): at 09:40 that morning, with a day's note
 * written to show what a daily note holds, and the open tasks of earlier days ticked but two, so Do
 * shows a believable morning rather than months of a generated vault's leftovers.
 */
const TODAY = only.length > 0 && only.every((w) => w === "today" || w === "today-wide");
const WIDE = only.includes("today-wide");
/** Wednesday 7 October 2026: the vault's last daily note is that day's. */
const NOW = new Date(2026, 9, 7, TODAY ? 9 : 16, TODAY ? 40 : 30, 0).getTime();
const MTIME = new Date(2026, 9, 7, 9, 0, 0);

const TODAY_NOTE = `Morning run along the canal: 8K in 44 minutes, legs fine. The [[Half marathon plan]] is on track for March.

Reading group on [[DreamerV3]] today. The question is still why the latent collapses on dataset 2: Wei thinks it's the data split, I think it's the KL weight. 下午用 free bits 再跑一次，看看 posterior 还会不会塌。See [[想不通 latent 为什么塌]].

> A good map does not show everything. It shows what you need to find your way.

## Today

- [ ] 10:30 Reading group: bring the loss curves from last night
- [ ] 14:00 Sync with Dr Okafor about the gripper grant
- [ ] Send [[Priya]] the sensor calibration numbers
- [x] Book the train to Cambridge for Friday
- [ ] 19:30 周日电话之前，问妈妈糖色怎么炒 [[妈妈的红烧肉]]

## Reading group

- Wei: the validation split has no failed grasps, so the posterior never sees them.
- Priya: try free bits at 1.0 before touching the KL weight at all.
- Tom found the same collapse in the cloth runs from August. 不是偶然。

> [!note] Try this afternoon
> Free bits at 1.0, the KL term warmed up over the first 20k steps, same seed as last night. If it still collapses, it's the data, not the model.

## Evening

Called 小雨 on the way home. She's moving to Edinburgh in spring, so dinner before Christmas, my turn to cook: 红烧肉, if Mum tells me the trick with the sugar on Sunday.

凤凰单丛 again, the third steep was the best. Two poems from [[Poems to memorise before Chengdu]] before bed. #tea
`;

/** The vault as Today is pictured: today's note written, earlier days' open tasks ticked but two. */
function stageToday(vault: string) {
  const daily = join(vault, "Daily");
  for (const name of readdirSync(daily)) {
    if (!/^\d{4}-\d{2}-\d{2}\.md$/.test(name) || name >= "2026-10-07.md") continue;
    const file = join(daily, name);
    let kept = name === "2026-10-06.md" ? 2 : 0;
    const text = readFileSync(file, "utf8").replace(/^- \[ \] /gm, (m) =>
      kept-- > 0 ? m : "- [x] ",
    );
    writeFileSync(file, text);
  }
  writeFileSync(join(daily, "2026-10-07.md"), TODAY_NOTE);
  // A mention of the day without a link, so Unlinked mentions has something to offer.
  const plan = join(vault, "Running", "Half marathon plan.md");
  writeFileSync(
    plan,
    `${readFileSync(plan, "utf8").trimEnd()}\n\nThis week: 8K easy on 2026-10-07, then 16K on Sunday if the knee is quiet.\n`,
  );
  // Elsewhere, a task dated by a link to a day, or in a note named for a day, is ticked too.
  const walk = (dir: string) => {
    for (const name of readdirSync(dir)) {
      const path = join(dir, name);
      if (lstatSync(path).isDirectory()) {
        if (path !== daily && !name.startsWith(".")) walk(path);
        continue;
      }
      if (!name.endsWith(".md")) continue;
      const dated = /^\d{4}-\d{2}-\d{2}/.test(name);
      const text = readFileSync(path, "utf8");
      const next = text.replace(/^- \[ \] (.*)$/gm, (line, rest: string) =>
        dated || /\[\[\d{4}-\d{2}-\d{2}/.test(rest) ? `- [x] ${rest}` : line,
      );
      if (next !== text) writeFileSync(path, next);
    }
  };
  walk(vault);
  if (!WIDE) return;
  // The window for the README shows a settled notebook: its Guidelines note there, and no months of
  // undated tasks from a generated vault counted under the day's own.
  writeFileSync(join(vault, "AGENTS.md"), "# Guidelines\n\nKeep my words as they are.\n");
  const tick = (dir: string) => {
    for (const name of readdirSync(dir)) {
      const path = join(dir, name);
      if (lstatSync(path).isDirectory()) {
        if (path !== daily && !name.startsWith(".")) tick(path);
      } else if (name.endsWith(".md")) {
        const text = readFileSync(path, "utf8");
        const next = text.replace(/^(\s*(?:[-*+]|\d+[.)]) )\[ \] /gm, "$1[x] ");
        if (next !== text) writeFileSync(path, next);
      }
    }
  };
  tick(vault);
}
const wanted = (name: string) => !only.length || only.some((w) => name.startsWith(w));

const keychain = memoryKeychain();
await keychain.set(
  "provider.anthropic",
  ["sk-ant", "SITESHOTSabcdefghijklmnopqrstuvwxyz"].join("-"),
);
const model: ModelTransport = {
  async send({ purpose }) {
    const text =
      purpose === "ask.searches"
        ? "world model latent collapse\n世界模型 latent"
        : purpose === "ask.answer"
          ? "Twice it was the KL weight: with free bits off, the latent stopped carrying the gripper's state after a few thousand steps [1]. Warming the KL term up over the first 20k steps kept it alive, and the reconstructions of the cloth stayed sharp [2]. Wei's data split made it worse, since the validation set had no failed grasps [3]."
          : "OK";
    return { text, tokensIn: 160, tokensOut: 70, stop: "finished" };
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

const STILL = `*, *::before, *::after {
  transition-duration: 0s !important; transition-delay: 0s !important;
  animation-duration: 0s !important; animation-delay: 0s !important;
  caret-color: transparent !important; scroll-behavior: auto !important; }`;

mkdirSync(OUT, { recursive: true });
const browser = await chromium.launch();
try {
  for (const theme of ["light", "dark"] as const) {
    const vault = join(work, `vault-${theme}`);
    cpSync(join(ROOT, "fixtures/realistic-vault"), vault, { recursive: true });
    if (TODAY) stageToday(vault);
    touchAll(vault);
    const server = await startServer({
      vault,
      cacheDir: join(work, `cache-${theme}`),
      port: 0,
      webRoot: join(ROOT, "apps/web/dist"),
      keychain,
      transport: model,
      now: () => NOW,
      notifyMac: async () => {},
      notifierProgram: join(work, "no-notifier"),
      log: (m: unknown) => process.stderr.write(`[server] ${String(m)}\n`),
    });
    while (!server.host.status.lastSync) await new Promise((r) => setTimeout(r, 50));
    const context = await browser.newContext({
      viewport: { width: 1440, height: 900 },
      deviceScaleFactor: 2,
      colorScheme: theme,
      serviceWorkers: "block",
      reducedMotion: "reduce",
      locale: "en-GB",
    });
    await context.clock.setFixedTime(NOW);
    await context.route(
      (u) => u.origin !== new URL(server.url).origin,
      (r) => r.abort(),
    );
    await context.addInitScript(`(() => {
      try { localStorage.setItem("pompom.theme", ${JSON.stringify(theme)}); } catch {}
      document.documentElement.dataset.theme = ${JSON.stringify(theme)};
      const s = document.createElement("style");
      s.textContent = ${JSON.stringify(STILL)};
      if (document.head) document.head.append(s);
      else document.addEventListener("DOMContentLoaded", () => document.head.append(s));
    })()`);
    const page = await context.newPage();
    await page.goto(server.signInUrl());
    await page.waitForURL((u) => !u.pathname.startsWith("/signin"));
    const go = async (hash: string) => {
      await page.goto("about:blank");
      await page.goto(`${server.url}/${hash}`);
    };
    const shot = async (name: string, show: () => Promise<void>) => {
      if (!wanted(name)) return;
      await show();
      await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur?.());
      await page.mouse.move(0, 0);
      await page.evaluate(`document.fonts.ready`);
      await page.waitForTimeout(300);
      const png = await page.screenshot({
        animations: "disabled",
        caret: "hide",
        // When history began is git's real clock, not the fixed one.
        mask: [page.locator(".history-when, .history-list")],
        maskColor: theme === "dark" ? "#181B21" : "#F2F3F5",
      });
      await saveShot(name, theme, png);
    };
    const note = (path: string) => `#/note/${path.split("/").map(encodeURIComponent).join("/")}`;

    await shot("graph", async () => {
      await go("#/graph");
      await page.locator(".graph-canvas canvas").first().waitFor();
      await page.waitForTimeout(6000);
    });
    // The map alone, larger: the stage of the Graph in a taller window, without the side column.
    if (wanted("map") && theme === "dark") {
      await page.setViewportSize({ width: 1600, height: 1150 });
      await go("#/graph");
      await page.locator(".graph-canvas canvas").first().waitFor();
      await page.waitForTimeout(6000);
      await page.mouse.move(0, 0);
      const png = await page.locator(".graph-canvas").screenshot({ animations: "disabled" });
      await saveShot("map", theme, png);
      await page.setViewportSize({ width: 1440, height: 900 });
    }
    await shot("graph-meet", async () => {
      await go("#/graph");
      await page.locator(".graph-canvas canvas").first().waitFor();
      await page.waitForTimeout(4000);
      await page.getByRole("button", { name: WAY_NAMES.meet, exact: true }).click();
      await page.waitForTimeout(4000);
    });
    await shot("graph-filter", async () => {
      await go("#/graph");
      await page.locator(".graph-canvas canvas").first().waitFor();
      await page.waitForTimeout(4000);
      await page.getByPlaceholder("Filter: a tag, folder or word").fill("tea");
      await page.waitForTimeout(4000);
    });
    await shot("note", async () => {
      await go(note("Research/World models/想不通 latent 为什么塌.md"));
      await page.locator(".live-editor .cm-content").waitFor();
      await page.waitForTimeout(1500);
    });
    // Today at its full length: the note, Do, backlinks, unlinked mentions, the notes around it and
    // its history. The editor draws only the lines in view, so the window is made as tall as the page.
    // One window of Today for the README, so it does not fill a whole screen on GitHub.
    if (only.includes("today-wide"))
      await shot("today-wide", async () => {
        await go("#/");
        await page.locator(".day-heading").waitFor();
        if (await page.locator(".left-col").count())
          await page.getByRole("button", { name: "Files and contents" }).click();
        await page.waitForTimeout(2500);
        // First-run cards are put away, as anyone would have; then the top of the page, since Today
        // opens at the end of the day's words.
        for (const name of ["Got it", "Not now"])
          while (await page.getByRole("button", { name, exact: true }).count()) {
            await page.getByRole("button", { name, exact: true }).first().click();
            await page.waitForTimeout(400);
          }
        await page.evaluate(() => {
          (document.activeElement as HTMLElement | null)?.blur?.();
          window.scrollTo(0, 0);
        });
        await page.waitForTimeout(800);
        if (await page.evaluate(() => window.scrollY)) throw new Error("Today is not at its top");
      });
    if (only.length ? only.includes("today") : true) {
      await go("#/");
      await page.locator(".day-heading").waitFor();
      if (await page.locator(".left-col").count())
        await page.getByRole("button", { name: "Files and contents" }).click();
      await page.waitForTimeout(2500);
      for (let i = 0, last = 0; i < 6; i++) {
        const height = (await page.evaluate("document.scrollingElement.scrollHeight")) as number;
        if (height === last) break;
        last = height;
        await page.setViewportSize({ width: 1440, height: Math.max(900, height) });
        await page.waitForTimeout(800);
      }
      await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur?.());
      await page.mouse.move(0, 0);
      // History is dated by git's own clock, not the fixed one: shown as the morning it pictures.
      await page.evaluate(() => {
        for (const el of document.querySelectorAll(".history-when"))
          el.textContent = "7 Oct, 07:50";
      });
      const png = await page.screenshot({ fullPage: true, animations: "disabled", caret: "hide" });
      await saveShot("today", theme, png);
      await page.setViewportSize({ width: 1440, height: 900 });
    }
    await shot("ask", async () => {
      await go("#/");
      await page.locator(".day-heading").waitFor();
      await page.keyboard.press("Meta+k");
      await page
        .locator(".bar-input")
        .fill("Why did the latent collapse last time, and what fixed it?");
      // The check for private passages readies itself after the first index of a large vault.
      for (let i = 0; i < 30; i++) {
        await page.keyboard.press("Shift+Meta+Enter");
        await page.locator(".ask-answer, .ask-body .edit-notice").first().waitFor();
        await page.waitForTimeout(800);
        if (await page.locator(".ask-answer").count()) break;
        await page.waitForTimeout(4000);
      }
    });
    await context.close();
    await server.close();
  }
} finally {
  await browser.close();
  rmSync(work, { recursive: true, force: true });
}
