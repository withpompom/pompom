import { EventEmitter } from "node:events";
import { afterEach, expect, it, vi } from "vitest";
import { timeCloseStep } from "./close-step.ts";
import { endModelWorker, endWorker, observeWorkerClose, watchLoaded } from "./worker-end.ts";

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

class FakeWorker extends EventEmitter {
  ref() {
    return this;
  }
  unref() {
    return this;
  }
  terminate = async () => 1;
  postMessage() {}
}

it("warns once with the slow step's name and elapsed seconds", async () => {
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.spyOn(performance, "now").mockReturnValueOnce(100).mockReturnValue(6200);
  expect(await timeCloseStep("Related host", async () => 42)).toBe(42);
  expect(warn).toHaveBeenCalledExactlyOnceWith("Slow close: Related host took 6.1 s.");
});

it("keeps steps at or below five seconds silent", async () => {
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.spyOn(performance, "now").mockReturnValueOnce(0).mockReturnValue(5000);
  await timeCloseStep("fast step", () => {});
  expect(warn).not.toHaveBeenCalled();
});

it("times a failed step without swallowing its error or logging its contents", async () => {
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.spyOn(performance, "now").mockReturnValueOnce(0).mockReturnValue(6100);
  const error = new Error("private words");
  await expect(
    timeCloseStep("folder removal", () => {
      throw error;
    }),
  ).rejects.toBe(error);
  expect(warn).toHaveBeenCalledExactlyOnceWith("Slow close: folder removal took 6.1 s.");
});

it.each(["spoke", "exited", "settlement deadline reached"] as const)(
  "reports a silent native worker that %s, once even if close is repeated",
  async (outcome) => {
    vi.useFakeTimers();
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const worker = watchLoaded(new FakeWorker());
    const done = timeCloseStep("Related host", () =>
      Promise.all([endWorker(worker, 6100), endWorker(worker, 6100)]),
    );
    await vi.advanceTimersByTimeAsync(6000);
    if (outcome === "spoke") worker.emit("message", { text: "private words" });
    else if (outcome === "exited") worker.emit("exit", 0);
    else await vi.advanceTimersByTimeAsync(100);
    await done;
    expect(warn).toHaveBeenCalledExactlyOnceWith(
      `Slow close: Related host took ${outcome === "settlement deadline reached" ? "6.1" : "6.0"} s. native worker: silent wait yes, ${outcome}.`,
    );
    // Release the worker left listening after the settlement deadline.
    worker.emit("exit", 0);
  },
);

it("says when a slow step did not wait for a silent worker", async () => {
  vi.useFakeTimers();
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  const worker = watchLoaded(new FakeWorker());
  worker.emit("message", {});
  const done = timeCloseStep("index host", async () => {
    await endWorker(worker);
    await new Promise((resolve) => setTimeout(resolve, 6100));
  });
  await vi.advanceTimersByTimeAsync(6100);
  await done;
  expect(warn).toHaveBeenCalledExactlyOnceWith(
    "Slow close: index host took 6.1 s. native worker: silent wait no, spoke.",
  );
});

it("keeps concurrent native and model hosts' diagnostics separate", async () => {
  vi.useFakeTimers();
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  const native = watchLoaded(new FakeWorker());
  const model = watchLoaded(new FakeWorker());
  // The native wait settles within LOADING_MS (5 s), so its host spends the rest on other work.
  const first = timeCloseStep("phrase host", async () => {
    await endWorker(native);
    await new Promise((resolve) => setTimeout(resolve, 2100));
  });
  const second = timeCloseStep("Meaning host", () => endModelWorker(model));
  await vi.advanceTimersByTimeAsync(4000);
  native.emit("exit", 0);
  await vi.advanceTimersByTimeAsync(2100);
  model.emit("message", { type: "ended" });
  await Promise.all([first, second]);
  expect(warn.mock.calls).toEqual([
    ["Slow close: phrase host took 6.1 s. native worker: silent wait yes, exited."],
    ["Slow close: Meaning host took 6.1 s. model worker: silent wait yes, spoke."],
  ]);
});

it("includes a model worker already ending before the host closes", async () => {
  vi.useFakeTimers();
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  const model = watchLoaded(new FakeWorker());
  const ending = endModelWorker(model);
  const done = timeCloseStep("Meaning host", () => {
    observeWorkerClose(model);
    return ending;
  });
  await vi.advanceTimersByTimeAsync(6100);
  model.emit("exit", 0);
  await done;
  expect(warn).toHaveBeenCalledExactlyOnceWith(
    "Slow close: Meaning host took 6.1 s. model worker: silent wait yes, exited.",
  );
});
