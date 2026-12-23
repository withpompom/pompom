// The Linux reader's launcher (docs/picture-reader-plan.md, step 3): what it starts, with what it
// may read, and when it refuses. The wall itself is probed on Linux machines by
// native/reader-wall/test/linux/run.sh; here, the choices, on every system.
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  grantArgs,
  launchCommand,
  launchProblem,
  linuxStart,
  type ReaderInstall,
  readerInstall,
  scopeWorks,
  statMs,
  WALL_LIMITS,
  wallArgs,
  windowsArgs,
  windowsEnv,
  windowsFolderTooWide,
} from "./launch.ts";
import { MODEL_FILES } from "./models.ts";

let dir: string;
let install: ReaderInstall;

const EMPTY_SUM = "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855";

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "pompom-launch-"));
  install = readerInstall(join(dir, "app"), join(dir, "node", "bin", "node"), "linux");
  mkdirSync(install.models, { recursive: true });
  mkdirSync(join(dir, "node", "bin"), { recursive: true });
  mkdirSync(join(dir, "app", "lib", "node_modules"), { recursive: true });
  for (const f of [install.helper, install.shim, install.node, install.main]) writeFileSync(f, "");
  for (const m of Object.values(MODEL_FILES)) writeFileSync(join(install.models, m), "");
  install.sums = Object.fromEntries(Object.values(MODEL_FILES).map((m) => [m, EMPTY_SUM]));
});

afterEach(() => rmSync(dir, { recursive: true, force: true }));

/**
 * These build a Linux install from real files in the temporary folder, which on a Windows host has
 * a path Linux would call relative; the Windows launcher has its own tests below.
 */
const realLinuxFiles = it.skipIf(process.platform === "win32");

/** The paths given to `--ro`, in order. */
function reads(args: string[]): string[] {
  return args.flatMap((a, i) => (a === "--ro" ? [args[i + 1] as string] : []));
}

realLinuxFiles(
  "a model changed since it was converted is damaged, and the real sums are held to",
  () => {
    expect(launchProblem(install)).toBeNull();
    writeFileSync(join(install.models, MODEL_FILES.rec), "other bytes");
    expect(launchProblem(install)).toMatch(/language data is damaged/);
    const real = readerInstall(join(dir, "app"), install.node, "linux");
    for (const m of Object.values(MODEL_FILES)) writeFileSync(join(install.models, m), "");
    expect(launchProblem(real)).toMatch(/language data is damaged/);
  },
);

realLinuxFiles("a model replaced by one of the same size and time is still caught", () => {
  const file = join(install.models, MODEL_FILES.rec);
  writeFileSync(file, "abcd");
  const when = new Date(1_700_000_000_000);
  utimesSync(file, when, when);
  const sum = createHash("sha256").update("abcd").digest("hex");
  const held = { ...install, sums: { ...install.sums, [MODEL_FILES.rec]: sum } };
  expect(launchProblem(held)).toBeNull();
  writeFileSync(file, "abce");
  utimesSync(file, when, when);
  expect(statSync(file).mtimeMs).toBe(when.getTime());
  expect(launchProblem(held)).toMatch(/language data is damaged/);
});

describe("the reader's launcher on Linux", () => {
  realLinuxFiles(
    "starts nothing without its wall, its second part, Node, the program or a model",
    () => {
      expect(launchProblem(install)).toBeNull();
      for (const [path, why] of [
        [install.helper, /away from your files is missing/],
        [install.shim, /second part/],
        [install.node, /runs on is missing/],
        [install.main, /picture reader's own program is missing/],
        [join(install.models, MODEL_FILES.rec), /language data is missing/],
      ] as const) {
        rmSync(path);
        expect(launchProblem(install)).toMatch(why);
        writeFileSync(path, "");
      }
      expect(launchProblem({ ...install, models: "models" })).toMatch(/not absolute/);
    },
  );

  it("lets the reader read nothing of the user's: no queue, no job folder", () => {
    const r = reads(wallArgs(install, true));
    expect(r.some((p) => /jobs|capture/.test(p))).toBe(false);
    // Node's program alone, never its folder (a Node in ~/.local/bin must not open ~/.local).
    expect(r).toContain(install.node);
    expect(r).not.toContain(join(dir, "node"));
    expect(r).not.toContain(join(dir, "node", "bin"));
    expect(r).toEqual(
      expect.arrayContaining([
        install.models,
        install.shim,
        ...install.code,
        "/usr/lib",
        "/proc/cpuinfo",
      ]),
    );
    // Nothing of the home folder, the vault or /etc beyond the loader's cache.
    expect(r.filter((p) => p.startsWith("/etc"))).toEqual(["/etc/ld.so.cache"]);
    expect(r.some((p) => p === "/" || p === "/home" || p === "/tmp")).toBe(false);
    // /lib64 only where the system has it; every other path must exist or the wall refuses.
    const a = wallArgs(install, true);
    expect(a[a.indexOf("--ro-if") + 1]).toBe("/lib64");
    expect(r).not.toContain("/lib64");
  });

  realLinuxFiles(
    "refuses to start, which Reader takes as no reader, when a part is missing",
    () => {
      rmSync(install.helper);
      const start = linuxStart(install, { scope: false });
      expect(() => start("", [])).toThrow(/away from your files is missing/);
    },
  );

  it("gives the helper its limits and starts Node with the reader's own arguments", () => {
    const a = wallArgs(install, true);
    expect(a.slice(0, 6)).toEqual([
      "--shim",
      install.shim,
      "--cpu",
      String(WALL_LIMITS.cpuSeconds),
      "--as",
      String(WALL_LIMITS.addressBytes),
    ]);
    // With no scope the address space is the only hard limit, so it is tighter (Codex).
    const alone = wallArgs(install, false);
    expect(alone[alone.indexOf("--as") + 1]).toBe(String(7 * 1024 * 1024 * 1024));
    expect(a[a.indexOf("--as") + 1]).toBe(String(8 * 1024 * 1024 * 1024));
    expect(a.slice(a.indexOf("--"))).toEqual([
      "--",
      install.node,
      // zxing's WebAssembly reserves 10 GB without this, past the address-space limit.
      "--disable-wasm-trap-handler",
      install.main,
      "--models",
      install.models,
    ]);
  });

  it("runs inside a systemd scope with a memory cap when there is one, the helper alone otherwise", () => {
    const scoped = launchCommand(install, true);
    expect(scoped.file).toBe("systemd-run");
    expect(scoped.args.slice(0, 8)).toEqual([
      "--user",
      "--scope",
      "-q",
      "-p",
      "MemoryMax=2G",
      "-p",
      "MemorySwapMax=0",
      "--",
    ]);
    expect(scoped.args[8]).toBe(install.helper);
    expect(scoped.args.slice(9)).toEqual(wallArgs(install, true));
    expect(launchCommand(install, false)).toEqual({
      file: install.helper,
      args: wallArgs(install, false),
    });
  });

  it("asks whether a scope can be made, passing only what reaching systemd needs", async () => {
    const seen: Record<string, string>[] = [];
    const env = { XDG_RUNTIME_DIR: "/run/user/1000", HOME: "/home/person", ANTHROPIC_API_KEY: "k" };
    expect(await scopeWorks(env, async (_f, _a, e) => void seen.push(e))).toBe(true);
    expect(seen).toEqual([{ XDG_RUNTIME_DIR: "/run/user/1000" }]);
    expect(
      await scopeWorks(env, async () => {
        throw new Error("no user manager");
      }),
    ).toBe(false);
  });

  it("reads a process's processor time from its stat line, a name with spaces and brackets too", () => {
    const tail = "S 1 2 3 4 5 6 7 8 9 10 250 50 0 0 20 0 3 0";
    expect(statMs(`4242 (node) ${tail}`)).toBe(3_000);
    expect(statMs(`4242 (a (b) c) ${tail}`)).toBe(3_000);
    expect(statMs("4242 (node")).toBeNull();
    expect(statMs("4242 (node) S 1 2")).toBeNull();
  });
});

describe("the reader's launcher on Windows", () => {
  const win = readerInstall("C:\\Pompom", "C:\\Pompom\\node\\node.exe", "win32");

  it("has no shim, and the helper is an .exe", () => {
    expect(win.shim).toBeNull();
    expect(win.helper).toBe("C:\\Pompom\\reader\\pompom-wall.exe");
  });

  it("grants read and execute on Node's program alone and the code, read on the models", () => {
    expect(grantArgs(win)).toEqual([
      "--rx",
      "C:\\Pompom\\node\\node.exe",
      "--rx",
      "C:\\Pompom\\reader",
      "--rx",
      "C:\\Pompom\\lib\\node_modules",
      "--ro",
      "C:\\Pompom\\reader\\models",
    ]);
  });

  it("runs Node in the Job with its memory cap, nothing of the user's, symbolic links kept", () => {
    const a = windowsArgs(win);
    expect(a.slice(0, 2)).toEqual(["--mem", "2048"]);
    expect(reads(a)).toEqual([win.models]);
    expect(a.slice(a.indexOf("--"))).toEqual([
      "--",
      win.node,
      "--preserve-symlinks",
      "--preserve-symlinks-main",
      win.main,
      "--models",
      win.models,
    ]);
  });

  it("never opens a drive's root, the home folder or above it to the reader", () => {
    const home = "C:\\Users\\person";
    for (const f of ["C:\\", "C:\\Users", "C:\\Users\\person", "c:\\users\\PERSON"])
      expect(windowsFolderTooWide(f, home), f).toBe(true);
    expect(windowsFolderTooWide("C:\\Pompom\\reader", home)).toBe(false);
    expect(
      windowsFolderTooWide("C:\\Users\\person\\AppData\\Local\\Programs\\Pompom\\reader", home),
    ).toBe(false);
  });

  it("gives the helper only the names Windows needs, never a key or the path", () => {
    expect(
      windowsEnv({
        SystemRoot: "C:\\Windows",
        LOCALAPPDATA: "C:\\Users\\person\\AppData\\Local",
        ANTHROPIC_API_KEY: "k",
        Path: "C:\\Windows",
      }),
    ).toEqual({ SystemRoot: "C:\\Windows", LOCALAPPDATA: "C:\\Users\\person\\AppData\\Local" });
  });
});

describe("the reader's program", () => {
  it("reads nothing without the wall's mark: exits 125, which Reader takes as no wall", () => {
    const main = join(import.meta.dirname, "main.ts");
    const run = (env: Record<string, string>) =>
      spawnSync(process.execPath, [main, "--models", dir], {
        env,
        input: "",
        timeout: 20_000,
      }).status;
    expect(run({})).toBe(126);
    expect(run({ POMPOM_WALL_FINAL: "0" })).toBe(126);
  });
});
