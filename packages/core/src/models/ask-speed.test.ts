// Ask's speed, behind its flags (docs/ask-signature-plan.md, "L first, and Ask's speed"): the
// search begun with the question's own words while the model writes its phrases sends the very
// passages that searching all together sends, and Ask without phrases makes one call.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { MeaningFinder } from "../privacy/boundary.ts";
import { QuoteFingerprints } from "../privacy/quotes.ts";
import { SearchIndex } from "../search/store.ts";
import { Vault } from "../vault/vault.ts";
import { VaultWriter } from "../write/writer.ts";
import { type AskSpeed, type AskStep, ask } from "./ask.ts";
import { type ModelTransport, ProviderError, useTicket } from "./call.ts";

const KEY = ["sk-ant", "TESTKEYabcdefghijklmnopqrstuvwxyz"].join("-");
const VAULT_ID = "a5kv4c1t0k2zzzzz";
let dir: string;
let root: string;
let writer: VaultWriter;
let index: SearchIndex;
let fp: QuoteFingerprints;

const put = (p: string, text: string) => {
  mkdirSync(dirname(join(root, p)), { recursive: true });
  writeFileSync(join(root, p), text);
};
const caughtUp = () => fp.update({ vault: new Vault(root), index, records: writer.records });

const ZH = "世界模型是一种学到的模拟器，用来预测接下来会发生什么。ZH-MARK";

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "pompom-ask-speed-"));
  root = join(dir, "vault");
  mkdirSync(root);
  put("pompom.yaml", `version: 1\nid: ${VAULT_ID}\n`);
  put(
    "World models.md",
    "# World models\n\nA world model is a learned simulator that predicts what happens next.\n\n## Uses\n\nPlanning with a world model lets an agent imagine futures.\n",
  );
  // No word of the question is in it: only a phrase reaches it.
  put(
    "Dreamer.md",
    "# Dreamer\n\nDreamer learns behaviours inside a latent imagination. PHRASE-ONLY\n",
  );
  // Reached by meaning only.
  put("中文/世界模型.md", `# 世界模型\n\n${ZH}\n`);
  for (let i = 0; i < 6; i++)
    put(`Other ${i}.md`, `# Other ${i}\n\nNotes about gardening, number ${i}, and nothing else.\n`);
  writer = new VaultWriter(new Vault(root), join(dir, "cache"));
  index = new SearchIndex(new Vault(root), join(dir, "cache"));
  index.sync();
  const store = new Map<string, string>();
  fp = await QuoteFingerprints.open({
    vault: new Vault(root),
    vaultId: VAULT_ID,
    cacheDir: join(dir, "cache"),
    keychain: {
      get: async (a) => store.get(a) ?? null,
      set: async (a, v) => void store.set(a, String(v)),
    },
  });
  await caughtUp();
});

afterEach(() => {
  fp.close();
  index.close();
  writer.close();
  rmSync(dir, { recursive: true, force: true });
});

/** A fake model: its phrases (after anything `during` does), then a fixed answer; records both. */
function model(phrases: string, during?: () => Promise<void> | void) {
  const seen: { purpose: string; bytes: string }[] = [];
  const t: ModelTransport = {
    async send({ purpose, bytes, ticket }) {
      if (!useTicket(ticket)) throw new Error("no ticket");
      seen.push({ purpose, bytes: bytes.toString("utf8") });
      if (purpose === "ask.searches") await during?.();
      return {
        text: purpose === "ask.searches" ? phrases : "A learned simulator [1].",
        tokensIn: 100,
        tokensOut: 20,
        stop: "finished",
      };
    },
  };
  return { seen, t };
}

/** A finder naming the Chinese note, counting when it is asked. */
function finder() {
  const f = { calls: 0 };
  const find: MeaningFinder = async () => {
    f.calls++;
    return [{ path: "中文/世界模型.md", words: ZH }];
  };
  return { f, find };
}

const run = (t: ModelTransport, speed: AskSpeed, meaning?: MeaningFinder) =>
  ask({
    question: "What is a world model?",
    vault: new Vault(root),
    index,
    keychain: { get: async () => KEY },
    transport: t,
    records: writer.records,
    // A fixed day, so two requests read alike.
    now: Date.UTC(2026, 10, 15, 12),
    ...(meaning ? { meaning } : {}),
    speed,
  });

/** The text of the answer call: what was sent of the notes. */
const sent = (seen: { purpose: string; bytes: string }[]) =>
  seen.find((s) => s.purpose === "ask.answer")?.bytes ?? "";

/** The steps a run was timed at, in order. */
function clock() {
  const steps: AskStep[] = [];
  return { steps, timed: (step: AskStep) => void steps.push(step) };
}

describe("the search begun while the phrases are written ((b), behind its flag)", () => {
  test("the passages sent are the same as without it when the phrases add nothing new", async () => {
    // The question's own keywords again: no search the early ones have not made.
    const off = model("world\nmodel");
    await run(off.t, {}, finder().find);
    const on = model("world\nmodel");
    const c = clock();
    await run(on.t, { searchEarly: true, timed: c.timed }, finder().find);
    expect(sent(on.seen)).not.toBe("");
    expect(sent(on.seen)).toBe(sent(off.seen));
    // And they were the early ones: nothing was searched after the phrases came.
    expect(c.steps).toContain("early.text");
    expect(c.steps).not.toContain("search.text");
  });

  test("the passages sent are the same as without it when a phrase reaches another note", async () => {
    const off = model("latent imagination\nsimulator");
    await run(off.t, {}, finder().find);
    const on = model("latent imagination\nsimulator");
    await run(on.t, { searchEarly: true }, finder().find);
    // The phrase's note, the question's own and the one close in meaning are all there.
    expect(sent(off.seen)).toContain("PHRASE-ONLY");
    expect(sent(off.seen)).toContain("learned simulator");
    expect(sent(off.seen)).toContain("ZH-MARK");
    expect(sent(on.seen)).toBe(sent(off.seen));
  });

  test("the search by meaning is asked while the phrases are written, and once", async () => {
    const pause = () => new Promise<void>((done) => setTimeout(done, 30));
    const at = { off: -1, on: -1 };
    const a = finder();
    const off = model("world model", async () => {
      await pause();
      at.off = a.f.calls;
    });
    await run(off.t, {}, a.find);
    // Without the flag, as it has been: asked only after the phrases came.
    expect(at.off).toBe(0);
    expect(a.f.calls).toBe(1);
    const b = finder();
    const on = model("world model", async () => {
      await pause();
      at.on = b.f.calls;
    });
    const c = clock();
    await run(on.t, { searchEarly: true, timed: c.timed }, b.find);
    expect(at.on).toBe(1);
    expect(b.f.calls).toBe(1);
    // Its notes are kept: not asked again after the phrases.
    expect(c.steps).toContain("early.meaning");
    expect(c.steps).not.toContain("search.meaning");
    expect(sent(on.seen)).toContain("ZH-MARK");
  });

  test("a note written while the phrases were written is found, as without the flag", async () => {
    const late = async () => {
      put("Late.md", "# Late\n\nA world model can also be small. LATE-MARK\n");
      index.sync();
      await caughtUp();
    };
    // The phrase does not reach the late note: only the question's own words do, searched again.
    const on = model("latent imagination", late);
    const c = clock();
    await run(on.t, { searchEarly: true, timed: c.timed });
    expect(sent(on.seen)).toContain("LATE-MARK");
    expect(sent(on.seen)).toContain("PHRASE-ONLY");
    // All searched again after the phrases, at the index as it is now.
    expect(c.steps).toContain("early.text");
    expect(c.steps).toContain("search.text");
  });

  test("a note written while the phrases were written: the search by meaning is asked again too (Codex)", async () => {
    const late = async () => {
      put("Late.md", "# Late\n\nA world model can also be small. LATE-MARK\n");
      index.sync();
      await caughtUp();
    };
    const a = finder();
    const on = model("latent imagination", late);
    const c = clock();
    await run(on.t, { searchEarly: true, timed: c.timed }, a.find);
    // The hints of the early searches are not kept with them: asked again at the index as it is.
    expect(a.f.calls).toBe(2);
    expect(c.steps).toContain("search.meaning");
  });

  test("a PDF read again while the phrases were written: all searched again (Codex)", async () => {
    // What PDF search reads moves without the change counter (a PDF read again, say).
    let state = "before";
    const spy = vi.spyOn(index, "pdfSearchState").mockImplementation(() => state);
    try {
      // Phrases that add no search of their own: kept, all would come from the early searches.
      const on = model("world\nmodel", () => {
        state = "after";
      });
      const c = clock();
      await run(on.t, { searchEarly: true, timed: c.timed }, finder().find);
      expect(c.steps).toContain("early.text");
      expect(c.steps).toContain("search.text");
    } finally {
      spy.mockRestore();
    }
  });

  test("PDF search's state that cannot be read: nothing warmed is used, and Ask still answers (Codex)", async () => {
    const spy = vi.spyOn(index, "pdfSearchState").mockImplementation(() => {
      throw new Error("the text store is busy");
    });
    try {
      const off = model("world\nmodel");
      await run(off.t, {}, finder().find);
      const on = model("world\nmodel");
      await run(on.t, { searchEarly: true }, finder().find);
      expect(sent(on.seen)).toContain("learned simulator");
      expect(sent(on.seen)).toBe(sent(off.seen));
    } finally {
      spy.mockRestore();
    }
  });

  test("midnight passing while the phrases were written: all searched again on the new day (Codex)", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      const before = new Date(2026, 10, 15, 23, 59, 59, 900);
      vi.setSystemTime(before);
      // Phrases that add no search of their own: kept, all would come from the early searches.
      const on = model("world\nmodel", () => {
        vi.setSystemTime(new Date(2026, 10, 16, 0, 0, 0, 100));
      });
      const c = clock();
      await run(on.t, { searchEarly: true, timed: c.timed }, finder().find);
      expect(c.steps).toContain("early.text");
      expect(c.steps).toContain("search.text");
    } finally {
      vi.useRealTimers();
    }
  });

  test("a phrases call that fails sends nothing more, and the search begun is dropped", async () => {
    const seen: string[] = [];
    const t: ModelTransport = {
      async send({ purpose, ticket }) {
        if (!useTicket(ticket)) throw new Error("no ticket");
        seen.push(purpose);
        throw new ProviderError("unavailable");
      },
    };
    await expect(run(t, { searchEarly: true }, finder().find)).rejects.toBeInstanceOf(
      ProviderError,
    );
    expect(seen).toEqual(["ask.searches"]);
  });

  test("off by default: the search waits for the phrases", async () => {
    const c = clock();
    const m = model("world model");
    await run(m.t, { timed: c.timed }, finder().find);
    expect(c.steps).not.toContain("early.text");
    expect(c.steps).not.toContain("early.meaning");
    expect(c.steps.indexOf("phrases")).toBeLessThan(c.steps.indexOf("search.text"));
  });
});

describe("Ask without search phrases ((c), to measure only)", () => {
  test("one call, the answer, from the question's own words and the notes close in meaning", async () => {
    const m = model("latent imagination");
    const a = await run(m.t, { noPhrases: true }, finder().find);
    expect(m.seen.map((s) => s.purpose)).toEqual(["ask.answer"]);
    expect(a.phrases).toEqual([]);
    expect(sent(m.seen)).toContain("learned simulator");
    expect(sent(m.seen)).toContain("ZH-MARK");
    // What only a phrase reached is not sent.
    expect(sent(m.seen)).not.toContain("PHRASE-ONLY");
    // The answer's cost is its one call's.
    expect(a.costMicro).toBeGreaterThan(0);
  });

  test("with phrases, as it has been: two calls", async () => {
    const m = model("latent imagination");
    const a = await run(m.t, {}, finder().find);
    expect(m.seen.map((s) => s.purpose)).toEqual(["ask.searches", "ask.answer"]);
    expect(a.phrases).toEqual(["latent imagination"]);
    expect(sent(m.seen)).toContain("PHRASE-ONLY");
  });
});
