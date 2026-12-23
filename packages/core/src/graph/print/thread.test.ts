// The print worker's turns (thread.ts): a request called off before it starts never starts, and no
// more than two workers run at once however many printouts are asked for and left (Codex's review
// of Graph print step 2, 11 November 2026).
import { describe, expect, it } from "vitest";
import type { PModel } from "./collect.ts";
import { inWorker, MOST_WORKERS, printWorkersRunning } from "./thread.ts";

const model: PModel = {
  mode: "notes",
  what: "The whole graph: 2 notes",
  notes: ["A", "B"].map((t, i) => ({
    path: `${t}.md`,
    title: t,
    folder: "",
    tags: [],
    made: 0,
    x: i * 5,
    y: 0,
    top: 1,
    topic: 1,
    private: false,
    slot: 0,
    backlinks: 0,
  })),
  topics: [],
  links: [],
  topicLinks: [],
  filing: [],
  list: ["A", "B"].map((t) => ({
    path: `${t}.md`,
    title: t,
    private: false,
    out: [],
    in: [],
    filedFrom: [],
  })),
  outside: new Map(),
  privateInView: 0,
  colourBy: "topic",
  lines: true,
};
const page = {
  pompomPrint: true as const,
  kind: "page" as const,
  model,
  options: { list: true, date: "today" },
};

describe("print workers", () => {
  it("answers a request already called off without starting a worker", async () => {
    const answer = await inWorker(page, AbortSignal.abort());
    expect(answer).toEqual({ ok: false, message: "A newer printout was asked for." });
    expect(printWorkersRunning()).toBe(0);
  });

  it("runs at most two at once, and one called off while it waits never starts", async () => {
    let most = 0;
    const watch = setInterval(() => {
      most = Math.max(most, printWorkersRunning());
    }, 1);
    const left = new AbortController();
    const asked = [inWorker(page), inWorker(page), inWorker(page, left.signal), inWorker(page)];
    // Two are running; the third waits, and is called off before its turn.
    expect(printWorkersRunning()).toBe(MOST_WORKERS);
    left.abort();
    const answers = await Promise.all(asked);
    clearInterval(watch);
    expect(answers[2]).toEqual({ ok: false, message: "A newer printout was asked for." });
    for (const i of [0, 1, 3]) expect(answers[i]?.ok).toBe(true);
    expect(most).toBeLessThanOrEqual(MOST_WORKERS);
    // Every turn is given back once its worker has ended.
    for (let i = 0; i < 100 && printWorkersRunning() > 0; i++)
      await new Promise((r) => setTimeout(r, 10));
    expect(printWorkersRunning()).toBe(0);
  });
});
