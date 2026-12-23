// How long history takes on this Mac, on generated vaults. Writes only to the system temp folder.
// Usage: pnpm bench:history [1000,10000,100000]
import { execFileSync } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { cpus, tmpdir, totalmem } from "node:os";
import { join } from "node:path";
import { sha256, Vault, VaultHistory, VaultWriter } from "@pompom/core";
import { generateVault } from "@pompom/testkit";

const sizes = (process.argv[2] ?? "1000,10000").split(",").map(Number);

function stats(xs: number[]) {
  const s = [...xs].sort((a, b) => a - b);
  const p = (q: number) => s[Math.min(s.length - 1, Math.floor(q * s.length))] as number;
  return { p50: p(0.5), p95: p(0.95), n: s.length };
}
const fmt = (x: number) => (x < 10 ? x.toFixed(1) : x.toFixed(0));
const ms = async (fn: () => Promise<unknown>) => {
  const t = performance.now();
  await fn();
  return performance.now() - t;
};
const du = (dir: string) => Number(execFileSync("du", ["-sk", dir]).toString().split("\t")[0]) / 1024;

const git = execFileSync("/usr/bin/git", ["version"]).toString().trim();
const rows: string[] = [];
const results: Record<string, unknown> = {
  machine: { cpu: cpus()[0]?.model, cores: cpus().length, memoryGb: Math.round(totalmem() / 1e9), node: process.version, git },
  sizes: {},
};

for (const n of sizes) {
  const work = mkdtempSync(join(tmpdir(), `pompom-history-bench-${n}-`));
  const root = join(work, "vault");
  const cache = join(work, "cache");
  generateVault({ out: root, notes: n, seed: 1 });
  const writer = new VaultWriter(new Vault(root), cache, { hold: true, purpose: "bench" });
  const history = new VaultHistory(root, cache, writer.records);
  const notes = new Vault(root).notes().map((f) => f.path);
  try {
    if ((await history.open()).state !== "ready") throw new Error("history is off");
    const first = await ms(() => history.catchUp());
    const edit = (path: string, i: number) => {
      const before = readFileSync(join(root, path));
      writer.write({
        path,
        content: Buffer.concat([before, Buffer.from(`\nEdit ${i}.\n`)]),
        expected: sha256(before),
        author: "you",
        reason: "Edited",
      });
    };
    // One note: the write is not timed, the checkpoint is.
    const one: number[] = [];
    for (let i = 0; i < 30; i++) {
      const path = notes[(i * 7919) % notes.length] as string;
      edit(path, i);
      one.push(await ms(() => history.flushDue({ idleMs: 0 })));
    }
    const twenty: number[] = [];
    for (let r = 0; r < 8; r++) {
      for (let i = 0; i < 20; i++) edit(notes[(r * 104729 + i * 31) % notes.length] as string, r * 100 + i);
      twenty.push(await ms(() => history.flushDue({ idleMs: 0 })));
    }
    // The comparison at every start: nothing changed, then 100 notes changed by another app.
    const quiet: number[] = [];
    for (let i = 0; i < 5; i++) quiet.push(await ms(() => history.outside("all")));
    const others: number[] = [];
    for (let r = 0; r < 4; r++) {
      for (let i = 0; i < 100; i++) {
        const p = join(root, notes[(r * 7 + i * 97) % notes.length] as string);
        writeFileSync(p, `${readFileSync(p, "utf8")}\nFrom another app ${r}.\n`);
      }
      others.push(await ms(() => history.outside("all")));
    }
    const hot = notes[0] as string;
    const log: number[] = [];
    for (let i = 0; i < 5; i++) log.push(await ms(() => history.log(hot, 50)));
    const savepoint = await ms(() => history.savepoint("bench", "you"));
    const packs = readdirSync(join(root, ".git", "objects", "pack")).filter((f) => f.endsWith(".pack")).length;
    const r = {
      firstCheckpoint: first,
      oneNote: stats(one),
      twentyNotes: stats(twenty),
      compareQuiet: stats(quiet),
      compare100: stats(others),
      logOneNote: stats(log),
      savepoint,
      vaultMb: du(root) - du(join(root, ".git")),
      gitMb: du(join(root, ".git")),
      packs,
    };
    (results.sizes as Record<string, unknown>)[n] = r;
    rows.push(
      `| ${n.toLocaleString("en-GB")} | ${(first / 1000).toFixed(1)} s | ${fmt(r.oneNote.p50)} / ${fmt(r.oneNote.p95)} | ${fmt(r.twentyNotes.p50)} / ${fmt(r.twentyNotes.p95)} | ${fmt(r.compareQuiet.p50)} | ${fmt(r.compare100.p50)} | ${fmt(r.logOneNote.p50)} | ${fmt(savepoint)} | ${r.gitMb.toFixed(0)} MB |`,
    );
    console.error(`${n}: done`);
  } finally {
    writer.close();
    rmSync(work, { recursive: true, force: true });
  }
}

console.log(`Machine: ${JSON.stringify(results.machine)}\n`);
console.log("| Notes | First checkpoint | One note (median / 95th, ms) | 20 notes | Compare, nothing changed | Compare, 100 changed | Log of one note | Save point | .git |");
console.log("| --- | --- | --- | --- | --- | --- | --- | --- | --- |");
for (const row of rows) console.log(row);
writeFileSync(join(import.meta.dirname, "history-results.json"), `${JSON.stringify(results, null, 2)}\n`);
