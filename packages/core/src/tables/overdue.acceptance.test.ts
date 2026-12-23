// Acceptance contract, written before the feature: 23 November 2026.
import { expect, test } from "vitest";
import { overdueTableDates } from "./coming.ts";

const TODAY = "2026-11-23";
const day = (offset: number) => {
  const d = new Date(`${TODAY}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + offset);
  return d.toISOString().slice(0, 10);
};
// Three dates per column, as in Coming up's existing column-kind reader.
const table = (header: string, offsets = [-1, -20, -3]) =>
  [
    `| Name | ${header} |`,
    "| --- | --- |",
    ...offsets.map((offset, i) => `| Item ${i + 1} | ${day(offset)} |`),
    "",
  ].join("\n");

test("renewals list only past dates, oldest first, with today's date excluded", () => {
  const text = table("Renewal date", [-1, 10, -40, 0, -3]);
  expect(overdueTableDates(text, TODAY).map((d) => [d.words, d.day])).toEqual([
    ["Item 3", day(-40)],
    ["Item 5", day(-3)],
    ["Item 1", day(-1)],
  ]);
});

test.each([
  "Renewal",
  "Renewals",
  "Renewal date",
  "rEnEwAl DATE",
  "Due",
  "Due by",
  "Expiry",
  "Passport expires",
  "Final Deadline",
  "到期",
  "到期日",
  "截止",
  "截止日期",
])("an all-past column named %s still looks ahead", (header) => {
  expect(overdueTableDates(table(header), TODAY).map((d) => d.day)).toEqual([
    day(-20),
    day(-3),
    day(-1),
  ]);
});

// "Renewals" moved out by Claude's review: a column of renewals names its deadlines, as "Renewal"
// does.
test.each(["Date", "Undue", "Deadlineish", "Expired"])(
  "%s is not a deadline word and cannot qualify an all-past column",
  (header) => {
    expect(overdueTableDates(table(header), TODAY)).toEqual([]);
  },
);

test.each([0, 1, 90])("a neutral column looks ahead with a date %i days from today", (offset) => {
  expect(overdueTableDates(table("Date", [-3, offset, -1]), TODAY).map((d) => d.day)).toEqual([
    day(-3),
    day(-1),
  ]);
});

test.each([
  "Birthday",
  "Date of birth: Born",
  "生日",
  "Finished",
  "Read",
  "Started",
  "Completed",
  "Watched",
  "Date READ",
  "Finished / Deadline",
])("%s never looks ahead, even with a future date this year", (header) => {
  expect(overdueTableDates(table(header, [-20, 7, -1]), TODAY)).toEqual([]);
});

test("excluded log words match whole words, not parts of an unrelated header", () => {
  expect(overdueTableDates(table("Ready by", [-3, 7, -1]), TODAY).map((d) => d.day)).toEqual([
    day(-3),
    day(-1),
  ]);
});

test.each([" ", "x"])("a reminder task [%s] under its table leaves that date out", (mark) => {
  const text = `${table("Renewal date")}\n- [${mark}] Renew Item 2 (${day(-20)}) [[Daily/${day(-30)}]]\n`;
  expect(overdueTableDates(text, TODAY).map((d) => d.words)).toEqual(["Item 3", "Item 1"]);
});

test("a reminded future date still makes its neutral column look ahead", () => {
  const text = `${table("Date", [-3, 5, -1])}\n- [ ] Renew Item 2 (${day(5)}) [[Daily/${TODAY}]]\n`;
  expect(overdueTableDates(text, TODAY).map((d) => d.words)).toEqual(["Item 1", "Item 3"]);
});

test("a reminder under a different table does not hide this table's date", () => {
  const text = [
    table("Renewal date"),
    table("Expiry"),
    `- [ ] Renew Item 2 (${day(-20)}) [[Daily/${day(-30)}]]`,
    "",
  ].join("\n");
  expect(overdueTableDates(text, TODAY).filter((d) => d.words === "Item 2")).toEqual([
    expect.objectContaining({ tableLine: 1, header: "Renewal date", day: day(-20) }),
  ]);
});

test("mixed-language words lose their leading emoji but retain the row's location and written date", () => {
  const written = day(-3).replaceAll("-", ".");
  const text = [
    "# Papers",
    "",
    "## 家庭 renewals",
    "",
    "| Name | Renewal date |",
    "| --- | --- |",
    `| 🇮🇪 [[Sam]] 驾照 licence | ${written} |`,
    `| 🏠 房屋 cover | ${day(3)} |`,
    `| Gym | ${day(10)} |`,
    "",
  ].join("\n");
  expect(overdueTableDates(text, TODAY)).toEqual([
    {
      line: 7,
      tableLine: 5,
      heading: "家庭 renewals",
      words: "Sam 驾照 licence",
      header: "Renewal date",
      written,
      day: day(-3),
      // Review r1: the row as written and the column, to open the cell to edit.
      row: `| 🇮🇪 [[Sam]] 驾照 licence | ${written} |`,
      column: 1,
    },
  ]);
});

test("each date column must qualify on its own", () => {
  const text = [
    "| Name | Date | Review date |",
    "| --- | --- | --- |",
    `| A | ${day(-30)} | ${day(-2)} |`,
    `| B | ${day(-20)} | ${day(4)} |`,
    `| C | ${day(-10)} | ${day(-5)} |`,
    "",
  ].join("\n");
  expect(overdueTableDates(text, TODAY).map((d) => [d.words, d.header, d.day])).toEqual([
    ["C", "Review date", day(-5)],
    ["A", "Review date", day(-2)],
  ]);
});

test("a future date in another table does not qualify an all-past neutral column", () => {
  const text = `${table("Date")}\n${table("Date", [1, 2, 3])}`;
  expect(overdueTableDates(text, TODAY)).toEqual([]);
});

test("equal dates keep file order across rows, columns and tables", () => {
  const text = [
    "| Name | Due | Expiry |",
    "| --- | --- | --- |",
    `| First | ${day(-1)} | ${day(-1)} |`,
    `| Second | ${day(-1)} | ${day(-1)} |`,
    `| Future | ${day(1)} | ${day(1)} |`,
    "",
    table("Deadline", [-1, 1, 2]),
  ].join("\n");
  expect(overdueTableDates(text, TODAY).map((d) => [d.words, d.header])).toEqual([
    ["First", "Due"],
    ["First", "Expiry"],
    ["Second", "Due"],
    ["Second", "Expiry"],
    ["Item 1", "Deadline"],
  ]);
});

// A list-nested table is read as Coming up reads it (the cell editor opens in it too), so it is not
// in this list; Claude's brief had said otherwise.
test.each(["fenced", "indented", "quoted"])("%s tables do not produce overdue dates", (kind) => {
  const source = table("Renewal date").trimEnd();
  const text =
    kind === "fenced"
      ? `\`\`\`markdown\n${source}\n\`\`\`\n`
      : kind === "quoted"
        ? source
            .split("\n")
            .map((line) => `> ${line}`)
            .join("\n")
        : source
            .split("\n")
            .map((line) => `    ${line}`)
            .join("\n");
  expect(overdueTableDates(text, TODAY)).toEqual([]);
});
