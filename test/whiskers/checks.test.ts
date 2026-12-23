import { existsSync, readdirSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { describe, expect, test } from "vitest";
import { CHECKS, QUICK_CAP_MINUTES, quickFor } from "./checks.ts";

const ROOT = join(import.meta.dirname, "../..");

function testsUnder(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = join(dir, e.name);
    if (e.isDirectory()) return testsUnder(p);
    // checks.ts lists paths with "/"; on Windows relative() uses backslashes.
    return e.name.endsWith(".test.ts") ? [relative(ROOT, p).split(sep).join("/")] : [];
  });
}

describe("Whiskers' list of checks (test/whiskers/checks.ts)", () => {
  test("every check under test/whiskers/ is listed, and every listed check exists", () => {
    const listed = new Set(CHECKS.map((c) => c.path));
    for (const t of testsUnder(join(ROOT, "test/whiskers")))
      expect(listed.has(t), `${t} is not in checks.ts`).toBe(true);
    for (const c of CHECKS) expect(existsSync(join(ROOT, c.path)), c.path).toBe(true);
  });

  test("a merge that touches every quick area stays within the cap", () => {
    const all = quickFor(CHECKS.flatMap((c) => c.quick));
    // Tenths of a minute, summed whole: 0.1 added in floats overshoots (20.000000000000007).
    const minutes = all.reduce((n, c) => n + Math.round(c.minutes * 10), 0) / 10;
    expect(minutes).toBeLessThanOrEqual(QUICK_CAP_MINUTES);
  });

  test("the rules no check covers yet are printed", () => {
    const covered = new Set(CHECKS.flatMap((c) => c.rules));
    const gaps = Array.from({ length: 17 }, (_, i) => i + 1).filter((r) => !covered.has(r));
    // Not a failure: the plan's map says which parts close each gap and when.
    console.log(`Whiskers: rules no listed check covers yet: ${gaps.join(", ") || "none"}`);
    expect(gaps.every((r) => r >= 1 && r <= 17)).toBe(true);
  });
});
