// Probe (Stream C, 19 November 2026): the cost of syncPaths on CHANGED notes as the vault grows (Part C2c).
import { appendFileSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { Session } from "node:inspector/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SearchIndex, Vault } from "@pompom/core";
import { generateVault } from "@pompom/testkit";
const N = Number(process.argv[2] ?? 10000);
const { createRequire } = await import("node:module");
const req = createRequire(join(process.cwd(), "packages/core/package.json"));
const Database = req("better-sqlite3");
const probeDb = new Database(":memory:");
const Stmt = Object.getPrototypeOf(probeDb.prepare("select 1"));
const timing = new Map<string, number>();
let timed = false;
for (const m of ["run", "get", "all", "iterate"]) {
  const orig = Stmt[m];
  Stmt[m] = function (this: { source: string }, ...a: unknown[]) {
    if (!timed) return orig.apply(this, a);
    const t0 = performance.now();
    try { return orig.apply(this, a); } finally {
      const k = this.source.replace(/\s+/g, " ").slice(0, 140);
      timing.set(k, (timing.get(k) ?? 0) + performance.now() - t0);
    }
  };
}
const work = mkdtempSync(join(tmpdir(), "pompom-sp-"));
const vault = join(work, "vault");
generateVault({ out: vault, notes: N, seed: 7 });
const index = new SearchIndex(new Vault(vault), join(work, "cache"));
if (process.env.CACHE_KB) index.db.pragma(`cache_size = -${process.env.CACHE_KB}`);
console.log(`cache_size ${index.db.pragma("cache_size", { simple: true })}`);
let t = Date.now();
index.sync();
console.log(`N=${N} first sync ${Date.now() - t} ms`);
const all = new Vault(vault).scan().files.map((f) => f.path).filter((p) => p.endsWith(".md"));
const pick = (k: number, off: number) => all.slice(off, off + k);
const touch = (ps: string[]) => { for (const p of ps) appendFileSync(join(vault, p), `\nA new line about walruses ${Math.random()}.\n`); return ps; };
for (const k of [1, 50, 200]) {
  const ps = touch(pick(k, 1000));
  t = Date.now();
  index.syncPaths(ps);
  console.log(`N=${N} syncPaths ${k} changed: ${Date.now() - t} ms`);
}
const s = new Session();
s.connect();
await s.post("Profiler.enable");
await s.post("Profiler.start");
t = Date.now();
timed = true;
index.syncPaths(touch(pick(200, 3000)));
timed = false;
for (const [k, v] of [...timing].sort((a, b) => b[1] - a[1]).slice(0, 15)) console.log(`  sql ${v.toFixed(0).padStart(6)} ms  ${k}`);
const ms = Date.now() - t;
const { profile } = await s.post("Profiler.stop");
writeFileSync(process.env.PROF ?? join(tmpdir(), `sp-${N}.cpuprofile`), JSON.stringify(profile));
console.log(`N=${N} syncPaths 200 changed (profiled): ${ms} ms`);
const byId = new Map(profile.nodes.map((n) => [n.id, n]));
const dt = profile.timeDeltas ?? [];
// Native time charged to its nearest JS caller with a source line.
const parent = new Map<number, number>();
for (const n of profile.nodes) for (const c of n.children ?? []) parent.set(c, n.id);
const caller = new Map<string, number>();
(profile.samples ?? []).forEach((id, i) => {
  let n = byId.get(id);
  while (n && !n.callFrame.url) n = byId.get(parent.get(n.id) ?? -1);
  if (!n) return;
  const k = `${n.callFrame.functionName || "(anon)"} ${n.callFrame.url.split("/").slice(-2).join("/")}:${n.callFrame.lineNumber + 1}`;
  caller.set(k, (caller.get(k) ?? 0) + (dt[i] ?? 0) / 1000);
});
for (const [k, v] of [...caller].sort((a, b) => b[1] - a[1]).slice(0, 15)) console.log(`  caller ${v.toFixed(0).padStart(6)} ms  ${k}`);
// Self time by function, top 25.
const self = new Map<string, number>();
(profile.samples ?? []).forEach((id, i) => {
  const n = byId.get(id);
  if (!n) return;
  const k = `${n.callFrame.functionName || "(anon)"} ${n.callFrame.url.split("/").slice(-2).join("/")}:${n.callFrame.lineNumber + 1}`;
  self.set(k, (self.get(k) ?? 0) + (dt[i] ?? 0) / 1000);
});
for (const [k, v] of [...self].sort((a, b) => b[1] - a[1]).slice(0, 25)) console.log(`  ${v.toFixed(0).padStart(6)} ms  ${k}`);
rmSync(work, { recursive: true, force: true });
