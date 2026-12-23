// "A saved change in search and backlinks under 1 second", through the file watcher, as the server
// runs it: one inotify watch per folder on Linux (or Node's recursive watcher, FSEvents, on a Mac),
// the change scheduler and the index's worker. Saves to existing notes, and new notes in folders made during the run.
// Writes only to the system temp folder, or to --vault's copy when given a vault made before.
// Usage: pnpm bench:watch [notes, default 100000] [--node-recursive] (Node's own recursive watching,
// for comparison on Linux). The vault and index are kept in the temp folder and reused.
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { cpus, tmpdir, totalmem } from "node:os";
import { join } from "node:path";
import { platform, search, Vault } from "@pompom/core";
import { ChangeScheduler, IndexHost, watchVault } from "@pompom/server";
import { generateVault } from "@pompom/testkit";

const n = Number(process.argv[2] ?? 100_000);
const keep = process.argv.indexOf("--keep");
const work = keep > 0 ? (process.argv[keep + 1] as string) : join(tmpdir(), `pompom-watch-${n}`);
const vaultDir = join(work, "vault");
const cache = join(work, "cache");
const BUDGET = 1000;

function stats(xs: number[]) {
  const s = [...xs].sort((a, b) => a - b);
  const p = (q: number) => s[Math.min(s.length - 1, Math.floor(q * s.length))] as number;
  return { p50: p(0.5), p95: p(0.95), max: p(1), n: s.length };
}

/** inotify watches this process holds, from /proc (Linux only). */
function inotifyWatches(): number | null {
  let fds: string[];
  try {
    fds = readdirSync("/proc/self/fdinfo");
  } catch {
    return null;
  }
  let count = 0;
  for (const fd of fds)
    try {
      count += (readFileSync(`/proc/self/fdinfo/${fd}`, "utf8").match(/^inotify wd:/gm) ?? []).length;
    } catch {
      // A descriptor closed while counting.
    }
  return count;
}

function limit(): number | null {
  try {
    return Number(readFileSync("/proc/sys/fs/inotify/max_user_watches", "utf8"));
  } catch {
    return null;
  }
}

// The work folder is yours alone, as Pompom's own folders must be: the index refuses a cache
// inside a folder others can change (Ubuntu's umask of 002 would make it so).
mkdirSync(work, { recursive: true, mode: 0o700 });
chmodSync(work, 0o700);
if (!existsSync(vaultDir)) {
  const t = performance.now();
  generateVault({ out: vaultDir, notes: n, seed: 1 });
  console.error(`generated ${n} notes in ${((performance.now() - t) / 1000).toFixed(0)} s`);
}
const vault = new Vault(vaultDir);
let folders = 0;
const walk = (d: string) => {
  for (const e of readdirSync(d, { withFileTypes: true }))
    if (e.isDirectory() && !e.name.startsWith(".")) {
      folders++;
      walk(join(d, e.name));
    }
};
walk(vaultDir);
const files = vault.files().length;

let t = performance.now();
const host = await IndexHost.start(vault, cache);
const first = await host.syncAll();
console.error(`index ready: ${first.added} added in ${first.seconds.toFixed(1)} s`);

// The watcher, timed: on Linux, Pompom walks the vault and watches every folder at start.
t = performance.now();
let watchErrors = 0;
const seen = new Map<string, number>();
let allAt = 0;
const scheduler = new ChangeScheduler(async (job) => {
  if (job === "all") await host.syncAll();
  else await host.syncFiles(job);
});
const eachFolder = !process.argv.includes("--node-recursive") && platform().watchEachFolder;
const watcher = watchVault(
  vaultDir,
  (change) => {
    const now = performance.now();
    if (change === "all") allAt = now;
    else for (const p of change) if (!seen.has(p)) seen.set(p, now);
    scheduler.add(change);
  },
  {
    eachFolder,
    folder: (f, how) => host.reader.changedUnder(f, how),
    log: (m) => console.error(`watcher: ${m}`),
  },
);
const watchStart = performance.now() - t;
const watches = inotifyWatches();
process.on("uncaughtException", (e) => {
  watchErrors++;
  console.error("watcher error:", e.message);
});

const target = vault.notes()[Math.floor(vault.notes().length / 2)]?.path as string;
const linkTo = vault.notes()[0]?.path.replace(/\.md$/, "") as string;

/** Write, then wait until search finds the word and the backlink is there. */
let missed = 0;
async function visible(path: string, word: string, timeoutMs = 10_000): Promise<number> {
  // Once three changes were never seen, the watcher is not working: the rest are not waited for.
  if (missed >= 3) return Number.POSITIVE_INFINITY;
  const start = performance.now();
  while (performance.now() - start < timeoutMs) {
    await scheduler.idle();
    const found = search(host.reader, word).some((r) => r.path === path);
    const back = host.reader.db
      .prepare(
        "select 1 from links l join notes n on n.id = l.src where n.path = ? and l.dest = ?",
      )
      .get(path, `${linkTo}.md`);
    if (found && back) return performance.now() - start;
    await new Promise((r) => setTimeout(r, 5));
  }
  missed++;
  return Number.POSITIVE_INFINITY;
}

await new Promise((r) => setTimeout(r, 2000));
const saves: number[] = [];
for (let i = 0; i < 20; i++) {
  const word = `zqsave${i}x${Date.now() % 100000}`;
  writeFileSync(
    join(vaultDir, target),
    `${readFileSync(join(vaultDir, target), "utf8")}\n\n${word} [[${linkTo}]]\n`,
  );
  saves.push(await visible(target, word));
  await new Promise((r) => setTimeout(r, 300));
}

const fresh: number[] = [];
const nested: number[] = [];
for (let i = 0; i < 10; i++) {
  const word = `zqfolder${i}x${Date.now() % 100000}`;
  const folder = `Made during run ${Date.now()}-${i}`;
  mkdirSync(join(vaultDir, folder));
  const path = `${folder}/note ${i}.md`;
  writeFileSync(join(vaultDir, path), `# New ${i}\n\n${word} [[${linkTo}]]\n`);
  fresh.push(await visible(path, word));
  // Then a note in a folder inside it, made at once, and a later save in the new folder.
  const deep = `${folder}/inner/deeper/note.md`;
  mkdirSync(join(vaultDir, folder, "inner", "deeper"), { recursive: true });
  writeFileSync(join(vaultDir, deep), `${word}deep [[${linkTo}]]\n`);
  nested.push(await visible(deep, `${word}deep`));
  await new Promise((r) => setTimeout(r, 300));
  writeFileSync(join(vaultDir, path), `# New ${i}\n\n${word}again [[${linkTo}]]\n`);
  saves.push(await visible(path, `${word}again`));
  await new Promise((r) => setTimeout(r, 300));
}

watcher.close();
await host.close();
const fmt = (s: ReturnType<typeof stats>) =>
  `p50 ${s.p50.toFixed(0)} ms, p95 ${s.p95.toFixed(0)} ms, max ${s.max.toFixed(0)} ms (${s.p95 <= BUDGET ? "within" : "OVER"} the 1 s budget)`;
console.log(
  JSON.stringify(
    {
      notes: n,
      watching: eachFolder ? "one folder at a time" : "Node's recursive watch",
      files,
      folders,
      watchStartMs: Math.round(watchStart),
      inotifyWatches: watches,
      maxUserWatches: limit(),
      watchErrors,
      neverSeen: missed,
      machine: { cpu: cpus()[0]?.model, cores: cpus().length, memoryGb: Math.round(totalmem() / 1e9), node: process.version },
    },
    null,
    1,
  ),
);
console.log(`Saves to existing notes: ${fmt(stats(saves))}`);
console.log(`A note in a folder made during the run: ${fmt(stats(fresh))}`);
console.log(`A note two folders deeper, made at once: ${fmt(stats(nested))}`);
console.log(`Whole-vault checks asked for by the watcher: ${allAt ? "yes" : "no"}`);
process.exit(0);
