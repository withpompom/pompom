import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { aheadLoop, type Drawn, walkOnce } from "./aheadLoop.ts";

// Drawings nobody waits for (C's second review of a-diagram-room2, 5 December 2026), with a stub
// drawer and a page that keeps only a few drawings, as `kept` in mermaid.ts keeps 200.

const QUIET = 2000;

function page(keeps: number) {
  let lastKey = 0;
  let theme = "light";
  const kept = new Map<string, true>();
  const draws: string[] = [];
  const keep = (key: string) => {
    kept.delete(key);
    kept.set(key, true);
    if (kept.size > keeps) kept.delete(kept.keys().next().value as string);
  };
  return {
    draws,
    key: () => {
      lastKey = Date.now();
    },
    switchTo: (t: string) => {
      theme = t;
    },
    wait: () => Math.max(0, QUIET - (Date.now() - lastKey)),
    drawnAlready: (s: string) => kept.has(`${theme}\n${s}`),
    shade: () => theme,
    idle: (run: () => void) => {
      const id = setTimeout(run, 0);
      return () => clearTimeout(id);
    },
    /** Each drawing takes 100 ms; a key during it puts it off, as the last-moment check does. */
    draw: (wait: () => number) => async (source: string, shade: string) => {
      await new Promise((r) => setTimeout(r, 100));
      if (wait() > 0) return "put-off" as Drawn;
      draws.push(`${shade}:${source}`);
      keep(`${shade}\n${source}`);
      return "drawn" as Drawn;
    },
  };
}

beforeEach(() => {
  vi.useFakeTimers({ now: 0 });
});
afterEach(() => {
  vi.useRealTimers();
});

describe("drawings nobody waits for", () => {
  it("the print copy walks its list once: each of more diagrams than the page keeps drawn once, then the run ends (important 1)", async () => {
    const p = page(200);
    const sources = Array.from({ length: 250 }, (_, i) => `flowchart LR\n  A${i} --> B${i}`);
    const done = vi.fn();
    aheadLoop({
      next: walkOnce(sources, p.drawnAlready),
      wait: p.wait,
      idle: p.idle,
      shade: () => "light",
      draw: p.draw(p.wait),
      done,
    });
    // Time for every drawing several times over: a run that drew again what it pushed out would
    // still be drawing.
    await vi.advanceTimersByTimeAsync(QUIET + 250 * 100 * 4);
    expect(p.draws.length).toBe(250);
    expect(new Set(p.draws).size).toBe(250);
    expect(done).toHaveBeenCalledTimes(1);
  });

  it("the print copy draws ahead no more than its share of what the page keeps (C's third review)", async () => {
    const p = page(200);
    const sources = Array.from({ length: 250 }, (_, i) => `flowchart LR\n  C${i} --> D${i}`);
    const done = vi.fn();
    aheadLoop({
      next: walkOnce(sources, p.drawnAlready, 100),
      wait: p.wait,
      idle: p.idle,
      shade: () => "light",
      draw: p.draw(p.wait),
      done,
    });
    await vi.advanceTimersByTimeAsync(QUIET + 250 * 100 * 2);
    expect(p.draws.length).toBe(100);
    expect(p.draws[0]).toBe(`light:${sources[0]}`);
    expect(done).toHaveBeenCalledTimes(1);
  });

  it("none is begun before two quiet seconds, and a key at the last moment puts one off without spending another pick", async () => {
    const p = page(200);
    const next = vi.fn(walkOnce(["a", "b", "c"], p.drawnAlready));
    p.key();
    aheadLoop({ next, wait: p.wait, idle: p.idle, shade: p.shade, draw: p.draw(p.wait) });
    await vi.advanceTimersByTimeAsync(QUIET - 1);
    expect(next).not.toHaveBeenCalled();
    expect(p.draws).toEqual([]);
    // Quiet: "a" is picked and begun; a key comes while it is drawn.
    await vi.advanceTimersByTimeAsync(51);
    expect(next).toHaveBeenCalledTimes(1);
    p.key();
    await vi.advanceTimersByTimeAsync(100);
    expect(p.draws).toEqual([]);
    // Two quiet seconds later, the same "a" first, never picked again; then the rest.
    await vi.advanceTimersByTimeAsync(QUIET + 1000);
    expect(p.draws).toEqual(["light:a", "light:b", "light:c"]);
    expect(next).toHaveBeenCalledTimes(4);
  });

  it("a theme switch mid-way: the rest are drawn in the new theme, the run does not stop (important 2)", async () => {
    const p = page(200);
    const done = vi.fn();
    const sources = ["a", "b", "c", "d"];
    aheadLoop({
      next: () => sources.find((s) => !p.drawnAlready(s)),
      wait: p.wait,
      idle: p.idle,
      shade: p.shade,
      draw: p.draw(p.wait),
      done,
    });
    await vi.advanceTimersByTimeAsync(QUIET + 150);
    p.switchTo("dark");
    await vi.advanceTimersByTimeAsync(5000);
    expect(p.draws.slice(0, 2)).toEqual(["light:a", "light:b"]);
    // Everything wanted in the new theme is drawn in it.
    expect(p.draws.filter((d) => d.startsWith("dark:")).sort()).toEqual([
      "dark:a",
      "dark:b",
      "dark:c",
      "dark:d",
    ]);
    expect(done).toHaveBeenCalledTimes(1);
  });

  it("stopped, nothing more is drawn", async () => {
    const p = page(200);
    const stop = aheadLoop({
      next: walkOnce(["a", "b"], p.drawnAlready),
      wait: p.wait,
      idle: p.idle,
      shade: p.shade,
      draw: p.draw(p.wait),
    });
    stop();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(p.draws).toEqual([]);
  });
});
