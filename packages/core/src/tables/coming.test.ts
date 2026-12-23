import { expect, test } from "vitest";
import { datesWithin, overdueKeys, overdueTableDates, tableDates } from "./coming.ts";

const note = [
  "# Renewals",
  "",
  "| Name | Renewal date | Nr. |",
  "| --- | --- | --- |",
  "| 🐾 Pet insurance | 2026.12.01 | 200100300 |",
  "| 🏠 Property tax | 2026.11.20 | |",
  "| [[Sam]] licence | 20 November 2026 | 550100200 |",
  "",
  "- [ ] Renew Pet insurance (2026.12.01) [[Daily/2026-11-01]]",
  "",
  "Not a reminder list: - [ ] Renew Property tax (2026.11.20)",
  "",
  "| Thing | Bought |",
  "| --- | --- |",
  "| Lamp | 2026-11-16 |",
  "| Desk | 2026-01-03 |",
  "| Shelf | 2026-02-04 |",
  "",
].join("\n");

test("every date in a date column, its row's line, words without emoji, the heading; one with a reminder under its table left out", () => {
  expect(tableDates(note)).toEqual([
    {
      line: 6,
      tableLine: 3,
      heading: "Renewals",
      words: "Property tax",
      header: "Renewal date",
      written: "2026.11.20",
      day: "2026-11-20",
    },
    {
      line: 7,
      tableLine: 3,
      heading: "Renewals",
      words: "Sam licence",
      header: "Renewal date",
      written: "20 November 2026",
      day: "2026-11-20",
    },
    {
      line: 15,
      tableLine: 13,
      heading: "Renewals",
      words: "Lamp",
      header: "Bought",
      written: "2026-11-16",
      day: "2026-11-16",
    },
    {
      line: 16,
      tableLine: 13,
      heading: "Renewals",
      words: "Desk",
      header: "Bought",
      written: "2026-01-03",
      day: "2026-01-03",
    },
    {
      line: 17,
      tableLine: 13,
      heading: "Renewals",
      words: "Shelf",
      header: "Bought",
      written: "2026-02-04",
      day: "2026-02-04",
    },
  ]);
});

test("a CRLF note gives the same lines; a table with no date column gives none", () => {
  expect(tableDates(note.replace(/\n/g, "\r\n")).map((d) => d.line)).toEqual([6, 7, 15, 16, 17]);
  expect(tableDates("| A | B |\n| --- | --- |\n| x | y |\n| z | w |\n")).toEqual([]);
});

test("within: from today to 30 days on, soonest first, a past date and one too far left out", () => {
  const all = [
    { day: "2026-12-16" },
    { day: "2026-11-15" },
    { day: "2026-11-14" },
    { day: "2026-12-15" },
    { day: "2026-11-20" },
  ];
  expect(datesWithin(all, "2026-11-15", 30).map((d) => d.day)).toEqual([
    "2026-11-15",
    "2026-11-20",
    "2026-12-15",
  ]);
});

test("overdue: passed dates in columns that look ahead, oldest first; logs, neutral past columns, reminded and today's left out (23 November 2026)", () => {
  const today = "2026-11-30";
  const text = [
    "| Name | Renewal date | Bought |",
    "| --- | --- | --- |",
    "| 🚘 Car cover | 2026-11-20 | 2025-01-02 |",
    "| Gym | 2026-10-01 | 2025-03-04 |",
    "| Boat | 2026-11-30 | 2025-05-06 |",
    "| Tax | 2026-09-09 | 2025-07-08 |",
    "",
    "- [ ] Renew Tax (2026-09-09)",
    "",
    "| Book | Finished | Next due |",
    "| --- | --- | --- |",
    "| Dune | 2026-11-01 | 2026-11-02 |",
    "| Emma | 2027-01-01 | 2026-12-24 |",
    "| Kim | 2026-06-01 | 2026-12-30 |",
    "",
    "| 项目 | 截止 |",
    "| --- | --- |",
    "| 报税 | 2026-11-15 |",
    "| 续签 | 2026-11-29 |",
    "| 年检 | 2026-11-15 |",
  ].join("\n");
  const overdue = overdueTableDates(text, today);
  expect(overdue.map((d) => [d.words, d.header, d.day])).toEqual([
    ["Gym", "Renewal date", "2026-10-01"],
    ["Dune", "Next due", "2026-11-02"],
    ["报税", "截止", "2026-11-15"],
    ["年检", "截止", "2026-11-15"],
    ["Car cover", "Renewal date", "2026-11-20"],
    ["续签", "截止", "2026-11-29"],
  ]);
});

test("overdue: a column with a date still to come looks ahead whatever its header; one all past with a plain header does not; a birthday list never", () => {
  const today = "2026-11-30";
  const plan =
    "| Step | When |\n| --- | --- |\n| Draft | 2026-11-10 |\n| Print | 2026-12-10 |\n| Post | 2026-12-12 |\n";
  expect(overdueTableDates(plan, today).map((d) => d.words)).toEqual(["Draft"]);
  const past =
    "| Step | When |\n| --- | --- |\n| Draft | 2026-11-10 |\n| Print | 2026-11-12 |\n| Post | 2026-11-13 |\n";
  expect(overdueTableDates(past, today)).toEqual([]);
  const birthdays =
    "| Who | Birthday |\n| --- | --- |\n| Sam | 2026-03-01 |\n| Kim | 2026-12-20 |\n| Lu | 2026-05-02 |\n";
  expect(overdueTableDates(birthdays, today)).toEqual([]);
  // A range has passed only once its last day has.
  const stay =
    "| Trip | Due |\n| --- | --- |\n| Rome | 2026-11-25 → 2026-12-02 |\n| Oslo | 2026-11-01 → 2026-11-05 |\n| Bern | 2026-12-20 → 2026-12-22 |\n";
  expect(overdueTableDates(stay, today).map((d) => d.words)).toEqual(["Oslo"]);
});

test("overdue: a deadline header counts though its words also name a log; a heading naming a log makes its table one", () => {
  const today = "2026-11-30";
  const done =
    "| Book | Done by |\n| --- | --- |\n| Dune | 2026-11-10 |\n| Emma | 2026-11-12 |\n| Kim | 2026-11-14 |\n";
  expect(overdueTableDates(done, today).map((d) => d.words)).toEqual(["Dune", "Emma", "Kim"]);
  expect(
    overdueTableDates(
      "| 书 | 完成截止日期 |\n| --- | --- |\n| 红楼梦 | 2026-11-01 |\n| 西游记 | 2026-11-02 |\n| 水浒 | 2026-11-03 |\n",
      today,
    ).map((d) => d.words),
  ).toEqual(["红楼梦", "西游记", "水浒"]);
  const birthdays =
    "## Birthdays\n\n| Who | Date |\n| --- | --- |\n| Sam | 2026-03-01 |\n| Kim | 2026-12-20 |\n| Lu | 2026-05-02 |\n";
  expect(overdueTableDates(birthdays, today)).toEqual([]);
});

test("overdue: a date listed before stays while its row's date is unchanged, though its column no longer looks ahead", () => {
  const plan =
    "| Step | When |\n| --- | --- |\n| Draft | 2026-11-10 |\n| Print | 2026-11-20 |\n| Post | 2026-11-22 |\n";
  const listed = overdueTableDates(plan, "2026-11-15");
  expect(listed.map((d) => d.words)).toEqual(["Draft"]);
  // On 11 December the column's last date has passed: nothing looks ahead any more.
  expect(overdueTableDates(plan, "2026-12-11")).toEqual([]);
  const kept = new Set(listed.flatMap(overdueKeys));
  expect(overdueTableDates(plan, "2026-12-11", kept).map((d) => d.words)).toEqual(["Draft"]);
  // Its date changed (to another past day): no longer the one listed, so gone.
  expect(overdueTableDates(plan.replace("2026-11-10", "2026-11-11"), "2026-12-11", kept)).toEqual(
    [],
  );
});

test("overdue: each date carries its row as written and its column, to open it to edit", () => {
  const text =
    "# R\n\n| Name | Nr. | Due |\n| --- | --- | --- |\n| Car | 7 | 2026-11-01 |\n| Van | 8 | 2026-12-01 |\n| Bus | 9 | 2026-12-02 |\n";
  expect(overdueTableDates(text, "2026-11-30")).toMatchObject([
    { words: "Car", row: "| Car | 7 | 2026-11-01 |", column: 2, line: 5 },
  ]);
});

test("overdue: a kept date survives renaming its row or its header, not both at once, and never in a log (Codex recheck)", () => {
  const plan =
    "| Step | When |\n| --- | --- |\n| Draft | 2026-11-10 |\n| Print | 2026-11-20 |\n| Post | 2026-11-22 |\n";
  const kept = new Set(overdueTableDates(plan, "2026-11-15").flatMap(overdueKeys));
  const later = "2026-12-11";
  // The row renamed: the same date under the same header, so still the one listed.
  expect(
    overdueTableDates(plan.replace("| Draft |", "| Draft letter |"), later, kept).map(
      (d) => d.words,
    ),
  ).toEqual(["Draft letter"]);
  // The header renamed: the same row's date, so still listed.
  expect(
    overdueTableDates(plan.replace("| Step | When |", "| Step | Date |"), later, kept).map(
      (d) => d.words,
    ),
  ).toEqual(["Draft"]);
  // Both at once: nothing left to know it by.
  expect(
    overdueTableDates(
      plan.replace("| Draft |", "| Draft letter |").replace("| Step | When |", "| Step | Date |"),
      later,
      kept,
    ),
  ).toEqual([]);
  // A Birthdays heading put above it makes it a log: never listed, kept or not.
  expect(overdueTableDates(`## Birthdays\n\n${plan}`, later, kept)).toEqual([]);
  expect(overdueTableDates(`## Birthdays\n\n${plan}`, "2026-11-15", kept)).toEqual([]);
});
