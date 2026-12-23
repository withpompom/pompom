// A keeper brought up to date: after ten minutes' serving, only if older (update plan, 1.11).
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { KEEPER_NUMBER, keeperIsOlder, keeperSource, refreshKeeper } from "./launcher.ts";
import { keeperRefreshAfter } from "./refresh.ts";
import { refreshKeeper as refreshSystemd, systemdKeeperSource } from "./systemd.ts";
import {
  keeperBytes,
  keeperScript,
  refreshKeeper as refreshWindows,
  runName,
} from "./windows-run.ts";

const OLD_KEEPER = '#!/bin/sh\n# Written by Pompom (service/launcher.ts).\nexec "$@"\n';

let dir: string;
let bin: string;
const savedHome = process.env.POMPOM_HOME;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "pompom-refresh-"));
  bin = join(dir, "bin");
  mkdirSync(bin, { mode: 0o700 });
  process.env.POMPOM_HOME = dir;
});
afterEach(() => {
  vi.useRealTimers();
  if (savedHome === undefined) delete process.env.POMPOM_HOME;
  else process.env.POMPOM_HOME = savedHome;
  rmSync(dir, { recursive: true, force: true });
});

describe("a keeper's number", () => {
  it("every system's keeper carries it", () => {
    for (const text of [
      keeperSource("/bin/launchctl"),
      systemdKeeperSource("/usr/bin/systemctl"),
      keeperScript({ name: "n", program: ["x"], env: {}, log: "l", definition: "d" }),
    ]) {
      expect(text).toContain(`Pompom keeper ${KEEPER_NUMBER}`);
      expect(keeperIsOlder(text)).toBe(false);
    }
  });

  it("a keeper with no number is older, a higher one is not, and none at all is not", () => {
    expect(keeperIsOlder(OLD_KEEPER)).toBe(true);
    expect(keeperIsOlder(`# Pompom keeper ${KEEPER_NUMBER + 1}.`)).toBe(false);
    expect(keeperIsOlder(null)).toBe(false);
  });
});

describe("the Mac's and Linux's keepers rewritten", () => {
  const cases = [
    {
      name: "the Mac's",
      file: "pompom-keeper",
      refresh: () => refreshKeeper(bin, "/bin/launchctl"),
      has: "bootout",
    },
    {
      name: "Linux's",
      file: "pompom-keeper-systemd",
      refresh: () => refreshSystemd({ systemctl: "/usr/bin/systemctl" }),
      has: "--user disable",
    },
  ];

  it.each(cases)("$name: an older one, owner-only", ({ file, refresh, has }) => {
    writeFileSync(join(bin, file), OLD_KEEPER, { mode: 0o700 });
    expect(refresh()).toBe(true);
    const text = readFileSync(join(bin, file), "utf8");
    expect(text).toContain(`Pompom keeper ${KEEPER_NUMBER}`);
    expect(text).toContain(has);
    if (process.platform !== "win32") expect(statSync(join(bin, file)).mode & 0o777).toBe(0o700);
  });

  it.each(cases)("$name: a newer one is never taken back", ({ file, refresh }) => {
    const newer = `#!/bin/sh\n# Pompom keeper ${KEEPER_NUMBER + 1}.\n`;
    writeFileSync(join(bin, file), newer);
    expect(refresh()).toBe(false);
    expect(readFileSync(join(bin, file), "utf8")).toBe(newer);
  });

  it.each(cases)("$name: a service removed stays removed", ({ refresh }) => {
    expect(refresh()).toBe(false);
  });
});

describe("Windows' keeper rewritten", () => {
  const vault = "C:\\Users\\a\\Notes";
  const name = runName(vault);
  const paths = () => ({ keeper: join(bin, `${name}.vbs`), def: join(bin, `${name}.json`) });
  const program = ["C:\\P\\current\\libexec\\node.exe", "main.js", "serve"];
  const put = (env?: Record<string, string>, keeper = "' written before keepers had a number") => {
    const { keeper: k, def } = paths();
    writeFileSync(k, keeperBytes(keeper));
    writeFileSync(
      def,
      JSON.stringify({ vault, program, log: "C:\\l.log", ...(env ? { env } : {}) }),
    );
  };
  const text = () => readFileSync(paths().keeper, "utf16le");
  const saved = () => JSON.parse(readFileSync(paths().def, "utf8"));

  it("keeps the environment of its saved definition", () => {
    put({ POMPOM_HOME: "C:\\H" });
    expect(refreshWindows({ vault }, { POMPOM_HOME: "C:\\other" })).toBe(true);
    expect(text()).toContain(`Pompom keeper ${KEEPER_NUMBER}`);
    expect(text()).toContain('env("POMPOM_HOME") = "C:\\H"');
    expect(saved().env).toEqual({ POMPOM_HOME: "C:\\H" });
  });

  it("from before definitions had one, takes what the login service gave this server, and only that", () => {
    put();
    expect(refreshWindows({ vault }, { POMPOM_CACHE: "C:\\C", SECRET_OF_SOMEONE: "no" })).toBe(
      true,
    );
    expect(saved().env).toEqual({ POMPOM_CACHE: "C:\\C" });
    expect(text()).toContain('env("POMPOM_CACHE") = "C:\\C"');
    expect(text()).not.toContain("SECRET_OF_SOMEONE");
  });

  it("a newer one is never taken back, and no service is left as it is", () => {
    const newer = `' Pompom keeper ${KEEPER_NUMBER + 1}.`;
    put({}, newer);
    expect(refreshWindows({ vault }, {})).toBe(false);
    expect(text()).toContain(newer);
    rmSync(paths().def);
    expect(refreshWindows({ vault }, {})).toBe(false);
  });

  it("the keeper stays for a damaged current.txt, says so once, and tries again", () => {
    const s = keeperScript({ name: "n", program, env: {}, log: "C:\\l.log", definition: "d" });
    expect(s).toContain('fso.FolderExists("C:\\P\\versions")');
    expect(s).toContain("SayDamaged");
    expect(s).toContain("WScript.Sleep 60000");
    expect(s).toContain('fso.OpenTextFile("C:\\l.log", 8, True)');
  });

  it("a keeper for any other program has nothing to keep it, and removes itself as before", () => {
    const s = keeperScript({
      name: "n",
      program: ["C:\\elsewhere\\node.exe", "main.js"],
      env: {},
      log: "l",
      definition: "d",
    });
    expect(s).toContain("If Not fso.FileExists(program) And Not False Then RemoveSelf");
  });
});

describe("when a keeper is brought up to date", () => {
  it("after ten minutes, not before; and not at all if called off", async () => {
    vi.useFakeTimers();
    const keeper = join(
      bin,
      process.platform === "linux" ? "pompom-keeper-systemd" : "pompom-keeper",
    );
    const said: string[] = [];
    if (process.platform === "win32") return;
    writeFileSync(keeper, OLD_KEEPER);
    const stop = keeperRefreshAfter({ vault: join(dir, "v") }, 600_000, (m) => said.push(m));
    await vi.advanceTimersByTimeAsync(599_000);
    expect(readFileSync(keeper, "utf8")).toBe(OLD_KEEPER);
    await vi.advanceTimersByTimeAsync(2_000);
    expect(readFileSync(keeper, "utf8")).toContain(`Pompom keeper ${KEEPER_NUMBER}`);
    expect(said).toEqual(["Pompom's login service was brought up to date."]);
    stop();
    writeFileSync(keeper, OLD_KEEPER);
    const off = keeperRefreshAfter({ vault: join(dir, "v") }, 600_000, () => {});
    off();
    await vi.advanceTimersByTimeAsync(700_000);
    expect(readFileSync(keeper, "utf8")).toBe(OLD_KEEPER);
  });
});
