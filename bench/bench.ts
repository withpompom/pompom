// The four speed budgets, measured on generated vaults. Writes only to the system temp folder.
// Usage: pnpm bench [1000,10000,100000]
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { cpus, tmpdir, totalmem } from "node:os";
import { join } from "node:path";
import { Context, COMMANDS, SearchIndex, search, Vault } from "@pompom/core";
import { filterNotes } from "../packages/core/src/search/search.ts";
import { generateVault } from "@pompom/testkit";

const sizes = (process.argv[2] ?? "1000,10000").split(",").map(Number);
// atHand: the At hand tab's whole answer, set from the first bench (7 November 2026: p95 20 ms at
// 100,000 notes with 50 pins and a full record; docs/at-hand-tab-plan.md, section 7).
const BUDGET = { search: 100, open: 200, change: 1000, startup: 2000, recent: 30, atHand: 30 };

function stats(xs: number[]) {
  const s = [...xs].sort((a, b) => a - b);
  const p = (q: number) => s[Math.min(s.length - 1, Math.floor(q * s.length))] as number;
  return { p50: p(0.5), p95: p(0.95), max: p(1), n: s.length };
}
const fmt = (x: number) => (x < 10 ? x.toFixed(1) : x.toFixed(0));

/** Phrases taken from the vault, half English and half Chinese, typed one letter at a time. */
function keystrokes(vault: Vault): string[] {
  const files = vault.notes();
  const phrases: string[] = [];
  for (let i = 0; phrases.length < 16 && i < files.length * 4; i += Math.max(1, Math.floor(files.length / 60))) {
    const text = vault.read((files[i % files.length] as { path: string }).path).split("---")[2] ?? "";
    const m = phrases.length % 2 === 0 ? text.match(/\b[a-z]{4,} [a-z]{4,}\b/) : text.match(/[一-鿿]{4}/);
    if (m) phrases.push(m[0]);
  }
  return phrases.flatMap((p) => [...p].map((_, i) => p.slice(0, i + 1)).filter((q) => !q.endsWith(" ")));
}

const rows: string[] = [];
const emojiRows: string[] = [];
const results: Record<string, unknown> = { machine: { cpu: cpus()[0]?.model, cores: cpus().length, memoryGb: Math.round(totalmem() / 1e9), node: process.version }, sizes: {} };

for (const n of sizes) {
  const work = mkdtempSync(join(tmpdir(), `pompom-bench-${n}-`));
  const vaultDir = join(work, "vault");
  const cache = join(work, "cache");
  generateVault({ out: vaultDir, notes: n, seed: 1 });
  const vault = new Vault(vaultDir);

  let t = performance.now();
  const first = new SearchIndex(vault, cache);
  first.sync();
  first.close();
  const build = performance.now() - t;

  // Startup: open the existing index and check it against the vault, as the server does at start.
  t = performance.now();
  const idx = new SearchIndex(new Vault(vaultDir), cache);
  idx.sync();
  const startup = performance.now() - t;

  // Search after a keystroke.
  const qs = keystrokes(vault);
  const searchTimes: number[] = [];
  for (let rep = 0; rep < 2; rep++) {
    for (const q of qs) {
      const s = performance.now();
      search(idx, q, { limit: 20 });
      searchTimes.push(performance.now() - s);
    }
  }

  // Emoji (docs/emoji-plan.md, sections 7 and 9): the first build with the piece off, to compare
  // (within 5 percent); the fill when the piece is switched on (target under a minute at 100,000);
  // and search by emoji and emoji name, held to the keystroke budget.
  t = performance.now();
  const off = new SearchIndex(new Vault(vaultDir), join(work, "cache-off"), { emoji: false });
  off.sync();
  off.close();
  const buildOff = performance.now() - t;
  idx.db.exec("delete from emoji_fts; insert or replace into meta values ('emoji', 'filling'), ('emoji_at', '0')");
  t = performance.now();
  const filled = idx.fillEmoji();
  const fill = performance.now() - t;
  const emojiTimes: number[] = [];
  for (let rep = 0; rep < 5; rep++)
    for (const q of ["r", "ro", "roc", "rocket", "🚀", "火", "火箭", "笑", "👍🏽", "tada", "rocket launch", "🎉 新年", "🚀 the", "rocket the", '"red heart"']) {
      const s = performance.now();
      search(idx, q, { limit: 20 });
      emojiTimes.push(performance.now() - s);
    }
  // Title filtering (the Files panel's filter and the bar's names), whose emoji read is checked in full.
  for (let rep = 0; rep < 5; rep++)
    for (const q of ["rocket", "🚀", "🚀 the", '"red heart"']) {
      const s = performance.now();
      filterNotes(idx, q, { limit: 50 });
      emojiTimes.push(performance.now() - s);
    }

  // Open a note: its backlinks and links, through the links command. Rendering joins in step 9.
  const links = COMMANDS.find((c) => c.name === "links");
  const ctx = new Context({ vault: vaultDir, cacheDir: cache });
  ctx.index(); // Opened once, as the server holds it; not part of opening a note.
  const popular = (idx.db.prepare("select dest from links where status = 'ok' group by dest order by count(*) desc limit 10").all() as { dest: string }[]).map((r) => r.dest);
  // The screen shows the note and its first page of backlinks, then loads unlinked mentions after.
  const openTimes: number[] = [];
  const mentionTimes: number[] = [];
  for (const p of popular) {
    let s = performance.now();
    await links?.run(ctx, { note: p, limit: 200, mentions: false });
    openTimes.push(performance.now() - s);
    s = performance.now();
    await links?.run(ctx, { note: p, limit: 1, mentions: true });
    mentionTimes.push(performance.now() - s);
  }
  ctx.close();

  // At hand (docs/at-hand-plan.md, section 6): `recent` and `recent next` with a full record,
  // 20,000 opens over 30 days in many tabs, the budget 30 ms for the whole command.
  const { OpenRecord, MAX_ROWS } = await import("../packages/core/src/athand/record.ts");
  const record = OpenRecord.open(cache, vaultDir);
  const notePaths = vault.notes().map((x) => x.path);
  const start = Date.now() - 30 * 86_400_000 + 60_000;
  if (record) {
    record.db.transaction(() => {
      for (let i = 0; i < MAX_ROWS; i++) {
        const path = notePaths[(i * 7919) % Math.min(notePaths.length, 2000)] as string;
        // Eight opens in a row in one tab, about two minutes apart, so notes are followed by others
        // (each pair about ten times in 30 days) and Often next does its full work.
        record.record({ kind: "note", path, at: start + Math.floor((i / MAX_ROWS) * 29 * 86_400_000), tab: `bench-tab-${String(Math.floor(i / 8) % 50).padStart(4, "0")}` });
      }
    })();
    record.close();
  }
  // The At hand tab (docs/at-hand-tab-plan.md, section 7): 50 pins, and today's daily note linking
  // to 20 notes, so each part of `at-hand` is timed at its full size.
  // Pins among the opened notes, so pins take rows out of Recent and more edits are read, and among
  // what the asked notes are followed by (notePaths[i] by notePaths[i + 7919 mod the opened]), so
  // pins are left out of Often next before its three are counted.
  const openedCount = Math.min(notePaths.length, 2000);
  const pinned = Array.from({ length: 50 }, (_, k) => notePaths[(11 + k + 7919) % openedCount] as string);
  writeFileSync(join(vaultDir, "pompom.yaml"), `version: 1\npins:\n${pinned.map((p) => `  - ${JSON.stringify(p)}`).join("\n")}\n`);
  const { wall } = await import("../packages/core/src/tasks/clock.ts");
  const { macZone } = await import("../packages/core/src/tasks/reminders.ts");
  const day = wall(Date.now(), macZone()).slice(0, 10);
  const dailyPath = `Daily/${day}.md`;
  mkdirSync(join(vaultDir, "Daily"), { recursive: true });
  writeFileSync(join(vaultDir, dailyPath), `# ${day}\n\n${notePaths.slice(100, 120).map((p) => `[[${p.replace(/\.md$/, "")}]]`).join(" ")}\n`);
  idx.syncFile(dailyPath);
  const recent = COMMANDS.find((c) => c.name === "recent");
  const recentNext = COMMANDS.find((c) => c.name === "recent next");
  const pinsCommand = COMMANDS.find((c) => c.name === "pins");
  const atHand = COMMANDS.find((c) => c.name === "at-hand");
  const handCtx = new Context({ vault: vaultDir, cacheDir: cache, client: "browser" });
  // As the server holds them from its start: the index and the writer (whose records and held
  // At hand record `recent` reads). The first ask after a start still opens the record and is
  // counted, so the max is that first ask.
  handCtx.index();
  handCtx.writer();
  const recentTimes: number[] = [];
  const nextTimes: number[] = [];
  const pinsTimes: number[] = [];
  const tabTimes: number[] = [];
  for (let i = 0; i < 40; i++) {
    let s = performance.now();
    await recent?.run(handCtx, recent.input.parse({ note: notePaths[i], limit: 8, skip: ["conversation"] }));
    recentTimes.push(performance.now() - s);
    s = performance.now();
    await recentNext?.run(handCtx, recentNext.input.parse({ note: notePaths[i] }));
    nextTimes.push(performance.now() - s);
    s = performance.now();
    await pinsCommand?.run(handCtx, pinsCommand.input.parse({}));
    pinsTimes.push(performance.now() - s);
    s = performance.now();
    const tab = (await atHand?.run(handCtx, atHand.input.parse({ note: notePaths[i], skip: ["conversation"] }))) as { pinned: unknown[]; next: { reason: string }[] } | undefined;
    tabTimes.push(performance.now() - s);
    if (i === 0 && (tab?.pinned.length !== 50 || !tab.next.some((x) => x.reason === "often") || !tab.next.some((x) => x.reason === "today")))
      throw new Error("at-hand did not see the pins, Often next and today's links");
  }
  handCtx.close();

  // A saved change, until search and backlinks show it. The file watcher adds about 50 ms on top.
  const changeTimes: number[] = [];
  const target = (vault.notes()[Math.floor(n / 2)] as { path: string }).path;
  for (let i = 0; i < 10; i++) {
    const word = `zqchange${i}x`;
    writeFileSync(join(vaultDir, target), `${readFileSync(join(vaultDir, target), "utf8")}\n\n${word} [[${popular[0]?.replace(/\.md$/, "")}]]\n`);
    const s = performance.now();
    idx.syncFile(target);
    const found = search(idx, word).some((r) => r.path === target);
    const back = idx.db.prepare("select 1 from links l join notes n on n.id = l.src where n.path = ? and l.dest = ?").get(target, popular[0]);
    changeTimes.push(performance.now() - s);
    if (!found || !back) throw new Error("change not visible");
  }
  idx.close();

  const r = { notes: n, buildSeconds: build / 1000, startupMs: startup, search: stats(searchTimes), open: stats(openTimes), mentions: stats(mentionTimes), change: stats(changeTimes), recent: stats(recentTimes), recentNext: stats(nextTimes), pins: stats(pinsTimes), atHand: stats(tabTimes) };
  (results.sizes as Record<string, unknown>)[n] = r;
  const emoji = { buildOffSeconds: buildOff / 1000, fillSeconds: fill / 1000, filled, search: stats(emojiTimes) };
  (results.sizes as Record<string, Record<string, unknown>>)[n] = { ...r, emoji };
  const mark = (v: number, b: number) => `${fmt(v)} ${v <= b ? "ok" : "OVER"}`;
  rows.push(
    `| ${n.toLocaleString()} | ${mark(r.search.p95, BUDGET.search)} (max ${fmt(r.search.max)}) | ${mark(r.open.p95, BUDGET.open)} | ${fmt(r.mentions.p95)} | ${mark(r.change.p95, BUDGET.change)} | ${mark(startup, BUDGET.startup)} | ${mark(r.recent.p95, BUDGET.recent)} (max ${fmt(r.recent.max)}) | ${fmt(r.recentNext.p95)} | ${fmt(r.pins.p95)} | ${mark(r.atHand.p95, BUDGET.atHand)} (max ${fmt(r.atHand.max)}) | ${(build / 1000).toFixed(1)} s |`,
  );
  emojiRows.push(`| ${n.toLocaleString()} | ${(build / 1000).toFixed(1)} s | ${(buildOff / 1000).toFixed(1)} s (${(((build - buildOff) / buildOff) * 100).toFixed(1)}%) | ${(fill / 1000).toFixed(2)} s for ${filled.toLocaleString()} notes | ${mark(emoji.search.p95, BUDGET.search)} (max ${fmt(emoji.search.max)}) |`);
  rmSync(work, { recursive: true, force: true });
  console.error(`done ${n}`);
}

console.log("| Notes | Search p95, ms | Open p95, ms | Mentions after, p95 ms | Change p95, ms | Startup, ms | At hand p95, ms | Often next p95, ms | Pins (50) p95, ms | At hand tab p95, ms | First build |");
console.log("| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |");
for (const r of rows) console.log(r);
console.log("\n| Notes | Build, emoji on | Build, emoji off (on's extra) | Fill when switched on | Emoji search p95, ms |");
console.log("| --- | --- | --- | --- | --- |");
for (const r of emojiRows) console.log(r);
console.log(`\nMachine: ${JSON.stringify(results.machine)}`);
writeFileSync(join(tmpdir(), "pompom-bench-latest.json"), JSON.stringify(results, null, 2));
