// A small client for the Anthropic Messages API, shared by the generator scripts in this folder.
//
// The key is read from the macOS Keychain inside this process, each time it is needed, and kept
// only in a local variable: never printed, logged, written to a file, put on a command line or in
// the environment (rule 10). Every response's token counts are added to a running total in
// .spend.json (git-ignored), and a call that could push the total past the budget is refused
// before it is sent, across all runs of all scripts.
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

export const HAIKU = "claude-haiku-4-5-20251001";
export const SONNET = "claude-sonnet-5-5";

/** Dollars per million tokens, input and output, as assumed for the budget. */
const PRICES: Record<string, { input: number; output: number }> = {
  [HAIKU]: { input: 1, output: 5 },
  [SONNET]: { input: 3, output: 15 },
};

export const BUDGET_USD = 60;

const SPEND_FILE = join(dirname(fileURLToPath(import.meta.url)), ".spend.json");

type ModelSpend = { calls: number; input: number; output: number; usd: number };
type Spend = { totalUsd: number; byModel: Record<string, ModelSpend> };

function readSpend(): Spend {
  if (!existsSync(SPEND_FILE)) return { totalUsd: 0, byModel: {} };
  return JSON.parse(readFileSync(SPEND_FILE, "utf8")) as Spend;
}

// Read again before each call and each record, so two scripts running at once still add up.
let spend = readSpend();
// Dollars that calls in flight could still cost, so parallel calls cannot overshoot together.
let reserved = 0;

export function spendSoFar(): Spend {
  return spend;
}

export class BudgetExceeded extends Error {}

function apiKey(): string {
  return execFileSync(
    "security",
    ["find-generic-password", "-s", "Pompom", "-a", "provider.anthropic", "-w"],
    { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] },
  ).trim();
}

export type AskOptions = {
  model: string;
  system?: string;
  prompt: string;
  maxTokens: number;
  temperature?: number;
};

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Send one message and return the text of the reply. Retries on overload and rate limits. */
export async function ask(o: AskOptions): Promise<string> {
  const price = PRICES[o.model];
  if (!price) throw new Error(`No price known for ${o.model}`);
  // The most this call could cost: a generous guess at the prompt, and every output token used.
  const worst =
    ((o.prompt.length + (o.system?.length ?? 0)) * price.input) / 1e6 +
    (o.maxTokens * price.output) / 1e6;
  spend = readSpend();
  if (spend.totalUsd + reserved + worst > BUDGET_USD) {
    throw new BudgetExceeded(`Stopping: the next call could pass the $${BUDGET_USD} budget`);
  }
  reserved += worst;
  try {
    for (let attempt = 0; ; attempt++) {
      const res = await fetch("https://api.anthropic.com/v1/messages", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "anthropic-version": "2023-06-01",
          "x-api-key": apiKey(),
        },
        body: JSON.stringify({
          model: o.model,
          max_tokens: o.maxTokens,
          ...(o.temperature === undefined ? {} : { temperature: o.temperature }),
          ...(o.system ? { system: o.system } : {}),
          messages: [{ role: "user", content: o.prompt }],
        }),
      });
      if (res.status === 429 || res.status === 529 || res.status >= 500) {
        if (attempt >= 6) throw new Error(`API gave ${res.status} ${attempt + 1} times`);
        await sleep(2000 * 2 ** attempt);
        continue;
      }
      // The error body names the problem; it never carries the key.
      if (!res.ok) throw new Error(`API gave ${res.status}: ${(await res.text()).slice(0, 300)}`);
      const body = (await res.json()) as {
        content: Array<{ type: string; text?: string }>;
        usage: { input_tokens: number; output_tokens: number };
        stop_reason: string;
      };
      record(o.model, body.usage.input_tokens, body.usage.output_tokens);
      const text = body.content.map((c) => (c.type === "text" ? c.text : "")).join("");
      if (body.stop_reason === "max_tokens") throw new Error("Reply cut off at max_tokens");
      return text;
    }
  } finally {
    reserved -= worst;
  }
}

function record(model: string, input: number, output: number) {
  const price = PRICES[model] ?? { input: 0, output: 0 };
  const usd = (input * price.input + output * price.output) / 1e6;
  spend = readSpend();
  const m = spend.byModel[model] ?? { calls: 0, input: 0, output: 0, usd: 0 };
  m.calls += 1;
  m.input += input;
  m.output += output;
  m.usd += usd;
  spend.byModel[model] = m;
  spend.totalUsd += usd;
  writeFileSync(SPEND_FILE, `${JSON.stringify(spend, null, 2)}\n`);
}

/** The first JSON value in a reply, which may be wrapped in a code fence or a sentence. */
export function parseJson<T>(text: string): T {
  const fenced = /```(?:json)?\s*([\s\S]*?)```/.exec(text);
  const body = fenced?.[1] ?? text;
  const start = body.search(/[[{]/);
  const open = body[start];
  const end = body.lastIndexOf(open === "[" ? "]" : "}");
  if (start < 0 || end < start) throw new Error("No JSON in the reply");
  return JSON.parse(body.slice(start, end + 1)) as T;
}

/** Run tasks with at most `limit` at once, in order of the list. Stops starting new ones on error. */
export async function pool<T, R>(
  items: T[],
  limit: number,
  run: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let next = 0;
  let failed: unknown = null;
  const worker = async () => {
    while (failed === null && next < items.length) {
      const i = next++;
      try {
        out[i] = await run(items[i] as T, i);
      } catch (e) {
        failed = e;
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  if (failed !== null) throw failed;
  return out;
}

export function spendReport(): string {
  const lines = Object.entries(spend.byModel).map(
    ([m, s]) => `  ${m}: ${s.calls} calls, ${s.input} in, ${s.output} out, $${s.usd.toFixed(2)}`,
  );
  return [`Spent so far: $${spend.totalUsd.toFixed(2)} of $${BUDGET_USD}`, ...lines].join("\n");
}
