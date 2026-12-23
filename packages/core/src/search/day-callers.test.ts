// Search and the Files filter with day queries (docs/daily-search-plan.md, step 3).
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, expect, test } from "vitest";
import { Vault } from "../vault/vault.ts";
import { dayRows, type FilterCursor, filterNotes, search } from "./search.ts";
import { SearchIndex } from "./store.ts";

let dir: string;
let store: SearchIndex;
const NOW = Date.parse("2026-10-28T12:00:00Z");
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
/** Every Friday from 2016 to 2026: 560-odd daily notes. */
function fridays(): Record<string, string> {
  const out: Record<string, string> = {};
  for (
    let t = Date.parse("2016-01-01T00:00:00Z");
    t < Date.parse("2026-10-28T00:00:00Z");
    t += 86_400_000
  ) {
    const d = new Date(t);
    if (d.getUTCDay() === 5) out[`Daily/${d.toISOString().slice(0, 10)}.md`] = "Drinks.\n";
  }
  return out;
}
const find = (q: string, o: { limit?: number; publicOnly?: boolean } = {}) =>
  search(store, q, { now: NOW, zone: ZONE, ...o });

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "pompom-day-callers-"));
});
afterEach(() => {
  store?.close();
  rmSync(dir, { recursive: true, force: true });
});

test("the day rows leave room for text hits at every limit", () => {
  expect([1, 2, 3, 4, 5, 12, 20, 50].map(dayRows)).toEqual([1, 1, 1, 2, 3, 10, 10, 10]);
});

test("search: a day's daily notes first with why day, then text hits, no note twice", () => {
  build({
    "Daily/2026-10-24.md": "# Saturday\n\nWalked by the sea in Oct sun.\n",
    "Daily/2026-10-23.md": "Busy day.\n",
    "Oct budget.md": "The October budget.\n",
    "Plans.md": "Plans for Oct.\n",
  });
  const r = find("Oct");
  expect(r.slice(0, 2).map((x) => [x.path, x.why])).toEqual([
    ["Daily/2026-10-24.md", "day"],
    ["Daily/2026-10-23.md", "day"],
  ]);
  // The day rows carry the note's opening, with nothing invented as a match.
  expect(r[0]?.passage.highlights).toEqual([]);
  expect(r[0]?.passage.text).toContain("Walked by the sea");
  const rest = r.slice(2).map((x) => x.path);
  expect(rest).toEqual(expect.arrayContaining(["Oct budget.md", "Plans.md"]));
  expect(new Set(r.map((x) => x.path)).size).toBe(r.length);
});

test("search: 520 Fridays do not hide the text hits for Friday", () => {
  build({
    ...fridays(),
    "Friday budget.md": "Friday budget.\n",
    "Notes/Team.md": "Every Friday we meet.\n",
  });
  const r = find("Friday");
  expect(r).toHaveLength(12);
  expect(r.filter((x) => x.why === "day")).toHaveLength(10);
  expect(r[0]?.path).toBe("Daily/2026-10-23.md");
  expect(r.map((x) => x.path)).toEqual(
    expect.arrayContaining(["Friday budget.md", "Notes/Team.md"]),
  );
  // A small limit: one day row, then text.
  const two = find("Friday", { limit: 2 });
  expect(two.map((x) => x.why)).toEqual(["day", "title"]);
});

test("search: 'may' alone is words, and keeps its text hits", () => {
  build({ "Daily/2026-05-04.md": "Busy.\n", "Maybe.md": "We may go.\n" });
  const r = find("may");
  expect(r.every((x) => x.why !== "day")).toBe(true);
  expect(r.map((x) => x.path)).toContain("Maybe.md");
});

test("search: a reader without the grant gets no private daily note", () => {
  build({
    "Daily/2026-10-24.md": "---\ntags: [health]\n---\nDoctor.\n",
    "Daily/2026-10-23.md": "Busy.\n",
  });
  expect(find("Oct", { publicOnly: true }).map((x) => x.path)).toEqual(["Daily/2026-10-23.md"]);
  expect(find("24 Oct", { publicOnly: true })).toEqual([]);
  const own = find("24 Oct");
  expect(own.map((x) => [x.path, x.private])).toEqual([["Daily/2026-10-24.md", true]]);
});

test("filterNotes: the day phase, then the name phase, at limits 1, 5, 10, 12 and 20", () => {
  const files: Record<string, string> = {};
  for (let d = 1; d <= 25; d++)
    files[`Daily/2026-10-${String(d).padStart(2, "0")}.md`] = "Words.\n";
  for (let n = 1; n <= 7; n++) files[`Oct note ${n}.md`] = "Words.\n";
  build(files);
  const all = [
    ...Array.from({ length: 25 }, (_, i) => `Daily/2026-10-${String(25 - i).padStart(2, "0")}.md`),
    ...Array.from({ length: 7 }, (_, i) => `Oct note ${i + 1}.md`),
  ];
  for (const limit of [1, 5, 10, 12, 20, 25, 32]) {
    const got: string[] = [];
    let after: FilterCursor | undefined;
    for (let pages = 0; pages < 100; pages++) {
      const r = filterNotes(store, "Oct", {
        limit,
        now: NOW,
        zone: ZONE,
        ...(after ? { after } : {}),
      });
      got.push(...r.paths);
      expect(
        r.why
          .slice(0, r.paths.length)
          .every((w, i) => (w === "day") === (r.paths[i] as string).startsWith("Daily/")),
      ).toBe(true);
      if (!r.more) {
        expect(r.next).toBeUndefined();
        break;
      }
      after = r.next;
    }
    expect(got, `limit ${limit}`).toEqual(all);
  }
});

test("filterNotes: an outside reader's pages and more ignore private daily notes", () => {
  build({
    "Daily/2026-10-24.md": "---\ntags: [health]\n---\nDoctor.\n",
    "Daily/2026-10-23.md": "Busy.\n",
  });
  const r = filterNotes(store, "Oct", { limit: 1, publicOnly: true, now: NOW, zone: ZONE });
  expect(r).toMatchObject({ paths: ["Daily/2026-10-23.md"], more: false });
  expect(
    filterNotes(store, "24 Oct", { limit: 5, publicOnly: true, now: NOW, zone: ZONE }),
  ).toMatchObject({
    paths: [],
    more: false,
  });
});

test("the search command's output, for the terminal, HTTP and MCP alike, carries why day", async () => {
  const { COMMANDS } = await import("../commands/all.ts");
  const command = COMMANDS.find((c) => c.name === "search");
  if (!command) throw new Error("no search command");
  build({ "Daily/2026-10-23.md": "Busy.\n" });
  const row = find("Oct")[0];
  expect(row?.why).toBe("day");
  const parsed = (command.output as { safeParse: (v: unknown) => { success: boolean } }).safeParse({
    results: [row],
  });
  expect(parsed.success).toBe(true);
});
