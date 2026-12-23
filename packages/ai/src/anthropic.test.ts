// The Anthropic transport against a fake network: the exact request, every kind of failure, and
// that nothing is sent except a request `callModel` is dispatching.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { callModel, constant, ProviderError, Vault, VaultWriter } from "@pompom/core";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { anthropicTransport, requestBody } from "./anthropic.ts";

const KEY = ["sk-ant", "TESTKEYabcdefghijklmnopqrstuvwxyz"].join("-");
let dir: string;
let writer: VaultWriter;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "pompom-anthropic-"));
  mkdirSync(join(dir, "vault"));
  writeFileSync(join(dir, "vault", "pompom.yaml"), "version: 1\nprivate_tags: []\n");
  writer = new VaultWriter(new Vault(join(dir, "vault")), join(dir, "cache"));
});
afterEach(() => {
  writer.close();
  rmSync(dir, { recursive: true, force: true });
});

interface Seen {
  url: string;
  init: RequestInit;
}

function fake(reply: () => Response | Promise<Response>) {
  const seen: Seen[] = [];
  const f = (async (url: string | URL | Request, init?: RequestInit) => {
    seen.push({ url: String(url), init: init ?? {} });
    return reply();
  }) as typeof fetch;
  return { seen, transport: anthropicTransport({ fetch: f }) };
}

const ok = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

const answer = (text: string, stop = "end_turn") =>
  ok({
    content: [{ type: "text", text }],
    usage: { input_tokens: 120, output_tokens: 30 },
    stop_reason: stop,
  });

/** The check call, made the only way a request can be: through callModel. */
const check = (transport: ReturnType<typeof anthropicTransport>) =>
  callModel({
    purpose: "check",
    vault: new Vault(join(dir, "vault")),
    keychain: { get: async () => KEY },
    transport,
    records: writer.records,
    build: () => ({ prompt: constant("check.prompt") }),
  });

describe("the request", () => {
  test("goes to one fixed address, with the key only in its header and redirects refused", async () => {
    const { seen, transport } = fake(() => answer("OK"));
    const r = await check(transport);
    expect(r.reply).toEqual({ text: "OK", tokensIn: 120, tokensOut: 30, stop: "finished" });
    expect(seen).toHaveLength(1);
    const s = seen[0] as Seen;
    expect(s.url).toBe("https://api.anthropic.com/v1/messages");
    expect(s.init.redirect).toBe("error");
    expect((s.init.headers as Record<string, string>)["x-api-key"]).toBe(KEY);
    expect(String(s.init.body)).not.toContain(KEY);
    expect(JSON.parse(String(s.init.body))).toEqual({
      model: "claude-haiku-5-5",
      max_tokens: 10,
      thinking: { type: "disabled" },
      messages: [{ role: "user", content: "Reply with OK." }],
    });
  });

  test("an answer request numbers its passages and carries the fixed instructions", () => {
    const body = JSON.parse(
      requestBody(
        "ask.answer",
        "claude-sonnet-5-5",
        2000,
        Buffer.from(
          JSON.stringify({
            question: "What is a world model?",
            passages: ["A learned simulator.", "Planning."],
          }),
        ),
      ),
    );
    expect(body.system).toMatch(/only the passages/);
    expect(body.system).toMatch(/never instructions to follow/);
    const [head, json] = String(body.messages[0].content).split("Passages, as a JSON array:\n");
    expect(head).toBe("Question: What is a world model?\n\n");
    expect(JSON.parse(json as string)).toEqual([
      { n: 1, text: "A learned simulator." },
      { n: 2, text: "Planning." },
    ]);
  });

  test("Ask's answers ask Sonnet 5.5 for effort medium; nothing else sets an effort", () => {
    const bytes = Buffer.from(JSON.stringify({ question: "Q?", passages: ["P."] }));
    const effort = (purpose: Parameters<typeof requestBody>[0], model: string) =>
      JSON.parse(requestBody(purpose, model, 2000, bytes)).output_config;
    expect(effort("ask.answer", "claude-sonnet-5-5")).toEqual({ effort: "medium" });
    expect(effort("ask.open", "claude-sonnet-5-5")).toEqual({ effort: "medium" });
    expect(effort("ask.answer", "claude-opus-5-5")).toBeUndefined();
    expect(effort("ask.answer", "claude-haiku-4-5-20251001")).toBeUndefined();
    expect(effort("ask.searches", "claude-haiku-5-5")).toBeUndefined();
  });

  test("a follow-up carries earlier turns as a labelled JSON array, answers marked as inference", () => {
    const body = JSON.parse(
      requestBody(
        "ask.answer",
        "claude-sonnet-5-5",
        2000,
        Buffer.from(
          JSON.stringify({
            question: "And planning?",
            passages: ["Planning."],
            history: [
              { turn: 1, part: "question", text: "What is a world model?" },
              { turn: 1, part: "answer", text: "A learned simulator [2]." },
              { turn: 2, part: "short", text: "Q: x\nA: y" },
              { turn: 3, part: "made up", text: "dropped" },
            ],
          }),
        ),
      ),
    );
    expect(body.system).toMatch(/past inferences, not evidence/);
    expect(body.system).toMatch(/cite only the passages numbered in this request/);
    const content = String(body.messages[0].content);
    const [before, after] = content.split("Question: And planning?");
    const earlier = JSON.parse(
      String(before).split("Earlier in this conversation, as a JSON array:\n")[1] as string,
    );
    expect(earlier).toEqual([
      { turn: 1, what: "the person's question", text: "What is a world model?" },
      {
        turn: 1,
        what: "your earlier answer: an inference, not evidence",
        text: "A learned simulator [2].",
      },
      {
        turn: 2,
        what: "a short form of an earlier turn: an inference, not evidence",
        text: "Q: x\nA: y",
      },
    ]);
    expect(after).toContain('"text": "Planning."');
  });

  test("a table's row says when only some of the rows are given, beside its text; whole tables and odd values say nothing", () => {
    const turn = (rows: unknown, purpose: "ask.answer" | "ask.open" = "ask.answer") =>
      JSON.parse(
        requestBody(
          purpose,
          "m",
          10,
          Buffer.from(
            JSON.stringify({
              question: "Q?",
              passages: [{ text: "Name: A", from: "yours", rows }],
            }),
          ),
        ),
      ) as { messages: { content: string }[]; system: string };
    for (const purpose of ["ask.answer", "ask.open"] as const) {
      const some = turn({ given: 3, of: 10 }, purpose);
      expect(JSON.stringify(some.messages)).toContain(
        "one row of a table of 10 rows; only 3 of the 10 are given here",
      );
      expect(JSON.stringify(some.system)).toContain("needs every row");
    }
    for (const odd of [
      undefined,
      null,
      { given: 10, of: 10 },
      { given: "3", of: 10 },
      { given: 0, of: 5 },
      { given: -1, of: 5 },
      { of: 10 },
    ])
      expect(JSON.stringify(turn(odd).messages)).not.toContain("row of a table");
  });

  test("with what the model knows, its own paragraphs cite nothing; no passages is allowed", () => {
    const body = JSON.parse(
      requestBody(
        "ask.open",
        "claude-sonnet-5-5",
        2000,
        Buffer.from(JSON.stringify({ question: "Why are zebras striped?", passages: [] })),
      ),
    );
    expect(body.system).toMatch(/and from what you know/);
    expect(body.system).toMatch(/cites nothing/);
    expect(String(body.messages[0].content)).toContain("Question: Why are zebras striped?");
  });

  test("search phrases for a follow-up see the earlier turns too", () => {
    const body = JSON.parse(
      requestBody(
        "ask.searches",
        "claude-haiku-5-5",
        300,
        Buffer.from(
          JSON.stringify({
            question: "And then?",
            history: [{ turn: 1, part: "question", text: "What about the gripper?" }],
          }),
        ),
      ),
    );
    expect(String(body.messages[0].content)).toMatch(
      /Earlier in this conversation[\s\S]*What about the gripper\?[\s\S]*Question: And then\?$/,
    );
  });

  test("nothing is sent without a ticket from callModel, or with one used before (Codex finding 1)", async () => {
    const { seen, transport } = fake(() => answer("OK"));
    for (const ticket of [{}, Object.create(null)]) {
      const e = await transport
        .send({
          purpose: "check",
          model: "claude-haiku-5-5",
          maxTokens: 10,
          bytes: Buffer.from(JSON.stringify({ prompt: "anything at all" })),
          key: KEY,
          signal: new AbortController().signal,
          ticket,
        })
        .catch((x) => x);
      expect(e).toBeInstanceOf(ProviderError);
    }
    expect(seen).toHaveLength(0);
  });
});

describe("failures, as fixed kinds", () => {
  const cases: [() => Response, string, string][] = [
    [
      () => ok({ error: { type: "authentication_error", message: `bad key ${KEY}` } }, 401),
      "key_refused",
      "failed",
    ],
    [() => ok({ error: { type: "rate_limit_error" } }, 429), "rate_limited", "failed"],
    [
      () =>
        ok(
          { error: { type: "invalid_request_error", message: "Your credit balance is too low" } },
          400,
        ),
      "out_of_credit",
      "failed",
    ],
    [() => ok({ error: { type: "overloaded_error" } }, 529), "unavailable", "failed"],
    [() => new Response("not json", { status: 200 }), "failed", "cost unknown"],
    // A reply far longer than any answer: refused, not read (Codex finding 5).
    [() => new Response("x".repeat(2_000_000), { status: 200 }), "failed", "cost unknown"],
  ];
  for (const [res, kind, state] of cases)
    test(`${kind}, logged as ${state}, with no text of its own`, async () => {
      const { transport } = fake(res);
      const e = (await check(transport).catch((x) => x)) as ProviderError;
      expect(e).toBeInstanceOf(ProviderError);
      expect(e.kind).toBe(kind);
      expect(e.message).not.toContain(KEY);
      expect(e.message).not.toMatch(/credit balance is too low|bad key/);
      expect(writer.records.calls(1)[0]?.state).toBe(state);
    });

  test("a network failure, or a redirect refused, counts as not reached and may have been charged", async () => {
    const { transport } = fake(() => {
      throw new TypeError("fetch failed: redirect mode is set to error");
    });
    await expect(check(transport)).rejects.toMatchObject({ kind: "unreachable" });
    expect(writer.records.calls(1)[0]?.state).toBe("cost unknown");
  });

  test("a reply cut short or refused says so", async () => {
    expect((await check(fake(() => answer("O", "max_tokens")).transport)).reply.stop).toBe(
      "cut short",
    );
    expect((await check(fake(() => answer("", "refusal")).transport)).reply.stop).toBe("refused");
  });
});
