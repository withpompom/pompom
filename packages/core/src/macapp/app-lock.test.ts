// The app's build lock (macapp/app.ts withAppLock): a lock whose process has gone is taken over,
// but never one another waiter has just taken over in the meantime.
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { appPaths, builtLauncher, launcherInApp, withAppLock } from "./app.ts";

/** A process id that is not running: a child that has ended. */
const GONE = 2 ** 22 - 3;

describe("the app's build lock", () => {
  let machine: string;
  beforeEach(() => {
    machine = mkdtempSync(join(tmpdir(), "pompom-lock-"));
  });
  afterEach(() => rmSync(machine, { recursive: true, force: true }));

  it("takes over a lock whose process has gone", async () => {
    const p = appPaths(machine);
    mkdirSync(p.lock);
    writeFileSync(join(p.lock, "pid"), String(GONE));
    expect(await withAppLock(p, async () => "built")).toBe("built");
  });

  it("never removes a lock another waiter took over after it was judged stale", async () => {
    const p = appPaths(machine);
    mkdirSync(p.lock);
    writeFileSync(join(p.lock, "pid"), String(GONE));
    let ran = false;
    await expect(
      withAppLock(
        p,
        async () => {
          ran = true;
        },
        {
          waitMs: 500,
          // Between this waiter's judgement and its takeover, another took the lock over: a live
          // owner now (this test's own process).
          beforeTakeover: () => {
            rmSync(p.lock, { recursive: true });
            mkdirSync(p.lock);
            writeFileSync(join(p.lock, "pid"), String(process.pid));
          },
        },
      ),
    ).rejects.toThrow("Another build of the Pompom app is under way.");
    expect(ran).toBe(false);
    expect(readFileSync(join(p.lock, "pid"), "utf8")).toBe(String(process.pid));
  });

  it("never takes the takeover guard from a live waiter, however long it has held it", async () => {
    const p = appPaths(machine);
    mkdirSync(p.lock);
    writeFileSync(join(p.lock, "pid"), String(GONE));
    // A waiter paused inside the guard for minutes (this test's own, live process).
    const guard = `${p.lock}.takeover`;
    mkdirSync(guard);
    writeFileSync(join(guard, "pid"), String(process.pid));
    const old = new Date(Date.now() - 10 * 60_000);
    utimesSync(guard, old, old);
    let ran = false;
    await expect(
      withAppLock(
        p,
        async () => {
          ran = true;
        },
        { waitMs: 500 },
      ),
    ).rejects.toThrow();
    expect(ran).toBe(false);
    expect(readFileSync(join(guard, "pid"), "utf8")).toBe(String(process.pid));
  });
});

describe("the launcher the login service names (Login Items, finding 3)", () => {
  let machine: string;
  beforeEach(() => {
    machine = mkdtempSync(join(tmpdir(), "pompom-launcher-"));
  });
  afterEach(() => rmSync(machine, { recursive: true, force: true }));

  it("is the app's launcher by its own path once built, never the bin link (shown as pompom-launcher)", () => {
    const p = appPaths(machine);
    expect(builtLauncher(p)).toBeUndefined();
    mkdirSync(join(p.launcher, ".."), { recursive: true });
    writeFileSync(p.launcher, "");
    expect(builtLauncher(p)).toBe(p.launcher);
    expect(builtLauncher(p)).not.toBe(p.oldLauncher);
  });

  it("reads an app from the next version, its program named Pompom, rightly (taken a release ahead)", () => {
    const p = appPaths(machine);
    const macos = join(p.launcher, "..");
    mkdirSync(macos, { recursive: true });
    mkdirSync(join(machine, "bin"));
    const named = join(macos, "Pompom");
    expect(launcherInApp(named, p)).toBe("no");
    writeFileSync(named, "");
    symlinkSync("Pompom", p.launcher);
    expect(launcherInApp(named, p)).toBe("named");
    expect(launcherInApp(p.launcher, p)).toBe("named");
    symlinkSync(named, p.oldLauncher);
    expect(launcherInApp(p.oldLauncher, p)).toBe("linked");
  });
});
