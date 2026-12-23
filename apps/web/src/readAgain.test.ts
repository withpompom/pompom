// A reading that failed in passing is asked again, each try waiting longer (hunt #1 and E's review
// of a-open-text-first, 4 December 2026: a failed first links answer was never asked again).
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { CommandFailed } from "./api.ts";
import { againAfter, besideAfter, linksAskedAgain, untilRead } from "./readAgain.ts";

describe("reading again after a failure", () => {
  test("each try waits twice as long, from 2 seconds up to 30", () => {
    expect([1, 2, 3, 4, 5, 6, 20].map(againAfter)).toEqual([
      2000, 4000, 8000, 16_000, 30_000, 30_000, 30_000,
    ]);
  });
  test("failed links are asked again, unless the page moved on or the note is not there", () => {
    expect(linksAskedAgain(new CommandFailed({ code: "unavailable", message: "503" }))).toBe(true);
    expect(linksAskedAgain(new CommandFailed({ code: "internal", message: "boom" }))).toBe(true);
    expect(linksAskedAgain(new DOMException("timed out", "TimeoutError"))).toBe(true);
    expect(linksAskedAgain(new TypeError("Failed to fetch"))).toBe(true);
    expect(linksAskedAgain(new DOMException("aborted", "AbortError"))).toBe(false);
    expect(linksAskedAgain(new CommandFailed({ code: "not_found", message: "gone" }))).toBe(false);
  });
});

describe("a note's first read for its editor", () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());
  const passing = new CommandFailed({ code: "unavailable", message: "503" });
  const gone = new CommandFailed({ code: "not_found", message: "gone" });
  const hooks = (closed = () => false) => {
    const waiting = vi.fn();
    return {
      waiting,
      closed,
      final: (e: Error) => e instanceof CommandFailed && e.code === "not_found",
    };
  };

  test("one that fails twice is said, asked again after 2 s and 4 s, and answered", async () => {
    let asks = 0;
    const on = hooks();
    const got = vi.fn();
    void untilRead(async () => {
      if (++asks < 3) throw passing;
      return "words";
    }, on).then(got);
    await vi.advanceTimersByTimeAsync(1900);
    expect(asks).toBe(1);
    await vi.advanceTimersByTimeAsync(200);
    expect(asks).toBe(2);
    await vi.advanceTimersByTimeAsync(4000);
    expect(got).toHaveBeenCalledWith("words");
    expect(on.waiting).toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(300_000);
    expect(asks).toBe(3);
  });

  test("one that never answers is asked again beside it after 10 s", async () => {
    let asks = 0;
    const got = vi.fn();
    void untilRead(
      () => (++asks === 1 ? new Promise<string>(() => {}) : Promise.resolve("words")),
      hooks(),
    ).then(got);
    await vi.advanceTimersByTimeAsync(9900);
    expect(asks).toBe(1);
    await vi.advanceTimersByTimeAsync(200);
    expect(got).toHaveBeenCalledWith("words");
  });

  test("a slow first answer is taken, though a second was asked for", async () => {
    let asks = 0;
    const got = vi.fn();
    void untilRead(
      () =>
        ++asks === 1
          ? new Promise<string>((r) => setTimeout(() => r("first"), 12_000))
          : new Promise<string>(() => {}),
      hooks(),
    ).then(got);
    await vi.advanceTimersByTimeAsync(12_100);
    expect(got).toHaveBeenCalledWith("first");
    await vi.advanceTimersByTimeAsync(300_000);
    expect(asks).toBe(2);
  });

  test("a note that is not there ends it, and a closed editor asks no more", async () => {
    const failed = vi.fn();
    void untilRead(async () => {
      throw gone;
    }, hooks()).catch(failed);
    await vi.advanceTimersByTimeAsync(0);
    expect(failed).toHaveBeenCalledWith(gone);
    let asks = 0;
    let closed = false;
    void untilRead(
      async () => {
        asks++;
        throw passing;
      },
      hooks(() => closed),
    );
    await vi.advanceTimersByTimeAsync(0);
    closed = true;
    await vi.advanceTimersByTimeAsync(300_000);
    expect(asks).toBe(1);
  });

  test("an older ask's refusal does not end a newer one: the note was renamed meanwhile", async () => {
    let asks = 0;
    const got = vi.fn();
    const refused = vi.fn();
    void untilRead(
      () =>
        ++asks === 1
          ? new Promise<string>((_, no) => setTimeout(() => no(gone), 11_000))
          : new Promise<string>((r) => setTimeout(() => r("words"), 3000)),
      hooks(),
    ).then(got, refused);
    await vi.advanceTimersByTimeAsync(14_000);
    expect(refused).not.toHaveBeenCalled();
    expect(got).toHaveBeenCalledWith("words");
  });

  test("quick failures beside it never break off a first read that is only slow", async () => {
    let asks = 0;
    const got = vi.fn();
    void untilRead(
      (_first, signal) =>
        ++asks === 1
          ? new Promise<string>((r, no) => {
              setTimeout(() => r("first"), 40_000);
              signal.addEventListener("abort", () => no(new DOMException("aborted", "AbortError")));
            })
          : Promise.reject(passing),
      hooks(),
    ).then(got);
    await vi.advanceTimersByTimeAsync(40_100);
    expect(asks).toBeGreaterThan(3);
    expect(got).toHaveBeenCalledWith("first");
  });

  test("a server that hangs holds two asks at most, and only the first may be shared", async () => {
    const signals: AbortSignal[] = [];
    const firsts: boolean[] = [];
    void untilRead((first, signal) => {
      firsts.push(first);
      signals.push(signal);
      return new Promise<string>(() => {});
    }, hooks());
    await vi.advanceTimersByTimeAsync(140_000);
    expect(firsts).toEqual([true, false, false, false, false]);
    expect(signals.map((s) => s.aborted)).toEqual([false, true, true, true, false]);
  });

  test("a first answer that takes over two minutes is taken, and the ask beside it broken off", async () => {
    const signals: AbortSignal[] = [];
    const got = vi.fn();
    void untilRead((_first, signal) => {
      signals.push(signal);
      return new Promise<string>((r, no) => {
        setTimeout(() => r(`answer ${signals.indexOf(signal) + 1}`), 121_000);
        signal.addEventListener("abort", () => no(new DOMException("aborted", "AbortError")));
      });
    }, hooks()).then(got);
    await vi.advanceTimersByTimeAsync(121_100);
    expect(got).toHaveBeenCalledWith("answer 1");
    expect(signals.slice(1).every((s) => s.aborted)).toBe(true);
    const asked = signals.length;
    await vi.advanceTimersByTimeAsync(300_000);
    expect(signals.length).toBe(asked);
  });

  test("closed while two asks wait: both are broken off at the next look, and none is sent", async () => {
    const signals: AbortSignal[] = [];
    let closed = false;
    void untilRead(
      (_first, signal) => {
        signals.push(signal);
        return new Promise<string>(() => {});
      },
      hooks(() => closed),
    );
    await vi.advanceTimersByTimeAsync(11_000);
    closed = true;
    await vi.advanceTimersByTimeAsync(300_000);
    expect(signals.map((s) => s.aborted)).toEqual([true, true]);
  });

  test("left: both asks are broken off at once, and nothing more is asked or waited for", async () => {
    const signals: AbortSignal[] = [];
    const left = new AbortController();
    void untilRead(
      (_first, signal) => {
        signals.push(signal);
        return new Promise<string>((_, no) =>
          signal.addEventListener("abort", () => no(new DOMException("aborted", "AbortError"))),
        );
      },
      { ...hooks(), left: left.signal },
    );
    await vi.advanceTimersByTimeAsync(11_000);
    expect(signals.length).toBe(2);
    left.abort();
    await vi.advanceTimersByTimeAsync(0);
    expect(signals.every((s) => s.aborted)).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
  });

  test("asked beside after 10, 20, 40, then 60 s", () => {
    expect([1, 2, 3, 4, 9].map(besideAfter)).toEqual([10_000, 20_000, 40_000, 60_000, 60_000]);
  });
});
