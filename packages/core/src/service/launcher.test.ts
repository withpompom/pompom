import { spawnSync } from "node:child_process";
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { serviceLabel } from "./launchd.ts";
import {
  buildLauncher,
  keeperSource,
  LOG_KEEP,
  takeListenSockets,
  writeKeeper,
} from "./launcher.ts";

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "pompom-launcher-"));
  // Where an agent's property list lives, as the keeper asks.
  mkdirSync(join(dir, "LaunchAgents"));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe("the variables that carry launchd's sockets", () => {
  it("are taken once, and only as descriptors past standard output and error", () => {
    const env: NodeJS.ProcessEnv = { POMPOM_LISTEN_FD_4: "5", POMPOM_LISTEN_FD_6: "6", X: "y" };
    expect(takeListenSockets(env)).toEqual({ four: 5, six: 6 });
    expect(env).toEqual({ X: "y" });
    expect(takeListenSockets(env)).toEqual({});
    for (const bad of ["0", "2", "-3", "3; rm", "", "99999"])
      expect(takeListenSockets({ POMPOM_LISTEN_FD_4: bad }), bad).toEqual({});
  });
});

describe("the variables that carry systemd's sockets", () => {
  it("are taken for this process only, as 127.0.0.1 on 3 and ::1 on 4, and removed", () => {
    const env: NodeJS.ProcessEnv = {
      LISTEN_FDS: "2",
      LISTEN_PID: "777",
      LISTEN_FDNAMES: "a:b",
      POMPOM_HELD_PORT: "4747",
      X: "y",
    };
    expect(takeListenSockets(env, 777)).toEqual({ four: 3, six: 4, port: 4747 });
    expect(env).toEqual({ X: "y" });
  });

  it("are not taken when given to another process, or when not two, and are removed all the same", () => {
    for (const [fds, pid] of [
      ["2", "778"],
      ["1", "777"],
      ["3", "777"],
    ]) {
      const env: NodeJS.ProcessEnv = { LISTEN_FDS: fds, LISTEN_PID: pid };
      expect(takeListenSockets(env, 777)).toEqual({});
      expect(env).toEqual({});
    }
  });
});

describe.skipIf(
  process.platform !== "darwin" || !statSync("/usr/bin/cc", { throwIfNoEntry: false }),
)("the launcher", () => {
  it("is built once, owner-only, and becomes the program it is given", async () => {
    const launcher = await buildLauncher(join(dir, "bin"));
    expect(statSync(launcher).mode & 0o777).toBe(0o700);
    const again = statSync(launcher).mtimeMs;
    expect(await buildLauncher(join(dir, "bin"))).toBe(launcher);
    expect(statSync(launcher).mtimeMs).toBe(again);
    // Outside launchd there are no sockets to take, and none named by hand gets through.
    const r = spawnSync(launcher, ["/usr/bin/env"], {
      env: { POMPOM_LISTEN_FD_4: "7", PATH: "/usr/bin:/bin" },
      encoding: "utf8",
    });
    expect(r.status).toBe(0);
    expect(r.stdout).toContain("PATH=/usr/bin:/bin");
    expect(r.stdout).not.toContain("POMPOM_LISTEN");
  });

  it("runs only a program given by its full path", async () => {
    const launcher = await buildLauncher(join(dir, "bin"));
    const r = spawnSync(launcher, ["env"], { encoding: "utf8" });
    expect(r.status).toBe(64);
    expect(r.stderr).toMatch(/full path/);
  });
});

describe.skipIf(process.platform === "win32")("the keeper", () => {
  /** The keeper as the agent runs it, with a stand-in launchctl that logs what it is told. */
  function keeper(wait: number) {
    const calls = join(dir, "calls");
    const launchctl = join(dir, "launch ctl's");
    writeFileSync(launchctl, `#!/bin/sh\necho "$@" >> '${calls}'\n`);
    chmodSync(launchctl, 0o755);
    const path = join(dir, "pompom-keeper");
    writeFileSync(path, keeperSource(launchctl, wait), { mode: 0o700 });
    return { path, calls };
  }

  it("starts Pompom with its arguments while it is there", () => {
    const k = keeper(1);
    const plist = join(dir, "LaunchAgents", "local.pompom.x.plist");
    writeFileSync(plist, "x");
    const r = spawnSync(k.path, ["gui/501/local.pompom.x", plist, "/bin/echo", "serve", "a b"], {
      encoding: "utf8",
    });
    expect(r.stdout).toBe("serve a b\n");
    expect(existsSync(plist)).toBe(true);
    expect(existsSync(k.calls)).toBe(false);
  });

  it("removes the service once Pompom is gone, after waiting for an update's relink", () => {
    const k = keeper(1);
    const plist = join(dir, "LaunchAgents", "local.pompom.x.plist");
    writeFileSync(plist, "x");
    const r = spawnSync(k.path, ["gui/501/local.pompom.x", plist, join(dir, "gone"), "serve"], {
      encoding: "utf8",
    });
    expect(r.stderr).toMatch(/no longer at .*gone, so its login service is removed/);
    expect(existsSync(plist)).toBe(false);
    expect(readFileSync(k.calls, "utf8")).toBe("bootout gui/501/local.pompom.x\n");
  });

  it("run by hand with other arguments, removes nothing and unloads nothing (Desk, 24 November 2026)", () => {
    const k = keeper(0);
    const agent = join(dir, "LaunchAgents", "local.pompom.x.plist");
    const backup = join(dir, "backup", "local.pompom.x.plist");
    mkdirSync(join(dir, "backup"));
    for (const f of [join(dir, "plan"), agent, backup, join(dir, "other.plist")])
      writeFileSync(f, "x");
    const gone = join(dir, "gone");
    const tries = [
      // What was typed: the keeper taken for the terminal's pompom.
      ["file", "plan", "--day", "2026-11-24"],
      ["gui/501/local.pompom.x", join(dir, "other.plist"), gone],
      ["gui/501/local.pompom.x", "plan", gone],
      ["gui/501/local.pompom.x", "./LaunchAgents/local.pompom.x.plist", gone],
      // Codex review: a file of the agent's name outside a LaunchAgents folder, a pattern, no program.
      ["gui/501/local.pompom.x", backup, gone],
      ["gui/501/local.pompom.*", join(dir, "LaunchAgents", "local.pompom.*.plist"), gone],
      ["gui/501/local.pompom.x", agent],
      ["gui/501/local.pompom.x", agent, ""],
      ["user/501/local.pompom.x", agent, gone],
      ["gui/me/local.pompom.x", agent, gone],
      ["gui/501/x/local.pompom.x", agent, gone],
      ["gui/501/com.apple.x", join(dir, "LaunchAgents", "com.apple.x.plist"), gone],
    ];
    for (const args of tries) {
      const r = spawnSync(k.path, args, { encoding: "utf8", cwd: dir });
      expect(r.status).toBe(64);
      expect(r.stderr).toContain("not by hand; nothing was removed");
    }
    for (const f of [join(dir, "plan"), agent, backup, join(dir, "other.plist")])
      expect(existsSync(f)).toBe(true);
    expect(existsSync(k.calls)).toBe(false);
  });

  it("run by hand with other arguments, cuts no log its target names (Codex review)", () => {
    const k = keeper(0);
    mkdirSync(join(dir, "bin"));
    mkdirSync(join(dir, "logs"));
    const placed = join(dir, "bin", "pompom-keeper");
    copyFileSync(k.path, placed);
    chmodSync(placed, 0o700);
    const victim = join(dir, "logs", "file.log");
    writeFileSync(victim, Buffer.alloc(LOG_KEEP.most + 10, "a"));
    expect(spawnSync(placed, ["file", "plan", join(dir, "gone")]).status).toBe(64);
    expect(statSync(victim).size).toBe(LOG_KEEP.most + 10);
  });

  it("removes the service given the arguments its agent is written with, in a folder with a space and a quote", () => {
    const k = keeper(0);
    const label = serviceLabel(dir);
    const agents = join(dir, "Library 'q' x", "LaunchAgents");
    mkdirSync(agents, { recursive: true });
    const plist = join(agents, `${label}.plist`);
    writeFileSync(plist, "x");
    const target = `gui/${process.getuid?.() ?? 501}/${label}`;
    const r = spawnSync(k.path, [target, plist, join(dir, "gone"), "serve"], { encoding: "utf8" });
    expect(r.stderr).toMatch(/so its login service is removed/);
    expect(existsSync(plist)).toBe(false);
    expect(readFileSync(k.calls, "utf8")).toBe(`bootout ${target}\n`);
  });

  describe("a program missing, with Pompom's versions still there (update plan, 1.11)", () => {
    const install = (versions: boolean) => {
      const root = join(dir, "Pompom");
      mkdirSync(versions ? join(root, "versions", "1.0.0") : root, { recursive: true });
      return join(root, "current", "bin", "pompom");
    };
    const run = (k: { path: string }, program: string) => {
      const plist = join(dir, "LaunchAgents", "local.pompom.x.plist");
      writeFileSync(plist, "x");
      const r = spawnSync(k.path, ["gui/501/local.pompom.x", plist, program, "serve"], {
        encoding: "utf8",
      });
      return { ...r, plist };
    };

    it("keeps the service, says so, and fails so that the system tries again", () => {
      const k = keeper(0);
      const r = run(k, install(true));
      expect(r.status).toBe(75);
      expect(r.stderr).toMatch(/versions are still there, so its login service stays/);
      expect(existsSync(r.plist)).toBe(true);
      expect(existsSync(k.calls)).toBe(false);
    });

    it("follows the link the service names, though what it leads to has gone", () => {
      const k = keeper(0);
      const link = join(dir, "bin", "pompom");
      mkdirSync(join(dir, "bin"));
      symlinkSync(install(true), link);
      const r = run(k, link);
      expect(r.status).toBe(75);
      expect(existsSync(r.plist)).toBe(true);
      expect(existsSync(k.calls)).toBe(false);
    });

    it("follows a relative link and a chain of them", () => {
      const k = keeper(0);
      install(true);
      mkdirSync(join(dir, "bin"));
      symlinkSync("../Pompom/current/bin/pompom", join(dir, "bin", "first"));
      symlinkSync("first", join(dir, "bin", "pompom"));
      expect(run(k, join(dir, "bin", "pompom")).status).toBe(75);
    });

    it("removes it when the link leads somewhere that has no versions", () => {
      const k = keeper(0);
      mkdirSync(join(dir, "bin"));
      const link = join(dir, "bin", "pompom");
      symlinkSync(install(false), link);
      const r = run(k, link);
      expect(r.stderr).toMatch(/so its login service is removed/);
      expect(existsSync(r.plist)).toBe(false);
    });

    it("a log that has grown long is cut, so failing for months never fills the disk", () => {
      const k = keeper(0);
      mkdirSync(join(dir, "logs"));
      const log = join(dir, "logs", "local.pompom.x.log");
      const long = Buffer.alloc(LOG_KEEP.most + 10, "a");
      long.write("the end", long.length - 7);
      writeFileSync(log, long);
      // As installed: the keeper in `bin`, beside `logs`.
      mkdirSync(join(dir, "bin"));
      const placed = join(dir, "bin", "pompom-keeper");
      copyFileSync(k.path, placed);
      chmodSync(placed, 0o700);
      expect(run({ path: placed }, install(true)).status).toBe(75);
      expect(statSync(log).size).toBe(LOG_KEEP.kept);
      expect(readFileSync(log, "utf8").endsWith("the end")).toBe(true);
    });

    it("removes it when the versions have gone too", () => {
      const k = keeper(0);
      const r = run(k, install(false));
      expect(r.stderr).toMatch(/so its login service is removed/);
      expect(existsSync(r.plist)).toBe(false);
    });

    it("removes it for an install with no such folder, such as Homebrew's", () => {
      const k = keeper(0);
      mkdirSync(join(dir, "opt", "versions"), { recursive: true });
      const r = run(k, join(dir, "opt", "bin", "pompom"));
      expect(r.stderr).toMatch(/so its login service is removed/);
      expect(existsSync(r.plist)).toBe(false);
    });
  });

  it("is written owner-only into the machine folder", () => {
    const path = writeKeeper(join(dir, "bin"));
    expect(statSync(path).mode & 0o777).toBe(0o700);
    expect(readFileSync(path, "utf8")).toContain("exec '/bin/launchctl' bootout");
  });
});
