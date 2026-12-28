// Every server call in the web app has a way to fail (7 December 2026, through Desk, after an
// outside review found Today stuck on "Opening…" when its first ask failed). Read from the sources,
// no browser: a new `call(...)` whose rejection nobody handles fails here. The known list is today's
// gaps, each to be fixed or judged (handed on to a caller that catches) and then taken off; a line
// whose gap is gone fails too, so the list only shrinks. The walk that makes the server fail on
// purpose, screen by screen, is the other half (a-fail-walk, part a).
// Found-by: desk 2026-12-07 product today-opening-stuck.
import { join } from "node:path";
import { expect, test } from "vitest";
import { sites } from "./failure-paths.ts";

const ROOT = join(import.meta.dirname, "../../..");

/** "file where kind": how many such sites, as on main 87d3acd8f (7 December 2026). */
const KNOWN: Record<string, number> = {
  "apps/web/src/BarAddRow.tsx BarAddRow await-no-try": 1,
  "apps/web/src/BarSettings.tsx flipSetting await-no-try": 1,
  "apps/web/src/BarSettings.tsx storeUpdates await-no-try": 1,
  "apps/web/src/NotePage.tsx attachFile await-no-try": 1,
  "apps/web/src/NotePage.tsx factSource await-no-try": 3,
  "apps/web/src/NotePage.tsx findLinkHeadings await-no-try": 1,
  // Handed on: noteInUsualAccents (otherAccents.ts) asks with it, and its caller says the failure.
  "apps/web/src/NotePage.tsx otherwise then-no-reject": 1,
  "apps/web/src/NotePage.tsx findLinkTargets await-no-try": 1,
  "apps/web/src/SettingsPage.tsx check await-no-try": 1,
  "apps/web/src/SettingsPage.tsx remove await-no-try": 1,
  "apps/web/src/SettingsPage.tsx save await-no-try": 1,
  "apps/web/src/fileActions.ts dropFiles await-no-try": 1,
  "apps/web/src/fileActions.ts folderChange await-no-try": 1,
  "apps/web/src/fileActions.ts groupChange await-no-try": 1,
  "apps/web/src/fileActions.ts moveBack await-no-try": 2,
  "apps/web/src/fileActions.ts newFolder await-no-try": 1,
  "apps/web/src/fileActions.ts pinNotice await-no-try": 2,
  "apps/web/src/fileActions.ts revealOnDisk await-no-try": 1,
  // Handed on: the [[ list catches it and then offers no Create row (editor.ts, linkCompletion).
  "apps/web/src/live/LiveEditor.tsx LiveEditor then-no-reject": 1,
  // Handed on: carryMoved takes a refused `recent check` as not known (drafts.ts), and asks again.
  "apps/web/src/live/LiveEditor.tsx LiveEditor await-no-try": 1,
  "apps/web/src/live/opened.ts renderOpened await-no-try": 1,
  "apps/web/src/live/opened.ts writeOpened await-no-try": 1,
  // Handed on: the fields' own submit catches it and says it beside them.
  "apps/web/src/live/tableNewRow.ts write await-no-try": 1,
  "apps/web/src/live/tablePrivate.ts notThisNote await-no-try": 1,
  "apps/web/src/meaningBar.ts useMeaning await-no-try": 1,
};

test("every server call in the web app has a failure path, apart from the known list", () => {
  const found = sites(ROOT);
  const counts: Record<string, number> = {};
  for (const s of found) {
    const key = `${s.file} ${s.where} ${s.kind}`;
    counts[key] = (counts[key] ?? 0) + 1;
  }
  const lines = found.map((s) => `${s.file}:${s.line} (${s.where}) ${s.kind}`);
  const added = Object.entries(counts).filter(([k, n]) => n > (KNOWN[k] ?? 0));
  expect(
    added.map(([k]) => k),
    `call(...) with no failure path: add .catch or a second .then argument, or try around the await (sites: ${lines.join("; ")})`,
  ).toEqual([]);
  const gone = Object.entries(KNOWN).filter(([k, n]) => (counts[k] ?? 0) < n);
  expect(
    gone.map(([k]) => k),
    "a known gap is fixed: take its line off KNOWN",
  ).toEqual([]);
});

test("the reader catches what it is for", async () => {
  const { mkdtempSync, mkdirSync, rmSync, writeFileSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const root = mkdtempSync(join(tmpdir(), "failure-paths-"));
  mkdirSync(join(root, "apps/web/src"), { recursive: true });
  writeFileSync(
    join(root, "apps/web/src/a.tsx"),
    [
      'import { call } from "./api.ts";',
      'function bad1() { call("x", {}).then((r) => r); }',
      'function bad2() { void call("x", {}); }',
      'async function bad3() { const r = await call("x", {}); return r; }',
      'function ok1() { call("x", {}).then((r) => r, () => {}); }',
      'function ok2() { call("x", {}).then((r) => r).catch(() => {}); }',
      'async function ok3() { try { await call("x", {}); } catch {} }',
      'function ok4() { return call("x", {}); }',
      'const ok5 = () => call("x", {});',
      "const el = <b onClick={() => void call('x', {}).catch(() => {})} />;",
      'function bad4() { return <b onClick={() => call("x", {})} />; }',
      'function bad5() { setTimeout(() => call("x", {}), 10); }',
      'function ok6() { return call("x", {}).then(() => call("y", {})).catch(() => {}); }',
      'function ok7() { return Promise.all(["a"].map((n) => call(n, {}))); }',
      'import { call as ask } from "./api.ts";',
      'function bad6() { void ask("x", {}); }',
      // Callers that are not known to handle the arrow's promise (Desk, 8 December 2026).
      'function bad7() { useEffect(() => call("x", {})); }',
      'function bad8() { call("x", {}).catch(() => {}).finally(() => call("y", {})); }',
      'function bad9() { ["a"].map((n) => call(n, {})); }',
      'import * as api from "./api.ts";',
      'function bad10() { void api.call("x", {}); }',
      'function ok8() { return ["a"].map((n) => call(n, {})); }',
      // Arms of && and ?:, and links' own callbacks (Sonnet review, 8 December 2026).
      'function bad11() { return <b onClick={() => ok && call("x", {})} />; }',
      'function bad12() { return <b onClick={() => (ok ? call("x", {}) : null)} />; }',
      'function bad13() { void call("x", {}).catch(() => call("y", {})); }',
      'function bad14() { ok && call("x", {}); }',
      'function ok9() { return call("x", {}).then(() => call("y", {})).catch(() => {}); }',
      'function ok10() { const v = ok ? call("x", {}) : null; return v; }',
    ].join("\n"),
  );
  const got = sites(root, ROOT).map((s) => `${s.where} ${s.kind}`);
  rmSync(root, { recursive: true, force: true });
  expect(got).toEqual([
    "bad1 then-no-reject",
    "bad2 dropped",
    "bad3 await-no-try",
    "bad4 dropped",
    "bad5 dropped",
    "bad6 dropped",
    "bad7 dropped",
    "bad8 dropped",
    "bad9 dropped",
    "bad10 dropped",
    "bad11 dropped",
    "bad12 dropped",
    "bad13 dropped",
    "bad14 dropped",
  ]);
});
