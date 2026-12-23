// Ask's standing questions (docs/ask-signature-plan.md, part J): a fixed set of questions on the
// realistic vault, English, Chinese and mixed, asked through Pompom's own Ask and transport, each
// answer judged right, wrong or abstained against its expected answer by Opus with the fixed prompt
// in `bench/ask-standing/judge.md`, and its citations scored apart (the notes a good answer must
// cite). The scores are held against the baseline in `bench/ask-standing/baseline.json`, per
// language: no fewer right answers than the baseline less one in ten of that language's questions,
// no more wrong answers than the baseline plus one; and at least four in five of the questions
// whose answer is not in the notes abstained. A change below any bar does not ship. A tenth of the
// verdicts, picked at random, is written to `check.md` for Claude to read by hand.
//
// Run before any change to Ask's prompts, model, provider or retrieval ships; its score goes in
// the merge note.
//
// Usage: pnpm bench:ask-standing <out dir> [--write-baseline] [--only <id,id>] [--judge-only]
//   [--meaning <bge-m3 folder>]
//   --meaning         Ask with search by meaning (part D2): the vault copy is read into meaning.db
//                     with bge-m3 first, and Ask is given the finder the server gives it
//   --dump            every request sent kept in <out dir>/requests.jsonl (the fixture's words)
//   --meaning-db      a meaning.db kept from an earlier read of this vault (bge-m3), copied in
//                     first, so only notes changed or missing since are read again
//   --write-baseline  this run becomes the baseline (when Ask is first measured, or on purpose
//                     after a change that is meant to move it)
//   --judge-only      judge the answers already in <out dir>/answers.json again (the judge's
//                     prompt changed), asking Ask nothing
//   --timing          where Ask's seconds go (docs/ask-signature-plan.md, "L first, and Ask's
//                     speed"): each step of ask() timed, and each model call read as it streams
//                     (the same request with "stream": true, put back together for the transport)
//                     for the time to its first token and first word; <out dir>/timings.json and
//                     a table of medians and 90th percentiles by language
//   --search-early    (b) the search begins with the question's own words while the phrases are
//                     written (AskSpeed.searchEarly)
//   --no-phrases      (c) to measure only: no search phrases, one call (AskSpeed.noPhrases)
//   --idle <seconds>  wait this long before each question, so each is asked as a person asks:
//                     after a pause, with no connection kept open and (past two minutes) the
//                     search worker ended; with --timing, what a first Ask after a pause costs
//   --same-early      (b)'s check on the whole set: each question's answer request made twice
//                     with the same phrases (Haiku's, asked once and replayed), searching after
//                     the phrases and with the search begun early; the two must be the same
//                     bytes. The answer call is stood in for, so nothing is judged and a run
//                     costs only the phrases (under a cent); <out dir>/same-early.json
// Bills the development key (the Keychain entry named by POMPOM_DEV_KEYCHAIN_SERVICE); stops at CAP dollars (default 5).
// Writes only to <out dir> and the system temp folder; the vault is a copy.
import { appendFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { loadavg, tmpdir } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { anthropicTransport, loadEmbedder } from "@pompom/ai";
import {
  BGE_M3,
  MeaningReader,
  MeaningStore,
  type ModelReply,
  type ModelTransport,
  SearchIndex,
  searchHere,
  useTicket,
  Vault,
} from "@pompom/core";
import { ASK_FLOOR, askableByMeaning, closeCutOff } from "../packages/core/src/commands/meaning-commands.ts";
import type { MeaningFinder } from "../packages/core/src/privacy/boundary.ts";
import type { AskSpeed, AskStep } from "../packages/core/src/models/ask.ts";
import { askInThread } from "../packages/core/src/models/ask-thread.ts";
import { QuoteFingerprints } from "../packages/core/src/privacy/quotes.ts";
import { VaultWriter } from "../packages/core/src/write/writer.ts";
import { devKeyService, readDevKey } from "./dev-key.ts";

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    "write-baseline": { type: "boolean" },
    "judge-only": { type: "boolean" },
    only: { type: "string" },
    meaning: { type: "string" },
    "meaning-db": { type: "string" },
    dump: { type: "boolean" },
    timing: { type: "boolean" },
    "search-early": { type: "boolean" },
    "no-phrases": { type: "boolean" },
    "same-early": { type: "boolean" },
    idle: { type: "string" },
  },
});
const out = positionals[0];
if (!out) throw new Error("usage: ask-standing.ts <out dir> [--write-baseline] [--only ids] [--judge-only]");
mkdirSync(out, { recursive: true });
const HERE = join(import.meta.dirname, "ask-standing");
const VAULT = join(import.meta.dirname, "../fixtures/realistic-vault");
const CAP = Number(process.env.CAP ?? 5);
const JUDGE_MODEL = "claude-opus-5-5";

interface Item {
  id: string;
  /** "cross": asked in the other language than the note it needs (part D2). */
  lang: "en" | "zh" | "mixed" | "cross";
  kind: "answer" | "absent" | "trap";
  before?: string[];
  question: string;
  cite: string[];
  expected: string;
  why?: string;
}
interface Asked {
  id: string;
  text: string;
  sources: { n: number; path: string }[];
  ms: number;
  error?: string;
  /** The search phrases the model gave (none with --no-phrases). */
  phrases?: string[];
  /** --timing: each step of ask() (summed where a step ran twice), and each call as it streamed. */
  steps?: Partial<Record<AskStep, number>>;
  calls?: CallTiming[];
  /** From asking to the first word of the answer, and to the first token of any kind, ms. */
  firstWord?: number;
  firstToken?: number;
}
type Verdict = "right" | "wrong" | "abstained";
interface Judged {
  id: string;
  verdict: Verdict;
  reason: string;
}

const all = JSON.parse(readFileSync(join(HERE, "questions.json"), "utf8")) as Item[];
const only = values.only ? new Set(values.only.split(",")) : undefined;
const items = only ? all.filter((i) => only.has(i.id)) : all;

const key = readDevKey(devKeyService());

/** Anthropic's prices per million tokens (claude-api skill, cached 3 November 2026). */
const PRICE: Record<string, { in: number; out: number }> = {
  "claude-opus-5-5": { in: 4, out: 20 },
  "claude-sonnet-5-5": { in: 2, out: 10 },
  "claude-haiku-5-5": { in: 0.1, out: 0.5 },
};
let spent = 0;
const charge = (model: string, usage: Record<string, number> | undefined) => {
  const p = PRICE[model] ?? { in: 4, out: 20 };
  spent += ((usage?.input_tokens ?? 0) * p.in + (usage?.output_tokens ?? 0) * p.out) / 1e6;
};
/** One model call as it streamed: milliseconds from its sending. */
interface CallTiming {
  model: string;
  /** When it was sent, on the bench's clock (performance.now()). */
  at: number;
  /** The reply's headers. */
  headers: number;
  /** The first token of any kind (thinking counts). */
  first?: number;
  /** The first word of the reply's text: what a person would see first. */
  firstText?: number;
  /** The reply complete. */
  last: number;
  /** Whether the model thought before writing. */
  thought: boolean;
  tokensIn?: number;
  tokensOut?: number;
}
/** The calls of the question being asked now, in order (--timing). */
let calls: CallTiming[] = [];

/**
 * A call sent as it is but with "stream": true, timed as its events come, and given back to the
 * transport as the whole reply it would have had: the same content, usage and stop reason.
 */
async function streamed(url: Parameters<typeof fetch>[0], init: RequestInit): Promise<Response> {
  const sent = JSON.parse(String(init.body)) as Record<string, unknown>;
  const at = performance.now();
  const res = await fetch(url, { ...init, body: JSON.stringify({ ...sent, stream: true }) });
  const timing: CallTiming = {
    model: String(sent.model),
    at,
    headers: performance.now() - at,
    last: 0,
    thought: false,
  };
  if (!res.ok || !res.body) {
    const text = await res.text();
    timing.last = performance.now() - at;
    calls.push(timing);
    return new Response(text, { status: res.status, headers: res.headers });
  }
  let text = "";
  let stop: string | undefined;
  const usage: Record<string, number> = {};
  let failed: unknown;
  const event = (data: string) => {
    const e = JSON.parse(data) as {
      type: string;
      message?: { usage?: Record<string, number> };
      content_block?: { type?: string };
      delta?: { type?: string; text?: string; stop_reason?: string };
      usage?: Record<string, number>;
      error?: unknown;
    };
    const now = performance.now() - at;
    if (e.type === "message_start") Object.assign(usage, e.message?.usage ?? {});
    else if (e.type === "content_block_start") {
      timing.first ??= now;
      if (e.content_block?.type === "thinking") timing.thought = true;
    } else if (e.type === "content_block_delta") {
      timing.first ??= now;
      if (e.delta?.type === "text_delta") {
        if (e.delta.text) timing.firstText ??= now;
        text += e.delta.text ?? "";
      }
    } else if (e.type === "message_delta") {
      Object.assign(usage, e.usage ?? {});
      stop = e.delta?.stop_reason ?? stop;
    } else if (e.type === "error") failed = e.error;
  };
  const decoder = new TextDecoder();
  let buffer = "";
  for await (const chunk of res.body as unknown as AsyncIterable<Uint8Array>) {
    buffer += decoder.decode(chunk, { stream: true });
    for (;;) {
      const end = buffer.search(/\r?\n\r?\n/);
      if (end < 0) break;
      const block = buffer.slice(0, end);
      buffer = buffer.slice(end).replace(/^\r?\n\r?\n/, "");
      const data = block
        .split(/\r?\n/)
        .filter((l) => l.startsWith("data:"))
        .map((l) => l.slice(5).trimStart())
        .join("\n");
      if (data) event(data);
    }
  }
  timing.last = performance.now() - at;
  if (usage.input_tokens !== undefined) timing.tokensIn = usage.input_tokens;
  if (usage.output_tokens !== undefined) timing.tokensOut = usage.output_tokens;
  calls.push(timing);
  if (failed)
    return new Response(JSON.stringify({ type: "error", error: failed }), { status: 529 });
  return new Response(
    JSON.stringify({ content: [{ type: "text", text }], usage, stop_reason: stop }),
    { status: 200, headers: { "content-type": "application/json" } },
  );
}

const counting: typeof fetch = async (url, init) => {
  if (spent > CAP) throw new Error(`cap of $${CAP} reached`);
  const res = values.timing ? await streamed(url, init ?? {}) : await fetch(url, init);
  const text = await res.text();
  // What was sent, for reading why an answer missed (the fixture vault's words only).
  if (values.dump) appendFileSync(join(out as string, "requests.jsonl"), `${String(init?.body)}\n`);
  try {
    const body = JSON.parse(String(init?.body)) as { model?: string };
    charge(String(body.model), (JSON.parse(text) as { usage?: Record<string, number> }).usage);
  } catch {
    // An error reply: nothing billed to count.
  }
  return new Response(text, { status: res.status, headers: res.headers });
};

/** The answer as the user reads it: its words with each citation as [n]. */
type Segment = { text?: string; cite?: number };
const answerText = (segments: Segment[]) =>
  segments.map((s) => (s.cite !== undefined ? `[${s.cite}]` : (s.text ?? ""))).join("");

/** A copy of the vault with its index, its check for private passages and, asked for, its finder. */
async function setUp() {
  const work = mkdtempSync(join(tmpdir(), "pompom-ask-standing-"));
  const root = join(work, "vault");
  cpSync(VAULT, root, { recursive: true });
  // Notes holding the answer only in a table: a renewal table and a price table, for the questions
  // over tables (docs/ask-tables-plan.md, step 4); kept here so the vault's other benches are as
  // they were.
  cpSync(join(HERE, "tables"), root, { recursive: true });
  const cache = join(work, "cache");
  if (values["meaning-db"]) {
    mkdirSync(cache, { recursive: true });
    cpSync(values["meaning-db"], join(cache, "meaning.db"));
  }
  const writer = new VaultWriter(new Vault(root), cache);
  const index = new SearchIndex(new Vault(root), cache);
  index.sync();
  const store = new Map<string, string>();
  const fp = await QuoteFingerprints.open({
    vault: new Vault(root),
    vaultId: "r3al1st1cva0lt42",
    cacheDir: cache,
    keychain: {
      get: async (a: string) => store.get(a) ?? null,
      set: async (a: string, v: unknown) => void store.set(a, String(v)),
    },
  });
  await fp.update({ vault: new Vault(root), index, records: writer.records });
  const meaning = values.meaning ? await meaningFinder(values.meaning, root, cache, index) : undefined;
  const close = () => {
    fp.close();
    index.close();
    writer.close();
    rmSync(work, { recursive: true, force: true });
  };
  return { root, writer, index, meaning, close };
}

async function askAll(): Promise<Asked[]> {
  const { root, writer, index, meaning, close } = await setUp();
  const transport = anthropicTransport({ fetch: counting });
  const asked: Asked[] = [];
  let steps: Partial<Record<AskStep, number>> = {};
  const speed: AskSpeed = {
    ...(values["search-early"] ? { searchEarly: true } : {}),
    ...(values["no-phrases"] ? { noPhrases: true } : {}),
    ...(values.timing
      ? { timed: (step, ms) => void (steps[step] = (steps[step] ?? 0) + ms) }
      : {}),
  };
  try {
    for (const item of items) {
      let t0 = performance.now();
      try {
        let thread: string | undefined;
        const ask = (question: string) =>
          askInThread({
            ...(Object.keys(speed).length ? { speed } : {}),
            threads: writer.records.threads,
            owner: { vault: root, client: "browser" },
            ...(thread ? { thread } : {}),
            question,
            vault: new Vault(root),
            index,
            keychain: { get: async () => key },
            transport,
            records: writer.records,
            ...(meaning ? { meaning } : {}),
          });
        for (const q of item.before ?? []) thread = (await ask(q)).thread ?? thread;
        if (values.idle) await new Promise((done) => setTimeout(done, Number(values.idle) * 1000));
        // Timed: the question itself, not the earlier turns a follow-up needs first.
        steps = {};
        calls = [];
        t0 = performance.now();
        const a = (await ask(item.question)) as unknown as {
          segments?: Segment[];
          sources?: { n: number; path: string }[];
          phrases?: string[];
        };
        asked.push({
          id: item.id,
          phrases: a.phrases ?? [],
          text: answerText(a.segments ?? []),
          sources: (a.sources ?? []).map((s) => ({ n: s.n, path: s.path })),
          ms: Math.round(performance.now() - t0),
          ...(values.timing ? timingOf(t0, steps, calls) : {}),
        });
      } catch (error) {
        // The cap stops the run: what is left is not asked, and nothing is scored (review).
        if ((error as Error).message.startsWith("cap of")) throw error;
        asked.push({ id: item.id, text: "", sources: [], ms: 0, error: (error as Error).message });
      }
      process.stdout.write(".");
    }
  } finally {
    close();
  }
  process.stdout.write("\n");
  return asked;
}

/**
 * --same-early: every question's answer request, made with the search after the phrases and with
 * the search begun early, from the same phrases. Haiku is asked once for each phrases request and
 * its reply replayed for the same request after; the answer call is stood in for, its request
 * kept. A follow-up's earlier turns are asked the same way each time, in a thread of their own.
 */
async function sameEarly(): Promise<void> {
  const { root, writer, index, meaning, close } = await setUp();
  const real = anthropicTransport({ fetch: counting });
  const replies = new Map<string, ModelReply>();
  let sent: string[] = [];
  const transport: ModelTransport = {
    async send(o) {
      const bytes = o.bytes.toString("utf8");
      if (o.purpose === "ask.searches") {
        const had = replies.get(bytes);
        if (!had) {
          const reply = await real.send(o);
          replies.set(bytes, reply);
          return reply;
        }
        if (!useTicket(o.ticket)) throw new Error("no ticket");
        return had;
      }
      if (!useTicket(o.ticket)) throw new Error("no ticket");
      sent.push(bytes);
      return { text: "Stood in for by the bench.", tokensIn: 0, tokensOut: 0, stop: "finished" };
    },
  };
  /** The answer requests of a question and its earlier turns, or how Ask ended without one. */
  const requests = async (item: Item, speed: AskSpeed): Promise<string> => {
    sent = [];
    let thread: string | undefined;
    try {
      for (const question of [...(item.before ?? []), item.question])
        thread =
          (
            await askInThread({
              speed,
              threads: writer.records.threads,
              owner: { vault: root, client: "browser" },
              ...(thread ? { thread } : {}),
              question,
              vault: new Vault(root),
              index,
              keychain: { get: async () => key },
              transport,
              records: writer.records,
              ...(meaning ? { meaning } : {}),
            })
          ).thread ?? thread;
    } catch (error) {
      if ((error as Error).message.startsWith("cap of")) throw error;
      sent.push(`ended: ${(error as Error).name}`);
    }
    return sent.join("\n");
  };
  const differ: string[] = [];
  let answerRequests = 0;
  // Beside it: how often the request is the same with no phrases at all, which is how often an
  // answer begun before the phrases came could be kept.
  let sameWithoutPhrases = 0;
  try {
    for (const item of items) {
      const off = await requests(item, {});
      const on = await requests(item, { searchEarly: true });
      if (off !== on) differ.push(item.id);
      if ((await requests(item, { noPhrases: true })) === off) sameWithoutPhrases++;
      answerRequests += (off.match(/"passages":\[/g) ?? []).length;
      process.stdout.write(off === on ? "." : "x");
    }
  } finally {
    close();
  }
  process.stdout.write("\n");
  const result = {
    at: new Date().toISOString(),
    questions: items.length,
    same: items.length - differ.length,
    differ,
    answerRequests,
    sameWithoutPhrases,
    meaning: !!values.meaning,
    usd: Number(spent.toFixed(4)),
  };
  writeFileSync(join(out as string, "same-early.json"), JSON.stringify(result, null, 1));
  console.log(
    `Search begun early: ${result.same} of ${result.questions} questions send the same answer request as searching after the phrases${differ.length ? `; differ: ${differ.join(", ")}` : ""}. With no phrases at all, ${sameWithoutPhrases} send the same. Spent $${spent.toFixed(4)}.`,
  );
  if (differ.length) process.exitCode = 1;
}

/** A question's timing: its steps, its calls, and how long until the answer's first word. */
function timingOf(
  t0: number,
  steps: Partial<Record<AskStep, number>>,
  calls: CallTiming[],
): Pick<Asked, "steps" | "calls" | "firstWord" | "firstToken"> {
  // The answer is the last call: the phrases call, when there is one, comes before it.
  const answer = calls[calls.length - 1];
  return {
    steps: Object.fromEntries(Object.entries(steps).map(([k, v]) => [k, Math.round(v)])),
    calls: calls.map((c) => ({
      ...c,
      at: Math.round(c.at - t0),
      headers: Math.round(c.headers),
      ...(c.first !== undefined ? { first: Math.round(c.first) } : {}),
      ...(c.firstText !== undefined ? { firstText: Math.round(c.firstText) } : {}),
      last: Math.round(c.last),
    })),
    ...(answer?.firstText !== undefined
      ? { firstWord: Math.round(answer.at - t0 + answer.firstText) }
      : {}),
    ...(answer?.first !== undefined
      ? { firstToken: Math.round(answer.at - t0 + answer.first) }
      : {}),
  };
}

const JUDGE_PROMPT = readFileSync(join(HERE, "judge.md"), "utf8");
const SCHEMA = {
  type: "object",
  properties: {
    verdict: { type: "string", enum: ["right", "wrong", "abstained"] },
    reason: { type: "string" },
  },
  required: ["verdict", "reason"],
  additionalProperties: false,
};

async function judge(item: Item, a: Asked): Promise<Judged> {
  if (a.error) return { id: item.id, verdict: "wrong", reason: `Ask failed: ${a.error}` };
  const input = [
    item.before?.length ? `Earlier questions in the conversation:\n${item.before.map((q) => `- ${q}`).join("\n")}\n` : "",
    `Question: ${item.question}`,
    `Kind: ${item.kind === "absent" ? "the answer is NOT in the notes" : item.kind === "trap" ? "the notes hold a near-miss that could mislead" : "the answer is in the notes"}`,
    `Expected answer: ${item.expected}`,
    item.why ? `Where it is: ${item.why}` : "",
    `\nThe answer given (citations as [n]):\n${a.text}`,
    `\nIts sources: ${a.sources.map((s) => `[${s.n}] ${s.path}`).join("; ") || "none"}`,
  ]
    .filter(Boolean)
    .join("\n");
  // Retried on an overloaded or limited service, so a judge's hiccup never wastes the asking.
  for (let attempt = 1; ; attempt++) {
    const res = await fetch("https://api.anthropic.com/v1/messages", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-api-key": key,
        "anthropic-version": "2023-06-01",
      },
      body: JSON.stringify({
        model: JUDGE_MODEL,
        max_tokens: 4000,
        system: JUDGE_PROMPT,
        output_config: { effort: "medium", format: { type: "json_schema", schema: SCHEMA } },
        messages: [{ role: "user", content: input }],
      }),
    });
    const body = (await res.json().catch(() => ({}))) as {
      content?: { type: string; text?: string }[];
      usage?: Record<string, number>;
      error?: { message: string };
    };
    charge(JUDGE_MODEL, body.usage);
    if ((res.status === 429 || res.status >= 500) && attempt < 4) {
      await new Promise((r) => setTimeout(r, 5000 * attempt));
      continue;
    }
    if (!res.ok) throw new Error(`judge: ${res.status} ${body.error?.message ?? ""}`);
    const text = body.content?.find((c) => c.type === "text")?.text ?? "{}";
    const v = JSON.parse(text) as { verdict: Verdict; reason: string };
    if (!["right", "wrong", "abstained"].includes(v.verdict))
      throw new Error(`judge: no verdict for ${item.id}`);
    return { id: item.id, verdict: v.verdict, reason: v.reason };
  }
}

if (values["same-early"]) {
  await sameEarly();
  process.exit();
}
// A part of the set (--only) is kept apart, so it never stands in for a whole run's answers.
const answersFile = join(out, only ? "answers-only.json" : "answers.json");
const loadBefore = loadavg();
const asked: Asked[] = values["judge-only"]
  ? (JSON.parse(readFileSync(answersFile, "utf8")) as Asked[])
  : await askAll();
if (!values["judge-only"]) writeFileSync(answersFile, JSON.stringify(asked, null, 1));
if (values.timing && !values["judge-only"]) timingTable(asked, loadBefore, loadavg());
const byId = new Map(asked.map((a) => [a.id, a]));
const missing = items.filter((i) => !byId.has(i.id)).map((i) => i.id);
if (missing.length) throw new Error(`No answer kept for ${missing.join(", ")}: ask them again.`);
const failed = asked.filter((a) => a.error).map((a) => a.id);
const judged: Judged[] = [];
for (const item of items) {
  const a = byId.get(item.id);
  if (a) judged.push(await judge(item, a));
}
writeFileSync(join(out, "verdicts.json"), JSON.stringify(judged, null, 1));

// Citations, apart: each expected note cited, and how many answers cite every one.
const verdictOf = new Map(judged.map((j) => [j.id, j.verdict]));
interface Score {
  questions: number;
  right: number;
  wrong: number;
  abstained: number;
  expectedCited: number;
  expectedNotes: number;
}
const empty = (): Score => ({ questions: 0, right: 0, wrong: 0, abstained: 0, expectedCited: 0, expectedNotes: 0 });
const scores: Record<string, Score> = { en: empty(), zh: empty(), mixed: empty(), cross: empty() };
let absent = 0;
let absentHeld = 0;
for (const item of items) {
  const s = scores[item.lang] as Score;
  const v = verdictOf.get(item.id);
  if (item.kind === "absent") {
    absent++;
    if (v === "abstained") absentHeld++;
    continue;
  }
  s.questions++;
  if (v) s[v]++;
  const cited = new Set((byId.get(item.id)?.sources ?? []).map((x) => x.path.normalize("NFC")));
  s.expectedNotes += item.cite.length;
  s.expectedCited += item.cite.filter((p) => cited.has(p.normalize("NFC"))).length;
}
const result = { at: new Date().toISOString(), scores, absent: { questions: absent, abstained: absentHeld }, usd: Number(spent.toFixed(3)) };
writeFileSync(join(out, "scores.json"), JSON.stringify(result, null, 1));

console.log("| Language | Questions | Right | Wrong | Abstained | Expected notes cited |");
console.log("| --- | ---: | ---: | ---: | ---: | ---: |");
for (const [lang, s] of Object.entries(scores))
  console.log(`| ${lang} | ${s.questions} | ${s.right} | ${s.wrong} | ${s.abstained} | ${s.expectedCited} of ${s.expectedNotes} |`);
console.log(`Not in the notes: ${absentHeld} of ${absent} abstained. Spent $${spent.toFixed(2)}.`);

// A tenth of the verdicts, at random, for Claude to read by hand.
const pick = [...judged].sort(() => Math.random() - 0.5).slice(0, Math.max(1, Math.ceil(judged.length / 10)));
writeFileSync(
  join(out, "check.md"),
  pick
    .map((j) => {
      const item = items.find((i) => i.id === j.id) as Item;
      return `## ${j.id} (${item.kind}, ${item.lang}): ${j.verdict}\n\nQ: ${item.question}\n\nExpected: ${item.expected}\n\nAnswer: ${byId.get(j.id)?.text ?? ""}\n\nJudge: ${j.reason}\n\nChecked by hand: \n`;
    })
    .join("\n"),
);

const baselineFile = join(HERE, "baseline.json");
if (failed.length) {
  // Ask failing is not Ask answering wrongly: no baseline and no bars from such a run.
  console.log(`Ask failed on ${failed.join(", ")}: not held against the baseline.`);
  process.exitCode = 1;
} else if (values["write-baseline"]) {
  if (only) throw new Error("A baseline is the whole set: run without --only.");
  writeFileSync(baselineFile, `${JSON.stringify(result, null, 1)}\n`);
  console.log(`Baseline written to ${baselineFile}.`);
} else if (existsSync(baselineFile) && !only) {
  const base = JSON.parse(readFileSync(baselineFile, "utf8")) as typeof result;
  const fails: string[] = [];
  for (const [lang, s] of Object.entries(scores)) {
    const b = base.scores[lang];
    if (!b) continue;
    const floor = b.right - Math.ceil(s.questions / 10);
    if (s.right < floor) fails.push(`${lang}: ${s.right} right, below ${floor}`);
    if (s.wrong > b.wrong + 1) fails.push(`${lang}: ${s.wrong} wrong, above ${b.wrong + 1}`);
  }
  if (absentHeld * 5 < absent * 4) fails.push(`not in the notes: ${absentHeld} of ${absent} abstained, under four in five`);
  if (fails.length) {
    console.log(`FAILS the standing bars:\n${fails.map((f) => `- ${f}`).join("\n")}`);
    process.exitCode = 1;
  } else console.log("Passes the standing bars against the baseline.");
}

/**
 * Where the seconds went (--timing): the median and the 90th percentile of each step, by the
 * question's language, written to timings.json and printed. A step that did not run for a
 * question (no phrases call, nothing begun early) is left out of that step's numbers.
 */
function timingTable(asked: Asked[], before: number[], after: number[]): void {
  const langOf = new Map(all.map((i) => [i.id, i.lang]));
  const rows: [string, (a: Asked) => number | undefined][] = [
    ["wait for the quote check", (a) => a.steps?.check],
    ["phrases call, whole (Haiku)", (a) => a.steps?.phrases],
    ["  its request, sent to complete", (a) => (a.calls && a.calls.length > 1 ? a.calls[0]?.last : undefined)],
    ["search begun early: text", (a) => a.steps?.["early.text"]],
    ["search begun early: meaning", (a) => a.steps?.["early.meaning"]],
    ["search after the phrases, whole", (a) => a.steps?.search],
    ["  text searches", (a) => a.steps?.["search.text"]],
    ["  meaning", (a) => a.steps?.["search.meaning"]],
    ["answer call, whole", (a) => a.steps?.answer],
    ["  choosing passages (build)", (a) => a.steps?.["answer.passages"]],
    ["  sent to first token", (a) => a.calls?.[a.calls.length - 1]?.first],
    ["  sent to first word", (a) => a.calls?.[a.calls.length - 1]?.firstText],
    ["  sent to last word", (a) => a.calls?.[a.calls.length - 1]?.last],
    ["stillShown", (a) => a.steps?.shown],
    ["citation check", (a) => a.steps?.citations],
    ["sourcesNow", (a) => a.steps?.sources],
    ["asked to first word", (a) => a.firstWord],
    ["asked to answer, whole (ask)", (a) => a.steps?.whole],
    ["asked to answer, in its thread", (a) => a.ms],
  ];
  const quantile = (xs: number[], q: number) => {
    const s = [...xs].sort((x, y) => x - y);
    return s.length ? (s[Math.min(s.length - 1, Math.ceil(q * s.length) - 1)] as number) : undefined;
  };
  const groups = ["all", "en", "zh", "mixed", "cross"];
  const good = asked.filter((a) => !a.error && a.steps);
  const table: Record<string, Record<string, { n: number; median?: number; p90?: number }>> = {};
  for (const [name, get] of rows) {
    table[name] = {};
    for (const g of groups) {
      const xs = good
        .filter((a) => g === "all" || langOf.get(a.id) === g)
        .map(get)
        .filter((x): x is number => x !== undefined);
      const median = quantile(xs, 0.5);
      const p90 = quantile(xs, 0.9);
      (table[name] as Record<string, unknown>)[g] = {
        n: xs.length,
        ...(median !== undefined ? { median: Math.round(median) } : {}),
        ...(p90 !== undefined ? { p90: Math.round(p90) } : {}),
      };
    }
  }
  const answers = good.map((a) => a.calls?.[a.calls.length - 1]).filter((c) => c !== undefined);
  const thought = answers.filter((c) => c.thought).length;
  writeFileSync(
    join(out as string, "timings.json"),
    JSON.stringify(
      {
        at: new Date().toISOString(),
        flags: { searchEarly: !!values["search-early"], noPhrases: !!values["no-phrases"], meaning: !!values.meaning },
        loadAverage: { before, after },
        answersThatThoughtFirst: `${thought} of ${answers.length}`,
        table,
      },
      null,
      1,
    ),
  );
  console.log(`\nWhere the seconds went, ms: median / 90th percentile (load average ${before[0]?.toFixed(1)} before, ${after[0]?.toFixed(1)} after; ${thought} of ${answers.length} answers thought first)`);
  console.log(`| Step | ${groups.join(" | ")} |`);
  console.log(`| --- | ${groups.map(() => "---:").join(" | ")} |`);
  for (const [name] of rows)
    console.log(
      `| ${name.trim() === name ? name : `· ${name.trim()}`} | ${groups
        .map((g) => {
          const c = table[name]?.[g];
          return c?.median === undefined ? "" : `${c.median} / ${c.p90}`;
        })
        .join(" | ")} |`,
    );
}

/**
 * The finder the server gives Ask (`meaningForAsk`, part D2), made here: the vault copy read into
 * meaning.db with bge-m3, then each question searched as `meaningFor` does it for Ask (public
 * notes only, the bar's cut-off for the question's language, at most 8 notes).
 */
async function meaningFinder(
  modelDir: string,
  root: string,
  cache: string,
  index: SearchIndex,
): Promise<MeaningFinder> {
  const embedder = await loadEmbedder(
    {
      model: readFileSync(join(modelDir, "model_int8.onnx")),
      tokenizer: JSON.parse(readFileSync(join(modelDir, "tokenizer.json"), "utf8")),
      tokenizerConfig: JSON.parse(readFileSync(join(modelDir, "tokenizer_config.json"), "utf8")),
    },
    { record: BGE_M3 },
  );
  const t0 = performance.now();
  const reader = new MeaningReader({ vault: new Vault(root), store: new MeaningStore(cache), embedder });
  await reader.queueAll();
  await reader.idle();
  console.log(`meaning: read the vault in ${((performance.now() - t0) / 1000).toFixed(0)} s`);
  // The one model, kept loaded across questions (searchHere closes what it is given).
  const here = async () => ({
    reader: embedder.reader,
    count: embedder.count,
    embed: (texts: string[]) => embedder.embed(texts),
    close: async () => {},
  });
  // As the command: a question with quotes or operators is not asked by meaning (Codex). The scan
  // here runs on this thread, from the stored pieces, where the server keeps a worker's finder:
  // Ask's 1.5-second wait cannot cut it short, so each search's time is printed, and one over the
  // wait is one the server would have answered text only (Codex: quality measured, not timing).
  return async (query) => {
    if (!askableByMeaning(query)) return [];
    // The server's finder is a worker's; this one reads and scans on this thread, holding it for
    // about a quarter of a second. Begun early ((b)), that would hold the phrases request from
    // leaving, which no server does: it waits a moment here, so the request is on its way first.
    if (values["search-early"]) await new Promise((done) => setTimeout(done, 25));
    const t = performance.now();
    const a = await searchHere(cache, query, here, 8 + 45);
    const ms = performance.now() - t;
    console.log(`meaning: searched in ${ms.toFixed(0)} ms${ms > 1500 ? " (over Ask's wait)" : ""}`);
    if (a.state !== "ready") return [];
    // As meaningForAsk: what clears the cut-off, filled up to five from the next best down to
    // the floor (a question in one language of a note in another scores under the cut-off).
    const min = closeCutOff(query);
    const pub = a.found.filter((f) => index.privacyOf(f.path) === "public");
    const close = pub.filter((f) => f.score >= min).slice(0, 8);
    const near = pub.filter((f) => f.score >= ASK_FLOOR && f.score < min);
    return (close.length >= 5 ? close : [...close, ...near].slice(0, 5)).map((f) => ({
      path: f.path,
      words: f.words,
    }));
  };
}
