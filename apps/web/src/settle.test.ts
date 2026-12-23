import { afterEach, describe, expect, test, vi } from "vitest";
import { Hold, pending, settled } from "./settle.ts";

/** A window with frames run by hand and nothing on its page. */
function fakeWindow() {
  const frames: (() => void)[] = [];
  const doc = {
    querySelector: () => null,
    querySelectorAll: () => [],
    fonts: { status: "loaded" },
  };
  const win = {
    document: doc,
    innerHeight: 800,
    requestAnimationFrame: (f: () => void) => frames.push(f),
  } as unknown as Window;
  (doc as unknown as { defaultView: Window }).defaultView = win;
  const tick = () => {
    for (const f of frames.splice(0)) f();
  };
  return { win, tick };
}

describe("settle", () => {
  afterEach(() => vi.useRealTimers());

  test("a hold is counted once however often asked, and let go once", () => {
    const a = new Hold("render");
    const b = new Hold("render");
    a.hold();
    a.hold();
    b.hold();
    expect(pending()).toEqual(["render"]);
    a.release();
    expect(pending()).toEqual(["render"]);
    b.release();
    b.release();
    expect(pending()).toEqual([]);
  });

  test("settles only after two quiet frames with nothing held", async () => {
    const { win, tick } = fakeWindow();
    const h = new Hold("measure");
    h.hold();
    let done = false;
    const p = settled(10_000, win).then(() => {
      done = true;
    });
    tick();
    tick();
    await Promise.resolve();
    expect(done).toBe(false);
    h.release();
    tick();
    await Promise.resolve();
    expect(done).toBe(false);
    tick();
    await p;
    expect(done).toBe(true);
  });

  test("with saved, waits too for a save still waiting its turn", async () => {
    const { win, tick } = fakeWindow();
    let editing = true;
    (win.document as unknown as { querySelector: (s: string) => unknown }).querySelector = (s) =>
      s === ".live-editing" && editing ? {} : null;
    let done = false;
    const p = settled(10_000, win, true).then(() => {
      done = true;
    });
    tick();
    tick();
    tick();
    await Promise.resolve();
    expect(done).toBe(false);
    editing = false;
    tick();
    tick();
    await p;
    expect(done).toBe(true);
  });

  test("fails past its deadline, naming what was pending, never passes by waiting", async () => {
    vi.useFakeTimers({ toFake: ["performance"] });
    const { win, tick } = fakeWindow();
    const h = new Hold("render");
    h.hold();
    const p = settled(50, win);
    tick();
    vi.advanceTimersByTime(100);
    tick();
    await expect(p).rejects.toThrow("Not settled after 50 ms: render");
    h.release();
  });
});
