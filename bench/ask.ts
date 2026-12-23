// Ask's speed (docs/ask-plan.md, section 8; docs/ask-followups-plan.md, section 5 and step 7).
//
// 1. Turns of one thread, with a model that answers at once: the time of each follow-up, the
//    longest the server was held without yielding while it ran (retrieval's searches, the chain
//    check, packing), and the chain check on its own over the thread's notes, timed in this process.
// 2. Typing into the bar while answers are pending: a stub model that answers each call after
//    1.5 seconds (3 seconds an answer), three conversations asking and following up all the time,
//    and a question asked from the bar before each phrase, so the typing overlaps both the model
//    wait and retrieval's searches. Keystroke to results drawn, against the same typing with
//    nothing asked. Budget: 100 ms at the 95th percentile.
//
// Usage: pnpm bench:ask [10000,100000]. Writes only to the system temp folder.
import {
  appendFileSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { Session } from "node:inspector/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { askServer, type Keychain, type ModelTransport, SearchIndex, Vault } from "@pompom/core";
import { startServer } from "@pompom/server";
import { generateVault, memoryKeychain } from "@pompom/testkit";
import { chromium, type Page } from "playwright";
import { checkChain, depsOf, uniqueDeps } from "../packages/core/src/models/ask-chain.ts";
import { shortForm } from "../packages/core/src/models/ask-pack.ts";
import { checkQuote, QuoteFingerprints } from "../packages/core/src/privacy/quotes.ts";
import { readFeatures } from "../packages/core/src/features.ts";
import type { ThreadTurn } from "../packages/core/src/write/ask-threads.ts";

// BENCH_TRACE=1: say when the check of private passages is made stale, and by what, and each
// hold of the server over 300 ms, with the time since the bench began, to find what holds typing.
const T0 = performance.now();
const since = () => `${((performance.now() - T0) / 1000).toFixed(1)} s`;
const TRACE = !!process.env.BENCH_TRACE;
if (TRACE) {
  const original = QuoteFingerprints.prototype.invalidate;
  QuoteFingerprints.prototype.invalidate = function (this: QuoteFingerprints) {
    const stack = (new Error().stack ?? "").split("\n").slice(2, 9).map((l) => l.trim()).join(" < ");
    console.error(`[trace ${since()}] check made stale: ${stack}`);
    return original.call(this);
  };
}

process.env.POMPOM_HOME ??= mkdtempSync(join(tmpdir(), "pompom-bench-home-"));

const sizes = (process.argv[2] ?? "10000,100000").split(",").map(Number);
const BUDGET = { search: 100 };
const KEY = ["sk-ant", "BENCHKEYabcdefghijklmnopqrstuvwxyz"].join("-");
const TURNS = 8;
const CHAIN_RUNS = 20;
const BACKGROUND = 3;
/** How long to wait for the check of private passages on a first start (BENCH_READY_MS). */
const READY_MS = Number(process.env.BENCH_READY_MS ?? 3_600_000);
/** BENCH_CHAIN_ONLY=1: only the turns of one thread and the chain check, no typing. */
// Also as a word after the sizes (`chain-only`), for runners that pass no environment (the cloud suite runner).
const CHAIN_ONLY = process.env.BENCH_CHAIN_ONLY === "1" || process.argv.includes("chain-only");
const stats = (xs: number[]) => {
  const s = [...xs].sort((a, b) => a - b);
  const p = (q: number) => s[Math.min(s.length - 1, Math.floor(q * s.length))] ?? 0;
  return { p50: p(0.5), p95: p(0.95), max: p(1) };
};
const fmt = (x: number) => (x < 10 ? x.toFixed(1) : x.toFixed(0));
const mark = (v: number, b: number) => `${fmt(v)} ${v <= b ? "ok" : "OVER"}`;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
/** The longest stretch this process (the server's too) went without yielding, while it runs. */
function holdProbe() {
  let last = performance.now();
  let worst = 0;
  const timer = setInterval(() => {
    const now = performance.now();
    if (TRACE && now - last > 300) console.error(`[trace ${since()}] server held ${Math.round(now - last)} ms`);
    worst = Math.max(worst, now - last - 1);
    last = now;
  }, 1);
  return {
    reset() {
      last = performance.now();
      worst = 0;
    },
    get max() {
      return worst;
    },
    stop: () => clearInterval(timer),
  };
}

/** How long the stub model takes to answer each call, ms; changed between the parts. */
let delay = 0;
let phrasePool: string[] = [];
let calls = 0;
const stub: ModelTransport = {
  async send({ purpose, signal }) {
    calls++;
    if (delay) {
      await new Promise<void>((resolve, reject) => {
        const t = setTimeout(resolve, delay);
        signal.addEventListener("abort", () => {
          clearTimeout(t);
          reject(new DOMException("Aborted", "AbortError"));
        });
      });
    }
    // Searches: two of the vault's own phrases, so retrieval finds passages; the answer cites
    // the first twelve passages it could have been sent (citations of passages not sent go).
    const a = phrasePool[calls % phrasePool.length] ?? "note";
    const b = phrasePool[(calls * 7 + 3) % phrasePool.length] ?? "link";
    const text =
      purpose === "ask.searches"
        ? `${a}\n${b}`
        : `From your notes [1] [2] [3]. More [4] [5] [6]. And [7] [8] [9] [10] [11] [12].`;
    return { text, tokensIn: 2000, tokensOut: 80, stop: "finished" };
  },
};

const rows: string[] = [];
const openRows: string[] = [];
const chainRows: string[] = [];
const browser = await chromium.launch();

for (const n of sizes) {
  const work = mkdtempSync(join(tmpdir(), `pompom-ask-${n}-`));
  const vaultDir = join(work, "vault");
  const cache = join(work, "cache");
  generateVault({ out: vaultDir, notes: n, seed: 1 });
  // The index exists already, as it does on any start after the first.
  const first = new SearchIndex(new Vault(vaultDir), cache);
  first.sync();
  const popular = (
    first.db
      .prepare(
        "select dest from links where status = 'ok' and dest not like 'Private/%' group by dest order by count(*) desc limit 24",
      )
      .all() as { dest: string }[]
  ).map((r) => r.dest);
  // The index on note ids, made on the first open of an index built before it: how long that
  // open holds the write lock.
  first.db.exec("drop index if exists notes_note_id");
  first.close();
  const openStart = performance.now();
  new SearchIndex(new Vault(vaultDir), cache).close();
  const idIndexMs = performance.now() - openStart;
  const plainStart = performance.now();
  new SearchIndex(new Vault(vaultDir), cache).close();
  const plainOpenMs = performance.now() - plainStart;
  console.error(`open with the id index made: ${fmt(idIndexMs)} ms; an open after: ${fmt(plainOpenMs)} ms`);
  openRows.push(`| ${n.toLocaleString()} | ${fmt(idIndexMs)} | ${fmt(plainOpenMs)} |`);
  const english: string[] = [];
  const chinese: string[] = [];
  for (const p of popular) {
    const text = readFileSync(join(vaultDir, p), "utf8").split("---")[2] ?? "";
    const e = text.match(/\b[a-z]{4,} [a-z]{4,}\b/);
    const c = text.match(/[一-鿿]{4}/);
    if (e) english.push(e[0]);
    if (c) chinese.push(c[0]);
  }
  phrasePool = [...english, ...chinese];
  // Typed phrases: English and Chinese in turn, as the browser bench types them.
  const typed: string[] = [];
  for (let i = 0; i < 8; i++) {
    const p = (i % 2 === 0 ? english : chinese)[Math.floor(i / 2)];
    if (p) typed.push(p);
  }

  const keychain = memoryKeychain();
  await keychain.set("provider.anthropic", KEY);
  // The longest the server went without yielding during its first start, until Ask is ready.
  const startProbe = holdProbe();
  const server = await startServer({
    keychain: keychain as unknown as Keychain,
    vault: vaultDir,
    cacheDir: cache,
    port: 0,
    webRoot: "apps/web/dist",
    transport: stub,
    features: { ...readFeatures({}), "ask-followups": true },
  });
  while (!server.host.status.lastSync) await sleep(50);
  const api = (body: Record<string, unknown>) =>
    askServer(server.socket, "POST", "/api/ask", body, 120_000) as Promise<{
      status: number;
      json: { thread?: string; found?: boolean; error?: { message?: string } };
    }>;
  /** Ask, waiting while the check of private passages catches up with a change; how long it waited. */
  let heldByCheck = 0;
  let heldTimes = 0;
  const askWhenReady = async (body: Record<string, unknown>) => {
    const t = performance.now();
    for (;;) {
      const r = await api(body);
      if (r.status !== 409 || !/not ready/.test(r.json.error?.message ?? "")) {
        const waited = performance.now() - t;
        if (waited > 0 && r.status === 200 && performance.now() - t > 1) {
          heldByCheck = Math.max(heldByCheck, waited);
        }
        return r;
      }
      heldTimes++;
      if (performance.now() - t > 600_000) throw new Error("the check never became ready");
      await sleep(100);
    }
  };
  // The check of private passages must be ready before anything is sent: wait for it.
  const question = (i: number) =>
    i % 2 === 0
      ? `what do my notes say about ${phrasePool[i % phrasePool.length]}?`
      : `${phrasePool[i % phrasePool.length]}和这个有什么关系？`;
  const readyStart = performance.now();
  let readyResets = 0;
  for (;;) {
    // A request held past the server's request limit while it is busy is cut off: ask again.
    const r = await api({ question: question(0) }).catch((e: NodeJS.ErrnoException) => {
      if (e.code !== "ECONNRESET") throw e;
      readyResets++;
      if (process.env.BENCH_VERBOSE)
        console.error(`cut off while waiting for Ask, ${((performance.now() - readyStart) / 1000).toFixed(0)} s in`);
      return { status: 0, json: {} };
    });
    if (r.status === 200) break;
    if (performance.now() - readyStart > READY_MS)
      throw new Error(`Ask never became ready: ${JSON.stringify(r.json)}`);
    await sleep(500);
  }
  const quotesReady = performance.now() - readyStart;
  const startHold = startProbe.max;
  startProbe.stop();
  console.error(
    `Ask ready after ${(quotesReady / 1000).toFixed(1)} s; longest hold meanwhile ${fmt(startHold)} ms; requests cut off ${readyResets}`,
  );

  // Part 1: one thread of TURNS turns, the model answering within 20 ms, so the server yields
  // at each call as it would to a real model, and what it holds is told apart from the wait.
  delay = 20;
  const loop = holdProbe();
  const turnTimes: number[] = [];
  const turnHolds: number[] = [];
  let thread: string | undefined;
  for (let i = 0; i < TURNS; i++) {
    loop.reset();
    const t = performance.now();
    const r = await askWhenReady({
      question: question(i + 1),
      ...(thread ? { follow: thread } : {}),
    });
    turnTimes.push(performance.now() - t);
    turnHolds.push(loop.max);
    if (process.env.BENCH_VERBOSE) console.error(`turn ${i + 1}: ${Math.round(turnTimes[i] ?? 0)} ms, held ${Math.round(loop.max)} ms`);
    if (r.status !== 200 || !r.json.thread) {
      // The terminal is told fixed text: say here which part the check of private passages
      // refused, from the thread as stored (this process holds the quotation key).
      if (thread)
        whyRefused(join(cache, "records.db"), realpathSync(vaultDir), thread, question(i + 1));
      throw new Error(`turn ${i + 1}: ${JSON.stringify(r.json)}`);
    }
    thread = r.json.thread;
  }
  // The chain check on its own, over the thread as stored.
  const records = new DatabaseSync(join(cache, "records.db"), { readOnly: true });
  const row = records.prepare("select turns from ask_threads where id = ?").get(thread) as
    | { turns: string }
    | undefined;
  records.close();
  if (!row) throw new Error("the thread was not stored");
  const turns = JSON.parse(row.turns) as ThreadTurn[];
  const deps = uniqueDeps(turns.flatMap((t) => depsOf(t.sent) ?? []));
  const vault = new Vault(vaultDir);
  const chainTimes: number[] = [];
  for (let i = 0; i < CHAIN_RUNS; i++) {
    const t = performance.now();
    const status = checkChain(vault, server.host.reader, turns);
    chainTimes.push(performance.now() - t);
    if (status.some((s) => s !== "public")) throw new Error(`chain not public: ${status.join(",")}`);
  }
  // An edit to a note, as typing saves it: how long until Ask is answered again.
  const edited = popular[0] as string;
  appendFileSync(join(vaultDir, edited), "\n\nAn edit typed just now.\n");
  await sleep(50);
  const editStart = performance.now();
  const afterEdit = await askWhenReady({ question: question(99) });
  const askAfterEdit = performance.now() - editStart;
  if (afterEdit.status !== 200) throw new Error(`after an edit: ${JSON.stringify(afterEdit.json)}`);
  const tt = stats(turnTimes);
  const th = stats(turnHolds);
  const ct = stats(chainTimes);
  chainRows.push(
    `| ${n.toLocaleString()} | ${turns.length} turns, ${deps.length} notes | ${fmt(ct.p50)} / ${fmt(ct.p95)} / ${fmt(ct.max)} | ${fmt(tt.p50)} / ${fmt(tt.max)} | ${fmt(th.p95)} / ${fmt(th.max)} | ${fmt(askAfterEdit)} |`,
  );

  if (CHAIN_ONLY) {
    loop.stop();
    await server.close();
    rmSync(work, { recursive: true, force: true });
    continue;
  }
  // Part 2: typing into the bar, first with nothing asked, then while answers are pending.
  if (TRACE) console.error(`[trace ${since()}] part 2 begins`);
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, bypassCSP: true });
  await page.goto(server.signInUrl());
  await page.waitForFunction("document.body.dataset.homeShown", null, { timeout: 60000 });
  await page.keyboard.press("ControlOrMeta+k");
  await page.locator(".bar-input").waitFor();
  const quiet = await typeAll(page, typed, false);

  delay = 1500;
  let stop = false;
  let backgroundTurns = 0;
  let backgroundErrors = 0;
  const conversations = Array.from({ length: BACKGROUND }, async (_, k) => {
    let i = 10 + k * 100;
    while (!stop) {
      let id: string | undefined;
      for (let turn = 0; turn < 4 && !stop; turn++) {
        const r = await askWhenReady({ question: question(i++), ...(id ? { follow: id } : {}) });
        if (r.status === 200 && r.json.thread) {
          id = r.json.thread;
          backgroundTurns++;
        } else {
          if (!backgroundErrors) console.error(`refused: ${r.status} ${JSON.stringify(r.json)}`);
          backgroundErrors++;
          await sleep(500);
          break;
        }
      }
    }
  });
  // Let the conversations get going before the first key.
  await sleep(1000);
  loop.reset();
  // BENCH_PROF=<file>: a CPU profile of this process (the server is in it) while typing with
  // answers pending, to see what the keys wait behind.
  const prof = process.env.BENCH_PROF ? new Session() : undefined;
  if (prof) {
    prof.connect();
    await prof.post("Profiler.enable");
    await prof.post("Profiler.setSamplingInterval", { interval: 500 });
    await prof.post("Profiler.start");
  }
  const pending = await typeAll(page, typed, true);
  if (prof) {
    const { profile } = await prof.post("Profiler.stop");
    writeFileSync(process.env.BENCH_PROF as string, JSON.stringify(profile));
    prof.disconnect();
  }
  const pendingHold = loop.max;
  loop.stop();
  stop = true;
  await Promise.all(conversations);
  delay = 0;
  await page.close();
  await server.close();

  const q = stats(quiet);
  const p = stats(pending);
  rows.push(
    `| ${n.toLocaleString()} | ${mark(q.p95, BUDGET.search)} (max ${fmt(q.max)}) | ${mark(p.p95, BUDGET.search)} (max ${fmt(p.max)}) | ${fmt(pendingHold)} | ${backgroundTurns}${backgroundErrors ? `, ${backgroundErrors} refused` : ""}, held by the check ${heldTimes} times (longest ${fmt(heldByCheck)} ms) | ${(quotesReady / 1000).toFixed(1)} s |`,
  );
  rmSync(work, { recursive: true, force: true });
  console.error(`done ${n}: ${chainRows.at(-1)}\n${rows.at(-1)}`);
}
await browser.close();

console.log("Turns of one thread, the model answering in 20 ms (ms):\n");
console.log(
  "| Notes | Thread | Chain check p50 / p95 / max | Follow-up p50 / max | Server held, p95 / max of turns | Answered after an edit |",
);
console.log("| --- | --- | --- | --- | --- | --- |");
for (const r of chainRows) console.log(r);
console.log("\nOpening an index made before the id index (ms):\n");
console.log("| Notes | First open, the id index made | An open after |");
console.log("| --- | --- | --- |");
for (const r of openRows) console.log(r);
console.log("\nTyping into the bar (keystroke to results drawn, p95 ms):\n");
console.log(
  "| Notes | Nothing asked | Answers pending | Server held, max ms | Turns answered meanwhile | Ask ready after start |",
);
console.log("| --- | --- | --- | --- | --- | --- |");
for (const r of rows) console.log(r);
writeFileSync(
  join(tmpdir(), "pompom-bench-ask-latest.md"),
  [...chainRows, "", ...rows].join("\n"),
);

/** Type each phrase into the bar, key by key, timing each key until its results are drawn. */
async function typeAll(page: Page, phrases: string[], askFirst: boolean): Promise<number[]> {
  const times: number[] = [];
  for (const phrase of phrases) {
    if (askFirst) {
      // A question asked from the bar: its answer is pending while the next phrase is typed.
      await page.fill(".bar-input", `what do my notes say about ${phrase}?`);
      await page.waitForFunction("document.querySelector('.bar-ask-row[data-first]')", null, {
        timeout: 10000,
      });
      await page.keyboard.press("Enter");
      await page.waitForFunction("document.querySelector('.bar-label')?.textContent === 'Ask'", null, {
        timeout: 10000,
      });
    }
    await page.fill(".bar-input", "");
    let ticket = Number(await page.evaluate("Number(document.body.dataset.searchDrawn ?? 0)"));
    for (const ch of phrase) {
      if (ch === " ") {
        await page.keyboard.type(ch);
        continue;
      }
      const t = performance.now();
      await page.keyboard.type(ch);
      await page.waitForFunction(
        `Number(document.body.dataset.searchDrawn ?? 0) > ${ticket} && new Promise((r) => requestAnimationFrame(() => r(true)))`,
        null,
        { timeout: 10000 },
      );
      times.push(performance.now() - t);
      ticket = Number(await page.evaluate("Number(document.body.dataset.searchDrawn ?? 0)"));
    }
  }
  return times;
}

/** Which text of a follow-up the check of private passages refuses: each part, as it is sent. */
function whyRefused(recordsPath: string, vaultRoot: string, id: string, asked: string) {
  const db = new DatabaseSync(recordsPath, { readOnly: true });
  const row = db.prepare("select turns from ask_threads where id = ?").get(id) as
    | { turns: string }
    | undefined;
  db.close();
  const say = (what: string, text: string) =>
    console.error(`  ${what}: ${checkQuote(vaultRoot, text)}  ${JSON.stringify(text.slice(0, 200))}`);
  console.error("why refused (checkQuote of each part):");
  say("the new question", asked);
  for (const [k, t] of (JSON.parse(row?.turns ?? "[]") as ThreadTurn[]).entries()) {
    const titles = Array.isArray(t.sources)
      ? (t.sources as { title?: unknown }[]).flatMap((s) =>
          typeof s?.title === "string" ? [s.title] : [],
        )
      : [];
    const words = Array.isArray(t.answer)
      ? (t.answer as { text?: unknown }[]).map((s) => (typeof s?.text === "string" ? s.text : "")).join("")
      : "";
    say(`turn ${k + 1} question`, t.question);
    say(`turn ${k + 1} answer words`, words);
    say(`turn ${k + 1} short form`, shortForm(t.question, words, titles));
    for (const title of new Set(titles)) say(`turn ${k + 1} source title`, title);
  }
}
