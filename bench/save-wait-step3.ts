// Save-wait step 3, Part A (docs/save-wait-step3-plan.md; 16 November 2026: "Q2 yes"): how long a
// save from the page waits, after steps 1 and 2, while other programs change the vault, per
// workload, timed while the index is busy. Each save is a `note write` as the page sends it, timed
// from the ask to the server's answer (the gate: the page holds its next save until then) and to its
// word found by search (the speed budget, 1 second).
//
// Usage: [SAVE_READERS=on POMPOM_MODELS=<folder with bge-m3-q8/ and e5-small-q8/>] [SAVE_REPORT=<file.json>]
//   pnpm exec tsx --conditions=source bench/save-wait-step3.ts [notes] [workloads]
// notes: 10000 by default, or several sizes such as 1000,10000,100000, each run in turn. workloads, comma separated, in this order by default:
//   first     the server starts on an empty index; saves while the first build runs
//   quiet     no outside change
//   pace20    20 notes rewritten every 2 s
//   pace300   300 notes rewritten every 250 ms
//   checkout  1,000 notes rewritten at once, then 3,000, every 20 s (a `git checkout`)
//   rename    a folder of up to 3,000 notes renamed outside and back, every 30 s
// Saves are sent when an index job starts (the server's job hook), at most one in flight, so they
// overlap the work; with no job starting, one a second. 40 saves per workload, 30 s patience each,
// at most 4 minutes a workload (the first build: until it ends, or 40 saves). Writes only in the
// system temp folder.
import { type ChildProcess, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { cpus, loadavg, tmpdir } from "node:os";
import { join, sep } from "node:path";
import type { Keychain } from "@pompom/core";
import { startServer } from "@pompom/server";
import { generateVault, memoryKeychain } from "@pompom/testkit";
import { type Page, chromium, webkit } from "playwright";
import { readFeatures } from "../packages/core/src/features.ts";
import { BGE_M3, getModel, getModelFiles } from "../packages/core/src/related/model.ts";

const args = process.argv.slice(2);
// Several sizes ("1000,10000,100000"): each in a process of its own, one after another.
const sizes = args.find((a) => /^\d+(,\d+)+$/.test(a));
if (sizes) {
  const { spawnSync } = await import("node:child_process");
  let failed = 0;
  for (const s of sizes.split(",")) {
    const r = spawnSync(process.execPath, [...process.execArgv, process.argv[1] as string, s, ...args.filter((a) => a !== sizes)], { stdio: "inherit" });
    if (r.status !== 0) failed = r.status ?? 1;
  }
  process.exit(failed);
}
const NOTES = Number(args.find((a) => /^\d+$/.test(a)) ?? 10_000);
const ALL_WORKLOADS = ["first", "quiet", "pace20", "pace300", "checkout", "rename"];
const WORKLOADS = (args.find((a) => !/^\d+$/.test(a)) ?? ALL_WORKLOADS.join(",")).split(",");
for (const w of WORKLOADS) if (!ALL_WORKLOADS.includes(w)) throw new Error(`Not a workload: ${w}`);
const READERS = process.env.SAVE_READERS === "on";
const MODELS = process.env.POMPOM_MODELS;
if (READERS && !MODELS) throw new Error("SAVE_READERS=on needs POMPOM_MODELS.");
const SAVES = 40;
const PATIENCE = 30_000;
const WORKLOAD_MS = 4 * 60_000;
const BUDGET = 1000;
const BULK = Math.min(3000, Math.max(100, Math.round(NOTES / 10)));

const stamp = () => new Date().toISOString().slice(11, 19);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const say = (line: string) => console.log(`${stamp()} ${line}`);

const work = mkdtempSync(join(tmpdir(), "pompom-step3-"));
process.on("exit", () => rmSync(work, { recursive: true, force: true }));
process.env.POMPOM_HOME = join(work, "home");
const vault = join(work, "vault");
const t0 = Date.now();
generateVault({ out: vault, notes: NOTES, seed: 7 });
if (!realpathSync(vault).startsWith(realpathSync(tmpdir()) + sep)) throw new Error(`${vault} leads outside the temp folder.`);
// The folder the rename workload moves: notes of its own, each different, so moves pair by content.
const bulkName = "Bulk folder";
mkdirSync(join(vault, bulkName));
for (let i = 0; i < BULK; i++)
  writeFileSync(join(vault, bulkName, `Bulk ${i}.md`), `# Bulk ${i}\n\nA note in a folder that moves, number ${i}, ${createHash("sha256").update(String(i)).digest("hex").slice(0, 16)}.\n`);
const NOTE = "Fresh words.md";
for (const p of [NOTE, "World models.md"]) {
  const st = lstatSync(join(vault, p), { throwIfNoEntry: false });
  if (st && !st.isFile()) throw new Error(`${p} is not a plain file.`);
}
writeFileSync(join(vault, "World models.md"), "# World models\n\nA note to link to.\n");
writeFileSync(join(vault, NOTE), "# Fresh words\n\nNothing yet.\n");
const generated = (readdirSync(vault, { recursive: true }) as string[]).filter(
  (p) => p.endsWith(".md") && !p.startsWith(`${bulkName}/`) && p !== NOTE && p !== "World models.md",
);
const list = join(work, "churn.json");
writeFileSync(list, JSON.stringify(generated.map((p) => join(vault, p))));
say(`Vault: ${NOTES} notes and a folder of ${BULK}, generated in ${((Date.now() - t0) / 1000).toFixed(0)} s; ${cpus().length} cores; load ${loadavg().map((x) => x.toFixed(1)).join(" ")}; readers ${READERS ? "on" : "off"}`);
if (READERS && MODELS) {
  await getModelFiles(BGE_M3, { from: join(MODELS, "bge-m3-q8") });
  await getModel({ from: join(MODELS, "e5-small-q8") });
}

// The churn, in a process of its own: <each> notes every <every> ms; with "burst", <each> is a list.
const CHURN = `
const fs = require("node:fs");
const files = JSON.parse(fs.readFileSync(process.argv[1], "utf8"));
const sizes = process.argv[2].split("/").map(Number), every = Number(process.argv[3]);
let i = 0, round = 0;
const step = () => {
  if (process.ppid === 1) process.exit(0);
  const each = sizes[round++ % sizes.length];
  for (let k = 0; k < each; k++, i++) {
    const f = files[i % files.length];
    try {
      const text = fs.readFileSync(f, "utf8").replace(/\\nLooked over again[^\\n]*\\n?$/, "\\n");
      fs.writeFileSync(f, text.trimEnd() + "\\nLooked over again, " + i + ".\\n");
    } catch {}
  }
  setTimeout(step, every);
};
step();
`;

/** Each index job as it started, as the server's hook told it: "all", or how many paths. */
let onJob: ((job: string) => void) | undefined;
const jobs: string[] = [];
const server = await startServer({
  keychain: memoryKeychain() as unknown as Keychain,
  vault,
  cacheDir: join(work, "cache"),
  port: 0,
  webRoot: "apps/web/dist",
  scriptGrantsDir: join(work, "grants"),
  ...(READERS ? { features: { ...readFeatures({}), "related-notes": true, "search-meaning": true } } : {}),
  // Told as each job starts; never holds it.
  // A job of the save's own note alone is the bench's own save: it is counted, but sends nothing.
  indexJobHook: async (j) => {
    const job = j === "all" ? "all" : `${j.length} paths`;
    jobs.push(job);
    if (!(j !== "all" && j.length === 1 && j[0] === NOTE)) onJob?.(job);
  },
});
// Chromium by default: the runners all have it, and the cloud Mac's WebKit does not start headless over ssh.
// SAVE_BROWSER=webkit on this Mac, as Pompom's window runs there. The waits timed are the server's, so the engine matters little.
const browser = await (process.env.SAVE_BROWSER === "webkit" ? webkit : chromium).launch();
const page = await browser.newPage();
await page.goto(server.signInUrl());
await page.waitForFunction(`localStorage.getItem("pompom.header")`);

const api = <T>(p: Page, name: string, input: object, ms = PATIENCE) =>
  p.evaluate(
    async ([n, i, ms]) => {
      const began = performance.now();
      const stop = new AbortController();
      const timer = setTimeout(() => stop.abort(), ms);
      try {
        const r = await fetch(`/api/${n}`, {
          method: "POST",
          signal: stop.signal,
          headers: { "content-type": "application/json", "x-pompom-session": localStorage.getItem("pompom.header") ?? "" },
          body: JSON.stringify(i),
        });
        const body = await r.text();
        return { ok: r.ok, status: r.status, body, ms: Math.round(performance.now() - began) };
      } catch {
        return { ok: false, status: 0, body: "no answer", ms: null };
      } finally {
        clearTimeout(timer);
      }
    },
    [name, input, ms] as const,
  ) as Promise<{ ok: boolean; status: number; body: string; ms: number | null }>;

interface Save {
  during: string;
  answer: number | null;
  found: number | null;
  refused?: string;
}
let n = 0;
/** One save: its answer's time, then its word in search, both from the ask. */
const save = async (during: string): Promise<Save> => {
  const before = readFileSync(join(vault, NOTE), "utf8");
  const word = `fresh${process.pid}w${n++}`;
  const text = `${before.trimEnd()} ${word} [[World models]]\n`;
  const t = Date.now();
  const r = await api(page, "note/write", { note: NOTE, text, expected: createHash("sha256").update(before).digest("hex") });
  if (!r.ok) return { during, answer: null, found: null, refused: r.status ? `${r.status} ${r.body.slice(0, 80)}` : "no answer in 30 s" };
  let found: number | null = null;
  while (Date.now() - t < PATIENCE) {
    const s = await api(page, "search", { query: word }, 5000);
    if (s.ok && s.body.includes("Fresh words")) {
      found = Date.now() - t;
      break;
    }
    await sleep(20);
  }
  return { during, answer: r.ms, found };
};

const pct = (xs: number[], p: number) => {
  if (!xs.length) return NaN;
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.ceil((p / 100) * s.length) - 1)] as number;
};
const report: Record<string, unknown> = { notes: NOTES, bulk: BULK, readers: READERS, cores: cpus().length, platform: process.platform, workloads: {} };

/** Saves for one workload: each sent when a job starts, or after a second with none, one at a time. */
const run = async (name: string, until: () => boolean) => {
  const saves: Save[] = [];
  const began = Date.now();
  const jobsBefore = jobs.length;
  while (saves.length < SAVES && Date.now() - began < WORKLOAD_MS && !until()) {
    // Sent as an outside job (or whole check) starts, so it meets the work; else after a second.
    const during = await new Promise<string>((r) => {
      const timer = setTimeout(() => r("nothing"), 1000);
      onJob = (job) => {
        clearTimeout(timer);
        r(job);
      };
    });
    onJob = undefined;
    saves.push(await save(during));
  }
  const ran = jobs.slice(jobsBefore);
  const answers = saves.map((s) => s.answer).filter((x): x is number => x !== null);
  const found = saves.map((s) => s.found).filter((x): x is number => x !== null);
  const busy = saves.filter((s) => s.during !== "nothing");
  const unanswered = saves.filter((s) => s.answer === null);
  const within = (xs: number[]) => (xs.length && pct(xs, 95) <= BUDGET ? "within" : "OVER");
  say(
    `${name}: ${saves.length} saves (${busy.length} sent as an outside job or check started); answered p50 ${pct(answers, 50)} ms, p95 ${pct(answers, 95)} ms, longest ${Math.max(...answers, 0)} ms [${within(answers)}]; found in search p50 ${pct(found, 50)} ms, p95 ${pct(found, 95)} ms, longest ${Math.max(...found, 0)} ms [${within(found)}]${unanswered.length ? `; UNANSWERED ${unanswered.length}: ${unanswered.map((s) => s.refused).join("; ")}` : ""}; index jobs ${ran.length} (${ran.filter((j) => j === "all").length} whole checks; largest ${Math.max(0, ...ran.filter((j) => j !== "all").map((j) => Number.parseInt(j)))} paths)`,
  );
  (report.workloads as Record<string, unknown>)[name] = { saves, jobs: ran, seconds: (Date.now() - began) / 1000 };
};

let churn: ChildProcess | undefined;
const startChurn = (sizes: string, every: number) => {
  churn = spawn(process.execPath, ["-e", CHURN, list, sizes, String(every)], { stdio: "ignore" });
};
const stopChurn = () => {
  churn?.kill();
  churn = undefined;
};
const settle = async () => {
  // The index catches up before the next workload: no job for 3 seconds.
  let last = jobs.length;
  for (let quiet = 0; quiet < 3; ) {
    await sleep(1000);
    quiet = jobs.length === last ? quiet + 1 : 0;
    last = jobs.length;
  }
};

try {
  const started = Date.now();
  if (WORKLOADS.includes("first")) await run("first build", () => !!server.host.status.lastSync);
  while (!server.host.status.lastSync) await sleep(100);
  say(`First whole-vault index: ${((Date.now() - started) / 1000).toFixed(0)} s`);
  report.firstIndexSeconds = (Date.now() - started) / 1000;
  await settle();
  for (const w of WORKLOADS.filter((x) => x !== "first")) {
    let mover: NodeJS.Timeout | undefined;
    if (w === "pace20") startChurn("20", 2000);
    if (w === "pace300") startChurn("300", 250);
    if (w === "checkout") startChurn("1000/3000", 20_000);
    if (w === "rename") {
      let away = false;
      const move = () => {
        renameSync(join(vault, away ? `${bulkName} moved` : bulkName), join(vault, away ? bulkName : `${bulkName} moved`));
        away = !away;
      };
      move();
      mover = setInterval(move, 30_000);
    }
    await run(w, () => false);
    stopChurn();
    clearInterval(mover);
    await settle();
  }
} finally {
  stopChurn();
  if (process.env.SAVE_REPORT) writeFileSync(process.env.SAVE_REPORT, JSON.stringify(report, null, 1));
  await browser.close();
  await server.close();
  rmSync(work, { recursive: true, force: true });
}
