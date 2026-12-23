// Daily notes found by their day (docs/daily-search-plan.md, step 2): the order, the pages, and the
// Private rule applied before the limit, the cursor and `more`.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, expect, test } from "vitest";
import { Vault } from "../vault/vault.ts";
import { dayQuery } from "./day-query.ts";
import { daySelect, searchDays } from "./day-search.ts";
import { SearchIndex } from "./store.ts";

let dir: string;
let store: SearchIndex;
const NOW = new Date("2026-10-28T12:00:00Z");
const ZONE = "Europe/Dublin";

function build(files: Record<string, string>) {
  const root = join(dir, "vault");
  for (const [path, text] of Object.entries({
    "pompom.yaml": "version: 1\nprivate_tags: [health]\n",
    ...files,
  })) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  }
  store = new SearchIndex(new Vault(root), join(dir, "cache"));
  expect(store.sync().failed).toEqual([]);
}
const q = (words: string) => {
  const r = dayQuery(words, NOW, ZONE);
  if (!r) throw new Error(`not read: ${words}`);
  return r;
};
const daily = (...days: string[]) =>
  Object.fromEntries(days.map((d) => [`Daily/${d}.md`, `# ${d}\n\nWords.\n`]));

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "pompom-day-search-"));
});
afterEach(() => {
  store?.close();
  rmSync(dir, { recursive: true, force: true });
});

test("a month, a weekday, one date and last week each find their daily notes, newest first", () => {
  build({
    ...daily("2025-10-24", "2026-10-02", "2026-10-23", "2026-10-24", "2026-10-21", "2026-09-30"),
    "Notes/2026-10-24.md": "Not a daily note.\n",
    "Daily/Ideas.md": "No day.\n",
  });
  expect(searchDays(store, q("Oct"), { limit: 20 }).paths).toEqual([
    "Daily/2026-10-24.md",
    "Daily/2026-10-23.md",
    "Daily/2026-10-21.md",
    "Daily/2026-10-02.md",
    "Daily/2025-10-24.md",
  ]);
  // Fridays: 23 Oct 2026 and 24 Oct 2025.
  expect(searchDays(store, q("Friday"), { limit: 20 }).paths).toEqual([
    "Daily/2026-10-23.md",
    "Daily/2026-10-02.md",
    "Daily/2025-10-24.md",
  ]);
  expect(searchDays(store, q("24 Oct"), { limit: 20 }).paths).toEqual([
    "Daily/2026-10-24.md",
    "Daily/2025-10-24.md",
  ]);
  // Sat 24 Oct is 2026 only (2025's was a Friday).
  expect(searchDays(store, q("Sat 24 Oct"), { limit: 20 }).paths).toEqual(["Daily/2026-10-24.md"]);
  expect(searchDays(store, q("2026-10-24"), { limit: 20 }).paths).toEqual(["Daily/2026-10-24.md"]);
  // Last week, from Wed 28 Oct: Mon 19 to Sun 25 Oct.
  expect(searchDays(store, q("last week"), { limit: 20 }).paths).toEqual([
    "Daily/2026-10-24.md",
    "Daily/2026-10-23.md",
    "Daily/2026-10-21.md",
  ]);
  expect(searchDays(store, q("10月"), { limit: 20 }).paths).toHaveLength(5);
});

test("pages follow the cursor without a gap or a repeat, at limits 1, 5, 10, 12 and 20", () => {
  const days = Array.from({ length: 23 }, (_, i) => `2026-10-${String(i + 1).padStart(2, "0")}`);
  build(daily(...days));
  const all = days
    .map((d) => `Daily/${d}.md`)
    .sort()
    .reverse();
  for (const limit of [1, 5, 10, 12, 20, 23]) {
    const got: string[] = [];
    let before: string | undefined;
    for (;;) {
      const r = searchDays(store, q("Oct"), { limit, ...(before ? { before } : {}) });
      got.push(...r.paths);
      if (!r.more) break;
      before = r.paths.at(-1);
    }
    expect(got, `limit ${limit}`).toEqual(all);
  }
  // At the exact boundary, `more` is false.
  expect(searchDays(store, q("Oct"), { limit: 23 }).more).toBe(false);
  expect(searchDays(store, q("Oct"), { limit: 22 }).more).toBe(true);
});

test("a reader without the grant never sees a private daily note, in a row, the page or more", () => {
  build({
    ...daily("2026-10-23", "2026-10-21"),
    "Daily/2026-10-24.md": "---\ntags: [health]\n---\nPrivate words.\n",
    "Daily/2026-10-22.md": "Taking my #health pills.\n",
  });
  const open = searchDays(store, q("Oct"), { limit: 1, publicOnly: true });
  // The first page is the newest public note, not the private one cut away after the limit.
  expect(open).toEqual({ paths: ["Daily/2026-10-23.md"], more: true, peek: "Daily/2026-10-21.md" });
  expect(
    searchDays(store, q("Oct"), { limit: 1, before: "Daily/2026-10-23.md", publicOnly: true }),
  ).toEqual({
    paths: ["Daily/2026-10-21.md"],
    more: false,
  });
  // Only private notes match: nothing, and no more, so not even a count gives them away.
  expect(searchDays(store, q("24 Oct"), { limit: 5, publicOnly: true })).toEqual({
    paths: [],
    more: false,
  });
  expect(searchDays(store, q("Thursday"), { limit: 5, publicOnly: true })).toEqual({
    paths: [],
    more: false,
  });
  // The user's own screens see all four.
  expect(searchDays(store, q("Oct"), { limit: 10 }).paths).toHaveLength(4);
});

test("held and failed notes are left out for a reader without the grant", () => {
  build(daily("2026-10-23", "2026-10-24"));
  store.db.prepare("insert into held(path) values (?)").run("Daily/2026-10-24.md");
  store.db.prepare("insert into failed(path) values (?)").run("Daily/2026-10-23.md");
  expect(searchDays(store, q("Oct"), { limit: 5, publicOnly: true })).toEqual({
    paths: [],
    more: false,
  });
});

test("the read uses notes(day) with no sort, and a cursor that is not a daily path ends the list", () => {
  build(daily("2026-10-23"));
  const plan = store.db
    .prepare(
      "explain query plan select n.path from notes n indexed by notes_day where n.day is not null and substr(n.day, 6, 2) = '10' order by n.day desc limit 5",
    )
    .all() as { detail: string }[];
  expect(plan.map((p) => p.detail).join(" | ")).toMatch(/USING INDEX notes_day/);
  expect(plan.map((p) => p.detail).join(" | ")).not.toMatch(/TEMP B-TREE/);
  expect(searchDays(store, q("Oct"), { limit: 5, before: "Notes/x.md" })).toEqual({
    paths: [],
    more: false,
  });
});

test("every query shape, for the user and for a reader without the grant, a later page too, is read through notes(day) with no sort (plan step 5)", () => {
  build(daily("2026-10-23", "2026-10-24"));
  for (const words of ["Oct", "Friday", "24 Oct", "last week", "Oct 2026", "Sat 24 Oct", "上周五"])
    for (const o of [
      {},
      { publicOnly: true },
      { before: "Daily/2026-10-24.md", publicOnly: true },
    ]) {
      const read = daySelect(q(words), o);
      if (!read) throw new Error(`no statement for ${words}`);
      const plan = (
        store.db.prepare(`explain query plan ${read.sql}`).all(...read.values, 21) as {
          detail: string;
        }[]
      )
        .map((p) => p.detail)
        .join(" | ");
      expect(plan, `${words} ${JSON.stringify(o)}`).toMatch(/USING INDEX notes_day/);
      expect(plan, `${words} ${JSON.stringify(o)}`).not.toMatch(/TEMP B-TREE/);
    }
});
