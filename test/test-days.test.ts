// A test's days are calendar days: no test builds a Date from the real clock plus or minus a
// number of 24-hour days, since the day before a clock change is 23 or 25 hours long and the day
// so made is wrong for an hour (12 editing tests, found by running the tests on another day,
// d-test-dates, 1 December 2026). Use a fixed clock, or a date moved with setDate.
import { readdirSync, readFileSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { describe, expect, it } from "vitest";

const root = join(import.meta.dirname, "..");
// A UTC time written into a file a script reads, not a day.
// test/preview-packages.test.ts: an expiry time 30 days on, an instant in UTC, never read as a day.
const known = new Set(["test/cloud-runner.test.ts", "test/preview-packages.test.ts"]);
const dayFromNow =
  /new Date\(\s*Date\.now\(\)\s*[-+]\s*([\d_]+\s*\*\s*)?(24\s*\*\s*3_?600_?000|86_?400_?000|864e5|24\s*\*\s*60\s*\*\s*60\s*\*\s*1000|DAY)\s*\)/;

function* tests(dir: string): Generator<string> {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    if (e.name === "node_modules" || e.name === "dist" || e.name.startsWith(".")) continue;
    const path = join(dir, e.name);
    if (e.isDirectory()) yield* tests(path);
    else if (/\.test\.tsx?$/.test(e.name)) yield path;
  }
}

describe("a test's days are calendar days", () => {
  it("no test makes a day from the real clock and 24-hour days", () => {
    const found: string[] = [];
    for (const top of ["test", "packages", "apps"])
      for (const path of tests(join(root, top))) {
        // With forward slashes on every system, as the known list is written (Windows read
        // test\preview-packages.test.ts, not known: the Windows lane, 2 December 2026).
        const rel = relative(root, path).split(sep).join("/");
        if (!known.has(rel) && dayFromNow.test(readFileSync(path, "utf8"))) found.push(rel);
      }
    expect(found, "use a fixed clock, or setDate on a Date of now").toEqual([]);
  });
});
