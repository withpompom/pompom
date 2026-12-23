import { afterEach, describe, expect, test, vi } from "vitest";

const ask = {
  kind: "plan" as const,
  text: "A cat.\n",
  find: { words: "cat" },
  with: "dog",
  options: { matchCase: false, wholeWords: false },
};
const planned = { changes: [{ from: 2, to: 5, insert: "dog" }], replaced: 1, left: 0 };

/** A worker that takes every ask and, as told, answers nothing or an error of the planner's own. */
function fakeWorker(answer: "never" | "error") {
  const made: FakeWorker[] = [];
  class FakeWorker {
    onmessage: ((e: { data: unknown }) => void) | null = null;
    onerror: (() => void) | null = null;
    onmessageerror: (() => void) | null = null;
    ended = false;
    constructor() {
      made.push(this);
    }
    postMessage(m: { id?: number }) {
      if (answer === "error" && m.id !== undefined)
        queueMicrotask(() => this.onmessage?.({ data: { id: m.id, error: "planner broke" } }));
    }
    terminate() {
      this.ended = true;
    }
  }
  vi.stubGlobal("Worker", FakeWorker);
  return made;
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
  vi.resetModules();
});

describe("the replace worker's runner", () => {
  test("a worker that never answers is ended, and the plan made on the page", async () => {
    vi.useFakeTimers();
    const made = fakeWorker("never");
    const { plan } = await import("./findReplaceRunner.ts");
    const got = plan(ask);
    await vi.advanceTimersByTimeAsync(15_000);
    expect(await got).toEqual(planned);
    expect(made[0]?.ended).toBe(true);
    // And later plans go straight to the page.
    expect(await plan(ask)).toEqual(planned);
    expect(made).toHaveLength(1);
  });

  test("an error the planner itself reported is not planned again on the page", async () => {
    fakeWorker("error");
    const { plan } = await import("./findReplaceRunner.ts");
    await expect(plan(ask)).rejects.toThrow("planner broke");
  });
});
