// The watcher's first seconds (docs/watcher-start-plan.md, step 0): how long after watchVault starts
// the first event arrives, in an empty folder and in generated vaults, and what a full check of an
// unchanged vault costs. Writes only to the system temp folder.
// Usage: pnpm bench:watch-start [sizes, default 0,10000,100000] [starts per size, default 20]
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Vault } from "@pompom/core";
import { IndexHost, watchVault } from "@pompom/server";
import { generateVault } from "@pompom/testkit";

const sizes = (process.argv[2] ?? "0,10000,100000").split(",").map(Number);
const starts = Number(process.argv[3] ?? 20);
const BOUND = 10_000;

function stats(xs: number[]) {
  const s = [...xs].sort((a, b) => a - b);
  const p = (q: number) => s[Math.min(s.length - 1, Math.floor(q * s.length))] as number;
  return { p50: p(0.5), p95: p(0.95), max: p(1), n: s.length };
}

/** Starts the watch and writes a new note every 50 ms until the first event: ms to that event, or the bound. */
async function firstEvent(root: string, i: number): Promise<number> {
  const t0 = performance.now();
  let first = -1;
  const w = watchVault(root, () => {
    if (first < 0) first = performance.now() - t0;
  });
  for (let k = 0; first < 0 && performance.now() - t0 < BOUND; k++) {
    writeFileSync(join(root, `Probe ${i}-${k}.md`), "# x\n");
    await new Promise((r) => setTimeout(r, 50));
  }
  w.close();
  return first < 0 ? BOUND : Math.round(first);
}

for (const n of sizes) {
  const work = realpathSync(mkdtempSync(join(tmpdir(), "pompom-watch-start-")));
  const root = join(work, "vault");
  mkdirSync(root);
  if (n > 0) generateVault({ out: root, notes: n, seed: 1 });
  const times: number[] = [];
  for (let i = 0; i < starts; i++) {
    times.push(await firstEvent(root, i));
    await new Promise((r) => setTimeout(r, 500));
  }
  const missed = times.filter((t) => t >= BOUND).length;
  console.log(`WATCHSTART ${n} notes: first event ms ${JSON.stringify(stats(times))}, none in ${BOUND / 1000} s: ${missed}`);
  if (n > 0) {
    // A full check of an unchanged vault: the first builds the index, the second is what a start costs.
    const host = await IndexHost.start(new Vault(root), join(work, "cache"));
    await host.syncAll();
    const t = performance.now();
    await host.syncAll();
    console.log(`WATCHSTART ${n} notes: full check of an unchanged vault ${Math.round(performance.now() - t)} ms`);
    await host.close();
  }
  rmSync(work, { recursive: true, force: true });
}
process.exit(0);
