// Whiskers' one command (docs/hand-checks-plan.md, Whiskers): `pnpm whiskers` runs the quick mode,
// the checks whose areas this branch changed against main, as on a merge; `pnpm whiskers --full`
// runs every check, the block matrix in WebKit too, as nightly; `pnpm whiskers <part>` runs one
// part alone (a folder under test/whiskers/, or words from a listed check's path). Each run writes
// one JSON report: each check passed, failed, or not run and why. Run from a checkout with
// dependencies installed; no private runner is needed.
import { execFileSync, spawnSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CHECKS, type Check, QUICK_CAP_MINUTES, quickFor } from "../test/whiskers/checks.ts";
import { guardMacQueue } from "./test-queue-guard.mjs";

// The shared test computer requires a place in the queue.
guardMacQueue([]);

const ROOT = join(import.meta.dirname, "..");
const arg = process.argv[2];
const full = arg === "--full";

function changedPaths(): string[] {
  const git = (...a: string[]) => execFileSync("git", a, { cwd: ROOT, encoding: "utf8" });
  const base = git("merge-base", "main", "HEAD").trim();
  const names = `${git("diff", "--name-only", base)}\n${git("ls-files", "--others", "--exclude-standard")}`;
  return names.split("\n").filter(Boolean);
}

const runs: { check: Check; engine: "chromium" | "webkit" }[] = [];
if (full) {
  for (const check of CHECKS.filter((c) => c.full)) {
    runs.push({ check, engine: "chromium" });
    if (check.path.startsWith("test/whiskers/blocks/matrix"))
      runs.push({ check, engine: "webkit" });
  }
} else if (arg) {
  for (const check of CHECKS.filter((c) => c.path.includes(arg)))
    runs.push({ check, engine: "chromium" });
  if (!runs.length) {
    console.error(`No listed check matches "${arg}" (test/whiskers/checks.ts).`);
    process.exit(2);
  }
} else {
  const picked = quickFor(changedPaths());
  const minutes = picked.reduce((n, c) => n + c.minutes, 0);
  // The cap is a rule (docs/hand-checks-plan.md): past it, a slice moves to nightly before merging.
  if (minutes > QUICK_CAP_MINUTES) {
    console.error(
      `Whiskers: the quick mode's ${minutes} minutes pass the ${QUICK_CAP_MINUTES}-minute cap: move a slice to nightly in test/whiskers/checks.ts.`,
    );
    process.exit(2);
  }
  for (const check of picked) runs.push({ check, engine: "chromium" });
}

const report: { mode: string; at: string; build?: string; checks: object[] } = {
  mode: full ? "full" : arg ? `part ${arg}` : "quick",
  at: new Date().toISOString(),
  checks: [],
};
const out =
  process.env.WHISKERS_REPORT ?? join(tmpdir(), `whiskers-${report.at.replace(/[:.]/g, "")}.json`);
// The web app is built once, for every browser check of the run; a failed build is reported.
if (runs.length) {
  const b = spawnSync("pnpm", ["--filter", "@pompom/web", "build"], {
    cwd: ROOT,
    stdio: "inherit",
  });
  if (b.status !== 0) {
    report.build = "failed";
    writeFileSync(out, `${JSON.stringify(report, null, 2)}\n`);
    console.error(`Whiskers: the web app did not build; nothing was run. Report: ${out}`);
    process.exit(1);
  }
}
const notRun = CHECKS.filter((c) => !runs.some((r) => r.check === c));
let failed = 0;
for (const { check, engine } of runs) {
  const started = Date.now();
  const r = spawnSync("pnpm", ["exec", "vitest", "run", check.path], {
    cwd: ROOT,
    stdio: "inherit",
    // Each check runs alone on the machine: a speed budget is held to its own number only here
    // (POMPOM_WHISKERS_ALONE), never in a loaded suite (Desk, 3 December 2026).
    env: {
      ...process.env,
      POMPOM_WHISKERS_BUILT: "1",
      POMPOM_WHISKERS_ALONE: "1",
      POMPOM_ENGINE: engine,
    },
  });
  const passed = r.status === 0;
  if (!passed) failed++;
  report.checks.push({
    name: check.name,
    path: check.path,
    owner: check.owner,
    engine,
    result: passed ? "passed" : "failed",
    minutes: Math.round((Date.now() - started) / 600) / 100,
  });
}
for (const check of notRun)
  report.checks.push({
    name: check.name,
    path: check.path,
    owner: check.owner,
    result: "not run",
    why: full
      ? "not in the full mode"
      : arg
        ? "not this part"
        : check.quick.length
          ? "its areas did not change"
          : "nightly only",
  });
writeFileSync(out, `${JSON.stringify(report, null, 2)}\n`);
console.log(
  `Whiskers ${report.mode}: ${runs.length - failed} passed, ${failed} failed, ${notRun.length} not run. Report: ${out}`,
);
process.exit(failed ? 1 : 0);
