// The Dock app's heavy work, measured first (docs/heavy-work-priority-plan.md, option B, chosen
// on 15 November 2026): with the whole-vault work at normal priority, does typing still meet its
// budget, and do search and a save's index update still meet theirs?
//
// A generated vault of 10,000 or 100,000 notes, the model files here, the server in this process.
// The heavy work, while `heavy` is on:
// - a churn: another process rewrites a line in the generated notes, 20 of them every 2 seconds,
//   round after round, as another program changing the vault would, so the watcher, the index
//   worker and the reader always have notes to take in. HEAVY_CHURN=<notes>/<ms between> sets
//   another pace; the index takes in about 125 changed notes a second, and at a churn near or over
//   that (the first draft's 300/250, or 200/2000) the server's index never settles, so no save is
//   ever answered and the bench stops at "the paste was not saved": a finding, see the result;
// - the whole-vault index sync, asked again as soon as it ends;
// - the readers reading the vault from cold. Which readers is HEAVY_READERS:
//     both     (default) both models' files here, so the two readers take turns (readers-turns.ts):
//              a search takes the turn for bge-m3 and keeps it 30 seconds, then Related notes'
//              e5-small reads until it has read the vault, then bge-m3 reads. Before the model
//              workers were ended only between runs (c-worker-end, 15 November 2026) this aborted
//              the whole process at the first hand-over (bench/heavy-abort-repro.mjs says why).
//     meaning  bge-m3 only, as an install that got search by meaning alone: its worker reads the
//              vault and makes Related notes' rows from its pieces; e5-small's file is not here.
//     related  e5-small only: Related notes' own reader reads the vault; no search by meaning.
//   Pompom never loads both models at once, so "both readers" is one model thread at a time.
// Measured, in this order:
// 0. Two saves during the server's own first check of the whole vault (the index built from
//    nothing), each timed from the file on disk to the word found by search: the whole-vault sync
//    as the server itself runs it, through its queue of changes, which a save's answer waits for.
// 1. Quiet: searches by meaning and text searches (200 each), timed in the page from the ask to the
//    answer read, and 10 saves; no churn, no whole sync, and the reader paused by a key typed in
//    another note (as built, typing pauses search by meaning's reader), so the model serves only
//    the searches. (Waiting for the reader to finish instead would take hours at these sizes.)
//    Then typing in WebKit, 2,000 edits, as the figure the busy ones are read against.
// 2. Busy: the same searches while the churn and the sync run and the reader reads.
// 3. Saves while the sync runs: 20 pastes into a small note, each timed from the file on disk to
//    the word found by search, against the 1-second budget.
// 4. Typing, the heavy work still on, once per variant of HEAVY_TYPING (webkit, webkit-nopause,
//    chromium, chromium-nopause; all four by default): the typing bench's edits in a 100 KB note,
//    timed by the same probe (bench/typing-probe.ts), 16.7 ms at the 95th percentile and never
//    over 100 ms. As built, typing pauses search by meaning's reader and slows Related notes';
//    in a -nopause variant the page's word that a key was pressed never reaches the server, so
//    the reader reads on at full speed through the typing: the worst case, if the pause failed.
// Every phase carries the heavy work's evidence: the server process's CPU in cores (the index
// worker and the reader are threads of it), the whole-vault syncs finished and how long each took,
// the notes the churn rewrote, and what the reader read.
//
// Usage: POMPOM_MODELS=<folder holding bge-m3-q8/ and e5-small-q8/> pnpm bench:heavy-work [notes] [edits]
// Notes 10000 and edits 10000 by default. HEAVY_VAULT=<a folder in the system temp folder> keeps the
// generated vault there for the next run (the cache and Pompom's own folder are always new, so the
// index and the readers start from cold); HEAVY_REPORT=<file> writes the numbers as JSON;
// HEAVY_HEADED=1 shows the browsers' windows, for a run timed with the screen awake. In WebKit
// (the Dock window's engine) an input method's word is inserted whole (WebKit's Playwright cannot
// compose); Chromium composes it as the typing bench does. Writes only to the system temp folder;
// the models are copied from POMPOM_MODELS and checked against their records.
import { randomBytes } from "node:crypto";
import { type ChildProcess, execFileSync, spawn } from "node:child_process";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { cpus, loadavg, tmpdir } from "node:os";
import { dirname, join, resolve, sep } from "node:path";
import type { Keychain } from "@pompom/core";
import { startServer } from "@pompom/server";
import { generateVault, memoryKeychain } from "@pompom/testkit";
import { type Browser, type CDPSession, chromium, type Page, webkit } from "playwright";
import { readFeatures } from "../packages/core/src/features.ts";
import { BGE_M3, getModel, getModelFiles } from "../packages/core/src/related/model.ts";
import { BUDGET, idle, longNote, PROBE, stats } from "./typing-probe.ts";

const args = process.argv.slice(2);
const nums = args.filter((a) => /^\d+$/.test(a)).map(Number);
const NOTES = nums[0] ?? 10_000;
const EDITS = nums[1] ?? 10_000;
const READERS = process.env.HEAVY_READERS ?? "both";
if (!["meaning", "related", "both"].includes(READERS))
  throw new Error("HEAVY_READERS is meaning, related or both.");
const MEANING = READERS !== "related";
const VARIANTS = (
  args.includes("--no-pause")
    ? "webkit-nopause"
    : (process.env.HEAVY_TYPING ?? "webkit,webkit-nopause,chromium,chromium-nopause")
)
  .split(",")
  .filter(Boolean);
for (const v of VARIANTS)
  if (!/^(webkit|chromium)(-nopause)?$/.test(v)) throw new Error(`Not a typing variant: ${v}`);
const MODELS = process.env.POMPOM_MODELS;
if (!MODELS) throw new Error("Give POMPOM_MODELS: a folder holding bge-m3-q8/ and e5-small-q8/.");
const SEARCHES = Number(process.env.HEAVY_SEARCHES ?? 200);
if (!Number.isInteger(SEARCHES) || SEARCHES < 1) throw new Error("HEAVY_SEARCHES is a whole number above 0.");
const [CHURN_NOTES, CHURN_MS] = (process.env.HEAVY_CHURN ?? "20/2000").split("/").map(Number);
if (!(CHURN_NOTES >= 0) || !(CHURN_MS > 0))
  throw new Error("HEAVY_CHURN is <notes>/<ms between>, such as 20/2000; 0/1 for none.");
const SAVES = 20;
const SEARCH_BUDGET = 100;
const SAVE_BUDGET = 1000;
const VIEW = { viewport: { width: 1280, height: 900 } };
const stamp = () => new Date().toISOString().slice(11, 19);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const say = (line: string) => console.log(`${stamp()} ${line}`);
const load = () =>
  loadavg()
    .map((x) => x.toFixed(1))
    .join(" ");
/** Free space on the system disk, in GB: the bench stops under 20. */
const freeGb = () =>
  Number(execFileSync("df", ["-g", "/"], { encoding: "utf8" }).trim().split("\n").pop()?.split(/\s+/)[3]);

const work = mkdtempSync(join(tmpdir(), "pompom-heavy-"));
// However the bench ends, setup failures included, its work folder goes (Codex review, 15 November 2026).
process.on("exit", () => rmSync(work, { recursive: true, force: true }));
process.env.POMPOM_HOME = join(work, "home");
const kept = process.env.HEAVY_VAULT ? resolve(process.env.HEAVY_VAULT) : undefined;
if (kept && !kept.startsWith(resolve(tmpdir()) + sep))
  throw new Error("HEAVY_VAULT must be in the system temp folder.");
const vault = kept ?? join(work, "vault");
/** The vault's real place is in the temp folder, and the bench's own notes are plain files, never links. */
const insideTemp = () => {
  if (existsSync(vault) && !realpathSync(vault).startsWith(realpathSync(tmpdir()) + sep))
    throw new Error(`${vault} leads outside the system temp folder.`);
};
const plainFile = (p: string) => {
  // lstat, not exists: a link whose target is missing would otherwise pass and be written through.
  const st = lstatSync(p, { throwIfNoEntry: false });
  if (st && !st.isFile()) throw new Error(`${p} is not a plain file.`);
};
insideTemp();
say(`Work folder ${work}${kept ? `, vault kept in ${kept}` : ""}; load ${load()}; ${freeGb()} GB free`);
const marker = join(vault, ".heavy-vault.json");
const t0 = Date.now();
if (existsSync(marker) && JSON.parse(readFileSync(marker, "utf8")).notes === NOTES)
  say(`Vault: ${NOTES} notes, kept from an earlier run`);
else {
  if (existsSync(vault)) throw new Error(`${vault} is there and is not this bench's ${NOTES}-note vault.`);
  generateVault({ out: vault, notes: NOTES, seed: 7 });
  writeFileSync(marker, JSON.stringify({ notes: NOTES }));
  say(`Vault: ${NOTES} notes generated in ${((Date.now() - t0) / 1000).toFixed(0)} s`);
}
insideTemp();
/** The bench's own notes: one long note per typing variant, the note linked to, the note saved in. */
const longOf = (k: number) => `Long note ${k + 1}.md`;
const QUIET_NOTE = VARIANTS.length;
const OWN = new Set(["World models.md", "Fresh words.md"]);
/** The generated notes, which the churn rewrites. */
const generated = (readdirSync(vault, { recursive: true }) as string[]).filter(
  (p) => p.endsWith(".md") && !p.split("/").some((s) => s.startsWith(".")) && !/^Long note \d+\.md$/.test(p) && !OWN.has(p),
);
for (const p of [...OWN, ...Array.from({ length: QUIET_NOTE + 1 }, (_, k) => longOf(k))]) plainFile(join(vault, p));
for (let k = 0; k <= QUIET_NOTE; k++) writeFileSync(join(vault, longOf(k)), longNote(100 * 1024));
writeFileSync(join(vault, "World models.md"), "# World models\n\nA note to link to.\n");
writeFileSync(join(vault, "Fresh words.md"), "# Fresh words\n\nNothing yet.\n");
if (MEANING) await getModelFiles(BGE_M3, { from: join(MODELS, "bge-m3-q8") });
if (READERS !== "meaning") await getModel({ from: join(MODELS, "e5-small-q8") });

const server = await startServer({
  keychain: memoryKeychain() as unknown as Keychain,
  vault,
  cacheDir: join(work, "cache"),
  port: 0,
  webRoot: "apps/web/dist",
  // Grants in the work folder, never the account's own (Codex review, 15 November 2026).
  scriptGrantsDir: join(work, "grants"),
  features: { ...readFeatures({}), "related-notes": true, "search-meaning": true },
});
const t1 = Date.now();
/** When the server's own first whole-vault check ended, watched apart from what the bench does meanwhile. */
let firstSyncAt: number | undefined;
const firstWatch = setInterval(() => {
  if (server.host.status.lastSync) {
    firstSyncAt = Date.now();
    clearInterval(firstWatch);
  }
}, 50);

// The heavy work's evidence: this process's CPU (the server's threads), in cores, each second.
const cores: number[] = [];
let lastCpu = process.cpuUsage();
let lastAt = performance.now();
const sampler = setInterval(() => {
  const now = process.cpuUsage();
  const at = performance.now();
  cores.push((now.user - lastCpu.user + now.system - lastCpu.system) / 1000 / (at - lastAt));
  lastCpu = now;
  lastAt = at;
}, 1000);

// The whole-vault sync, asked again as soon as it ends, while `syncing` is on.
let syncing = false;
const syncMs: number[] = [];
let syncLoop: Promise<void> = Promise.resolve();
/** A whole-vault sync that failed: the heavy work stopped there, so what follows is not under it. */
let syncFailed: string | undefined;
const runSyncs = async () => {
  while (syncing) {
    const t = performance.now();
    try {
      await server.host.syncAll();
    } catch (e) {
      syncFailed = String(e);
      say(`A whole-vault sync FAILED, so the heavy work stopped: ${syncFailed}`);
      return;
    }
    syncMs.push(performance.now() - t);
  }
};

// The churn: a separate process, as another program changing files would be. It says how many notes
// it has rewritten so far after each step.
const list = join(work, "churn.json");
writeFileSync(list, JSON.stringify(generated.map((p) => join(vault, p))));
const CHURN = `
const fs = require("node:fs");
const files = JSON.parse(fs.readFileSync(process.argv[1], "utf8"));
const each = Number(process.argv[2]), every = Number(process.argv[3]);
let round = 0, i = 0, done = 0;
const step = () => {
  // The bench gone without stopping this (an abort): it stops by itself.
  if (process.ppid === 1) process.exit(0);
  for (let k = 0; k < each; k++, i++) {
    if (i >= files.length) { i = 0; round++; }
    const f = files[i];
    try {
      const text = fs.readFileSync(f, "utf8").replace(/\\nLooked over again[^\\n]*\\n?$/, "\\n");
      fs.writeFileSync(f, text.trimEnd() + "\\nLooked over again in round " + round + ", file " + i + ".\\n");
      done++;
    } catch {}
  }
  process.stdout.write(done + "\\n");
  setTimeout(step, every);
};
step();
`;
let churn: ChildProcess | undefined;
let churned = 0;
const heavy = async (on: boolean) => {
  if (on && !syncing) {
    if (CHURN_NOTES) churn = spawn(process.execPath, ["-e", CHURN, list, String(CHURN_NOTES), String(CHURN_MS)], {
      stdio: ["ignore", "pipe", "ignore"],
    });
    churn?.stdout?.on("data", (d: Buffer) => {
      const n = Number(String(d).trim().split("\n").pop());
      if (n > churned) churned = n;
    });
    syncing = true;
    syncLoop = runSyncs();
  } else if (!on && syncing) {
    churn?.kill();
    churn = undefined;
    syncing = false;
    await syncLoop;
  }
};

const HEADED = { headless: !process.env.HEAVY_HEADED };
const wk = await webkit.launch(HEADED);
let cr: Browser | undefined;
const report: Record<string, unknown> = {
  notes: NOTES,
  edits: EDITS,
  readers: READERS,
  variants: VARIANTS,
  churn: `${CHURN_NOTES} notes every ${CHURN_MS} ms`,
  cpus: cpus().length,
  loadAtStart: loadavg(),
};

const api = <T>(p: Page, name: string, input: object) =>
  p.evaluate(
    async ([n, i]) => {
      const r = await fetch(`/api/${n}`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-pompom-session": localStorage.getItem("pompom.header") ?? "",
        },
        body: JSON.stringify(i),
      });
      if (!r.ok) throw new Error(`${n}: ${r.status} ${await r.text()}`);
      return r.json();
    },
    [name, input] as const,
  ) as Promise<T>;

interface Meaning {
  read: number;
  total: number;
  pieces: number;
  reading: boolean;
  complete: boolean;
  warm: boolean;
  paused?: string;
}
interface Related {
  reading: boolean;
  read: number;
  total: number;
  notes: number;
}

// The control page, in WebKit: the note the saves go into, and where every search is asked from.
const ctl = await wk.newPage(VIEW);
ctl.on("pageerror", (e) => console.error(`page error: ${e.message}`));
const meaningStatus = () => api<Meaning>(ctl, "meaning/status", {});
const relatedStatus = () => api<Related>(ctl, "related/status", {});

/** The heavy work between two moments: what ran, and how much. */
async function mark() {
  const from = { at: cores.length, syncs: syncMs.length, churned };
  const m0 = MEANING ? await meaningStatus() : undefined;
  const r0 = await relatedStatus();
  return async () => {
    const c = stats(cores.slice(from.at));
    const m1 = MEANING ? await meaningStatus() : undefined;
    const r1 = await relatedStatus();
    const done = syncMs.slice(from.syncs);
    const e = {
      seconds: cores.length - from.at,
      cores: { p50: c.p50, p95: c.p95, least: Math.min(...cores.slice(from.at), Number.POSITIVE_INFINITY) },
      syncs: done.length,
      syncSeconds: done.length ? stats(done.map((x) => x / 1000)) : undefined,
      churned: churned - from.churned,
      meaning: m1 && m0 ? { notesRead: m1.read - m0.read, pieces: m1.pieces - m0.pieces, now: m1 } : undefined,
      related: { notesRead: r1.read - r0.read, rows: r1.notes - r0.notes, now: r1 },
      load: loadavg(),
    };
    say(
      `  heavy work: the server's threads used ${c.p50.toFixed(2)} cores (median; p95 ${c.p95.toFixed(2)}, least ${e.cores.least.toFixed(2)}) of ${cpus().length} over ${e.seconds} s; ${e.syncs} whole-vault syncs finished${e.syncSeconds ? ` (median ${e.syncSeconds.p50.toFixed(1)} s, longest ${e.syncSeconds.max.toFixed(1)} s)` : ""}; the churn rewrote ${e.churned} notes; ${
        e.meaning
          ? `search by meaning read ${e.meaning.pieces} pieces (bge-m3 ${m1?.warm ? "up" : "down"}${m1?.paused ? `, paused: ${m1.paused}` : m1?.reading ? ", reading" : ""}); `
          : ""
      }Related notes ${r1.reading ? "reading with e5-small" : "not reading"}, ${e.related.notesRead} notes read (${r1.read} of ${r1.total}), ${e.related.rows} rows; load ${load()}`,
    );
    return e;
  };
}

/** Searches, each timed in the page from the ask to the answer read. */
const WORDS = ["robot hands", "世界模型", "planning ahead", "旅行 计划", "tea with friends", "回忆"];
async function searches(kind: "search-meaning" | "search", label: string) {
  const timesFound = (await ctl.evaluate(
    async ([n, words, kind]) => {
      const out: number[] = [];
      let found = 0;
      for (let i = 0; i < (n as number); i++) {
        const t = performance.now();
        const r = await fetch(`/api/${kind}`, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "x-pompom-session": localStorage.getItem("pompom.header") ?? "",
          },
          // The words as a person types them: a number added would narrow the search to almost nothing.
          body: JSON.stringify({ query: (words as string[])[i % (words as string[]).length] }),
        });
        const a = await r.json();
        if (kind === "search-meaning" ? a.state !== "ready" : !Array.isArray(a.results))
          throw new Error(`${kind}: ${JSON.stringify(a).slice(0, 300)}`);
        out.push(performance.now() - t);
        if ((a.results ?? []).length > 0) found++;
      }
      return [out, found];
    },
    [SEARCHES, WORDS, kind] as const,
  )) as [number[], number];
  const [times, found] = timesFound;
  const s = stats(times);
  say(
    `${kind === "search" ? "Text search" : "Search by meaning"}, ${label}: p50 ${s.p50.toFixed(0)} ms, p95 ${s.p95.toFixed(0)} ms, max ${s.max.toFixed(0)} ms (${s.n}, ${found} with results; ${kind === "search" ? `budget p95 ${SEARCH_BUDGET} ms` : `asked p95 ${SEARCH_BUDGET} ms; its own plan's gates 300 ms ready, 700 ms while reading`})`,
  );
  return { p50: s.p50, p95: s.p95, max: s.max, n: s.n, found };
}

/** Saves: a paste into the small note, each timed from the file on disk to the word found by search. */
let pasted = 0;
async function saves(n: number, label: string, patience = 120_000) {
  const file = join(vault, "Fresh words.md");
  const times: number[] = [];
  /** Why the saves stopped early: a paste that never reached the disk, or never reached search. */
  let stopped: string | undefined;
  for (let i = 0; i < n && !stopped; i++, pasted++) {
    // Fourteen random letters: no earlier word is within search's two-letter typo help, so the
    // note is found by this word once it is indexed and not before (Opus review, 15 November 2026).
    const word = `zq${Array.from(randomBytes(12), (b) => String.fromCharCode(97 + (b % 26))).join("")}`;
    await ctl.keyboard.press("End");
    await ctl.evaluate((w) => {
      const data = new DataTransfer();
      data.setData("text/plain", ` ${w}`);
      document
        .querySelector(".live-editor .cm-content")
        ?.dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true }));
    }, word);
    const deadline = Date.now() + Math.max(20_000, patience);
    while (!stopped && !readFileSync(file, "utf8").includes(word)) {
      if (Date.now() > deadline)
        stopped = `paste ${i + 1} was not on disk after ${Math.round(Math.max(20_000, patience) / 1000)} s`;
      await sleep(10);
    }
    // Timed from the file's own write time, not from when this loop noticed it (Codex review).
    const saved = Math.min(Date.now(), statSync(file).mtimeMs);
    while (!stopped) {
      const found = await api<{ results: { path: string; why?: string }[] }>(ctl, "search", { query: word });
      if (found.results.some((r) => r.path === "Fresh words.md" && r.why !== "typo")) break;
      if (Date.now() - saved > patience)
        stopped = `paste ${i + 1} was on disk but not in search after ${Math.round(patience / 1000)} s`;
      await sleep(20);
    }
    if (!stopped) times.push(Math.round(Date.now() - saved));
  }
  const s = stats(times);
  say(
    `A save seen in search, ${label}: p50 ${s.p50} ms, p95 ${s.p95} ms, longest ${s.max} ms (${s.n} of ${n}; budget ${SAVE_BUDGET} ms)${stopped ? `; STOPPED: ${stopped}` : ""}`,
  );
  return {
    p50: s.p50,
    p95: s.p95,
    max: s.max,
    n: s.n,
    over: times.filter((x) => x > SAVE_BUDGET).length,
    ...(stopped ? { stopped } : {}),
  };
}

/** A key in the small note: the server hears that someone is writing, for the next 30 seconds. */
const claimWriting = async () => {
  await ctl.locator(".live-editor .cm-content").click();
  await ctl.keyboard.press("End");
  await ctl.keyboard.type("z");
};
/** Until search by meaning's reader says it is paused for writing (as built, at the first key). */
async function paused() {
  if (!MEANING) return;
  const by = Date.now() + 20_000;
  while ((await meaningStatus()).paused !== "writing") {
    if (Date.now() > by) throw new Error("search by meaning's reader did not pause for writing");
    await sleep(200);
  }
  // The piece in flight when the pause came is let finish.
  await sleep(2000);
}
/** Until the last key's 30 seconds are over and a reader reads again at full speed. */
async function reading() {
  // Related notes' reader does not say when it slows for writing: the 30 seconds are waited out.
  await sleep(32_000);
  const by = Date.now() + 150_000;
  for (;;) {
    const m = MEANING ? await meaningStatus() : undefined;
    const r = await relatedStatus();
    if (r.reading || (m?.reading && !m.paused)) return;
    if (Date.now() > by)
      throw new Error(`no reader is reading: ${JSON.stringify(m)} ${JSON.stringify(r)}`);
    await sleep(1000);
  }
}

/** One typing variant: the typing bench's edits in its own long note, timed by the shared probe. */
async function typing(variant: string, k: number, edits = EDITS, label = "") {
  const engine = variant.startsWith("chromium") ? "chromium" : "webkit";
  const noPause = variant.endsWith("-nopause");
  if (engine === "chromium") cr ??= await chromium.launch(HEADED);
  const context = await (engine === "chromium" ? (cr as Browser) : wk).newContext(VIEW);
  if (noPause)
    // The page's word that a key was pressed, or that words wait unsaved, never reaches the server.
    await context.routeWebSocket(/.*/, (ws) => {
      const to = ws.connectToServer();
      ws.onMessage((m) => {
        if (typeof m === "string" && /"(typed|unsaved)":true/.test(m)) return;
        to.send(m);
      });
    });
  const page = await context.newPage();
  page.on("pageerror", (e) => console.error(`page error: ${e.message}`));
  let cdp: CDPSession | undefined;
  if (engine === "chromium") cdp = await context.newCDPSession(page);
  await page.goto(server.signInUrl());
  await page.goto(`${server.url}/#/note/${encodeURIComponent(longOf(k))}`);
  await page.locator(".live-editor .cm-content").waitFor();
  // The readers reading at full speed before a variant that never pauses them.
  if (noPause) await reading();
  await page.bringToFront();
  await page.evaluate(PROBE);
  await page.evaluate(`(() => {
    const v = document.querySelector(".live-editor").liveView;
    const line = v.state.doc.line(Math.floor(v.state.doc.lines / 2));
    v.dispatch({ selection: { anchor: line.to }, scrollIntoView: true });
    v.focus();
  })()`);
  await page.waitForTimeout(300);
  await page.evaluate("window.__typing.take()");
  const end = await mark();
  const began = Date.now();
  // The note's own saves while typing goes on: a rest with no new write means a save is held back.
  const noteFile = join(vault, longOf(k));
  let lastWrite = statSync(noteFile).mtimeMs;
  let rests = 0;
  let writes = 0;
  let unfocused = 0;
  // HEAVY_KEY_MS paces the keys at one per that many ms at most, as a person types (80 ms is 12.5 keys a
  // second, a fast typist), so runs on two screens type at the same rate; unset, each key follows the
  // page going idle after the last, whose rate differed by screen (20 against 13 a second, 15 November).
  const keyMs = Number(process.env.HEAVY_KEY_MS ?? 0);
  let keyAt = 0;
  for (let i = 0; i < edits; i++) {
    if (keyMs > 0) {
      const wait = keyAt + keyMs - Date.now();
      if (wait > 0) await sleep(wait);
      keyAt = Date.now();
    }
    const r = i % 20;
    if (r < 15) {
      const ch = "the quick brown fox jumps over a lazy dog "[i % 42] as string;
      await page.keyboard.press(ch === " " ? "Space" : ch);
    } else if (r < 17) {
      await page.keyboard.press("Backspace");
    } else if (r < 19) {
      if (cdp) {
        await cdp.send("Input.imeSetComposition", { text: "shi", selectionStart: 3, selectionEnd: 3 });
        await idle(page);
        await cdp.send("Input.insertText", { text: "世界" });
      } else await page.keyboard.insertText("世界");
    } else await page.keyboard.press("Enter");
    await idle(page);
    // A pause now and then, as bench/typing.ts has, so the note saves (a second after the last key)
    // and the index takes it in while typing goes on (Opus review, 15 November 2026).
    if (i % 400 === 399) {
      await page.waitForTimeout(1300);
      rests++;
      // Whether the page was in front and focused: a window behind others is slowed by WebKit.
      if ((await page.evaluate("document.visibilityState === 'visible' && document.hasFocus()")) !== true) unfocused++;
      const m = statSync(noteFile).mtimeMs;
      if (m !== lastWrite) {
        writes++;
        lastWrite = m;
      }
    }
    if (i % 2000 === 1999) say(`  ${i + 1} edits`);
  }
  const lastKey = Date.now();
  const [counted, raw] = (await page.evaluate("window.__typing.take()")) as [number[], number[]];
  const typed = { work: stats(counted), shown: stats(raw) };
  // Every sample counted, or the figure is not read as a pass: one per edit, and in Chromium a second
  // for each input-method edit (composition, then commit), which are 2 of every 20.
  const expected = edits + (cdp ? Array.from({ length: edits }, (_, i) => i % 20).filter((r) => r === 17 || r === 18).length : 0);
  // The budget's "never over 100 ms" is judged on the time to the screen, key to frame, as the
  // budget says (15 November 2026); the 95th percentile on the work, since the time to the screen
  // also holds the wait for the next frame, which is the 16.7 ms itself.
  const slowShown = raw.filter((x) => x > BUDGET.max).length;
  const ok = edits > 0 && typed.work.n === expected && !syncFailed && typed.work.p95 <= BUDGET.p95 && typed.shown.max <= BUDGET.max;
  say(
    `Typing (${engine}${label || (noPause ? ", readers never paused" : ", as built")}): work p50 ${typed.work.p50.toFixed(1)} ms, p95 ${typed.work.p95.toFixed(1)} ms, max ${typed.work.max.toFixed(1)} ms, ${typed.work.over} over 16.7 ms; to the screen p95 ${typed.shown.p95.toFixed(1)} ms, max ${typed.shown.max.toFixed(1)} ms, ${slowShown} over 100 ms; the page out of focus at ${unfocused} of ${rests} rests (${typed.work.n} of ${expected} samples for ${edits} edits, in ${((Date.now() - began) / 1000).toFixed(0)} s, ${(edits / ((lastKey - began) / 1000 - rests * 1.3)).toFixed(1)} keys a second) ${ok ? "within" : "OVER"} the budget`,
  );
  const evidence = await end();
  // Its last words on disk before the page goes, so the next variant starts with nothing unsaved.
  const text = (await page.evaluate(`document.querySelector(".live-editor").liveView.state.doc.toString()`)) as string;
  while (readFileSync(noteFile, "utf8") !== text && Date.now() - lastKey < 60_000) await sleep(100);
  const lastSaved = readFileSync(noteFile, "utf8") === text ? Date.now() - lastKey : null;
  // Saves are judged apart from typing: a save held back is its own finding, not a slow key.
  const savesOk = lastSaved !== null && writes === rests;
  say(
    `  saves while typing: the note was written at ${writes} of ${rests} rests; its last words on disk ${lastSaved === null ? "NOT within 60 s" : `${lastSaved} ms after the last key`}${savesOk ? "" : "; SAVES HELD BACK"}`,
  );
  await context.close();
  return { variant, ...typed, ok, saves: { rests, writes, lastSavedMs: lastSaved, ok: savesOk }, slowShown, unfocused, heavy: evidence };
}

let failed: unknown;
try {
  await ctl.goto(server.signInUrl());
  await ctl.goto(`${server.url}/#/note/${encodeURIComponent("Fresh words.md")}`);
  // 0. Saves during the server's own first whole-vault check, if it is still running and the
  // note opens during it.
  const line = ctl.locator(".live-editor .cm-line", { hasText: "Nothing yet." });
  const opened = await line.click({ timeout: 20_000 }).then(
    () => true,
    () => false,
  );
  if (!opened) {
    const shown = (await ctl.locator("body").innerText()).replace(/\s+/g, " ").slice(0, 300);
    say(`The note did not open in 20 s during the first whole-vault check; the page said: ${JSON.stringify(shown)}`);
    const out = process.env.HEAVY_REPORT;
    if (out) await ctl.screenshot({ path: out.replace(/\.json$/, "-first-check.png") });
    report.firstCheck = { opened: false, shown };
  } else if (!server.host.status.lastSync) {
    const at = (Date.now() - t1) / 1000;
    const s = await saves(2, `during the first whole-vault check (begun ${at.toFixed(0)} s into it)`, 3_600_000);
    report.firstCheckSaves = { ...s, begunSeconds: at };
  }
  while (!server.host.status.lastSync) await sleep(50);
  if (!opened) await line.click({ timeout: 120_000 });
  report.firstCheckSeconds = ((firstSyncAt ?? Date.now()) - t1) / 1000;
  say(`First whole-vault index: ${(report.firstCheckSeconds as number).toFixed(0)} s`);
  if (MEANING)
    // The model up before anything is timed: its first load is not what is measured.
    await ctl.waitForFunction(
      `fetch("/api/search-meaning", { method: "POST", headers: { "content-type": "application/json", "x-pompom-session": localStorage.getItem("pompom.header") ?? "" }, body: '{"query":"warm"}' }).then((r) => r.json()).then((a) => a.state === "ready")`,
      null,
      { timeout: 300_000, polling: 1000 },
    );

  // 1. Quiet: no churn, no whole sync, the reader paused by a key in the small note.
  await claimWriting();
  await paused();
  let end = await mark();
  const quiet: Record<string, unknown> = {};
  if (MEANING) quiet.meaning = await searches("search-meaning", "quiet");
  quiet.text = await searches("search", "quiet");
  quiet.saves = await saves(10, "quiet");
  quiet.heavy = await end();
  quiet.typing = await typing("webkit", QUIET_NOTE, Math.min(EDITS, 2000), ", quiet");
  report.quiet = quiet;

  // 2. Busy: the churn and the whole-vault sync on, the reader reading the vault from cold.
  await heavy(true);
  say("The churn and the whole-vault sync started");
  await reading();
  await sleep(5000);
  end = await mark();
  const busy: Record<string, unknown> = {};
  if (MEANING) busy.meaning = await searches("search-meaning", "busy");
  busy.text = await searches("search", "busy");
  busy.heavy = await end();
  report.busy = busy;

  // 3. Saves while the sync runs (a paste is writing, so search by meaning's reader pauses).
  end = await mark();
  report.saves = { ...(await saves(SAVES, "while the sync runs", 60_000)), heavy: await end() };

  // 4. Typing, the heavy work still on.
  const typed: unknown[] = [];
  report.typing = typed;
  for (const [k, v] of VARIANTS.entries()) {
    // HEAVY_MIN_FREE_GB lowers the floor on a full disk (the run itself writes well under 2 GB).
    const floor = Number(process.env.HEAVY_MIN_FREE_GB ?? 20);
    if (freeGb() < floor) throw new Error(`Under ${floor} GB free on the disk: stopped.`);
    typed.push(await typing(v, k));
  }
  report.loadAtEnd = loadavg();
  if (syncFailed) report.syncFailed = syncFailed;
  say(`Load average: ${load()}; ${freeGb()} GB free`);
} catch (e) {
  failed = e;
  report.failed = String(e);
} finally {
  const out = process.env.HEAVY_REPORT;
  if (out)
    try {
      mkdirSync(dirname(out), { recursive: true });
      writeFileSync(out, JSON.stringify(report, null, 2));
    } catch (e) {
      console.error(`The report could not be written: ${e}`);
      console.log(JSON.stringify(report));
    }
  await heavy(false);
  clearInterval(sampler);
  await wk.close();
  await cr?.close();
  await server.close();
  rmSync(work, { recursive: true, force: true });
  // Once, after the 10,000-note run, the cache's vault.json was written again after the close.
  await sleep(1000);
  rmSync(work, { recursive: true, force: true });
}
if (failed) throw failed;
