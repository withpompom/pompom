// Daily-notes search by day words (docs/daily-search-plan.md, step 5): on generated vaults of
// 1,000, 10,000 and 100,000 notes, each with 3,650 daily notes (ten years to today, one in ten
// tagged private), it times
//   1. the commands: `search` and the Files filter (`files list`), for the user and for an outside reader
//      without the Private grant (publicOnly), for "Oct", "Friday", "24 Oct" and "last week";
//   2. the query plan: the day order is read through `notes(day)` with no sort;
//   3. in a real browser through the server, timed inside the page from the key or input event to
//      the frame after the result is drawn: the command bar (each key), the Files filter and the
//      Move panel (the whole query at once, as pasted).
// Budget: under 100 ms each (search after a keystroke). Writes only to the system temp folder.
// Usage: pnpm bench:day-search [1000,10000,100000]
// BENCH_SERVER_PROFILE=<prefix> also writes a CPU profile of this process (the server runs in it)
// from the server's start to its close, as <prefix>-<size>.cpuprofile; bench/hold-summary.ts
// names what ran in each long stretch.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Session } from "node:inspector/promises";
import { monitorEventLoopDelay } from "node:perf_hooks";
import { COMMANDS, Context, type Keychain, SearchIndex, Vault } from "@pompom/core";
import { startServer } from "@pompom/server";
import { generateVault, memoryKeychain } from "@pompom/testkit";
import { chromium } from "playwright";
import { dayQuery } from "../packages/core/src/search/day-query.ts";
import { daySelect } from "../packages/core/src/search/day-search.ts";
import { Scope } from "../packages/core/src/privacy/scope.ts";

process.env.POMPOM_HOME ??= mkdtempSync(join(tmpdir(), "pompom-bench-home-"));

const sizes = (process.argv[2] ?? "1000,10000,100000").split(",").map(Number);
const BUDGET_MS = 100;
const DAYS = 3650;
const QUERIES = ["Oct", "Friday", "24 Oct", "last week"];

const stats = (xs: number[]) => {
  const s = [...xs].sort((a, b) => a - b);
  const p = (q: number) => s[Math.min(s.length - 1, Math.floor(q * s.length))] as number;
  return { p50: p(0.5), p95: p(0.95), max: p(1) };
};
const fmt = (x: number) => (x < 10 ? x.toFixed(1) : x.toFixed(0));
const iso = (t: Date) =>
  `${t.getFullYear()}-${String(t.getMonth() + 1).padStart(2, "0")}-${String(t.getDate()).padStart(2, "0")}`;
let failed = false;
const line = (label: string, s: { p50: number; p95: number; max: number }) => {
  const ok = s.p95 < BUDGET_MS;
  if (!ok) failed = true;
  console.log(
    `  ${label.padEnd(30)} p50 ${fmt(s.p50)} ms  p95 ${fmt(s.p95)} ms  max ${fmt(s.max)} ms  ${ok ? "ok" : "OVER 100 ms"}`,
  );
};

const browser = await chromium.launch();
try {
  for (const n of sizes) {
    const work = mkdtempSync(join(tmpdir(), `pompom-bench-days-${n}-`));
    const vaultDir = join(work, "vault");
    const cache = join(work, "cache");
    try {
      generateVault({ out: vaultDir, notes: n, seed: 1 });
      mkdirSync(join(vaultDir, "Daily"), { recursive: true });
      const today = new Date();
      for (let i = 0; i < DAYS; i++) {
        const t = new Date(today.getFullYear(), today.getMonth(), today.getDate() - i);
        const tags = i % 10 === 3 ? "---\ntags: [secret]\n---\n\n" : "";
        writeFileSync(
          join(vaultDir, "Daily", `${iso(t)}.md`),
          `${tags}Day ${i}: met about the gripper, Oct plans, a Friday walk.\n\n- [ ] task ${i}\n`,
        );
      }
      // A plain note to move a block from: never one of the days the queries find.
      writeFileSync(join(vaultDir, "Start.md"), "# Start\n\nWords to move.\n");
      let t = performance.now();
      const first = new SearchIndex(new Vault(vaultDir), cache);
      first.sync();
      const build = performance.now() - t;

      // 2. The query plan of each shape: through notes_day, and no temporary sort.
      console.log(
        `\n${n.toLocaleString()} notes (+${DAYS.toLocaleString()} daily): built in ${(build / 1000).toFixed(1)} s`,
      );
      for (const q of QUERIES) {
        const parsed = dayQuery(q, new Date(), Intl.DateTimeFormat().resolvedOptions().timeZone);
        if (!parsed) throw new Error(`"${q}" is not read as days`);
        const read = daySelect(parsed, { publicOnly: true });
        if (!read) throw new Error(`no statement for "${q}"`);
        const plan = (
          first.db.prepare(`explain query plan ${read.sql}`).all(...read.values, 21) as {
            detail: string;
          }[]
        )
          .map((r) => r.detail)
          .join(" | ");
        const ok = /USING INDEX notes_day/.test(plan) && !/TEMP B-TREE/.test(plan);
        if (!ok) failed = true;
        console.log(`  plan "${q}": ${ok ? "ok" : "NOT THROUGH notes_day WITHOUT A SORT"} (${plan})`);
      }
      first.close();

      // 1. The commands, for the user and for an outside reader.
      const ctx = new Context({ vault: vaultDir, cacheDir: cache });
      ctx.index();
      const scope = new Scope(ctx.index(), ctx.vault());
      const command = (name: string) => {
        const c = COMMANDS.find((x) => x.name === name);
        if (!c) throw new Error(`no ${name} command`);
        return c;
      };
      const time = async (name: string, input: Record<string, unknown>, outside: boolean) => {
        const c = command(name);
        const xs: number[] = [];
        for (let i = 0; i < 25; i++) {
          t = performance.now();
          if (outside) await c.scoped?.({ scope, now: Date.now() }, c.input.parse(input));
          else await c.run(ctx, c.input.parse(input));
          xs.push(performance.now() - t);
        }
        return stats(xs.slice(2));
      };
      for (const q of QUERIES)
        for (const outside of [false, true]) {
          const who = outside ? "outside" : "user";
          line(`search "${q}", ${who}`, await time("search", { query: q }, outside));
          line(`files "${q}", ${who}`, await time("files list", { filter: q }, outside));
        }
      ctx.close();

      // 3. In the browser: a key to the painted result.
      const profilePrefix = process.env.BENCH_SERVER_PROFILE;
      const profiler = profilePrefix ? new Session() : undefined;
      if (profiler) {
        profiler.connect();
        await profiler.post("Profiler.enable");
        await profiler.post("Profiler.setSamplingInterval", { interval: 1000 });
        await profiler.post("Profiler.start");
      }
      const server = await startServer({
        keychain: memoryKeychain() as unknown as Keychain,
        vault: vaultDir,
        cacheDir: cache,
        port: 0,
        webRoot: "apps/web/dist",
      });
      try {
        const page = await browser.newPage({
          viewport: { width: 1440, height: 1200 },
          bypassCSP: true,
        });
        await page.addInitScript(() => {
          localStorage.setItem("pompom.left.tab", "files");
          localStorage.setItem("pompom.left.desk-first", "1");
        });
        await page.goto(server.signInUrl());
        await page.waitForFunction("document.body.dataset.homeShown", null, { timeout: 60000 });
        while (!server.host.status.lastSync) await new Promise((r) => setTimeout(r, 50));
        await page.goto(`${page.url().replace(/#.*$/, "")}#/note/${encodeURIComponent("Daily")}/${iso(today)}.md`);
        await page.locator(".live-editor .cm-content").waitFor({ timeout: 20000 });

        // The command bar, each key of each query: timed inside the page, from the key's own event
        // to the frame after the results are drawn, as the typing budget is timed. Timing from this
        // script would add the browser driver's own round trips, about 50 ms a key (2 November 2026).
        // The server's longest hold of its event loop in each part (it runs in this process): a slow
        // row with a long hold is background work in the way, not the row's own query.
        const loop = monitorEventLoopDelay({ resolution: 10 });
        loop.enable();
        const held = (part: string) => {
          console.log(
            `  ${`${part}, server held`.padEnd(30)} p99 ${fmt(loop.percentile(99) / 1e6)} ms  max ${fmt(loop.max / 1e6)} ms`,
          );
          loop.reset();
        };
        const bar: number[] = [];
        const inside: number[] = [];
        let insideMissed = 0;
        await page.keyboard.press("ControlOrMeta+k");
        await page.locator(".bar-input").waitFor();
        await page.evaluate(`(() => {
          document.querySelector(".bar-input").addEventListener("keydown", (e) => { window.__kd = e.timeStamp; }, true);
          // After the frame that shows the rows: a task queued in that frame's callback runs once it is painted.
          const after = (k) => () => requestAnimationFrame(() => setTimeout(() => { window[k] = performance.now(); }));
          new MutationObserver(after("__raf")).observe(document.body, { attributes: true, attributeFilter: ["data-search-drawn"] });
          new MutationObserver(after("__in")).observe(document.body, { attributes: true, attributeFilter: ["data-inside-drawn"] });
        })()`);
        for (const q of QUERIES)
          for (let round = 0; round < 3; round++) {
            await page.fill(".bar-input", "");
            let ticket = Number(await page.evaluate("Number(document.body.dataset.searchDrawn ?? 0)"));
            for (const ch of q) {
              if (ch === " ") {
                await page.keyboard.type(ch);
                continue;
              }
              await page.evaluate("window.__raf = 0; window.__in = 0");
              await page.keyboard.type(ch);
              await page.waitForFunction(
                `Number(document.body.dataset.searchDrawn ?? 0) > ${ticket} && window.__raf > window.__kd`,
                null,
                { timeout: 10000 },
              );
              bar.push(Number(await page.evaluate("window.__raf - window.__kd")));
              // The matches inside the note selected, asked once the results are in.
              // A note is selected whenever there are rows; its answer not drawn within 2 s is a miss,
              // counted and failing the bench, never left out of the timings.
              const expected = Number(await page.evaluate("Number(document.body.dataset.searchRows ?? 0)")) > 0;
              const got = await page
                .waitForFunction("window.__in > window.__kd", null, { timeout: 2000 })
                .then(() => true, () => false);
              if (got) inside.push(Number(await page.evaluate("window.__in - window.__kd")));
              else if (expected) insideMissed++;
              ticket = Number(await page.evaluate("Number(document.body.dataset.searchDrawn ?? 0)"));
            }
          }
        await page.keyboard.press("Escape");
        line("command bar, each key", stats(bar));
        held("command bar");
        if (inside.length) line("command bar, matches in note", stats(inside));
        if (insideMissed || !inside.length) {
          failed = true;
          console.log(`  command bar, matches in note   ${insideMissed} not drawn within 2 s  FAILED`);
        }

        // The Files filter and the Move panel: the whole query at once, until its newest daily
        // note is the first row of its kind.
        /** The newest daily note a query finds: its date, and the date as the screen says it. */
        const MON = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
        const newest = async (q: string) => {
          const c = new Context({ vault: vaultDir, cacheDir: cache });
          try {
            const r = (await command("files list").run(
              c,
              command("files list").input.parse({ filter: q }),
            )) as { rows: { kind: string; path: string }[] };
            const row = r.rows.find((x) => x.kind === "note");
            if (!row) throw new Error(`no row for "${q}"`);
            const day = row.path.replace(/^.*\//, "").replace(/\.md$/, "");
            const [, m, d] = day.split("-").map(Number) as [number, number, number];
            return { day, said: `${d} ${MON[m - 1]}` };
          } finally {
            c.close();
          }
        };
        const firstNote = (selector: string, name: string) =>
          `() => document.querySelector(${JSON.stringify(selector)})?.textContent === ${JSON.stringify(name)}`;
        const files: number[] = [];
        const move: number[] = [];
        // Timed inside the page, as the command bar is: from the field's input event to the frame
        // after the row wanted is in the page, never through the driver's own round trips.
        const timeInPage = async (selector: string, cond: string, act: () => Promise<void>) => {
          await page.evaluate(`(() => {
            window.__t0 = 0; window.__t1 = 0;
            const field = document.querySelector(${JSON.stringify(selector)});
            field.addEventListener("input", (e) => { window.__t0 = e.timeStamp; }, { capture: true, once: true });
            const seen = () => { try { return (${cond})(); } catch { return false; } };
            const obs = new MutationObserver(() => {
              if (!window.__t0 || !seen()) return;
              obs.disconnect();
              requestAnimationFrame(() => setTimeout(() => { window.__t1 = performance.now(); }));
            });
            obs.observe(document.body, { subtree: true, childList: true, characterData: true, attributes: true });
          })()`);
          await act();
          await page.waitForFunction("window.__t1 > 0", null, { timeout: 10000 });
          return Number(await page.evaluate("window.__t1 - window.__t0"));
        };
        const filter = page.getByLabel("Filter notes and folders");
        await filter.waitFor({ timeout: 20000 });
        for (const q of QUERIES) {
          const name = await newest(q);
          for (let round = 0; round < 5; round++) {
            await filter.fill("");
            await page.waitForTimeout(100);
            files.push(
              await timeInPage(
                ".files-filter",
                firstNote('.files-row[data-kind="note"] .files-name', name.day),
                () => filter.fill(q),
              ),
            );
          }
        }
        await filter.fill("");
        line("Files filter, whole query", stats(files));
        held("Files filter");
        await page.goto(`${page.url().replace(/#.*$/, "")}#/note/Start.md`);
        await page.locator(".live-editor .cm-line", { hasText: "Words to move." }).click();
        for (const q of QUERIES) {
          const name = await newest(q);
          for (let round = 0; round < 5; round++) {
            // Writing in the block again each time: Escape from the panel may leave the note at rest.
            await page.locator(".live-editor .cm-line", { hasText: "Words to move." }).click();
            await page.keyboard.press("Alt+Shift+KeyM");
            const input = page.locator("#move-block-to");
            await input.waitFor({ timeout: 5000 }).catch(async (e) => {
              await page.screenshot({ path: `${process.env.BENCH_SHOTS ?? tmpdir()}/day-search-move.png` });
              console.log(
                "  focus:",
                await page.evaluate(() => document.activeElement?.className),
                "url:",
                page.url(),
              );
              throw e;
            });
            move.push(
              await timeInPage(
                "#move-block-to",
                `() => [...document.querySelectorAll(".block-move-panel .folder-row")].some((e) => [${JSON.stringify(name.day)}, ${JSON.stringify(name.said)}].some((w) => e.textContent?.includes(w)))`,
                () => input.fill(q),
              ),
            );
            await page.keyboard.press("Escape");
            await page.locator(".block-move-panel").waitFor({ state: "detached" });
          }
        }
        line("Move panel, whole query", stats(move));
        held("Move panel");
        loop.disable();
        await page.close();
      } finally {
        await server.close();
        if (profiler) {
          const { profile } = await profiler.post("Profiler.stop");
          writeFileSync(`${profilePrefix}-${n}.cpuprofile`, JSON.stringify(profile));
          profiler.disconnect();
        }
      }
    } finally {
      rmSync(work, { recursive: true, force: true });
    }
  }
} finally {
  await browser.close();
}
if (failed) process.exitCode = 1;
