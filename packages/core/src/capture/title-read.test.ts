import { describe, expect, test } from "vitest";
import { readTitle, TITLE_READERS, TITLE_WAITING, titleReaders } from "./title-read.ts";

const A = "https://example.com/a";

/** Runs `work` while timing the main thread's ticks: the longest gap between two 10 ms ticks. */
async function longestGap<T>(work: () => Promise<T>): Promise<{ result: T; gap: number }> {
  let last = performance.now();
  let gap = 0;
  const tick = setInterval(() => {
    const now = performance.now();
    gap = Math.max(gap, now - last);
    last = now;
  }, 10);
  try {
    const result = await work();
    return { result, gap };
  } finally {
    clearInterval(tick);
  }
}

describe("a link's title, read in a worker of its own", () => {
  test("pages are read two at a time, each turn held until its worker has gone (Codex review, 16 November 2026)", async () => {
    // Far slower than any limit here on the fastest Mac (about 2.8 s a copy of three in the
    // server's thread), so no reader ends early and hands its turn on (Claude review, 17 November).
    const slow = `<title>T</title><b><div>${"<br>".repeat(50_000)}</b>`.repeat(8);
    let most = 0;
    const watch = setInterval(() => {
      most = Math.max(most, titleReaders());
    }, 5);
    // Four pages of two seconds each: never more than two read at once, and every turn given back.
    const answers = await Promise.all(
      [0, 1, 2, 3].map((i) => readTitle({ html: slow, first: A, final: `${A}${i}` }, 2000)),
    );
    clearInterval(watch);
    expect(answers).toHaveLength(4);
    expect(most).toBe(TITLE_READERS);
    expect(titleReaders()).toBe(0);
  });

  test("past the waiting room, or past its time while waiting, a page gets no title at once", async () => {
    const slow = `<title>T</title><b><div>${"<br>".repeat(50_000)}</b>`.repeat(8);
    const quick = "<title>Quick</title>";
    const ask = (i: number) => readTitle({ html: slow, first: A, final: `${A}${i}` }, 1000);
    // Both readers busy and every waiting place but one taken.
    const all = Array.from({ length: TITLE_READERS + TITLE_WAITING - 1 }, (_, i) => ask(i));
    // A quick page takes the last place, and waits past its own 300 ms behind the slow ones.
    const started = performance.now();
    const waited = readTitle({ html: quick, first: A, final: A }, 300);
    // The room is full now: the next is answered before any reader ends.
    const past = ask(99);
    await past;
    expect(performance.now() - started).toBeLessThan(500);
    // The quick page was in the room (not turned away at once) and got no title once its time was up
    // (Codex review, 17 November 2026: it had been turned away for a full room, never waiting).
    expect(await waited).toEqual({ title: null, icons: ["https://example.com/favicon.ico"] });
    // Answered at its own time, not when a reader came free (no slow page ends before its 1 s limit).
    const waitedFor = performance.now() - started;
    expect(waitedFor).toBeGreaterThanOrEqual(290);
    expect(waitedFor).toBeLessThan(900);
    await Promise.all(all);
    expect(titleReaders()).toBe(0);
  });

  test("a page's title and its icon, best first, then the site's usual one", async () => {
    const html =
      '<html><head><title>Tom &amp; Jerry</title><link rel=icon sizes=32x32 href="/i.png"></head><body><p>x</p></body></html>';
    expect(await readTitle({ html, first: A, final: A })).toEqual({
      title: "Tom & Jerry",
      icons: ["https://example.com/i.png", "https://example.com/favicon.ico"],
    });
  });

  test("a page that would hold the parser or its memory never holds the server: no title, the usual icon (Codex review, 16 November 2026)", async () => {
    const hostile = {
      // One end tag makes the parser move every one of 50,000 siblings (2.8 s in the server's thread).
      "a wide adoption": `<title>T</title><b><div>${"<br>".repeat(50_000)}</b>`.repeat(3),
      // Each paragraph copies the open bold's long class list (271 MB kept from 50 KB).
      "copied attributes": `<title>T</title><p><b class="${"x ".repeat(5000)}">x</p>${"<p>x</p>".repeat(20_000)}`,
    };
    for (const [what, html] of Object.entries(hostile)) {
      const started = performance.now();
      const { result, gap } = await longestGap(() => readTitle({ html, first: A, final: A }, 1000));
      // Ended at its limit, whatever the page; the worker's own start-up included.
      expect(performance.now() - started, what).toBeLessThan(3000);
      // The server's thread kept running all the while: in its own thread the parse held it for 8 s.
      expect(gap, what).toBeLessThan(1000);
      // Stopped by its limits, or read within them on a fast machine: never more than the title.
      expect(result.icons, what).toEqual(["https://example.com/favicon.ico"]);
      expect([null, "T"], what).toContain(result.title);
    }
  });

  test("a page nested too deep gives no title, and quickly", async () => {
    const html = `<html><head></head><body>${"<div>".repeat(60_000)}<title>Deep</title></body></html>`;
    const started = performance.now();
    expect(await readTitle({ html, first: A, final: A })).toEqual({
      title: null,
      icons: ["https://example.com/favicon.ico"],
    });
    // Without the depth cap it runs to the 3 s limit.
    expect(performance.now() - started).toBeLessThan(2500);
  });
});
