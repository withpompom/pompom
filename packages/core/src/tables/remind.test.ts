import { expect, test } from "vitest";
import * as tables from "./index.ts";
import { tableAt } from "./transform.ts";

const today = "2026-11-15";
const table = (rows: string[]) =>
  `| Name | Renewal date |\n| --- | --- |\n${rows.map((r) => `| ${r} |`).join("\n")}\n`;
const plan = (file: string, options: Partial<tables.RemindOptions> = {}) => {
  const t = tableAt(file, file.indexOf("| Name"));
  if (!t) throw new Error("Missing test table");
  return tables.remindPlan(file, t, { column: 2, today, ...options });
};
const changed = (file: string, options: Parameters<typeof plan>[1] = {}) => {
  const result = plan(file, options);
  if ("refused" in result) throw new Error(result.refused);
  for (const item of [...result.added, ...result.skipped])
    expect(result.text.split(/\r?\n/)[item.line - 1]).toMatch(/^- \[[ xX]\] Renew /);
  return result;
};

test("the worked example reminds only coming dates, without the emoji, preserving dotted dates", () => {
  const file = table([
    "📱 Mobile | 2025.07.18",
    "🇨🇳 Alex - Passport (CN) | 2026.04.18",
    "🐾 Pet insurance | 2026.09.14",
    "🏠 Property tax | 2026.11.05",
    "🇮🇪 Sam - Driving licence | 2027.04.28",
  ]);
  const result = changed(file);
  expect(result.added).toEqual([{ row: 5, line: 9, day: "2027-03-28" }]);
  expect(result.text).toBe(
    `${file}\n- [ ] Renew Sam - Driving licence (2027.04.28) [[Daily/2027-03-28]]\n`,
  );
});

test.each([
  ["1m", "2027-03-28"],
  ["2w", "2027-04-14"],
  ["2m", "2027-02-28"],
  ["3d", "2027-04-25"],
  ["3w", "2027-04-07"],
  ["3m", "2027-01-28"],
])("subtracts %s", (before, day) => {
  expect(changed(table(["A | 2027.04.28"]), { before }).added[0]?.day).toBe(day);
});

test.each([
  ["2027-03-31", "2027-02-28"],
  ["2028-03-31", "2028-02-29"],
])("clamps %s to the last day of the earlier month", (date, day) => {
  expect(changed(table([`A | ${date}`])).added[0]?.day).toBe(day);
});

test("a reminder already past is today, but a date today or earlier is not reminded", () => {
  const result = changed(table(["A | 2026-11-16", "B | 2026-11-15", "C | 2026-11-14"]));
  expect(result.added.map((r) => [r.row, r.day])).toEqual([[1, today]]);
});

test("a second run skips existing reminders regardless of lead time or checked state; renaming adds one", () => {
  const first = changed(table(["A | 2027.04.28", "B | 2027.05.01"]));
  const file = first.text.replace("- [ ] Renew A", "- [x] Renew A");
  const second = changed(file, { before: "2w" });
  expect(second).toMatchObject({
    text: file,
    added: [],
    changes: [],
    skipped: [
      { row: 1, line: 6 },
      { row: 2, line: 7 },
    ],
  });
  const renamed = changed(file.replace("| A |", "| New name |"));
  expect(renamed.added).toEqual([{ row: 1, line: 8, day: "2027-03-28" }]);
  expect(renamed.text).toContain("- [x] Renew A");
});

test("a reminder given a time is still the row's, a space after its colon or not", () => {
  const { text } = changed(table(["A | 2027.04.28"]));
  for (const time of ["15:25", "15: 25"]) {
    const file = text.replace("- [ ] Renew A", `- [ ] ${time} Renew A`);
    const again = plan(file);
    expect(again).toMatchObject({ text: file, added: [], skipped: [{ row: 1 }] });
  }
});

test("identical rows are one renewal; links show their words and leading emoji clusters disappear", () => {
  const result = changed(
    table([
      "👩🏽‍💻 [[People/Alex\\|Alex]] | 2027-04-28",
      "[Alex](https://example.com) | 2027-04-28",
    ]),
  );
  expect(result.added).toHaveLength(1);
  expect(result.skipped).toEqual([{ row: 2, line: result.added[0]?.line }]);
  expect(result.text).toContain("- [ ] Renew Alex (2027-04-28)");
});

test("joins the immediate task list and ignores a matching task beyond a paragraph", () => {
  const file = `${table(["A | 2027-04-28"])}\n- [ ] Existing task\n\nAfter.\n\n- [ ] Renew A (2027-04-28) [[Daily/2027-01-01]]\n`;
  const result = changed(file);
  expect(result.text).toBe(
    file.replace(
      "Existing task\n",
      "Existing task\n- [ ] Renew A (2027-04-28) [[Daily/2027-03-28]]\n",
    ),
  );
  expect(result.added[0]?.line).toBe(6);
});

test.each(["", "\n# After\n", "# After\n"])(
  "a new list has one blank line on each side: %j",
  (tail) => {
    const file = table(["A | 2027-04-28"]);
    const result = changed(file + tail);
    expect(result.text).toBe(
      `${file}\n- [ ] Renew A (2027-04-28) [[Daily/2027-03-28]]\n${tail ? "\n# After\n" : ""}`,
    );
  },
);

test("CRLF and mixed endings keep untouched bytes and take the neighbouring ending", () => {
  const body = table(["A | 2027-04-28"]).replaceAll("\n", "\r\n");
  const file = `Before.\n\n${body}\r\nAfter.\n`;
  const result = changed(file);
  expect(result.text).toBe(
    `Before.\n\n${body}\r\n- [ ] Renew A (2027-04-28) [[Daily/2027-03-28]]\r\n\r\nAfter.\n`,
  );
});

test.each(["2027-03-28", "2027-04-01"])(
  "daily note %s omits an earlier or equal reminder link",
  (ownDay) => {
    const result = changed(table(["A | 2027-04-28"]), { ownDay });
    expect(result.text).toContain("- [ ] Renew A (2027-04-28)\n");
    expect(result.text).not.toContain("[[Daily/");
    expect(result.added[0]?.day).toBe(ownDay);
  },
);

test("one row adds only that reminder and returns its existing line next time", () => {
  const file = table(["A | 2027-04-28", "B | 2027-05-01"]);
  const first = changed(file, { row: 2, column: " renewal DATE " });
  expect(first.added).toEqual([{ row: 2, line: 6, day: "2027-04-01" }]);
  const again = changed(first.text, { row: 2 });
  expect(again).toMatchObject({ added: [], skipped: [{ row: 2, line: 6 }], existing: 6 });
  expect(plan(table(["A | 2026-11-15"]), { row: 1 })).toEqual({ refused: "That date has passed." });
});

test("non-date columns are refused; empty and unreadable dates are left out or refused for one row", () => {
  const file = table([
    "A | 2027-01-01",
    "B | 2027-02-01",
    "C | 2027-03-01",
    "D | 2027-04-01",
    "E | unreadable",
    "F | ",
  ]);
  expect(plan(file, { column: 1 })).toEqual({ refused: "That is not a date column." });
  expect(changed(file).added).toHaveLength(4);
  expect(plan(file, { row: 5 })).toHaveProperty("refused");
  expect(plan(file, { row: 6 })).toHaveProperty("refused");
  expect(plan(file, { row: 7 })).toHaveProperty("refused");
});

test.each(["bad", "-1m", "1.5m", "99999999999999999999m"])(
  "invalid lead time %s is refused",
  (before) => {
    expect(plan(table(["A | 2027-04-28"]), { before })).toHaveProperty("refused");
  },
);

test("dates use the column reader's English, Chinese, date-time and range forms", () => {
  const dates = ["28 April 2027", "2027年4月28日", "2027-04-28T09:00", "2027-04-28 → 2027-04-30"];
  const result = changed(table(dates.map((date, i) => `Item ${i} | ${date}`)));
  expect(result.added.map((r) => r.day)).toEqual(dates.map(() => "2027-03-28"));
  for (const [i, date] of dates.entries())
    expect(result.text).toContain(`Renew Item ${i} (${date})`);
});

test("the date's written form is part of identity, and another table's list does not count", () => {
  const first = changed(table(["A | 2027.04.28"]));
  expect(changed(first.text.replace("| 2027.04.28 |", "| 2027-04-28 |")).added).toHaveLength(1);
  const second = changed(`${table(["A | 2027.04.28"])}\n## Another table\n\n${first.text}`);
  expect(second.added).toHaveLength(1);
});

test("a table at EOF without a final break gets a separate task list", () => {
  const file = table(["A | 2027-04-28"]).trimEnd();
  expect(changed(file).text).toBe(`${file}\n\n- [ ] Renew A (2027-04-28) [[Daily/2027-03-28]]\n`);
});

test("a later reminder in a daily note keeps its link", () => {
  expect(changed(table(["A | 2027-04-28"]), { ownDay: today }).text).toContain(
    "[[Daily/2027-03-28]]",
  );
});

test("an indented line under a task in the list is part of it: new reminders go after it, never between (review)", () => {
  const file = `${table(["A | 2027.04.28", "B | 2027.05.28"])}\n- [ ] Renew A (2027.04.28) [[Daily/2027-03-28]]\n  - posted the form\n\nAfter.\n`;
  const result = changed(file);
  expect(result.text).toBe(
    file.replace(
      "  - posted the form\n",
      "  - posted the form\n- [ ] Renew B (2027.05.28) [[Daily/2027-04-28]]\n",
    ),
  );
  expect(result.added).toEqual([{ row: 2, line: 8, day: "2027-04-28" }]);
});

test("a reminder given a time, a notice or an anchor still counts as the row's (review)", () => {
  for (const line of [
    "- [ ] 09:00 Renew A (2027.04.28) [[Daily/2027-03-28]]",
    "- [ ] Renew A (2027.04.28) [[Daily/2027-03-28]] (@2027-03-27 09:00)",
    "- [x] Renew A (2027.04.28) [[Daily/2027-03-28]] ^abc1",
  ]) {
    const result = plan(`${table(["A | 2027.04.28"])}\n${line}\n`);
    if ("refused" in result) throw new Error(result.refused);
    expect(result.added).toEqual([]);
    expect(result.skipped).toEqual([{ row: 1, line: 5 }]);
  }
});

test("a table in a quote or a list item is refused, so nothing breaks it open (review)", () => {
  const quoted = "> | Name | Renewal date |\n> | --- | --- |\n> | A | 2027.04.28 |\n>\n> Tail\n";
  const t = tableAt(quoted, 0);
  if (t)
    expect(tables.remindPlan(quoted, t, { column: 2, today })).toEqual({
      refused: "Reminders go under a table at the top level of the note.",
    });
  const listed = "- Item\n\n  | Name | Renewal date |\n  | --- | --- |\n  | A | 2027.04.28 |\n";
  const l = tableAt(listed, listed.indexOf("  | Name"));
  if (l)
    expect(tables.remindPlan(listed, l, { column: 2, today })).toEqual({
      refused: "Reminders go under a table at the top level of the note.",
    });
  expect(t ?? l).toBeTruthy();
});

test("a blank line then an indented line still belongs to the task above; an indented task in a code block is not a reminder; a bracket inside a name stays (Codex recheck)", () => {
  const spaced = `${table(["A | 2027.04.28", "B | 2027.05.28"])}\n- [ ] Renew A (2027.04.28) [[Daily/2027-03-28]]\n\n  explanation\n\nAfter.\n`;
  expect(changed(spaced).text).toBe(
    spaced.replace(
      "  explanation\n",
      "  explanation\n- [ ] Renew B (2027.05.28) [[Daily/2027-04-28]]\n",
    ),
  );
  const coded = `${table(["A | 2027.04.28"])}\n- [ ] Other\n  \`\`\`\n  - [ ] Renew A (2027.04.28)\n  \`\`\`\n`;
  expect(changed(coded).added.map((a) => a.row)).toEqual([1]);
  const named = table(["A (@2027-01-01) | 2027.04.28"]);
  const once = changed(named);
  expect(once.added).toHaveLength(1);
  expect(changed(once.text).added).toEqual([]);
});
