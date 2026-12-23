import { PAGE_PROTOCOL } from "@pompom/core/page-protocol";
import { describe, expect, test } from "vitest";
import {
  type BuildAnswer,
  CHECK_TIMEOUT,
  compareBuild,
  FAILED_SAVES,
  failedSaves,
  oneLookAtATime,
  protocolAnswer,
  reloadWords,
  type Timers,
} from "./versionCheck.ts";

const page = (entry: string) => `<!doctype html><script type="module" src="${entry}"></script>`;

/** Timers the test moves by hand. */
function handTimers() {
  let next = 0;
  const due = new Map<number, { at: number; f: () => void }>();
  let now = 0;
  const timers: Timers = {
    setTimeout: (f, ms) => {
      const id = ++next;
      due.set(id, { at: now + ms, f });
      return id;
    },
    clearTimeout: (t) => {
      due.delete(t as number);
    },
  };
  const advance = (ms: number) => {
    now += ms;
    for (const [id, t] of [...due]) {
      if (t.at <= now) {
        due.delete(id);
        t.f();
      }
    }
  };
  return { timers, advance, pending: () => due.size };
}

describe("the build look (docs/version-check-plan.md, What changes 1)", () => {
  test("a served entry other than the page's own is new: a page older than its server on its first connection reloads", () => {
    expect(compareBuild(page("/assets/index-NEW1.js"), "/assets/index-OLD1.js")).toBe("new");
    expect(compareBuild(page("/assets/index-SAME.js"), "/assets/index-SAME.js")).toBe("same");
  });

  test("the dev server's missing entry is the same (regression check)", () => {
    expect(compareBuild(page("/src/main.tsx"), null)).toBe("same");
    expect(compareBuild(page("/assets/index-NEW1.js"), null)).toBe("same");
    expect(compareBuild("<!doctype html>", "/assets/index-OLD1.js")).toBe("same");
  });

  test("two looks asked together make one request", async () => {
    let requests = 0;
    let answer: (a: BuildAnswer) => void = () => {};
    const look = oneLookAtATime(() => {
      requests++;
      return new Promise<BuildAnswer>((r) => {
        answer = r;
      });
    });
    const a = look();
    const b = look();
    answer("new");
    expect(await a).toBe("new");
    expect(await b).toBe("new");
    expect(requests).toBe(1);
    // Once answered, the next look asks again.
    const c = look();
    answer("same");
    expect(await c).toBe("same");
    expect(requests).toBe(2);
  });

  test("a look whose answer never comes is given up after 10 seconds, and the next look is asked afresh (draft 4)", async () => {
    const { timers, advance, pending } = handTimers();
    const signals: AbortSignal[] = [];
    let calls = 0;
    const look = oneLookAtATime(
      (signal) => {
        calls++;
        signals.push(signal);
        // The first never answers (a stalled request); the second answers at once.
        return calls === 1 ? new Promise<BuildAnswer>(() => {}) : Promise.resolve("new");
      },
      CHECK_TIMEOUT,
      timers,
    );
    const stalled = look();
    // A focus while it stalls joins it.
    expect(look()).toBe(stalled);
    advance(CHECK_TIMEOUT - 1);
    expect(signals[0]?.aborted).toBe(false);
    advance(1);
    expect(await stalled).toBe("unreachable");
    // The request was aborted, so its reading of the answer stops too.
    expect(signals[0]?.aborted).toBe(true);
    // A later focus's look goes through.
    expect(await look()).toBe("new");
    expect(calls).toBe(2);
    expect(pending()).toBe(0);
  });

  test("a failed look counts as no answer and frees the next", async () => {
    let calls = 0;
    const look = oneLookAtATime(() => {
      calls++;
      return calls === 1 ? Promise.reject(new Error("offline")) : Promise.resolve("same");
    });
    expect(await look()).toBe("unreachable");
    expect(await look()).toBe("same");
  });
});

describe("update required, as words (What changes 4)", () => {
  test("a server protocol above the page's is behind, with Reload to keep writing", () => {
    expect(protocolAnswer(PAGE_PROTOCOL + 1)).toBe("behind");
    expect(reloadWords("protocol")).toBe("Pompom was updated. Reload to keep writing.");
  });

  test("a page newer than its server (a manual rollback) counts as ahead and reloads with the ordinary words", () => {
    expect(protocolAnswer(PAGE_PROTOCOL - 1, PAGE_PROTOCOL)).toBe("ahead");
    expect(reloadWords("restart")).toBe(
      "Pompom was updated. It will reload when you stop for a moment.",
    );
  });

  test("a server from before this change, or the same number, is the same", () => {
    expect(protocolAnswer(undefined)).toBe("same");
    expect(protocolAnswer("2")).toBe("same");
    expect(protocolAnswer(PAGE_PROTOCOL)).toBe("same");
  });
});

describe("saves that keep failing (draft 4)", () => {
  test("three failed tries of the same words are stuck; other words start again, a save clears it", () => {
    const f = failedSaves();
    expect(FAILED_SAVES).toBe(3);
    f.failed("a");
    f.failed("a");
    expect(f.stuck("a")).toBe(false);
    f.failed("a");
    expect(f.stuck("a")).toBe(true);
    // New words: counted again from one.
    f.failed("ab");
    expect(f.stuck("ab")).toBe(false);
    expect(f.stuck("a")).toBe(false);
    f.failed("ab");
    f.failed("ab");
    expect(f.stuck("ab")).toBe(true);
    f.saved();
    expect(f.stuck("ab")).toBe(false);
  });

  test("the line says the words come back after the reload", () => {
    expect(reloadWords("saves failing")).toBe(
      "Pompom was updated, and could not save your last words. They come back after the reload.",
    );
  });
});
