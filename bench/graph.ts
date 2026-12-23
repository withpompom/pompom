// The Graph's map: the first build, topics first, a topic's notes, a saved change reaching the map,
// a tidy, and the outside route, on generated vaults. Writes only to the system temp folder.
// Usage: pnpm bench:graph [1000,10000,100000]
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { COMMANDS, Context } from "@pompom/core";
import { dailyTopics } from "../packages/core/src/graph/service.ts";
import { GraphStore } from "../packages/core/src/graph/store.ts";
import { Scope } from "../packages/core/src/privacy/scope.ts";
import { generateVault } from "@pompom/testkit";

const sizes = (process.argv[2] ?? "1000,10000,100000").split(",").map(Number);
const ms = (x: number) => (x < 10 ? x.toFixed(1) : x.toFixed(0));
const cmd = (name: string) => {
  const c = COMMANDS.find((x) => x.name === name);
  if (!c) throw new Error(`no command ${name}`);
  return c;
};

let failed = false;
for (const n of sizes) {
  const work = mkdtempSync(join(tmpdir(), `pompom-bench-graph-${n}-`));
  const vaultDir = join(work, "vault");
  const cache = join(work, "cache");
  try {
    generateVault({ out: vaultDir, notes: n, seed: 1 });
    const ctx = new Context({ vault: vaultDir, cacheDir: cache });
    let t = performance.now();
    ctx.index();
    const indexed = performance.now() - t;
    const run = async (name: string, input: Record<string, unknown>) => {
      const c = cmd(name);
      t = performance.now();
      const out = (await c.run(ctx, c.input.parse(input))) as Record<string, any>;
      return { out, took: performance.now() - t };
    };
    console.log(`\n${n.toLocaleString()} notes: indexed in ${(indexed / 1000).toFixed(1)} s`);
    const first = await run("graph map", {});
    console.log(`  first map (find topics, lay out)  ${ms(first.took)} ms  ${first.out.topics.length} topics`);
    const warm: number[] = [];
    for (let i = 0; i < 7; i++) warm.push((await run("graph map", {})).took);
    warm.sort((a, b) => a - b);
    const topicsFirst = warm[Math.floor(warm.length / 2)] as number;
    console.log(`  topics first, kept map            p50 ${ms(topicsFirst)} ms  max ${ms(warm[warm.length - 1] as number)} ms  ${topicsFirst < 1000 ? "ok" : "OVER 1 s"}`);
    if (topicsFirst >= 1000) failed = true;
    const biggest = [...first.out.topics].sort((a: any, b: any) => b.notes - a.notes)[0];
    const open = await run("graph map", { topic: biggest.id });
    console.log(`  biggest topic (${biggest.notes} notes, opens ${biggest.opens})  ${ms(open.took)} ms  returned ${open.out.shown?.notes.length ?? `${open.out.topics.length} sub-topics`}`);
    const hub = first.out.topics[0];
    void hub;
    // A saved change: a new note linking to an existing one reaches the map.
    const index = ctx.index();
    writeFileSync(join(vaultDir, "Fresh note.md"), `# Fresh note\n\nSee [[${(index.db.prepare("select title from notes where path not like 'Private/%' order by path limit 1 offset 3").get() as { title: string }).title}]].\n`);
    t = performance.now();
    index.sync();
    const synced = performance.now() - t;
    const changed = await run("graph map", {});
    // The index taking in the file is the index's own work (the server's watcher does it per note);
    // the map's part is what this command adds.
    console.log(
      `  a saved change: index ${ms(synced)} ms, then the map ${ms(changed.took)} ms  ${changed.took < 1000 ? "ok" : "OVER 1 s"}`,
    );
    if (changed.took >= 1000) failed = true;
    const around = await run("graph around", { note: "Fresh note", depth: 2 });
    console.log(`  around a note, 2 deep             ${ms(around.took)} ms  ${around.out.notes.length} notes`);
    const tidy = await run("graph map", { tidy: true });
    console.log(`  tidy                              ${ms(tidy.took)} ms  ${tidy.out.tidied.moved} notes moved`);
    const undo = await run("graph map", { undoTidy: true });
    console.log(`  back to the old map               ${ms(undo.took)} ms`);
    const m = cmd("graph map");
    const outside = async () => {
      const scope = new Scope(ctx.index(), ctx.vault());
      t = performance.now();
      await m.scoped?.({ scope, now: Date.now() }, m.input.parse({}));
      return performance.now() - t;
    };
    const cold = await outside();
    const warmOutside = await outside();
    console.log(`  outside route, topics first       ${ms(cold)} ms, again with nothing changed ${ms(warmOutside)} ms`);
    // The questions: the filter box as it is typed (under 100 ms), the ways in, the sentences.
    const typed: number[] = [];
    for (const text of ["#", "#t", "since March", "since March robot", "本周", "not private"])
      typed.push((await run("graph filter", { text, limit: 200 })).took);
    typed.sort((a, b) => a - b);
    const typing = typed[typed.length - 1] as number;
    console.log(`  filter box, as typed              p50 ${ms(typed[Math.floor(typed.length / 2)] as number)} ms  max ${ms(typing)} ms  ${typing < 100 ? "ok" : "OVER 100 ms"}`);
    if (typing >= 100) failed = true;
    const ways = await run("graph ways", {});
    console.log(`  ways in                           ${ms(ways.took)} ms`);
    const said = await run("graph summary", {});
    console.log(`  sentences                         ${ms(said.took)} ms  ${said.out.sentences.length} said`);
    const f = cmd("graph filter");
    const scopeF = new Scope(ctx.index(), ctx.vault());
    t = performance.now();
    await f.scoped?.({ scope: scopeF, now: Date.now() }, f.input.parse({ text: "since March" }));
    console.log(`  outside route, filter             ${ms(performance.now() - t)} ms`);
    // The Graph screen as it opens: what it asks for, one after another (the budget is the sum).
    const opening = [
      ["graph map", { all: true }],
      ["graph ways", { limit: 3000 }],
      ["graph summary", {}],
      ["graph views", {}],
      ["graph history", {}],
    ] as const;
    let opened = 0;
    const parts: string[] = [];
    for (const [name, input] of opening) {
      const r = await run(name, input as Record<string, unknown>);
      opened += r.took;
      parts.push(`${name} ${ms(r.took)}`);
    }
    console.log(`  the Graph screen opens            ${ms(opened)} ms  ${opened < 1000 ? "ok" : "OVER 1 s"}  (${parts.join(", ")})`);
    if (opened >= 1000) failed = true;
    // The daily step: a new note linked into a topic, then only what changed is looked at.
    const here = ctx.index();
    writeFileSync(join(vaultDir, "Daily fresh.md"), `# Daily fresh\n\nSee [[Fresh note]].\n`);
    here.sync();
    await run("graph map", {});
    const store = new GraphStore(here.cacheDir);
    t = performance.now();
    const daily = dailyTopics({ index: here, store });
    console.log(`  daily step                        ${ms(performance.now() - t)} ms  ${daily.moved} moved, ${daily.created} new topics`);
    store.close();
    ctx.close();
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}
if (failed) process.exitCode = 1;
