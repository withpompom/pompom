import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { QUIET_MS, stillReadingLine, watchReading } from "./stillReading.ts";

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

test("the line says how far, and nothing when there is nothing to say", () => {
  const p = { indexing: true, done: 1200, total: 10_000 };
  expect(stillReadingLine(p, QUIET_MS)).toBe(
    "Pompom is still reading your notes (1,200 of 10,000). Some may not show yet.",
  );
  expect(stillReadingLine(p, QUIET_MS - 1)).toBeUndefined();
  expect(stillReadingLine({ ...p, indexing: false }, 9999)).toBeUndefined();
  // The last reading's count, before the new one has its own.
  expect(stillReadingLine({ ...p, done: 10_000 }, 9999)).toBeUndefined();
  expect(stillReadingLine(undefined, 9999)).toBeUndefined();
});

test("it comes after a moment, goes by itself at the end, and nothing is asked after that", async () => {
  let p: { indexing: boolean; done: number; total: number } | undefined = {
    indexing: true,
    done: 1,
    total: 9,
  };
  const ask = vi.fn(async () => p);
  let line: string | undefined;
  const look = watchReading(
    ask,
    (l) => {
      line = l;
    },
    () => Date.now(),
  );
  await look();
  await vi.advanceTimersByTimeAsync(1500);
  expect(line).toBeUndefined();
  await vi.advanceTimersByTimeAsync(2000);
  expect(line).toContain("(1 of 9)");
  // Pompom restarts in the middle: no line, asked again, and back when it answers.
  p = undefined;
  await vi.advanceTimersByTimeAsync(1000);
  expect(line).toBeUndefined();
  p = { indexing: true, done: 4, total: 9 };
  await vi.advanceTimersByTimeAsync(1000);
  expect(line).toContain("(4 of 9)");
  p = { indexing: false, done: 9, total: 9 };
  await vi.advanceTimersByTimeAsync(1000);
  expect(line).toBeUndefined();
  const asked = ask.mock.calls.length;
  await vi.advanceTimersByTimeAsync(60_000);
  expect(ask.mock.calls.length).toBe(asked);
});

test("a reading of a second or two says nothing", async () => {
  let indexing = true;
  const lines: (string | undefined)[] = [];
  const look = watchReading(
    async () => ({ indexing, done: 1, total: 9 }),
    (l) => lines.push(l),
    () => Date.now(),
  );
  await look();
  await vi.advanceTimersByTimeAsync(2000);
  indexing = false;
  await vi.advanceTimersByTimeAsync(5000);
  expect(lines.filter(Boolean)).toEqual([]);
});
