// The harness for running tests on another day (scripts/test-on-day.sh, test/clock-shift.mjs and
// test/clock-shift-bin/date): Node, the processes it starts and the shell's date all see one
// shifted clock, which runs on from the time given; Dates made elsewhere are still Dates.
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const script = join(import.meta.dirname, "..", "scripts", "test-on-day.sh");
const onDay = (day: string, zone: string, ...command: string[]) =>
  onDayWith({}, day, zone, ...command);
const onDayWith = (extra: NodeJS.ProcessEnv, day: string, zone: string, ...command: string[]) => {
  const env = { ...process.env, ...extra };
  for (const k of ["POMPOM_TEST_NOW", "POMPOM_TEST_NOW_AT", "POMPOM_TEST_OFFSET_S"]) delete env[k];
  const r = spawnSync("bash", [script, day, zone, "--", ...command], { encoding: "utf8", env });
  expect(r.status, r.stderr).toBe(0);
  return r.stdout.trim().split("\n");
};

// Not inside a run already on another day: the harness shifts from the real clock, and its own
// checks are for ordinary runs (the year-end lane read the nested runs' times as real, 1 December).
describe.skipIf(process.platform === "win32" || !!process.env.POMPOM_TEST_NOW)(
  "tests on another day",
  () => {
    it("Node, its child processes and the shell's date share the shifted clock, which runs on", () => {
      const [node, child, shell] = onDay(
        "2026-12-31T23:59:59",
        "Europe/London",
        "bash",
        "-c",
        `node -e 'setTimeout(() => console.log(new Date().toISOString()), 1200)'
       node -e 'require("child_process").execFileSync("node", ["-p", "new Date().getFullYear()"], { stdio: "inherit" })'
       sleep 1; date -u +%Y-%m-%d`,
      );
      // 1.2 seconds later the year has turned. The shell's date works in whole seconds (up to one
      // off), so it looks a second later still (it read 31 December once, 1 December 2026).
      expect(node).toMatch(/^2027-01-01T00:00:0/);
      expect(child).toBe("2027");
      expect(shell).toBe("2027-01-01");
    });

    it("keeps the time zone's clock change, Date's own behaviour and a Date made by Node itself", () => {
      const [kinds, summerOffset] = onDay(
        "2027-03-28T00:59:59",
        "Europe/London",
        "node",
        "-e",
        `setTimeout(() => console.log(new Date().getTimezoneOffset()), 1200);
       const fs = require("node:fs");
       class Later extends Date {}
       console.log([
         new Date() instanceof Date, fs.statSync(".").mtime instanceof Date,
         typeof Date(), new Later().getFullYear(), new Date(0).getTime(),
         Date.UTC(2027, 0, 1) === Date.parse("2027-01-01T00:00:00Z"),
       ].join(" "));`,
      );
      expect(kinds).toBe("true true string 2027 0 true");
      expect(summerOffset).toBe("-60");
    });

    it("gives a browser's pages the same day and time zone (the review's first finding: none were)", () => {
      const pages = onDay(
        "2027-01-01T07:00:00",
        "Asia/Shanghai",
        "pnpm",
        "exec",
        "tsx",
        join(import.meta.dirname, "clock-shift-page-probe.ts"),
      );
      // 7 in the morning in Shanghai is still the last day of 2026 in UTC, for browser.newPage's
      // page and a context's page alike, within seconds of Node's own shifted clock (a page shifted
      // twice was a month ahead: the year-end lane's Today tests, 1 December 2026).
      expect(pages).toHaveLength(2);
      for (const line of pages) {
        expect(line).toMatch(/^2026-12-31T23:00:\S+ 2026-12-31T23:00:0\d\.\d+Z -480 true Date$/);
        const [node, page] = line.split(" ").map((t) => Date.parse(t));
        expect(Math.abs(page - node)).toBeLessThan(5000);
      }
    }, 60_000);

    it("shifts a page once in a Vitest run too, made by browser.newPage or by a context (a page shifted twice was a month ahead: the year-end lane's Today tests, 1 December 2026)", () => {
      const out = join(mkdtempSync(join(tmpdir(), "clock-probe-")), "pages.txt");
      onDayWith(
        { POMPOM_PROBE_OUT: out },
        "2026-12-31T23:30:00",
        "Europe/London",
        "pnpm",
        "exec",
        "vitest",
        "run",
        join(import.meta.dirname, "clock-shift-pages.probe.test.ts"),
      );
      const lines = readFileSync(out, "utf8").trim().split("\n");
      expect(lines).toHaveLength(2);
      for (const line of lines) {
        const [node, page] = line.split(" ").map((t) => Date.parse(t));
        expect(new Date(node).toISOString()).toMatch(/^2026-12-31T23:3/);
        expect(Math.abs(page - node), line).toBeLessThan(5000);
      }
    }, 120_000);
  },
);
