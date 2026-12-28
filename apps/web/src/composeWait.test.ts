// Saving while an input method composes (13 December 2026): the rule in live/composeWait.ts,
// and that LiveEditor's own saves go through it. The whole path, in a browser, is in
// test/browser.test.ts, "a word an input method is still composing is not saved".
import { readFileSync } from "node:fs";
import { expect, test } from "vitest";
import { COMPOSE_WAIT_MS, composeWait } from "./live/composeWait.ts";

function held() {
  const s = { composing: false, now: 1000 };
  return {
    s,
    wait: composeWait(
      () => s.composing,
      () => s.now,
    ),
  };
}

test("no word being composed: a save goes at once", () => {
  expect(held().wait.waits()).toBe(false);
});

test("a word being composed holds the save until it ends", () => {
  const { s, wait } = held();
  s.composing = true;
  expect(wait.waits()).toBe(true);
  s.now += COMPOSE_WAIT_MS - 1;
  expect(wait.waits()).toBe(true);
  s.composing = false;
  expect(wait.waits()).toBe(false);
});

test("an end that never comes holds it 10 seconds at most, and no later save either", () => {
  const { s, wait } = held();
  s.composing = true;
  wait.waits();
  s.now += COMPOSE_WAIT_MS;
  expect(wait.waits()).toBe(false);
  s.now += 60_000;
  expect(wait.waits()).toBe(false);
});

test("the next word has a wait of its own, though no save looked in between", () => {
  const { s, wait } = held();
  s.composing = true;
  wait.waits();
  s.now += COMPOSE_WAIT_MS;
  wait.began();
  expect(wait.waits()).toBe(true);
});

test("LiveEditor: every save on a timer goes through the wait, never straight to the file", () => {
  const source = readFileSync(new URL("./live/LiveEditor.tsx", import.meta.url), "utf8");
  expect(source).not.toMatch(/setTimeout\(\(\) => void flush\(/);
  expect(source.match(/setTimeout\(saveByItself/g)?.length).toBeGreaterThanOrEqual(4);
  // The retries Pompom wakes by itself, and the save before a reminder it sets by itself.
  expect(source).toMatch(/const wakeRefused = \(\) => \{[^}]*\bsaveByItself\(\);/);
  expect(source).toMatch(/const wakeWaiting = \(\) => \{[^}]*\bsaveByItself\(\);/);
  expect(source).toContain('(await engine.current?.flush(true)) === "saved"');
});

test("LiveEditor: no wait on a word being composed is without an end", () => {
  const source = readFileSync(new URL("./live/LiveEditor.tsx", import.meta.url), "utf8");
  expect(source).not.toMatch(/while \([^\n]*(v\.composing|composing\(\))(?![^\n]*waited)/);
});
