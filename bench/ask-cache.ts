// What prompt caching and a lower effort would do for Ask (release task askcache, 10 November 2026):
// real Ask conversations on a copy of the sample vault, through Pompom's own ask and transport, with
// the request bodies captured and, per variant, changed only in the API's own fields (cache_control,
// output_config.effort), never in the boundary's bytes. Each call's usage, cache tokens and time
// are written down, with every body, so what a reordered layout could reuse is measured offline.
//
// Usage: tsx --conditions=source bench/ask-cache.ts <out dir> <variant: plain|auto|medium>
//   [vault folder, default fixtures/sample-vault] [conversations JSON file: an array of arrays of questions]
// Bills the development key (the Keychain entry named by POMPOM_DEV_KEYCHAIN_SERVICE); stops at the cap in USD (CAP, 3).
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { anthropicTransport } from "@pompom/ai";
import { SearchIndex, Vault } from "@pompom/core";
import { askInThread } from "../packages/core/src/models/ask-thread.ts";
import { QuoteFingerprints } from "../packages/core/src/privacy/quotes.ts";
import { VaultWriter } from "../packages/core/src/write/writer.ts";
import { devKeyService, readDevKey } from "./dev-key.ts";

const out = process.argv[2] ?? "";
const variant = process.argv[3] ?? "plain";
if (!out || !["plain", "auto", "medium"].includes(variant)) {
  console.error("usage: ask-cache.ts <out dir> <plain|auto|medium>");
  process.exit(2);
}
const CAP = Number(process.env.CAP ?? 3);
const VAULT = process.argv[4] ?? "fixtures/sample-vault";
const QUESTIONS = process.argv[5];
mkdirSync(out, { recursive: true });

/** Anthropic's prices per million tokens (claude-api skill, cached 3 November 2026). */
const PRICE: Record<string, { in: number; out: number; read: number }> = {
  "claude-sonnet-5-5": { in: 2, out: 10, read: 0.1 },
  "claude-haiku-5-5": { in: 0.1, out: 0.5, read: 0.01 },
};

const SAMPLE: string[][] = [
  [
    "What is a world model?",
    "How is it used for planning?",
    "And what goes wrong with it in sim-to-real transfer?",
    "Which of my notes should I read next on this?",
  ],
  [
    "How does attention work in a transformer?",
    "Why does it scale badly with long inputs?",
    "What did I write about the training pipeline for it?",
  ],
  [
    "我关于中英混合笔记写了什么？",
    "Can you summarise that in English?",
    "有哪些待办事项？",
  ],
  [
    "What is on my reading list?",
    "Which of those are about reinforcement learning?",
    "What are diffusion policies, from my notes?",
  ],
];

const CONVERSATIONS: string[][] = QUESTIONS
  ? (JSON.parse(readFileSync(QUESTIONS, "utf8")) as string[][])
  : SAMPLE;

const key = readDevKey(devKeyService());

const work = mkdtempSync(join(tmpdir(), "pompom-askcache-"));
const root = join(work, "vault");
cpSync(VAULT, root, { recursive: true });
const cache = join(work, "cache");
const writer = new VaultWriter(new Vault(root), cache);
const index = new SearchIndex(new Vault(root), cache);
index.sync();
const store = new Map<string, string>();
const fp = await QuoteFingerprints.open({
  vault: new Vault(root),
  vaultId: "s4mp1e5a7rt2z0k2",
  cacheDir: cache,
  keychain: {
    get: async (a: string) => store.get(a) ?? null,
    set: async (a: string, v: unknown) => void store.set(a, String(v)),
  },
});
await fp.update({ vault: new Vault(root), index, records: writer.records });

interface Row {
  conv: number;
  turn: number;
  purpose: string;
  model: string;
  ms: number;
  input: number;
  cacheWrite: number;
  cacheRead: number;
  output: number;
  usd: number;
}
const rows: Row[] = [];
let spent = 0;
let conv = 0;
let turn = 0;
let calls = 0;

const measuring: typeof fetch = async (url, init) => {
  if (spent > CAP) throw new Error(`cap of $${CAP} reached`);
  const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
  const model = String(body.model);
  const purpose = Array.isArray(body.messages) && body.system ? guessPurpose(body) : "check";
  if (variant === "auto") body.cache_control = { type: "ephemeral" };
  if (variant === "medium" && model.startsWith("claude-sonnet"))
    body.output_config = { effort: "medium" };
  const sent = JSON.stringify(body);
  calls++;
  writeFileSync(join(out, `c${conv}-t${turn}-${calls}-${purpose}.json`), sent);
  const t0 = performance.now();
  const res = await fetch(url, { ...init, body: sent });
  const text = await res.text();
  const ms = performance.now() - t0;
  writeFileSync(join(out, `c${conv}-t${turn}-${calls}-${purpose}.reply.json`), text);
  const u = (JSON.parse(text) as { usage?: Record<string, number> }).usage ?? {};
  const p = PRICE[model] ?? { in: 0, out: 0, read: 0 };
  const input = u.input_tokens ?? 0;
  const cacheWrite = u.cache_creation_input_tokens ?? 0;
  const cacheRead = u.cache_read_input_tokens ?? 0;
  const output = u.output_tokens ?? 0;
  const usd =
    (input * p.in + cacheWrite * p.in * 1.25 + cacheRead * p.read + output * p.out) / 1e6;
  spent += usd;
  rows.push({ conv, turn, purpose, model, ms, input, cacheWrite, cacheRead, output, usd });
  return new Response(text, { status: res.status, headers: res.headers });
};

function guessPurpose(body: Record<string, unknown>): string {
  const s = String(body.system);
  if (s.startsWith("You write search phrases")) return "searches";
  if (s.includes("and from what you know")) return "open";
  return "answer";
}

const transport = anthropicTransport({ fetch: measuring });
const answers: string[] = [];
try {
  for (const [ci, questions] of CONVERSATIONS.entries()) {
    conv = ci + 1;
    let thread: string | undefined;
    for (const [ti, question] of questions.entries()) {
      turn = ti + 1;
      try {
        const a = await askInThread({
          threads: writer.records.threads,
          owner: { vault: root, client: "browser" },
          ...(thread ? { thread } : {}),
          question,
          vault: new Vault(root),
          index,
          keychain: { get: async () => key },
          transport,
          records: writer.records,
        });
        thread = a.thread ?? thread;
        answers.push(`## c${conv} t${turn}: ${question}\n\n${JSON.stringify(a, null, 1)}\n`);
      } catch (error) {
        answers.push(`## c${conv} t${turn}: ${question}\n\nERROR ${(error as Error).message}\n`);
      }
    }
  }
} finally {
  fp.close();
  index.close();
  writer.close();
  rmSync(work, { recursive: true, force: true });
}

writeFileSync(join(out, "answers.md"), answers.join("\n"));
const head = "conv\tturn\tpurpose\tmodel\tms\tinput\tcacheWrite\tcacheRead\toutput\tusd";
writeFileSync(
  join(out, "calls.tsv"),
  [
    head,
    ...rows.map((r) =>
      [
        r.conv,
        r.turn,
        r.purpose,
        r.model,
        Math.round(r.ms),
        r.input,
        r.cacheWrite,
        r.cacheRead,
        r.output,
        r.usd.toFixed(5),
      ].join("\t"),
    ),
  ].join("\n") + "\n",
);
console.log(`${variant}: ${rows.length} calls, $${spent.toFixed(4)}`);
