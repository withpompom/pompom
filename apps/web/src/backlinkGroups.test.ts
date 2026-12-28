// Each passage once, its codes gone, and none of its own words lost (an outside review, 18 December 2026).
import { expect, it } from "vitest";
import type { Links } from "./api.ts";
import { groupByNote } from "./backlinkGroups.ts";

type Backlink = Links["backlinks"][number];
const link = (raw: string, text: string, row?: unknown) =>
  ({ from: "A.md", raw, line: 1, embed: false, text, ...(row ? { row } : {}) }) as Backlink;
const passages = (...links: Backlink[]) =>
  groupByNote(links).flatMap(([, texts]) => texts.map((t) => [t.text, t.raws.length]));

it("keeps a link's own label, though it reads as a notice", () => {
  const text = "The number on the invitation is (@2026-12-18)";
  expect(passages(link("Calendar|(@2026-12-18)", text))).toEqual([[text, 1]]);
  // A plain link in the same passage is in the same card.
  const both = "Calendar, on the invitation (@2026-12-18)";
  const labelled = link("Calendar|(@2026-12-18)", both);
  expect(passages(link("Calendar", both), labelled)).toEqual([[both, 2]]);
  expect(passages(labelled, link("Calendar", both))).toEqual([[both, 2]]);
  expect(passages(link("Calendar", "Call Calendar (@2026-12-18)"))).toEqual([["Call Calendar", 1]]);
});

it("keeps two rows of a table that differ only in a notice", () => {
  const row = { in: 3, cells: [] };
  const rows = ["18", "19"].map((d) =>
    link("Atlas", `Project: Atlas · When: (@2026-12-${d})`, row),
  );
  expect(passages(...rows)).toHaveLength(2);
});

it("shows tasks alike but for their codes once, with one's links", () => {
  const done = (id: string) =>
    link("Daily/2026-12-14", `Review Daily/2026-12-14 🔁 every Monday · ${id} · 2026-12-14`);
  expect(passages(done("m5n6p7"), done("a1b2c3"))).toEqual([
    ["Review Daily/2026-12-14 ↻ every Monday", 1],
  ]);
  // Two links in one passage are both its own.
  expect(passages(link("Tea", "Tea and Tea"), link("Tea", "Tea and Tea"))).toEqual([
    ["Tea and Tea", 2],
  ]);
});
