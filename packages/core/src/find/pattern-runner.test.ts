// Pattern's shared Node runner (docs/find-replace-plan.md, 4.2), timed for the bench's log
// (FIND_BENCH_LOG). Each test fails without its part.

import { spawnSync } from "node:child_process";
import { appendFileSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { afterAll, expect, test } from "vitest";
import { closePatternRunner, runPattern } from "./pattern-runner.ts";

const note = (line: string) => {
  // Kept only when asked for: there is no /dev/null on Windows (Windows suite, 17 November 2026).
  if (process.env.FIND_BENCH_LOG) appendFileSync(process.env.FIND_BENCH_LOG, `${line}\n`);
};
afterAll(() => closePatternRunner());

/** 100 KB of segments, a line each. */
const segments = Array.from(
  { length: 1000 },
  (_, i) => `Line ${i}: a cat sat on the mat, 猫在垫子上, and more words.`,
);

test("cold, then warm: a pattern over 100 KB of lines", async () => {
  let s = performance.now();
  const cold = await runPattern({ source: "c(a)t", matchCase: false, segments });
  const coldMs = performance.now() - s;
  s = performance.now();
  const warm = await runPattern({ source: "\\p{Script=Han}+", matchCase: true, segments });
  const warmMs = performance.now() - s;
  note(`pattern: cold ${coldMs.toFixed(1)} ms, warm ${warmMs.toFixed(1)} ms`);
  expect("matches" in cold && cold.matches.length).toBe(1000);
  expect("matches" in warm && warm.matches.length).toBe(1000);
});

test("a pattern that never ends is stopped at the limit, and the next search runs", async () => {
  const s = performance.now();
  const r = await runPattern({
    source: "^(a+)+$",
    matchCase: true,
    segments: [`${"a".repeat(40)}b`],
  });
  const ms = performance.now() - s;
  expect(r).toEqual({ stopped: "limit" });
  const s2 = performance.now();
  const next = await runPattern({ source: "cat", matchCase: true, segments });
  note(
    `pattern: stopped after ${ms.toFixed(1)} ms; next search on a fresh worker ${(performance.now() - s2).toFixed(1)} ms`,
  );
  expect("matches" in next && next.matches.length).toBe(1000);
});

test("empty matches move on by a code point; a newer search cancels the older; too many stops", async () => {
  const e = await runPattern({ source: "x*", matchCase: true, segments: ["a😀b"] });
  expect(e).toEqual({ matches: [] });
  const older = runPattern({
    source: "^(a+)+$",
    matchCase: true,
    segments: [`${"a".repeat(40)}b`],
  });
  const newer = runPattern({ source: "b", matchCase: true, segments: ["abc"] });
  expect(await older).toEqual({ stopped: "cancelled" });
  expect(await newer).toEqual({ matches: [{ segment: 0, from: 1, to: 2 }] });
  const many = await runPattern({ source: ".", matchCase: true, segments });
  expect(many).toEqual({ stopped: "too-many" });
  expect(await runPattern({ source: "(", matchCase: true, segments })).toHaveProperty("error");
});

test("groups come back for the replacement, $1 to $9", async () => {
  const r = await runPattern({
    source: "(\\w+) (\\w+)",
    matchCase: true,
    segments: ["Ada Lovelace"],
  });
  expect(r).toEqual({ matches: [{ segment: 0, from: 0, to: 12, groups: ["Ada", "Lovelace"] }] });
});

test("the page's matcher and the Node runner give the same matches", async () => {
  const { matchPattern } = await import("./pattern-match.ts");
  const segs = ["Ada Lovelace and Alan Turing", "猫在垫子上 😀a😀", "", "İstanbul ıi"];
  for (const [source, matchCase] of [
    ["(\\w+) (\\w+)", false],
    ["a*", true],
    ["\\p{Script=Han}+", true],
    ["i", false],
    ["^", true],
  ] as const) {
    const node = await runPattern({ source, matchCase, segments: segs });
    const page = matchPattern(source, matchCase, segs, 10_000);
    expect("matches" in node && "matches" in page).toBe(true);
    if (!("matches" in node) || !("matches" in page)) continue;
    const flat = node.matches.flatMap((m) => [m.segment, m.from, m.to]);
    expect(page.matches).toEqual(flat);
    expect(page.groups.map((g) => g ?? undefined)).toEqual(node.matches.map((m) => m.groups));
  }
  expect(matchPattern("(", true, ["x"], 10)).toHaveProperty("error");
  expect(matchPattern("x", true, ["xxxx"], 3)).toEqual({ tooMany: true });
  // Exactly the most is allowed, as in the Node runner (Codex review, 17 November 2026).
  expect(matchPattern("x", true, ["xxx"], 3)).toEqual({
    matches: [0, 0, 1, 0, 1, 2, 0, 2, 3],
    groups: [null, null, null],
  });
});

// Codex review, 17 November 2026: each fails without its fix.
test("another caller's search waits its turn instead of cancelling", async () => {
  const slow = runPattern(
    { source: "^(a+)+$", matchCase: true, segments: [`${"a".repeat(40)}b`] },
    "guest:one",
  );
  const other = runPattern({ source: "b", matchCase: true, segments: ["abc"] }, "guest:two");
  expect(await slow).toEqual({ stopped: "limit" });
  expect(await other).toEqual({ matches: [{ segment: 0, from: 1, to: 2 }] });
});

test("exactly 10,000 matches come back; one more is too many", async () => {
  const ten = ["x".repeat(10_000)];
  const r = await runPattern({ source: "x", matchCase: true, segments: ten });
  expect("matches" in r && r.matches.length).toBe(10_000);
  expect(
    await runPattern({ source: "x", matchCase: true, segments: ["x".repeat(10_001)] }),
  ).toEqual({ stopped: "too-many" });
});

test("a cold process waits for its answer: the worker is kept while a search needs it", () => {
  // Plain Node, which strips the types itself: tsx's loader holds the process open on its own, so
  // under it the test passed without the fix.
  const dir = mkdtempSync(join(tmpdir(), "pompom-pattern-cold-"));
  try {
    const script = join(dir, "cold.ts");
    writeFileSync(
      script,
      `import { runPattern } from ${JSON.stringify(pathToFileURL(join(import.meta.dirname, "pattern-runner.ts")).href)};
runPattern({ source: "c(a)t", matchCase: true, segments: ["a cat"] }).then((r) =>
  console.log(JSON.stringify(r)),
);
`,
    );
    const result = spawnSync(process.execPath, [script], {
      encoding: "utf8",
      timeout: 10_000,
    });
    expect(result.stdout.trim(), result.stderr).toBe(
      JSON.stringify({ matches: [{ segment: 0, from: 2, to: 5, groups: ["a"] }] }),
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// Codex recheck, 17 November 2026: fails without (an uncaught throw from the limit's timer, and the
// waiting search never answered).
test("a worker that cannot be made answers the waiting search with an error, and the next one runs", async () => {
  const { setWorkerMakerForTests } = await import("./pattern-runner.ts");
  const { Worker } = await import("node:worker_threads");
  let made = 0;
  setWorkerMakerForTests(() => {
    made++;
    if (made === 2) throw new Error("No thread to be had");
    return new Worker(
      'require("node:worker_threads").parentPort.on("message", () => { for (;;) {} });',
      { eval: true },
    );
  });
  await closePatternRunner();
  try {
    const slow = runPattern({ source: "x", matchCase: true, segments: ["x"] }, "one");
    const waiting = runPattern({ source: "x", matchCase: true, segments: ["x"] }, "two");
    expect(await slow).toEqual({ stopped: "limit" });
    expect(await waiting).toEqual({ error: "Pompom could not start the search. Try again." });
  } finally {
    setWorkerMakerForTests();
  }
  expect(await runPattern({ source: "b", matchCase: true, segments: ["abc"] })).toEqual({
    matches: [{ segment: 0, from: 1, to: 2 }],
  });
});
