// The page's own loops of requests, bounded (4 December 2026: the user's Pompom sat at 112% CPU for two
// days answering an open tab). api.ts is driven here with a stand-in window, document, WebSocket
// and fetch, under fake timers, and every request it makes is counted.
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

type Api = typeof import("./api.ts");

class FakeSocket {
  static CONNECTING = 0;
  static OPEN = 1;
  static CLOSING = 2;
  static CLOSED = 3;
  static made: FakeSocket[] = [];
  /** What the stand-in server does with each feed once it opens. */
  static closeAfterOpen = true;
  readyState = FakeSocket.CONNECTING;
  onopen: (() => void) | null = null;
  onclose: (() => void) | null = null;
  onmessage: ((e: { data: string }) => void) | null = null;
  constructor(public url: string) {
    FakeSocket.made.push(this);
    setTimeout(() => {
      if (this.readyState !== FakeSocket.CONNECTING) return;
      this.readyState = FakeSocket.OPEN;
      this.onopen?.();
      if (FakeSocket.closeAfterOpen) this.close();
    }, 10);
  }
  send() {}
  close() {
    if (this.readyState === FakeSocket.CLOSED) return;
    this.readyState = FakeSocket.CLOSED;
    setTimeout(() => this.onclose?.(), 0);
  }
}

let requests: string[] = [];
let doc: EventTarget & { hidden: boolean };
let win: EventTarget;

/** A page whose own build is OLD, served NEW by a server that answers everything. */
async function page(hidden: boolean): Promise<Api> {
  vi.resetModules();
  requests = [];
  FakeSocket.made = [];
  FakeSocket.closeAfterOpen = true;
  // A reload given back stops the page loading (startLoad's give-back): nothing to stop here.
  win = Object.assign(new EventTarget(), { stop: () => {} });
  doc = Object.assign(new EventTarget(), {
    hidden,
    documentElement: { dataset: {} as Record<string, string> },
    scripts: [{ src: "http://pompom.localhost:4747/assets/index-OLD.js" }],
    activeElement: null,
    hasFocus: () => !hidden,
    querySelector: () => null,
  });
  vi.stubGlobal("window", win);
  vi.stubGlobal("document", doc);
  vi.stubGlobal("location", {
    protocol: "http:",
    host: "pompom.localhost:4747",
    hash: "#/note/A.md",
    reload: vi.fn(),
  });
  vi.stubGlobal("WebSocket", FakeSocket);
  const kept = new Map<string, string>();
  vi.stubGlobal("sessionStorage", {
    getItem: (k: string) => kept.get(k) ?? null,
    setItem: (k: string, v: string) => void kept.set(k, v),
    removeItem: (k: string) => void kept.delete(k),
  });
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string) => {
      requests.push(String(url));
      if (String(url).startsWith("/?build-check"))
        return new Response('<script src="/assets/index-NEW.js"></script>');
      return new Response("{}");
    }),
  );
  return await import("./api.ts");
}

const setHidden = (hidden: boolean) => {
  doc.hidden = hidden;
  doc.dispatchEvent(new Event("visibilitychange"));
};

beforeEach(() => {
  vi.useFakeTimers();
  vi.spyOn(Math, "random").mockReturnValue(0);
});
afterEach(async () => {
  // Answers still on their way finish while the stand-ins are there: none reaches a missing document.
  for (let i = 0; i < 20; i++) await Promise.resolve();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("a change feed's reconnect backs off (a-request-loop, 1)", () => {
  test("a server that closes each feed right after it opens gets a handful of connects in 2 minutes, not 120", async () => {
    const api = await page(false);
    const stop = api.onChange(() => {});
    await vi.advanceTimersByTimeAsync(120_000);
    expect(FakeSocket.made.length).toBeLessThanOrEqual(9);
    expect(FakeSocket.made.length).toBeGreaterThanOrEqual(5);
    // Never two sockets for one feed at once.
    const open = FakeSocket.made.filter((s) => s.readyState !== FakeSocket.CLOSED);
    expect(open.length).toBeLessThanOrEqual(1);
    stop();
  });

  test("out of sight, never sooner than half a minute; back in sight, at once", async () => {
    const api = await page(true);
    const stop = api.onChange(() => {});
    // Between two tries (0, 30, 60, 90 and 120 seconds), with the next one waiting.
    await vi.advanceTimersByTimeAsync(115_000);
    // One at the start, then one in each half minute at most.
    expect(FakeSocket.made.length).toBeLessThanOrEqual(4);
    const before = FakeSocket.made.length;
    setHidden(false);
    await vi.advanceTimersByTimeAsync(50);
    expect(FakeSocket.made.length).toBe(before + 1);
    stop();
  });

  test("a feed that stayed open is steady again: its next drop is tried after a second", async () => {
    const api = await page(false);
    FakeSocket.closeAfterOpen = false;
    const stop = api.onChange(() => {});
    await vi.advanceTimersByTimeAsync(20_000);
    expect(FakeSocket.made.length).toBe(1);
    FakeSocket.made[0]?.close();
    await vi.advanceTimersByTimeAsync(1500);
    expect(FakeSocket.made.length).toBe(2);
    // Stopped: no more tries, and nothing waiting.
    stop();
    await vi.advanceTimersByTimeAsync(120_000);
    expect(FakeSocket.made.length).toBe(2);
  });
});

const looks = () => requests.filter((r) => r.startsWith("/?build-check")).length;

describe("the reload at rest's looks slow, and stop while an editor holds it (a-request-loop, 2)", () => {
  test("a page behind its server, with an editor that always waits, asks a few dozen times in 10 minutes, not 1,200", async () => {
    const api = await page(true);
    api.askBeforeReload("e1", () => "wait");
    api.reloadForUpdate();
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect(api.reloadState()).toBe("failed piece");
    // Ten in the first five seconds, then one in each half minute: about 30.
    expect(looks()).toBeLessThanOrEqual(35);
    expect(looks()).toBeGreaterThanOrEqual(20);
    expect(location.reload).not.toHaveBeenCalled();
  });

  test("an editor that waits and then is ready: the reload still goes, within half a minute", async () => {
    const api = await page(true);
    let ready = false;
    api.askBeforeReload("e1", () => (ready ? { entry: undefined, undo: () => {} } : "wait"));
    api.reloadForUpdate();
    await vi.advanceTimersByTimeAsync(2 * 60_000);
    expect(location.reload).not.toHaveBeenCalled();
    ready = true;
    await vi.advanceTimersByTimeAsync(31_000);
    expect(location.reload).toHaveBeenCalledTimes(1);
  });

  test("an editor held for a reason that does not pass by itself stops the looks; the page coming into sight asks again", async () => {
    const api = await page(true);
    let answer: "held" | "ready" = "held";
    api.askBeforeReload("e1", () =>
      answer === "held" ? "held" : { entry: undefined, undo: () => {} },
    );
    api.reloadForUpdate();
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    // The first look (reloadForUpdate's own) and the one the editor held: then none.
    expect(looks()).toBeLessThanOrEqual(3);
    // The line still says the reload waits, with Reload.
    expect(api.reloadState()).toBe("failed piece");
    expect(location.reload).not.toHaveBeenCalled();
    // Settled (the clash chosen), then the page is looked at: the reload goes.
    answer = "ready";
    setHidden(false);
    setHidden(true);
    await vi.advanceTimersByTimeAsync(5000);
    expect(location.reload).toHaveBeenCalledTimes(1);
  });

  test("an editor's own change asks again (reloadAskAgain)", async () => {
    const api = await page(true);
    let answer: "held" | "ready" = "held";
    api.askBeforeReload("e1", () =>
      answer === "held" ? "held" : { entry: undefined, undo: () => {} },
    );
    api.reloadForUpdate();
    await vi.advanceTimersByTimeAsync(60_000);
    const before = looks();
    answer = "ready";
    api.reloadAskAgain();
    await vi.advanceTimersByTimeAsync(1000);
    expect(looks()).toBe(before + 1);
    expect(location.reload).toHaveBeenCalledTimes(1);
  });
});
