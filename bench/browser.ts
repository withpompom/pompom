// The four speed budgets as a person feels them: in a real browser, through the server.
// Usage: pnpm bench:browser [1000,10000,100000]. Writes only to the system temp folder.
import { appendFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { askServer, SearchIndex, Vault, type Keychain } from "@pompom/core";
import { startServer } from "@pompom/server";
import { generateVault, memoryKeychain } from "@pompom/testkit";
import { chromium } from "playwright";

// Locks and sockets for these throwaway vaults stay out of the real Application Support folder.
process.env.POMPOM_HOME ??= mkdtempSync(join(tmpdir(), "pompom-bench-home-"));

const sizes = (process.argv[2] ?? "1000,10000").split(",").map(Number);
const BUDGET = { search: 100, open: 200, change: 1000, startup: 2000 };
const stats = (xs: number[]) => {
  const s = [...xs].sort((a, b) => a - b);
  const p = (q: number) => s[Math.min(s.length - 1, Math.floor(q * s.length))] as number;
  return { p50: p(0.5), p95: p(0.95), max: p(1) };
};
const fmt = (x: number) => (x < 10 ? x.toFixed(1) : x.toFixed(0));
const mark = (v: number, b: number) => `${fmt(v)} ${v <= b ? "ok" : "OVER"}`;
const rows: string[] = [];
const browser = await chromium.launch();

for (const n of sizes) {
  const work = mkdtempSync(join(tmpdir(), `pompom-browser-${n}-`));
  const vaultDir = join(work, "vault");
  const cache = join(work, "cache");
  generateVault({ out: vaultDir, notes: n, seed: 1 });
  // The index exists already, as it does on any start after the first.
  const first = new SearchIndex(new Vault(vaultDir), cache);
  first.sync();
  const popular = (first.db.prepare("select dest from links where status = 'ok' group by dest order by count(*) desc limit 8").all() as { dest: string }[]).map((r) => r.dest);
  const phrases: string[] = [];
  for (const p of popular) {
    const text = readFileSync(join(vaultDir, p), "utf8").split("---")[2] ?? "";
    const m = phrases.length % 2 === 0 ? text.match(/\b[a-z]{4,} [a-z]{4,}\b/) : text.match(/[一-鿿]{4}/);
    if (m) phrases.push(m[0]);
  }
  // Half the English phrases are typed with a slip: two letters swapped in the first word.
  for (let i = 0; i < phrases.length; i += 4) {
    const p = phrases[i] as string;
    if (/^[a-z]{5,}/.test(p)) phrases[i] = `${p[0]}${p[2]}${p[1]}${p.slice(3)}`;
  }
  first.close();

  // Startup: the server starts, and the home screen shows the vault.
  // CSP is bypassed for the measuring tool only: Playwright's waiting helpers evaluate strings, which
  // the app's own policy rightly forbids. The app itself is unchanged.
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, bypassCSP: true });
  let t = performance.now();
  const server = await startServer({
    keychain: memoryKeychain() as unknown as Keychain,
    vault: vaultDir,
    cacheDir: cache,
    port: 0,
    webRoot: "apps/web/dist",
  });
  await page.goto(server.signInUrl());
  await page.waitForFunction("document.body.dataset.homeShown", null, { timeout: 60000 });
  const startup = performance.now() - t;
  while (!server.host.status.lastSync) await new Promise((r) => setTimeout(r, 50));

  // Search: each keystroke until its results are drawn.
  const searchTimes: number[] = [];
  // The command bar opens over the screen with Cmd-K.
  await page.keyboard.press("ControlOrMeta+k");
  await page.locator(".bar-input").waitFor();
  for (const phrase of phrases) {
    await page.fill(".bar-input", "");
    let ticket = Number(await page.evaluate("Number(document.body.dataset.searchDrawn ?? 0)"));
    for (const ch of phrase) {
      if (ch === " ") {
        await page.keyboard.type(ch);
        continue;
      }
      t = performance.now();
      await page.keyboard.type(ch);
      // The answer for this keystroke, or a later one, has been drawn.
      await page.waitForFunction(`Number(document.body.dataset.searchDrawn ?? 0) > ${ticket} && new Promise((r) => requestAnimationFrame(() => r(true)))`, null, { timeout: 10000 });
      searchTimes.push(performance.now() - t);
      ticket = Number(await page.evaluate("Number(document.body.dataset.searchDrawn ?? 0)"));
    }
  }
  await page.keyboard.press("Escape");

  // Open a note: from a click until the note and its backlinks are drawn.
  const openTimes: number[] = [];
  for (const p of popular) {
    const href = `#/note/${p.split("/").map(encodeURIComponent).join("/")}`;
    t = performance.now();
    await page.evaluate(`location.hash = ${JSON.stringify(href)}`);
    await page.waitForFunction(`document.body.dataset.noteShown === ${JSON.stringify(p)} && new Promise((r) => requestAnimationFrame(() => r(true)))`, null, { timeout: 10000 });
    openTimes.push(performance.now() - t);
  }
  console.log(`  opens, in order: ${openTimes.map((x) => Math.round(x)).join(", ")} ms`);

  // A saved change: from writing the file until the open page shows it.
  const changeTimes: number[] = [];
  const target = popular[0] as string;
  const other = popular[1] as string;
  // Through the CLI's socket: the server answers only signed-in browsers and this Mac's user.
  const api = async (cmd: string, body: unknown) =>
    (await askServer(server.socket, "POST", `/api/${cmd}`, body)).json as {
      results?: { path: string }[];
      backlinks?: { from: string; text?: string }[];
    };
  await page.evaluate(`location.hash = ${JSON.stringify(`#/note/${target.split("/").map(encodeURIComponent).join("/")}`)}`);
  await page.waitForFunction(`document.body.dataset.noteShown === ${JSON.stringify(target)}`, null, { timeout: 10000 });
  for (let i = 0; i < 5; i++) {
    const word = `zqbrowser${i}x`;
    t = performance.now();
    appendFileSync(join(vaultDir, target), `\n\n${word} [[${other.replace(/\.md$/, "")}]]\n`);
    // On the open page, in search, and in the other note's backlinks.
    // One page: the note opens ready to write, in the editor; at rest it is drawn as .note-body.
    // The editor draws only the lines in view, so its whole text is read from its state.
    await page.waitForFunction(`(document.querySelector(".live-editor")?.liveView?.state.doc.toString() ?? document.querySelector(".note-body")?.textContent ?? "").includes(${JSON.stringify(word)})`, null, { timeout: 10000 });
    for (;;) {
      const found = (await api("search", { query: word })).results?.some((r) => r.path === target);
      // This change's own link, not one written earlier: its paragraph holds this word.
      const linked = (await api("links", { note: other, mentions: false, limit: 5000 })).backlinks?.some(
        (b) => b.from === target && (b as { text?: string }).text?.includes(word),
      );
      if (found && linked) break;
      if (performance.now() - t > 10000) throw new Error("change not visible in search and backlinks");
      await new Promise((r) => setTimeout(r, 10));
    }
    changeTimes.push(performance.now() - t);
    await new Promise((r) => setTimeout(r, 200));
  }

  // The graph: how long until drawn, and the longest the page went without a frame meanwhile.
  // A fresh load straight onto the Graph: the left column's Map may already be drawn on a note's
  // page, and then the Graph screen would seem to draw at once.
  const loadStart = performance.now();
  await page.goto(`${page.url().replace(/#.*$/, "")}#/graph`, { waitUntil: "domcontentloaded" });
  const graph = (await page.evaluate(`(async () => {
    let last = performance.now(); let worst = 0; let done = false;
    const tick = () => { const now = performance.now(); worst = Math.max(worst, now - last); last = now; if (!done) requestAnimationFrame(tick); };
    requestAnimationFrame(tick);
    const start = performance.now();
    while (!document.body.dataset.graphDrawn && performance.now() - start < 120000) await new Promise((r) => setTimeout(r, 50));
    done = true;
    return { drawn: Math.round(performance.now() - start), worstFrame: Math.round(worst) };
  })()`)) as { drawn: number; worstFrame: number };
  graph.drawn = Math.round(performance.now() - loadStart);

  await page.close();
  await server.close();

  // Search while the first build is still running: a fresh cache, typing straight away.
  const buildingTimes: number[] = [];
  const freshCache = join(work, "cache-fresh");
  const building = await startServer({
    keychain: memoryKeychain() as unknown as Keychain,
    vault: vaultDir,
    cacheDir: freshCache,
    port: 0,
    webRoot: "apps/web/dist",
  });
  const page2 = await browser.newPage({ viewport: { width: 1440, height: 900 }, bypassCSP: true });
  await page2.goto(building.signInUrl());
  await page2.locator(".command-bar").waitFor();
  await page2.keyboard.press("ControlOrMeta+k");
  await page2.locator(".bar-input").waitFor();
  for (const phrase of phrases.slice(0, 4)) {
    await page2.fill(".bar-input", "");
    let ticket = Number(await page2.evaluate("Number(document.body.dataset.searchDrawn ?? 0)"));
    for (const ch of phrase.replace(/ /g, "")) {
      t = performance.now();
      await page2.keyboard.type(ch);
      await page2.waitForFunction(`Number(document.body.dataset.searchDrawn ?? 0) > ${ticket}`, null, { timeout: 10000 });
      buildingTimes.push(performance.now() - t);
      ticket = Number(await page2.evaluate("Number(document.body.dataset.searchDrawn ?? 0)"));
    }
  }
  const stillBuilding = !building.host.status.lastSync;
  await page2.close();
  await building.close();
  const b = stats(buildingTimes);
  const s = stats(searchTimes);
  const o = stats(openTimes);
  const c = stats(changeTimes);
  rows.push(`| ${n.toLocaleString()} | ${mark(s.p95, BUDGET.search)} (max ${fmt(s.max)}) | ${fmt(b.p95)}${stillBuilding ? "" : " (build finished first)"} | ${mark(o.p95, BUDGET.open)} | ${mark(c.p95, BUDGET.change)} | ${mark(startup, BUDGET.startup)} | ${(graph.drawn / 1000).toFixed(1)} s, worst frame ${graph.worstFrame} ms |`);
  rmSync(work, { recursive: true, force: true });
  console.error(`done ${n}`);
}
await browser.close();
console.log("| Notes | Keystroke to results drawn, p95 ms | Same, during the first build | Click to note drawn, p95 ms | Saved change in page, search and backlinks, p95 ms | Start to usable screen, ms | Graph |");
console.log("| --- | --- | --- | --- | --- | --- | --- |");
for (const r of rows) console.log(r);
writeFileSync(join(tmpdir(), "pompom-bench-browser-latest.md"), rows.join("\n"));
