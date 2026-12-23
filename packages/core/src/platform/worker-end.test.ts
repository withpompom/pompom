// A worker stopped while it loads better-sqlite3 aborts the whole process: it is stopped only once
// it has loaded. A limit ends the wait, never the loading thread.

import { EventEmitter } from "node:events";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { workerChild } from "../../../../test/fixtures/worker-load-end/run.ts";
import {
  endModelWorker,
  endWorker,
  LOADING_HARD_CAP_MS,
  LOADING_MS,
  MODEL_END_MS,
  observeWorkerClose,
  setLoadingHardCapForTests,
  stopStuckNativeWorker,
  WorkerExitScope,
  watchLoaded,
} from "./worker-end.ts";

class FakeWorker extends EventEmitter {
  terminated = 0;
  unreferenced = 0;
  referenced = 0;
  ref() {
    this.referenced++;
    return this;
  }
  unref() {
    this.unreferenced++;
    return this;
  }
  terminate = async () => {
    this.terminated++;
    return 1;
  };
}

const flush = async () => {
  await Promise.resolve();
  await Promise.resolve();
};

describe("ending a worker", () => {
  it("waits 5 s at most for a silent worker before close returns (PC numbers, 2 December 2026)", () => {
    expect(LOADING_MS).toBe(5_000);
  });

  afterEach(() => {
    setLoadingHardCapForTests(LOADING_HARD_CAP_MS);
    vi.useRealTimers();
  });

  it("rejects at an injected hard cap and leaves the cache intact", async () => {
    setLoadingHardCapForTests(30);
    const w = watchLoaded(new FakeWorker());
    const scope = new WorkerExitScope();
    const cache = mkdtempSync(join(tmpdir(), "pompom-worker-cap-"));
    try {
      await scope.run(() => endWorker(w, 1));
      const cleanup = scope.exited().then(() => rmSync(cache, { recursive: true, force: true }));
      await expect(cleanup).rejects.toThrow("a worker did not exit; the cache was left as it is");
      expect(existsSync(cache)).toBe(true);
      expect(w.terminated).toBe(0);
      // Repeated waits cannot buy another cap; actual exit can still be observed later.
      await expect(scope.exited()).rejects.toThrow("a worker did not exit");
      w.emit("exit", 0);
      await scope.exited();
    } finally {
      w.emit("exit", 0);
      rmSync(cache, { recursive: true, force: true });
    }
  }, 500);

  it("resolves when a worker exits within the injected cap and clears its wait timer", async () => {
    vi.useFakeTimers();
    setLoadingHardCapForTests(30);
    const w = watchLoaded(new FakeWorker());
    const scope = new WorkerExitScope();
    const close = scope.run(() => endWorker(w, 1));
    await vi.advanceTimersByTimeAsync(1);
    await close;
    const waiting = scope.exited();
    await vi.advanceTimersByTimeAsync(20);
    w.emit("exit", 0);
    await waiting;
    expect(vi.getTimerCount()).toBe(0);
  });

  it("waits while it has said nothing, and stops it as soon as it speaks", async () => {
    const w = watchLoaded(new FakeWorker());
    let ended = false;
    void endWorker(w).then(() => {
      ended = true;
    });
    await flush();
    expect(w.terminated).toBe(0);
    expect(w.referenced).toBe(1);
    w.emit("message", {});
    await flush();
    expect(w.terminated).toBe(1);
    expect(ended).toBe(true);
  });

  it("stops one that has already spoken at once", async () => {
    const w = watchLoaded(new FakeWorker());
    w.emit("message", {});
    await endWorker(w);
    expect(w.terminated).toBe(1);
    expect(w.referenced).toBe(0);
  });

  it("ends the wait at the limit, stays referenced, and stops only after a late message", async () => {
    vi.useFakeTimers();
    const w = watchLoaded(new FakeWorker());
    const ended = endWorker(w);
    await vi.advanceTimersByTimeAsync(LOADING_MS - 1);
    expect(w.terminated).toBe(0);
    await vi.advanceTimersByTimeAsync(1);
    await ended;
    expect(w.terminated).toBe(0);
    expect(w.unreferenced).toBe(0);
    w.emit("message", {});
    await flush();
    expect(w.terminated).toBe(1);
  });

  it("settles close at the deadline but removal waits for actual exit, even after termination settles", async () => {
    vi.useFakeTimers();
    const w = watchLoaded(new FakeWorker());
    const scope = new WorkerExitScope();
    const cache = mkdtempSync(join(tmpdir(), "pompom-worker-cleanup-"));
    const close = scope.run(() => endWorker(w));
    await vi.advanceTimersByTimeAsync(LOADING_MS);
    await close;
    const cleanup = scope.exited().then(() => rmSync(cache, { recursive: true, force: true }));
    await flush();
    expect(existsSync(cache)).toBe(true);
    w.emit("message", {});
    await flush();
    expect(w.terminated).toBe(1);
    expect(existsSync(cache)).toBe(true);
    w.emit("exit", 0);
    await cleanup;
    expect(existsSync(cache)).toBe(false);
  });

  it("keeps independent closes separate and includes a worker whose ending was already underway", async () => {
    vi.useFakeTimers();
    const a = watchLoaded(new FakeWorker());
    const b = watchLoaded(new FakeWorker());
    const first = endWorker(a);
    const scope = new WorkerExitScope();
    scope.run(() => observeWorkerClose(a));
    const otherScope = new WorkerExitScope();
    const other = otherScope.run(() => endWorker(b));
    await vi.advanceTimersByTimeAsync(LOADING_MS);
    await Promise.all([first, other]);
    let otherExited = false;
    void otherScope.exited().then(() => {
      otherExited = true;
    });
    a.emit("exit", 0);
    await scope.exited();
    expect(otherExited).toBe(false);
    b.emit("exit", 0);
    await otherScope.exited();
    expect(otherExited).toBe(true);
  });

  it("safely ends a real worker that loads SQLite after the waiting limit", async () => {
    for (let run = 0; run < 10; run++) {
      const result = await workerChild("slow");
      expect(result, JSON.stringify(result)).toMatchObject({
        code: 0,
        ready: true,
        signal: null,
        settled: true,
        released: true,
      });
    }
  }, 70_000);

  it("unrefs only at the hard cap, warning once without user text", async () => {
    const result = await workerChild("cap");
    expect(result, JSON.stringify(result)).toMatchObject({
      code: 0,
      ready: true,
      signal: null,
      settled: true,
    });
    expect(result.elapsed).toBeGreaterThanOrEqual(600);
    expect(result.stderr.match(/Native worker.*hard cap/g)).toHaveLength(1);
  }, 70_000);

  it("unrefs a loaded stuck worker after terminate re-refs it", async () => {
    const w = watchLoaded(new FakeWorker());
    const order: string[] = [];
    w.terminate = () => {
      order.push("terminate");
      return Promise.resolve(1);
    };
    w.unref = () => {
      order.push("unref");
      return w;
    };
    w.emit("message", { type: "loaded" });
    await stopStuckNativeWorker(w);
    expect(order).toEqual(["terminate", "unref"]);
  });

  // Atomics.wait is interruptible: this child checks the termination-then-unref path. The
  // order assertion above proves the order, not shutdown during a non-interruptible native call.
  it("ends a loaded worker parked in an interruptible wait", async () => {
    const result = await workerChild("stuck");
    expect(result, JSON.stringify(result)).toMatchObject({
      code: 0,
      ready: true,
      signal: null,
      ok: true,
    });
  }, 70_000);

  it("does nothing when the worker exited before ending was asked for", async () => {
    const w = watchLoaded(new FakeWorker());
    w.emit("exit", 0);
    await endWorker(w);
    expect(w.terminated).toBe(0);
  });

  it("keeps a single ending across the deadline and repeated calls", async () => {
    vi.useFakeTimers();
    const w = watchLoaded(new FakeWorker());
    const first = endWorker(w);
    expect(endWorker(w)).toBe(first);
    await vi.advanceTimersByTimeAsync(LOADING_MS);
    expect(endWorker(w)).toBe(first);
    w.emit("message", {});
    await flush();
    expect(w.terminated).toBe(1);
  });

  it("cleans up after an exit that comes after the waiting deadline", async () => {
    vi.useFakeTimers();
    const w = watchLoaded(new FakeWorker());
    const ended = endWorker(w);
    await vi.advanceTimersByTimeAsync(LOADING_MS);
    await ended;
    w.emit("exit", 0);
    expect(w.terminated).toBe(0);
    expect(w.listenerCount("message")).toBe(0);
    expect(w.listenerCount("exit")).toBe(0);
  });

  it("does not stop one that left by itself, and leaves no listener behind", async () => {
    const w = watchLoaded(new FakeWorker());
    const ended = endWorker(w);
    w.emit("exit", 0);
    await ended;
    expect(w.terminated).toBe(0);
    expect(w.listenerCount("message")).toBe(0);
    expect(w.listenerCount("exit")).toBe(0);
  });
});

// A worker stopped inside onnxruntime-node's run aborts the whole process (Stream D's heavy-work
// bench, 15 November 2026): a model worker is asked to end, and stopped only once it says its run
// in flight is over.
class FakeModelWorker extends FakeWorker {
  posted: unknown[] = [];
  postMessage = (m: unknown) => {
    this.posted.push(m);
  };
}

describe("ending a model worker", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("asks it to end and stops it only once it says it has", async () => {
    const w = new FakeModelWorker();
    w.emit("message", { type: "ready" });
    let ended = false;
    void endModelWorker(w).then(() => {
      ended = true;
    });
    await flush();
    expect(w.posted).toEqual([{ type: "end" }]);
    // Still inside a run: what it says meanwhile is not the end.
    w.emit("message", { type: "idle" });
    await flush();
    expect(w.terminated).toBe(0);
    w.emit("message", { type: "ended" });
    await flush();
    expect(w.terminated).toBe(1);
    expect(ended).toBe(true);
  });

  it("keeps model exit separate from settlement and from the hard cap", async () => {
    vi.useFakeTimers();
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const w = watchLoaded(new FakeModelWorker());
    const scope = new WorkerExitScope();
    try {
      const close = scope.run(() => endModelWorker(w));
      await vi.advanceTimersByTimeAsync(MODEL_END_MS);
      await close;
      expect(w.unreferenced).toBe(1);
      const failure = expect(scope.exited()).rejects.toThrow(
        "a worker did not exit; the cache was left as it is",
      );
      await vi.advanceTimersByTimeAsync(0);
      await failure;
      let gone = false;
      const exit = scope.exited().then(() => {
        gone = true;
      });
      await flush();
      expect(gone).toBe(false);
      w.emit("message", { type: "ended" });
      await flush();
      expect(w.terminated).toBe(1);
      expect(gone).toBe(false);
      w.emit("exit", 0);
      await exit;
      expect(gone).toBe(true);
    } finally {
      warn.mockRestore();
    }
  });

  it("asks once, however often it is ended", async () => {
    const w = new FakeModelWorker();
    const a = endModelWorker(w);
    const b = endModelWorker(w);
    expect(a).toBe(b);
    expect(w.posted).toHaveLength(1);
    w.emit("message", { type: "ended" });
    await a;
    expect(w.terminated).toBe(1);
  });

  it("needs no stopping once it has gone by itself", async () => {
    const w = new FakeModelWorker();
    const ended = endModelWorker(w);
    w.emit("exit", 0);
    await ended;
    expect(w.terminated).toBe(0);
  });

  it("stops waiting for one that never answers after the limit, never stopping it unasked (Codex)", async () => {
    vi.useFakeTimers();
    const w = new FakeModelWorker();
    let ended = false;
    void endModelWorker(w).then(() => {
      ended = true;
    });
    await vi.advanceTimersByTimeAsync(MODEL_END_MS - 1);
    expect(ended).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(ended).toBe(true);
    expect(w.terminated).toBe(0);
    // Its run over at last, it says so and is stopped then.
    w.emit("message", { type: "ended" });
    await flush();
    expect(w.terminated).toBe(1);
  });
});

it("a silent model worker leaves after the hard cap with a warning", async () => {
  const result = await workerChild("model-cap");
  expect(result, JSON.stringify(result)).toMatchObject({
    code: 0,
    ready: true,
    signal: null,
    settled: true,
  });
  expect(result.stderr.match(/Model worker.*hard cap/g)).toHaveLength(1);
}, 70_000);
