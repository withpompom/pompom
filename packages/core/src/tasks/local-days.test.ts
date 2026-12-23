// A day Pompom writes or shows for a moment is the user's own day (dayOn), never the moment's
// UTC date: before 08:00 in Shanghai, or before 01:00 in a London summer, the UTC date is still
// yesterday. Found by running the tests on another day (d-test-dates, 1 December 2026): a page
// clipped then said it was clipped the day before. This is the check for the whole kind: every
// `toISOString().slice(0, 10)` in Pompom's code is one of the known ones below, each a day that is
// already UTC (made by Date.UTC or from YYYY-MM-DD), or a day a person never sees.
import { readdirSync, readFileSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { describe, expect, it } from "vitest";

const root = join(import.meta.dirname, "..", "..", "..", "..");
// Each file's count of UTC dates and why they are right: a new one, even in a listed file, fails,
// and so does a count that fell (update the list).
const known: Record<string, [number, string]> = {
  "apps/web/src/live/agentProperties.ts": [1, "a YAML date, parsed as UTC midnight"],
  "packages/core/src/markdown/parse.ts": [1, "a YAML date, parsed as UTC midnight"],
  "packages/core/src/commands/when-command.ts": [1, "checks YYYY-MM-DD made at UTC noon"],
  "packages/core/src/filing/plan.ts": [1, "addDays, from Date.UTC"],
  "packages/core/src/tables/coming.ts": [1, "from YYYY-MM-DD at UTC midnight"],
  "packages/core/src/tables/remind.ts": [1, "from YYYY-MM-DD at UTC midnight"],
  "packages/core/src/tasks/clock.ts": [1, "the next day, from Date.UTC"],
  "packages/core/src/tasks/repeat-line.ts": [2, "from YYYY-MM-DD at UTC midnight"],
  "packages/core/src/tasks/repeat.ts": [2, "days counted from the UTC epoch"],
  "packages/core/src/tasks/task-writes.ts": [1, "nextDay, from Date.UTC"],
  "packages/core/src/search/day-query.ts": [1, "calendarDay, from Date.UTC"],
  "packages/core/src/https/setup.ts": [1, "a count of set-up offers per day, never shown"],
  "packages/core/src/migrate/apply.ts": [1, "part of a record's id, never read as a day"],
  "packages/core/src/outbound/log.ts": [1, "groups the outbound log in UTC, as the log is written"],
  "packages/core/src/write/write-child.ts": [1, "a test's child process"],
};

function* sources(dir: string): Generator<string> {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    if (e.name === "node_modules" || e.name === "dist") continue;
    const path = join(dir, e.name);
    if (e.isDirectory()) yield* sources(path);
    else if (/\.tsx?$/.test(e.name) && !/\.test\.tsx?$/.test(e.name)) yield path;
  }
}

describe("a person's day is their own, not UTC's", () => {
  it("every UTC date taken from a moment is a known one that is already UTC or never shown", () => {
    const found = new Map<string, number>();
    for (const top of [
      "packages/core/src",
      "packages/server/src",
      "packages/ai/src",
      "apps/web/src",
      "apps/cli/src",
    ]) {
      for (const path of sources(join(root, top))) {
        // Also across lines, as Biome wraps a long chain, and by substring, toJSON or split.
        const n = readFileSync(path, "utf8").match(
          /(toISOString|toJSON)\(\)\s*\.(slice|substring)\(0,\s*10\)|toISOString\(\)\s*\.split\(["']T["']\)/g,
        )?.length;
        // Keyed the same on every system: Windows gives backslashes (its lane, 1 December 2026).
        if (n) found.set(relative(root, path).split(sep).join("/"), n);
      }
    }
    const listed = Object.fromEntries(Object.entries(known).map(([p, [n]]) => [p, n]));
    expect(
      Object.fromEntries(found),
      "use dayOn (tasks/task-writes.ts) for a day a person sees",
    ).toEqual(listed);
  });

  // Setting TZ while running works because Node resets its zone when TZ is set and the suite runs
  // in forks (a thread's process.env is its own copy); the UTC check first makes sure the zone
  // really moved, so the test cannot pass for nothing.
  it("dayOn is the day where the user is: 07:30 on 1 January in Shanghai, 00:30 on 1 June in London", async () => {
    const zone = process.env.TZ;
    const { dayOn } = await import("./task-writes.ts");
    try {
      process.env.TZ = "UTC";
      expect(dayOn(Date.parse("2026-12-31T23:30:00Z"))).toBe("2026-12-31");
      process.env.TZ = "Asia/Shanghai";
      expect(dayOn(Date.parse("2026-12-31T23:30:00Z"))).toBe("2027-01-01");
      // The user's own case: 00:30 British Summer Time is still the day before in UTC.
      process.env.TZ = "Europe/London";
      expect(dayOn(Date.parse("2027-05-31T23:30:00Z"))).toBe("2027-06-01");
    } finally {
      if (zone === undefined) delete process.env.TZ;
      else process.env.TZ = zone;
    }
  });
});
