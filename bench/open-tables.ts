// Opening a note that holds a large table, now that the editor draws tables from Reading's HTML
// (docs/rendering-consistency-plan.md, step 11; docs/table-editor-plan.md, "Very large tables"):
// from asking for the note to the table drawn on screen, against the 200 ms open-a-note budget.
//
// Also the two huge cases the plan asks to time before cell editing is built ("Very large tables"):
// a table of the most rows GFM allows in a note of 100 KB (one-letter rows, which GFM reads as rows
// of a one-column table), and a table with one cell of about 100 KB.
//
// Then a 400-row view sorted, shown only and found (smart tables, step 5), against one frame.
//
// Usage: pnpm bench:tables. Writes only to the system temp folder.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Keychain } from "@pompom/core";
import { startServer } from "@pompom/server";
import { memoryKeychain } from "@pompom/testkit";
import { chromium } from "playwright";

process.env.POMPOM_HOME ??= mkdtempSync(join(tmpdir(), "pompom-bench-home-"));
const BUDGET = 200;
const SIZES = [2, 200, 400, 1000];
// Smart tables (docs/smart-table-plan.md, Speed): BENCH_PLAIN=1 times the same build without the
// columns' kinds drawn; each run also says what drawing the kinds took, against the 5 ms gate.
const PLAIN = process.env.BENCH_PLAIN === "1";

function table(rows: number): string {
  const head = "| Run | Date | Model | Horizon | Pads | Surface | Result | Notes | Done | Cost | Share |";
  const rule = "| --- | --- | --- | ---: | --- | --- | --- | --- | --- | --- | --- |";
  const body = Array.from(
    { length: rows },
    (_, i) =>
      `| r-${i} | 2026-09-${String((i % 28) + 1).padStart(2, "0")} | latent-small-v${i % 3} | ${i % 90} | silicone | laminate | ${i % 2 ? "held" : "slipped"} | row ${i} | ${i % 3 ? "[x]" : "[ ]"} | €${i * 7}.${String(i % 100).padStart(2, "0")} | ${i % 101}% |`,
  );
  return [head, rule, ...body].join("\n");
}

const work = mkdtempSync(join(tmpdir(), "pompom-tables-"));
const vault = join(work, "vault");
mkdirSync(vault, { recursive: true });
writeFileSync(join(vault, "Start.md"), "# Start\n\nA small note to open first.\n");
for (const n of SIZES)
  writeFileSync(
    join(vault, `Table ${n}.md`),
    `# Table ${n}\n\nRuns, one a row.\n\n${table(n)}\n\nAfter the table.\n`,
  );
// The plan's worked example, a renewal table, at the editor's 400 rows.
const kinds = ["ID", "Insurance", "Tax", "Other"];
writeFileSync(
  join(vault, "Renewals 400.md"),
  `# Renewals\n\n| Name | Renewal date | Type | Nr. |\n| --- | --- | --- | --- |\n${Array.from(
    { length: 400 },
    (_, i) =>
      `| ${["📱", "🚘", "🏠", "🇮🇪"][i % 4]} Thing ${i} | 20${26 + (i % 3)}.0${(i % 9) + 1}.1${i % 10} | ${kinds[i % 4]} | ${i % 2 ? `EX${1000000 + i}` : ""} |`,
  ).join("\n")}\n`,
);
const LIMIT = 100 * 1024 - 200;
const ROWS = Math.floor((LIMIT - 40) / 2);
const huge: Record<string, string> = {
  [`Table of ${ROWS} rows`]: `# Rows\n\n| a |\n| - |\n${"x\n".repeat(ROWS)}\nAfter.\n`,
  "Table of one 100 KB cell": `# Cell\n\n| a | b |\n| - | - |\n| ${"word ".repeat(Math.floor((LIMIT - 60) / 5))}| b |\n\nAfter.\n`,
};
// BENCH_SMALL=1: the sizes only, without the two huge notes (the kinds' gate needs no 50,000 rows).
if (process.env.BENCH_SMALL === "1") for (const k of Object.keys(huge)) delete huge[k];
for (const [name, text] of Object.entries(huge)) writeFileSync(join(vault, `${name}.md`), text);
const server = await startServer({
    keychain: memoryKeychain() as unknown as Keychain,
  vault,
  cacheDir: join(work, "cache"),
  port: 0,
  webRoot: "apps/web/dist",
});
while (!server.host.status.lastSync) await new Promise((r) => setTimeout(r, 50));
const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1280, height: 900 }, bypassCSP: true });
await page.addInitScript((plain) => {
  const g = globalThis as { __pompomPlainTables?: boolean; __pompomKindsTimes?: number[] };
  g.__pompomKindsTimes = [];
  (g as { __pompomKindsRead?: number[] }).__pompomKindsRead = [];
  (g as { __pompomKindsAhead?: number[] }).__pompomKindsAhead = [];
  if (plain) g.__pompomPlainTables = true;
}, PLAIN);
const lines: string[] = [];
try {
  await page.goto(server.signInUrl());
  // BENCH_VIEW=1: only the 400-row view's redraws, not the openings.
  const opened = process.env.BENCH_VIEW === "1" ? [] : [...SIZES.map((n) => `Table ${n}`), "Renewals 400", ...Object.keys(huge)];
  for (const n of opened) {
    const times: number[] = [];
    const kinds: number[] = [];
    const reads: number[] = [];
    const aheads: number[] = [];
    for (let i = 0; i < 12; i++) {
      await page.goto(`${server.url}/#/note/Start.md`);
      await page.locator(".live-editor .cm-content").waitFor();
      await page.waitForTimeout(300);
      const t = (await page.evaluate(`(async () => {
        // A first opening every time: what was read on an earlier one is forgotten.
        globalThis.__pompomKindsForget?.();
        globalThis.__pompomKindsAhead?.splice(0);
        const t0 = performance.now();
        location.hash = "#/note/" + encodeURIComponent(${JSON.stringify(`${n}.md`)});
        await new Promise((resolve) => {
          const look = () => {
            if (document.querySelector(".cm-lp-drawn-table table, .cm-lp-table")) requestAnimationFrame(() => resolve(null));
            else requestAnimationFrame(look);
          };
          look();
        });
        return performance.now() - t0;
      })()`)) as number;
      const drawn = (await page.evaluate(
        "(globalThis.__pompomKindsTimes ?? []).splice(0)",
      )) as number[];
      const readOnly = (await page.evaluate(
        "(globalThis.__pompomKindsRead ?? []).splice(0)",
      )) as number[];
      const aheadOnly = (await page.evaluate(
        "(globalThis.__pompomKindsAhead ?? []).splice(0)",
      )) as number[];
      // The first is the server's cold start for the note: not counted.
      if (i > 0) {
        times.push(t);
        kinds.push(drawn.reduce((a, b) => a + b, 0));
        reads.push(readOnly.reduce((a, b) => a + b, 0));
        aheads.push(aheadOnly.reduce((a, b) => a + b, 0));
      }
    }
    times.sort((a, b) => a - b);
    const median = times[Math.floor(times.length / 2)] as number;
    kinds.sort((a, b) => a - b);
    const kindsMedian = kinds[Math.floor(kinds.length / 2)] as number;
    reads.sort((a, b) => a - b);
    const readMedian = reads[Math.floor(reads.length / 2)] as number;
    aheads.sort((a, b) => a - b);
    const aheadMedian = aheads[Math.floor(aheads.length / 2)] as number;
    lines.push(
      `${n}${PLAIN ? " (plain)" : ""}: opened and drawn in ${median.toFixed(0)} ms (median of ${times.length}, worst ${(times[times.length - 1] as number).toFixed(0)} ms) ${median <= BUDGET ? "ok" : "OVER"}; kinds drawn in ${kindsMedian.toFixed(1)} ms (read ${readMedian.toFixed(1)}; read ahead ${aheadMedian.toFixed(1)}, while the drawing was on its way) ${kindsMedian <= 5 ? "ok" : "OVER the 5 ms gate"}`,
    );
  }
  // Step 5 (docs/smart-table-plan.md, Speed): sorting, Show only and find redraw a 400-row view by
  // moving rows, within one frame: the work from the press to the frame painted after it.
  await page.goto(`${server.url}/#/note/Renewals%20400.md`);
  await page.locator(".cm-lp-drawn-table table").waitFor();
  await page.waitForTimeout(500);
  // Each press timed to the frame after it, and split: the script, then the layout it forced.
  type Time = { all: number; script: number; layout: number };
  const timed = async (press: string) =>
    (await page.evaluate(`(async () => {
      const t0 = performance.now();
      ${press}
      const t1 = performance.now();
      void document.body.offsetHeight;
      const t2 = performance.now();
      // From the next frame's start to after its paint: the browser's own work, the wait for the
      // frame left out.
      const t3 = await new Promise((r) => requestAnimationFrame(() => r(performance.now())));
      await new Promise((r) => setTimeout(r, 0));
      const work = t1 - t0 + (t2 - t1) + (performance.now() - t3);
      return { all: work, script: t1 - t0, layout: t2 - t1 };
    })()`)) as Time;
  const views: Record<string, Time[]> = { sort: [], "Show only": [], find: [] };
  const arrow = `document.querySelectorAll(".cm-table-sort")[1].click();`;
  const typed = (value: string) =>
    `const f = document.querySelector(".cm-table-find-field"); f.value = ${JSON.stringify(value)}; f.dispatchEvent(new InputEvent("input", { bubbles: true }));`;
  for (let i = 0; i < 8; i++) {
    for (let k = 0; k < 3; k++) views.sort?.push(await timed(arrow));
    await page.locator(".cm-lp-drawn-table tbody tr").first().locator("td").nth(2).hover();
    await page.locator(".cm-table-handle.is-col").click();
    await page.getByRole("menuitem", { name: "Show only Tax" }).waitFor();
    views["Show only"]?.push(
      await timed(
        `Array.from(document.querySelectorAll('[role="menuitem"]')).find((m) => m.textContent.includes("Show only Tax")).click();`,
      ),
    );
    await page.getByRole("button", { name: "Show all" }).click();
    await page.waitForTimeout(100);
    if (!(await page.locator(".cm-table-find-field").count()))
      await page.evaluate(`document.querySelector(".cm-table-find").click()`);
    for (const value of ["t", "th", "thi", "thin", "thing", "thing ", "thing 1", ""])
      views.find?.push(await timed(typed(value)));
  }
  // Typing in a cell is timed by test/table-spike.test.ts ("the typing budget in a cell"), which
  // waits for each key's frame; a key typed in a view's table does no view work (the cell editor's
  // own edits skip patching the drawing's rows).

  // BENCH_PROFILE=1: where the sort's time goes, by function (self time), from a CPU profile.
  if (process.env.BENCH_PROFILE === "1") {
    const cdp = await page.context().newCDPSession(page);
    await cdp.send("Profiler.enable");
    await cdp.send("Profiler.setSamplingInterval", { interval: 100 });
    await cdp.send("Profiler.start");
    for (let k = 0; k < 30; k++) await timed(arrow);
    const { profile } = (await cdp.send("Profiler.stop")) as {
      profile: {
        nodes: {
          id: number;
          callFrame: { functionName: string; url: string; lineNumber: number };
          children?: number[];
        }[];
        samples: number[];
        timeDeltas: number[];
      };
    };
    const self = new Map<string, number>();
    const byId = new Map(profile.nodes.map((n) => [n.id, n]));
    const parent = new Map<number, number>();
    for (const n of profile.nodes) for (const c of n.children ?? []) parent.set(c, n.id);
    const name = (id: number | undefined) => {
      const f = id === undefined ? undefined : byId.get(id)?.callFrame;
      return f ? `${f.functionName || "(anonymous)"}:${f.lineNumber}` : "";
    };
    profile.samples.forEach((id, i) => {
      // Each function by its three callers, so a browser call says where it was made from.
      const chain = [id];
      for (let k = 0; k < 3; k++) {
        const up = parent.get(chain[chain.length - 1] as number);
        if (up === undefined) break;
        chain.push(up);
      }
      const key = chain.map(name).join(" < ");
      self.set(key, (self.get(key) ?? 0) + (profile.timeDeltas[i] ?? 0) / 1000);
    });
    for (const [k, ms] of [...self].sort((a, b) => b[1] - a[1]).slice(0, 25))
      lines.push(`  ${(ms / 30).toFixed(2)} ms a sort  ${k}`);
  }
  const mid = (xs: number[]) => xs.sort((a, b) => a - b)[Math.floor(xs.length / 2)] as number;
  for (const [what, list] of Object.entries(views)) {
    const all = list.map((t) => t.all).sort((a, b) => a - b);
    const p95 = all[Math.floor(all.length * 0.95)] as number;
    lines.push(
      `Renewals 400, ${what}: redrawn in ${mid(all).toFixed(1)} ms (median of ${all.length}, 95th ${p95.toFixed(1)}, worst ${(all[all.length - 1] as number).toFixed(1)}; script ${mid(list.map((t) => t.script)).toFixed(1)}, layout ${mid(list.map((t) => t.layout)).toFixed(1)}) ${p95 <= 16.7 ? "ok" : "OVER one frame"}`,
    );
  }
} finally {
  await browser.close();
  await server.close();
  rmSync(work, { recursive: true, force: true });
}
console.log(lines.join("\n"));
