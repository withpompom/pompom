// The harness's one build per vitest run (build-once.ts): a live builder is waited for however long
// it takes, a dead one's lock is taken over, a failed build fails the others at once, and an
// earlier run's mark under the same pid does not skip a build after an edit (Stream A's review of
// 1e18a769a, 23 November 2026: without readFileSync the 5-second grace took over live builders).
import { type ChildProcess, spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { buildOnce, PID_GRACE_MS } from "./build-once.ts";

let dir: string;
let holder: ChildProcess | undefined;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "pompom-build-once-"));
});
afterEach(() => {
  holder?.kill();
  holder = undefined;
  rmSync(dir, { recursive: true, force: true });
});

/** A lock taken `ago` ms back by `pid`. */
function lockHeldBy(pid: number, ago: number): void {
  const building = join(dir, "building-run");
  mkdirSync(building);
  writeFileSync(join(building, "pid"), String(pid));
  const then = new Date(Date.now() - ago);
  utimesSync(building, then, then);
}

describe("the Whiskers harness builds the web app once per run", () => {
  test("files after the first wait for its build and do not build again", () => {
    let builds = 0;
    const once = () =>
      buildOnce({ dir, run: "run", newest: 0, build: () => builds++, waitMs: 1_000 });
    once();
    once();
    once();
    expect(builds).toBe(1);
  });

  test("a lock held by a live process past the grace period is waited for, never taken over", () => {
    holder = spawn("node", ["-e", "setTimeout(() => {}, 20000)"], { stdio: "ignore" });
    lockHeldBy(holder.pid as number, PID_GRACE_MS + 5_000);
    let builds = 0;
    expect(() =>
      buildOnce({ dir, run: "run", newest: 0, build: () => builds++, waitMs: 1_500 }),
    ).toThrow(/waited/);
    expect(builds).toBe(0);
  });

  test("a lock left by a process that has gone is taken over", async () => {
    const gone = spawn("node", ["-e", "0"], { stdio: "ignore" });
    await new Promise((r) => gone.on("exit", r));
    lockHeldBy(gone.pid as number, 1_000);
    let builds = 0;
    buildOnce({ dir, run: "run", newest: 0, build: () => builds++, waitMs: 1_000 });
    expect(builds).toBe(1);
  });

  test("a failed build fails the files after it at once, with its error", () => {
    const fail = () =>
      buildOnce({
        dir,
        run: "run",
        newest: 0,
        build: () => {
          throw new Error("vite: cannot resolve ./missing.ts");
        },
        waitMs: 60_000,
      });
    expect(fail).toThrow(/missing\.ts/);
    const t0 = Date.now();
    expect(fail).toThrow(/failed in another test file: vite: cannot resolve/);
    expect(Date.now() - t0).toBeLessThan(1_000);
  });

  test("an earlier run's mark under the same pid does not skip a build after an edit", () => {
    let builds = 0;
    buildOnce({ dir, run: "run", newest: 0, build: () => builds++, waitMs: 1_000 });
    buildOnce({
      dir,
      run: "run",
      newest: Date.now() + 1_000,
      build: () => builds++,
      waitMs: 1_000,
    });
    expect(builds).toBe(2);
  });
});
