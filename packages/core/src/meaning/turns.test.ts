// One model for reading and asking (docs/search-by-meaning-plan.md, section 8): a search goes ahead
// of reading, a newer search from the same tab replaces its waiting one, a stale one never runs,
// and a search is cut to 32 tokens.
import { MessageChannel } from "node:worker_threads";
import { describe, expect, it } from "vitest";
import type { Embedder } from "../related/read.ts";
import { cutToTokens, ModelTurns, SEARCH_TOKENS } from "./turns.ts";

const count = (t: string) => t.split(/\s+/).filter(Boolean).length;

/** A model that runs only when let go, and says what it read. */
function heldModel() {
  const read: string[] = [];
  const gates: (() => void)[] = [];
  // A let-go that came before its run started (the loop turns between runs) is kept for it.
  let early = 0;
  const m: Embedder & { read: string[]; next(): void } = {
    reader: "held-1",
    count,
    read,
    async embed(texts) {
      if (early > 0) early--;
      else await new Promise<void>((r) => gates.push(r));
      read.push(...texts);
      return texts.map(() => new Float32Array(8).fill(1));
    },
    next() {
      const g = gates.shift();
      if (g) g();
      else early++;
    },
  };
  return m;
}
const tick = () => new Promise((r) => setTimeout(r, 0));

describe("one model for reading and asking", () => {
  it("a search waits for one piece at most, then goes ahead of the rest", async () => {
    const m = heldModel();
    const t = new ModelTurns(m);
    const pieces = [t.piece("p1"), t.piece("p2"), t.piece("p3")];
    await tick();
    const s = t.search("tab", "gripper slips");
    m.next(); // p1, already running
    await tick();
    m.next(); // the search
    await tick();
    expect(await s).toBeInstanceOf(Float32Array);
    m.next();
    await tick();
    m.next();
    await Promise.all(pieces);
    expect(m.read).toEqual(["p1", "gripper slips", "p2", "p3"]);
  });

  it("a search sent while a piece runs, holding the thread as the model's run does, goes before the next piece", async () => {
    const read: string[] = [];
    const channel = new MessageChannel();
    const m: Embedder = {
      reader: "sync-1",
      count,
      // As onnxruntime's run: inside a setImmediate, the whole piece read before anything else on
      // the thread is heard. While p1 is read, a search is sent to this thread as a message.
      async embed(texts) {
        await new Promise((r) => setImmediate(r));
        if (texts[0] === "p1") channel.port2.postMessage("search");
        const until = Date.now() + 15;
        while (Date.now() < until) {
          // reading
        }
        read.push(...texts);
        return texts.map(() => new Float32Array(8).fill(1));
      },
    };
    const t = new ModelTurns(m);
    let search: Promise<Float32Array | undefined> | undefined;
    channel.port1.on("message", () => {
      search = t.search("tab", "gripper slips");
    });
    const pieces = [t.piece("p1"), t.piece("p2"), t.piece("p3")];
    await Promise.all(pieces);
    await search;
    channel.port1.close();
    expect(read.indexOf("gripper slips")).toBe(1);
  });

  it("a newer search from the same tab replaces the waiting one; a stale one never runs", async () => {
    const m = heldModel();
    const t = new ModelTurns(m);
    const p = t.piece("p1");
    await tick();
    const first = t.search("tab", "grip");
    const stale = new AbortController();
    const other = t.search("other", "torque", stale.signal);
    const second = t.search("tab", "gripper");
    stale.abort();
    expect(await first).toBeUndefined();
    m.next();
    await p;
    await tick();
    m.next();
    expect(await other).toBeUndefined();
    expect(await second).toBeInstanceOf(Float32Array);
    expect(m.read).toEqual(["p1", "gripper"]);
  });

  it("cuts a search to 32 tokens", async () => {
    const long = Array.from({ length: 50 }, (_, i) => `w${i}`).join(" ");
    expect(count(cutToTokens(count, long, SEARCH_TOKENS))).toBe(SEARCH_TOKENS);
    expect(cutToTokens(count, "short one", SEARCH_TOKENS)).toBe("short one");
    const m = heldModel();
    const t = new ModelTurns(m);
    const s = t.search("tab", long);
    await tick();
    m.next();
    await s;
    expect(count(m.read[0] ?? "")).toBe(SEARCH_TOKENS);
  });
});
