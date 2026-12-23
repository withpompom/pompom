import { mkdirSync, mkdtempSync, realpathSync, symlinkSync } from "node:fs";
import { tmpdir, userInfo } from "node:os";
import { basename, dirname, join, posix } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  appPresent,
  lockAppConfig,
  refuseRealAppSettingsInTests,
} from "../commands/app-config-file.ts";
import { machineDir } from "../commands/config.ts";
import { grantsDir, readGrant } from "../privacy/grants.ts";
import { cacheDirFor } from "../search/cache.ts";
import { hostDefaultSettingsDir } from "./machine-dir.ts";
import { platform } from "./platform.ts";
import {
  insideRealHome,
  refuseRealHomeInTests,
  refuseRealPathInTests,
  startingEnv,
  TestIsolationError,
  underTests,
} from "./test-guard.ts";

// A test that deleted POMPOM_GRANTS_DIR sent later grants to this Mac's real grants folder (the
// doctor's test, 3 December 2026: the sample vault's real grant rewritten 710 times).
const names = ["POMPOM_HOME", "POMPOM_CACHE", "POMPOM_GRANTS_DIR"] as const;
const saved = Object.fromEntries(names.map((n) => [n, process.env[n]]));

describe("under the test runner, this account's real folders are never reached", () => {
  afterEach(() => {
    for (const n of names) {
      const v = saved[n];
      if (v === undefined) delete process.env[n];
      else process.env[n] = v;
    }
  });

  it("the machine folder, when POMPOM_HOME is gone", () => {
    delete process.env.POMPOM_HOME;
    expect(() => machineDir()).toThrow(/real machine folder: POMPOM_HOME is not set/);
  });

  it("a vault's cache, when POMPOM_CACHE is gone", () => {
    delete process.env.POMPOM_CACHE;
    expect(() => cacheDirFor("/some/vault")).toThrow(/real cache folder: POMPOM_CACHE/);
  });

  it("the grants, when POMPOM_GRANTS_DIR is gone", () => {
    delete process.env.POMPOM_GRANTS_DIR;
    expect(() => grantsDir()).toThrow(/real grants folder: POMPOM_GRANTS_DIR/);
  });

  it("a connected app's lock, when HOME is the account's own", () => {
    // Refused before the real app's settings are even read. HOME is set here, not assumed: the
    // export check's unit stage runs under a throwaway one.
    // USERPROFILE is what Windows reads for it.
    const was = { HOME: process.env.HOME, USERPROFILE: process.env.USERPROFILE };
    process.env.HOME = process.env.USERPROFILE = userInfo().homedir;
    try {
      expect(() => lockAppConfig("claude-desktop")()).toThrow(/real locks folder/);
    } finally {
      for (const [n, v] of Object.entries(was))
        if (v === undefined) delete process.env[n];
        else process.env[n] = v;
    }
  });

  it("the real locks folder by another spelling: symlinked or in other case", () => {
    const realHome = userInfo().homedir;
    const machine = platform().machineDir(realHome, {});
    const link = join(mkdtempSync(join(tmpdir(), "pompom-guard-")), "home");
    symlinkSync(realHome, link, process.platform === "win32" ? "junction" : "dir");
    const spellings = [link, ...(process.platform === "linux" ? [] : [realHome.toUpperCase()])];
    for (const home of spellings)
      expect(() =>
        refuseRealPathInTests("locks folder", "HOME", platform().machineDir(home, {}), () => [
          machine,
        ]),
      ).toThrow(/real locks folder/);
    expect(() =>
      refuseRealPathInTests("locks folder", "HOME", join(tmpdir(), "elsewhere"), () => [machine]),
    ).not.toThrow();
  });

  it("a test that moves HOME but leaves the real data folder variable", () => {
    const home = mkdtempSync(join(tmpdir(), "pompom-guard-home-"));
    const realData = platform().machineDir(userInfo().homedir, {});
    const env =
      process.platform === "win32"
        ? { LOCALAPPDATA: dirname(realData) }
        : process.platform === "linux"
          ? { XDG_DATA_HOME: dirname(realData) }
          : {};
    const target = platform().machineDir(home, env);
    if (process.platform === "darwin") expect(target.startsWith(home)).toBe(true);
    else
      expect(() => refuseRealPathInTests("locks folder", "HOME", target, () => [realData])).toThrow(
        /real locks folder/,
      );
  });
});

// On Windows the temporary folder is under the home (C:\Users\<name>\AppData\Local\Temp), so a
// test's stand-in home is inside the real one; refusing "inside" broke every connect test there
// (Stream C's D9 Windows run, 10 December 2026). The runner's temporary folder is the one way in;
// any other folder inside the real home is still refused (Codex's review of the fix).
describe("a stand-in home inside the real home is the test's own only in the temporary folder", () => {
  const realHome = userInfo().homedir;
  // Windows' layout on any system: a "home" that holds the runner's temporary folder.
  const tmp = startingEnv().POMPOM_START_TMP ?? tmpdir();
  const winHome = dirname(realpathSync(tmp));
  it("a home in the temporary folder under the home, as on Windows, passes", () => {
    expect(() => refuseRealHomeInTests("home", join(tmp, "pompom-t1"), winHome)).not.toThrow();
    expect(insideRealHome(join(tmp, "pompom-t1", "AppData", "Roaming"), winHome)).toBe(false);
  });
  it("any other folder inside that home is refused, as the home itself is", () => {
    expect(() => refuseRealHomeInTests("home", join(winHome, ".config"), winHome)).toThrow(
      TestIsolationError,
    );
    expect(() => refuseRealHomeInTests("home", winHome, winHome)).toThrow(TestIsolationError);
  });
  it("the real home, in other case too, and a folder inside it are refused", () => {
    expect(() => refuseRealHomeInTests("home", realHome, realHome)).toThrow(TestIsolationError);
    expect(() => refuseRealHomeInTests("home", join(realHome, "Pompom"), realHome)).toThrow(
      TestIsolationError,
    );
    if (process.platform !== "linux")
      expect(() => refuseRealHomeInTests("home", realHome.toUpperCase(), realHome)).toThrow(
        TestIsolationError,
      );
  });
  it("guarded children get the runner's temporary folder, never their own", () => {
    expect(process.env.POMPOM_TEST_START_TMP).toBe(startingEnv().POMPOM_START_TMP);
    expect(process.env.POMPOM_TEST_START_TMP).toBeTruthy();
  });
  it("a relative home is refused", () => {
    expect(() => refuseRealHomeInTests("home", "rel/home", realHome)).toThrow(/relative home/);
  });
  it("an app's presence with a relative home ends, never walking up from '.' forever", () => {
    const keep = { HOME: process.env.HOME, USERPROFILE: process.env.USERPROFILE };
    try {
      process.env.HOME = "pompom-rel-home";
      process.env.USERPROFILE = "pompom-rel-home";
      expect(appPresent("codex")).toBe(false);
    } finally {
      for (const [n, v] of Object.entries(keep))
        if (v === undefined) delete process.env[n];
        else process.env[n] = v;
    }
  });
  it("APPDATA or LOCALAPPDATA inside the real home, outside the temporary folder, is refused", () => {
    const start = { APPDATA: join(winHome, "AppData", "Roaming") };
    expect(() =>
      refuseRealAppSettingsInTests(
        { APPDATA: join(winHome, "AppData", "Local", "Packages", "x", "LocalCache", "Roaming") },
        start,
        winHome,
      ),
    ).toThrow(/real app settings folder/);
    expect(() =>
      refuseRealAppSettingsInTests(
        { LOCALAPPDATA: join(winHome, "AppData", "Local") },
        start,
        winHome,
      ),
    ).toThrow(/real app settings folder/);
    expect(() =>
      refuseRealAppSettingsInTests(
        { APPDATA: join(tmp, "t2", "AppData", "Roaming"), LOCALAPPDATA: join(tmp, "t2", "Local") },
        start,
        winHome,
      ),
    ).not.toThrow();
  });
});

describe("a folder given for a test is checked too (Codex's review, 3 December 2026)", () => {
  const realMachine = platform().machineDir(userInfo().homedir, {});
  afterEach(() => {
    for (const n of names) {
      const v = saved[n];
      if (v === undefined) delete process.env[n];
      else process.env[n] = v;
    }
  });

  it("POMPOM_GRANTS_DIR naming the real grants folder, through a link or in other case", () => {
    // Refused before anything is made or read there.
    const link = join(mkdtempSync(join(tmpdir(), "pompom-guard-")), "machine");
    symlinkSync(dirname(realMachine), link, process.platform === "win32" ? "junction" : "dir");
    const spellings = [
      join(realMachine, "grants"),
      join(link, basename(realMachine), "grants"),
      ...(process.platform === "linux" ? [] : [join(realMachine, "grants").toUpperCase()]),
    ];
    for (const dir of spellings) {
      process.env.POMPOM_GRANTS_DIR = dir;
      expect(() => grantsDir(), dir).toThrow(/real grants folder/);
    }
  });

  it("POMPOM_HOME and POMPOM_CACHE naming the real folders, or a folder inside them", () => {
    process.env.POMPOM_HOME = realMachine;
    expect(() => machineDir()).toThrow(/real machine folder/);
    process.env.POMPOM_HOME = saved.POMPOM_HOME;
    process.env.POMPOM_CACHE = join(realMachine, "vaults");
    expect(() => cacheDirFor("/some/vault")).toThrow(/real cache folder/);
    process.env.POMPOM_CACHE = saved.POMPOM_CACHE;
    expect(() =>
      cacheDirFor("/some/vault", { cacheDir: join(realMachine, "vaults", "x") }),
    ).toThrow(/real cache folder/);
    // A throwaway folder still passes.
    expect(cacheDirFor("/some/vault", { cacheDir: join(tmpdir(), "x") })).toBe(join(tmpdir(), "x"));
  });

  it("a refusal is not read as 'no grant' by a tolerant reader", () => {
    delete process.env.POMPOM_GRANTS_DIR;
    expect(() => readGrant("0000000000000000", "cli")).toThrow(TestIsolationError);
  });

  it("a child that clears VITEST keeps the guard through POMPOM_TEST_GUARD; VITEST=false alone is not a test", () => {
    expect(process.env.POMPOM_TEST_GUARD).toBe("1");
    const vitest = process.env.VITEST;
    try {
      process.env.VITEST = "";
      expect(underTests()).toBe(true);
      delete process.env.POMPOM_TEST_GUARD;
      for (const v of ["", "0", "false", "FALSE"]) {
        process.env.VITEST = v;
        expect(underTests(), v).toBe(false);
      }
      process.env.VITEST = "true";
      expect(underTests()).toBe(true);
    } finally {
      process.env.VITEST = vitest;
      process.env.POMPOM_TEST_GUARD = "1";
    }
  });

  // Only APPDATA: no connected app's settings follow XDG_CONFIG_HOME (platform/app-paths.ts), so a
  // runner that exports it (GitHub's Ubuntu runners, many Linux desktops) must not have every
  // connect test refused (fresh-eyes review, 4 December 2026, finding 1).
  it("a connected app's lock with XDG_CONFIG_HOME left as the runner's own: nothing real is reached", () => {
    const moved = [
      "HOME",
      "USERPROFILE",
      "XDG_DATA_HOME",
      "LOCALAPPDATA",
      "APPDATA",
      "XDG_CONFIG_HOME",
    ];
    const keep = Object.fromEntries(moved.map((n) => [n, process.env[n]]));
    // The real path: the app's settings path may hold no symbolic link, and a Mac's temporary
    // folder is under /var, a link to /private/var.
    const temp = realpathSync(mkdtempSync(join(tmpdir(), "pompom-guard-home-")));
    try {
      process.env.HOME = temp;
      process.env.USERPROFILE = temp;
      process.env.XDG_DATA_HOME = join(temp, "data");
      process.env.LOCALAPPDATA = join(temp, "local");
      process.env.APPDATA = join(temp, "roaming");
      process.env.XDG_CONFIG_HOME =
        startingEnv().XDG_CONFIG_HOME ?? posix.join(userInfo().homedir, ".config");
      // Codex has run once in this home, so its settings folder is there.
      mkdirSync(join(temp, ".codex"));
      const release = lockAppConfig("codex");
      release();
    } finally {
      for (const n of moved) {
        const v = keep[n];
        if (v === undefined) delete process.env[n];
        else process.env[n] = v;
      }
    }
  });

  it("APPDATA left as the runner had it, or inside it, is refused; a throwaway one is not", () => {
    const start = { APPDATA: join(tmpdir(), "the-runners-roaming") };
    for (const now of [start.APPDATA, join(start.APPDATA, "Claude")])
      expect(() => refuseRealAppSettingsInTests({ APPDATA: now }, start, "/nowhere"), now).toThrow(
        /real app settings folder/,
      );
    expect(() =>
      refuseRealAppSettingsInTests({ APPDATA: join(tmpdir(), "roaming") }, start, "/nowhere"),
    ).not.toThrow();
    // Unset at the start: the system's default place under the real home stands for it.
    expect(() =>
      refuseRealAppSettingsInTests(
        { APPDATA: hostDefaultSettingsDir("/home/someone") },
        {},
        "/home/someone",
      ),
    ).toThrow(/real app settings folder/);
  });

  // On a runner that sets APPDATA (every Windows lane), through the lock itself (nit 3).
  it.runIf(startingEnv().APPDATA !== undefined)(
    "a connected app's lock, when HOME moved but APPDATA did not",
    () => {
      const moved = ["HOME", "USERPROFILE", "XDG_DATA_HOME", "LOCALAPPDATA"] as const;
      const keep = Object.fromEntries(moved.map((n) => [n, process.env[n]]));
      const temp = mkdtempSync(join(tmpdir(), "pompom-guard-home-"));
      try {
        process.env.HOME = temp;
        process.env.USERPROFILE = temp;
        process.env.XDG_DATA_HOME = join(temp, "data");
        process.env.LOCALAPPDATA = join(temp, "local");
        process.env.APPDATA = startingEnv().APPDATA;
        expect(() => lockAppConfig("claude-desktop")()).toThrow(/real app settings folder/);
      } finally {
        process.env.APPDATA = startingEnv().APPDATA;
        for (const n of moved) {
          const v = keep[n];
          if (v === undefined) delete process.env[n];
          else process.env[n] = v;
        }
      }
    },
  );

  it.skipIf(startingEnv().APPDATA !== undefined)(
    "a connected app's settings in the system's default place, set by a test when the runner had it unset",
    () => {
      const moved = ["HOME", "USERPROFILE", "XDG_DATA_HOME", "LOCALAPPDATA", "APPDATA"] as const;
      const keep = Object.fromEntries(moved.map((n) => [n, process.env[n]]));
      const temp = mkdtempSync(join(tmpdir(), "pompom-guard-home-"));
      try {
        process.env.HOME = temp;
        process.env.USERPROFILE = temp;
        process.env.XDG_DATA_HOME = join(temp, "data");
        process.env.LOCALAPPDATA = join(temp, "local");
        // Codex's recheck, 4 December 2026: unset at the start, so nothing was compared.
        process.env.APPDATA = hostDefaultSettingsDir(userInfo().homedir);
        expect(() => lockAppConfig("claude-desktop")()).toThrow(/real app settings folder/);
      } finally {
        for (const n of moved) {
          const v = keep[n];
          if (v === undefined) delete process.env[n];
          else process.env[n] = v;
        }
      }
    },
  );

  it("the starting values cannot be changed by a test", () => {
    expect(Object.isFrozen(startingEnv())).toBe(true);
  });
});

describe("a test that deletes a throwaway folder's variable and leaves it gone", () => {
  it("deletes all three and puts nothing back", () => {
    for (const n of names) delete process.env[n];
    expect(process.env.POMPOM_GRANTS_DIR).toBeUndefined();
  });

  it("does not reach the next test, which starts with them set again (test/setup.ts)", () => {
    for (const n of names) expect(process.env[n], n).toBe(saved[n]);
    expect(machineDir()).toBe(saved.POMPOM_HOME);
  });
});
