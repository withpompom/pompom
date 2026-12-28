import { createElement, useState } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, test, vi } from "vitest";
import { DoZone, laterDayLabel, laterDayParts, metaOf, overdueParts, sourceOf } from "./DoZone.tsx";

vi.mock("react", async (load) => {
  const react = await load<typeof import("react")>();
  return { ...react, useState: vi.fn(react.useState) };
});

test("Schedule and Coming up say the time once, including the tick box's label", () => {
  const date = "2026-12-14";
  const task = { path: "Plans.md", hash: "abc", done: false, day: date };
  // Give the card its first list as if today had just answered.
  vi.mocked(useState).mockReturnValueOnce([
    {
      date,
      missed: [],
      overdue: [],
      timed: [
        {
          ...task,
          line: 1,
          time: "14:00",
          text: "!Call at 2pm Daily/2026-12-14",
          withoutTime: "!Call Daily/2026-12-14",
        },
        { ...task, line: 2, time: "09:00", text: "9:00 Leave", withoutTime: "Leave" },
        { ...task, line: 3, time: "15:00", text: "Return by 15:00" },
      ],
      ahead: [
        {
          ...task,
          line: 4,
          day: "2026-12-15",
          time: "20:00",
          text: "晚上8:00开会",
          withoutTime: "开会",
        },
      ],
      today: [{ ...task, line: 5, text: "Read at noon", withoutTime: "Read" }],
    },
    vi.fn(),
  ]);
  const html = renderToStaticMarkup(createElement(DoZone, { date, version: 1 }));
  expect(html).toContain('aria-label="Done: Call 14:00"');
  expect(html).toContain('aria-label="Done: Leave 09:00"');
  expect(html).toContain('aria-label="Done: Return by 15:00"');
  expect(html).toContain('class="do-time" aria-hidden="true">14:00</span>');
  expect(html).toContain(">Call</a>");
  expect(html).toContain(">Leave</a>");
  expect(html).toContain(">Read at noon</a>");
  expect(html).toContain('>开会</a><span class="do-meta">Tue 15 Dec 20:00</span>');
});

test("an overdue task in its own day's note says the day once (1 November 2026)", () => {
  const t = { path: "Daily/2026-10-31.md", day: "2026-10-31" };
  expect(metaOf(t, true, "Daily/2026-11-01.md")).toBe("Sat 31 Oct");
  // Dated in another note: the day, then where it is.
  expect(metaOf({ path: "Daily/2026-10-30.md", day: "2026-10-31" }, true, "x.md")).toBe(
    "Sat 31 Oct · Fri 30 Oct",
  );
  expect(metaOf({ path: "Plans.md", day: "2026-10-31" }, true, "x.md")).toBe("Sat 31 Oct · Plans");
  expect(metaOf(t, false, "Daily/2026-11-01.md")).toBe("Sat 31 Oct");
  expect(metaOf(t, true, "Daily/2026-10-31.md")).toBe("Sat 31 Oct");
});

test("Later says where a task was written, the full words as its tooltip (17 Nov 2026)", () => {
  expect(sourceOf({ path: "Daily/2026-10-29.md" }, "x.md")).toEqual({
    short: "Thu 29 Oct's note",
    full: "Written in Thu 29 Oct's note",
  });
  expect(sourceOf({ path: "Projects/Plans.md" }, "x.md")).toEqual({
    short: "Plans",
    full: "Written in Projects/Plans",
  });
  expect(sourceOf({ path: "Plans.md" }, "Plans.md")).toBeUndefined();
});

test("a Later day names its count, and shows none for one task (28 November 2026)", () => {
  expect(laterDayLabel("2026-12-01", 1)).toBe("Tue 1 Dec");
  expect(laterDayLabel("2026-12-01", 3)).toBe("Tue 1 Dec · 3 tasks");
});

test("a Later day's count keeps its K1 marker, and stays out of the date (bug hunt r8, 4 December 2026)", () => {
  expect(laterDayParts("2026-12-01", 1)).toEqual({ date: "Tue 1 Dec" });
  expect(laterDayParts("2026-12-01", 3)).toEqual({ date: "Tue 1 Dec", count: "3 tasks" });
});

test("the overdue fold names tasks and table dates apart, never dates as tasks (bug hunt r8, 4 December 2026)", () => {
  const label = (tasks: number, dates: number) => {
    const p = overdueParts(tasks, dates);
    return [p.tasks, p.dates].filter(Boolean).join(", ");
  };
  expect(label(1, 1)).toBe("1 overdue task, 1 overdue date");
  expect(label(2, 3)).toBe("2 overdue tasks, 3 overdue dates");
  expect(label(1, 0)).toBe("1 overdue task");
  expect(label(0, 2)).toBe("2 overdue dates");
  expect(label(0, 0)).toBe("");
});
