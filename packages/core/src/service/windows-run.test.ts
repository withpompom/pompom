// Starting at login on Windows, with the Run key in memory and stand-ins for wscript and the
// server: Windows' own registry and programs are never touched here. The keeper itself (the
// VBScript) runs only on Windows; its text is checked here.

import { spawn } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { newProofKey, proofGuard, wayInText } from "../commands/server-file.ts";
import { NotBack } from "../platform/types.ts";
import { powershellInput, powershellPath, system32 } from "../platform/windows-programs.ts";
import {
  definedPort,
  installedVaults,
  installService,
  KEEPER_WAIT_SECONDS,
  type Keepers,
  keeperBytes,
  keeperScript,
  keepersThrough,
  keptPercents,
  LOG_VARIABLE,
  PERCENT_VARIABLE,
  RESTART_WAIT_MS,
  type RunKey,
  removeService,
  restartService,
  runCommand,
  runKeyThrough,
  runName,
  SERVICE_VARIABLE,
  type ServerControl,
  serverControl,
  serviceStatus,
  startService,
  vbsString,
} from "./windows-run.ts";

let dir: string;
let vault: string;
let home: string | undefined;
let runKey: RunKey & { values: Record<string, string> };
let server: ServerControl & {
  pid: number | null;
  stops: number;
  /** A server only stop finds: the desktop's, seen from another logon session (EPERM). */
  otherSession: number | null;
  stopsOk: boolean;
  restarts: number;
  restartAnswer: "restarted" | "by hand" | "not back";
};
let keepers: Keepers & {
  ended: string[];
  log: string[];
  asked: Array<{ servers?: boolean; keep?: number; record?: string }>;
};
let keeperServing = false;
/** The keeper's server, still starting and not recorded yet: what serverOf finds. */
let keeperChild: number | null = null;
/** Windows could not say whether the keeper's server runs (PowerShell failed on a busy computer). */
let keeperUnsure = false;
let wscript: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "pompom-winrun-"));
  vault = join(dir, "Notes");
  mkdirSync(vault);
  home = process.env.POMPOM_HOME;
  process.env.POMPOM_HOME = join(dir, "machine");
  const values: Record<string, string> = {};
  runKey = {
    values,
    list: async () => ({ ...values }),
    set: async (n, c) => {
      values[n] = c;
    },
    delete: async (n) => {
      const had = n in values;
      delete values[n];
      return had;
    },
  };
  server = {
    pid: null,
    stops: 0,
    otherSession: null,
    stopsOk: true,
    restarts: 0,
    restartAnswer: "restarted",
    async restart() {
      this.restarts++;
      return this.restartAnswer;
    },
    running() {
      return this.pid === null ? null : { pid: this.pid };
    },
    async stop() {
      // As the real one: no recorded server, nothing to do.
      if (this.pid === null && this.otherSession === null) return true;
      this.stops++;
      this.otherSession = null;
      keepers.log.push("server stopped");
      if (!this.stopsOk) return false;
      this.pid = null;
      return true;
    },
  };
  keepers = {
    ended: [],
    log: [],
    asked: [],
    async end(keeper, o = {}) {
      this.asked.push(o);
      this.ended.push(keeper);
      this.log.push("keepers ended");
      return 0;
    },
    async endUnlessServing(keeper) {
      if (keeperServing) return true;
      this.ended.push(keeper);
      this.log.push("keepers ended");
      return false;
    },
    async serverOf() {
      if (keeperUnsure) throw new Error("Windows did not say which of Pompom's keepers run.");
      return keeperChild;
    },
  };
  keeperServing = false;
  keeperChild = null;
  keeperUnsure = false;
  wscript = join(dir, "wscript");
  // Written whole under its own process's name, then renamed into place: printf may write each
  // argument apart, and a test that saw the file appear could read it before its last line (cloud
  // the cloud Mac, 7 November 2026).
  writeFileSync(
    wscript,
    `#!/bin/sh\nprintf '%s\\n' "$@" > "${dir}/started.$$" && mv "${dir}/started.$$" "${dir}/started"\n`,
  );
  chmodSync(wscript, 0o755);
});
afterEach(() => {
  if (home === undefined) delete process.env.POMPOM_HOME;
  else process.env.POMPOM_HOME = home;
  // A stand-in started apart from the test may still be writing its record here (Linux CI).
  rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

const parts = () => ({ vault, runKey, wscript, serverControl: server, keepers });
const program = () => {
  const node = join(dir, "node.exe");
  writeFileSync(node, "");
  return [node, "C:\\Pompom\\current\\lib\\main.js", "serve", "--vault", "C:\\笔记 & 100%"];
};
/** Wait for `file` to be written: there, and not empty (the stand-in writes it after making it). */
const waitFor = async (file: string) => {
  const written = () => existsSync(file) && readFileSync(file, "utf8").trim() !== "";
  for (let i = 0; i < 250 && !written(); i++) await new Promise((r) => setTimeout(r, 20));
};

describe("the keeper", () => {
  const script = keeperScript({
    name: "pompom-0123456789ab",
    program: [
      "C:\\Users\\a\\AppData\\Local\\Programs\\Pompom\\current\\libexec\\node.exe",
      "main.js",
      "serve",
      "--vault",
      'C:\\Users\\a\\My "Notes"',
    ],
    env: { POMPOM_HOME: "C:\\Users\\a\\P" },
    log: "C:\\Users\\a\\AppData\\Local\\Pompom\\logs\\pompom-0123456789ab.log",
    definition: "C:\\Users\\a\\AppData\\Local\\Pompom\\bin\\pompom-0123456789ab.json",
  });

  it("starts Pompom with no window and waits for it, by a command line the C runtime reads back whole", () => {
    expect(script).toContain("code = sh.Run(Through(line, TrialDir(), True), 0, True)");
    expect(script).toContain(
      'line = "C:\\Users\\a\\AppData\\Local\\Programs\\Pompom\\current\\libexec\\node.exe main.js serve --vault ""C:\\Users\\a\\My \\""Notes\\"""""',
    );
    expect(script).toContain(
      'Const RUN_VALUE = "HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run\\pompom-0123456789ab"',
    );
  });

  it("sets Pompom's own variables, clears Node's, and names the log and the service", () => {
    expect(script).toContain('env("POMPOM_HOME") = "C:\\Users\\a\\P"');
    expect(script).toContain(
      `env("${LOG_VARIABLE}") = "C:\\Users\\a\\AppData\\Local\\Pompom\\logs\\pompom-0123456789ab.log"`,
    );
    expect(script).toContain(`env("${SERVICE_VARIABLE}") = "1"`);
    expect(script).toContain('env.Remove "NODE_OPTIONS"');
    expect(script).toContain('env.Remove "NAPI_RS_NATIVE_LIBRARY_PATH"');
    expect(() =>
      keeperScript({ name: "n", program: ["x"], env: { "A B": "1" }, log: "l", definition: "d" }),
    ).toThrow(/variable name/);
  });

  it("stops when its value is removed or Pompom stopped cleanly, removes the service when Pompom is gone, and slows its restarts", () => {
    expect(script).toContain("If code = 0 Then WScript.Quit 0");
    expect(script).toContain("If Not StillInstalled() Then WScript.Quit 0");
    // Only "not found" is a value taken away; a read that failed another way is not (24 December 2026).
    expect(script).toContain("StillInstalled = (Err.Number <> &H80070002)");
    expect(script).toContain(
      "If Not fso.FileExists(Through(program, VersionDir(), False)) And Not fso.FolderExists(",
    );
    expect(script).toContain("sh.RegDelete RUN_VALUE");
    expect(script).toContain("delay = delay * 2");
    expect(script).toContain("If delay > 60 Then delay = 60");
    // An update or an install run again moves `current`: minutes, not seconds, before it decides
    // Pompom is gone.
    expect(KEEPER_WAIT_SECONDS).toBeGreaterThanOrEqual(300);
    expect(script).toContain(`waited < ${KEEPER_WAIT_SECONDS}`);
  });

  it("keeps a % in a path as itself, though WScript.Shell's Run expands %NAME%", () => {
    const s = keeperScript({
      name: "pompom-0123456789ab",
      program: ["C:\\P\\node.exe", "main.js", "serve", "--vault", "C:\\Notes\\%USERNAME%"],
      env: {},
      log: "l",
      definition: "d",
    });
    expect(s).toContain(`env("${PERCENT_VARIABLE}") = "%"`);
    expect(s).toContain(
      'line = "C:\\P\\node.exe main.js serve --vault C:\\Notes\\%POMPOM_PERCENT%USERNAME%POMPOM_PERCENT%"',
    );
    // Run's one pass of expansion, as ExpandEnvironmentStrings makes it, gives the path back whole.
    const expand = (line: string, env: Record<string, string>) =>
      line.replace(/%([^%]+)%/g, (whole, name: string) => env[name] ?? whole);
    for (const path of ["C:\\Notes\\%USERNAME%", "100% & 50%", "%%", "a%b%c%d", "%PATH"])
      expect(
        expand(keptPercents(path), { [PERCENT_VARIABLE]: "%", USERNAME: "Me", PATH: "x" }),
      ).toBe(path);
    // The variable is set before the line is run.
    expect(s.indexOf(`env("${PERCENT_VARIABLE}")`)).toBeLessThan(s.indexOf("sh.Run(line"));
  });

  it("is written as UTF-16 with a byte order mark and Windows line ends, so a name in Chinese stays whole", () => {
    const bytes = keeperBytes("a\n笔记\n");
    expect([...bytes.subarray(0, 2)]).toEqual([0xff, 0xfe]);
    expect(bytes.subarray(2).toString("utf16le")).toBe("a\r\n笔记\r\n");
    expect(vbsString('say "hi"')).toBe('"say ""hi"""');
    expect(() => vbsString("a\r\nb")).toThrow(/line break/);
  });
});

describe("a restart asked of the keeper's server (the move to HTTPS)", () => {
  it("a wscript that cannot be started never ends this process; the Run key is still written", async () => {
    wscript = join(dir, "no-wscript");
    await installService({ ...parts(), program: program() });
    // The spawn's error comes a turn later: without its listener it is an uncaught exception.
    await new Promise((r) => setTimeout(r, 200));
    expect(Object.keys(runKey.values)).toHaveLength(1);
  });

  it("is any end but 0 to the keeper, as written since alpha.20, so exit 75 brings it back and 0 does not", () => {
    const k = keeperScript({
      name: "pompom-0123456789ab",
      program: ["C:\\P\\current\\libexec\\node.exe", "main.js", "serve"],
      env: {},
      log: "C:\\l.log",
      definition: "C:\\d.json",
    });
    // The one test of the exit: 0 stops for good; anything else starts Pompom again.
    expect(k.match(/code = /g)).toEqual(["code = ", "code = ", "code = "]);
    // A start Windows refuses raises an error instead of giving a code: it counts as a failed one.
    expect(k).toMatch(
      /code = 1\n {4}On Error Resume Next\n {4}code = sh\.Run\(.*\n {4}If Err\.Number <> 0 Then\n {6}SayRefused Err\.Number\n {4}Else\n {6}refused = False\n {4}End If\n {4}Err\.Clear\n {4}On Error GoTo 0\n/,
    );
    expect(k).toContain("If code = 0 Then WScript.Quit 0");
    expect(k).not.toMatch(/code\s*=\s*75|code\s*<>/);
  });

  it("restarts only an installed service, and says when the new server did not come back", async () => {
    expect(await restartService(parts())).toBe(false);
    expect(server.restarts).toBe(0);
    await installService({ ...parts(), program: program() });
    expect(await restartService(parts())).toBe(true);
    server.restartAnswer = "by hand";
    expect(await restartService(parts())).toBe(false);
    server.restartAnswer = "not back";
    const e = await restartService(parts()).catch((x) => x);
    expect(e).toBeInstanceOf(NotBack);
    expect(e.message).toBe(
      `Pompom did not start again on HTTPS within ${RESTART_WAIT_MS / 1000} seconds. Run pompom open again in a minute; if it still does not open, pompom doctor says why.`,
    );
    expect(RESTART_WAIT_MS).toBe(90_000);
  });
});

describe("the login service on Windows", () => {
  it.skipIf(!standInsRun)(
    "is one value per vault under the Run key, starting the keeper through wscript",
    async () => {
      const s = await installService({ ...parts(), program: program(), env: { POMPOM_HOME: "x" } });
      const name = runName(vault);
      expect(name).toMatch(/^pompom-[0-9a-f]{12}$/);
      const keeper = join(dir, "machine", "bin", `${name}.vbs`);
      expect(runKey.values).toEqual({ [name]: runCommand(wscript, keeper) });
      expect(runCommand("C:\\Windows\\System32\\wscript.exe", "C:\\P P\\k.vbs")).toBe(
        'C:\\Windows\\System32\\wscript.exe //B //Nologo "C:\\P P\\k.vbs"',
      );
      expect(s).toMatchObject({
        label: name,
        definition: keeper,
        installed: true,
        programFound: true,
        pointsHere: true,
      });
      expect(readFileSync(keeper).subarray(0, 2)).toEqual(Buffer.from([0xff, 0xfe]));
      await waitFor(join(dir, "started"));
      expect(readFileSync(join(dir, "started"), "utf8").split("\n").slice(0, 3)).toEqual([
        "//B",
        "//Nologo",
        keeper,
      ]);
      expect(await installedVaults(parts())).toEqual([vault]);
    },
  );

  it("names the port its definition gives Pompom, for keeping an install's port (finding 12)", async () => {
    expect(await definedPort(parts())).toBeNull();
    await installService({ ...parts(), program: [...program(), "--port", "4748"], port: 4748 });
    expect(await definedPort(parts())).toBe(4748);
  });

  it("installed again, ends the keeper holding the old command and stops its server cleanly first", async () => {
    await installService({ ...parts(), program: program() });
    server.pid = 4242;
    keepers.log.length = 0;
    const oldProgram = [...program(), "--cache-dir", "C:\\c"];
    await installService({ ...parts(), program: oldProgram });
    expect(server.stops).toBe(1);
    expect(keepers.log).toEqual(["keepers ended", "server stopped"]);
    expect(keepers.ended.at(-1)).toBe(join(dir, "machine", "bin", `${runName(vault)}.vbs`));
    expect(Object.keys(runKey.values)).toHaveLength(1);
    // A server that would not stop is said, never left beside a second one.
    server.pid = 4243;
    server.stopsOk = false;
    const definition = join(dir, "machine", "bin", `${runName(vault)}.json`);
    const keeper = join(dir, "machine", "bin", `${runName(vault)}.vbs`);
    const before = readFileSync(definition, "utf8");
    const kept = readFileSync(keeper);
    const registered = { ...runKey.values };
    const stop = vi.spyOn(server, "stop");
    await expect(installService({ ...parts(), program: program() })).rejects.toThrow(
      /did not stop/,
    );
    // The old server is looked for by the old command (stop finds it itself, never through running()).
    expect(stop).toHaveBeenCalledWith(vault, oldProgram);
    expect(readFileSync(definition, "utf8")).toBe(before);
    expect(readFileSync(keeper)).toEqual(kept);
    expect(runKey.values).toEqual(registered);
    expect(server.pid).toBe(4243);
  });

  it("says when its value points elsewhere or the program it starts is gone", async () => {
    const p = program();
    await installService({ ...parts(), program: p });
    const name = runName(vault);
    runKey.values[name] = "C:\\other.exe";
    rmSync(p[0] as string);
    expect(await serviceStatus(parts())).toMatchObject({
      installed: true,
      pointsHere: false,
      programFound: false,
    });
  });

  it("starts only when installed and not running, ending a keeper waiting to restart it first", async () => {
    expect(await startService(parts())).toBe(false);
    await installService({ ...parts(), program: program() });
    rmSync(join(dir, "started"), { force: true });
    keepers.ended.length = 0;
    expect(await startService(parts())).toBe(true);
    expect(keepers.ended).toEqual([join(dir, "machine", "bin", `${runName(vault)}.vbs`)]);
    server.pid = 7;
    expect(await startService(parts())).toBe(false);
    expect((await serviceStatus(parts())).pid).toBe(7);
  });

  it("counts the server its keeper started, not recorded yet, as running: still starting, never started again (Codex review)", async () => {
    await installService({ ...parts(), program: program() });
    keeperChild = 4321;
    expect(await serviceStatus(parts())).toMatchObject({ running: true, pid: 4321 });
    keepers.ended.length = 0;
    // Asked to start while it starts: it is starting, so nothing ended and pompom open waits.
    expect(await startService(parts())).toBe(true);
    expect(keepers.ended).toEqual([]);
    // Recorded, it is the recorded one; with neither, not running.
    server.pid = 7;
    expect((await serviceStatus(parts())).pid).toBe(7);
    server.pid = null;
    keeperChild = null;
    expect((await serviceStatus(parts())).running).toBe(false);
  });

  it("is unsure, never stopped, when Windows cannot say whether the keeper's server runs (Claude review)", async () => {
    await installService({ ...parts(), program: program() });
    keeperUnsure = true;
    expect(await serviceStatus(parts())).toMatchObject({ running: false, unsure: true });
    keeperUnsure = false;
    expect((await serviceStatus(parts())).unsure).toBeUndefined();
  });

  it("removed, ends the servers its keeper started with it, all but the recorded one, stopped cleanly (Codex review)", async () => {
    await installService({ ...parts(), program: program() });
    keepers.asked.length = 0;
    await removeService(parts());
    expect(keepers.asked).toHaveLength(1);
    expect(keepers.asked[0]).toMatchObject({ servers: true });
    expect(keepers.asked[0]?.record).toMatch(/server\.json$/);
  });

  it("removed while Windows will not end a server its keeper started, says so, never that it stopped (Codex review)", async () => {
    await installService({ ...parts(), program: program() });
    keepers.end = async () => {
      throw new Error("Windows did not say which of Pompom's keepers run.");
    };
    await expect(removeService(parts())).rejects.toThrow(/Windows did not end the Pompom starting/);
  });

  it.runIf(process.platform === "win32")(
    "finds the server a real keeper started, by its parent keeper, and none before",
    async () => {
      const keepers = keepersThrough(powershellPath());
      const keeper = join(dir, "keeper.vbs");
      writeFileSync(
        keeper,
        `CreateObject("WScript.Shell").Run """${process.execPath}"" -e ""setTimeout(function(){},60000)""", 0, True\r\n`,
        "latin1",
      );
      expect(await keepers.serverOf(keeper)).toBeNull();
      const w = spawn(system32("wscript.exe"), ["//B", "//Nologo", keeper], { stdio: "ignore" });
      try {
        let found: number | null = null;
        await vi.waitFor(
          async () => {
            found = await keepers.serverOf(keeper);
            expect(found).toBeTypeOf("number");
          },
          { timeout: 30_000, interval: 500 },
        );
        expect(found).not.toBe(w.pid);
        // Ended with its keeper, and known by it then, so none is left.
        expect(await keepers.end(keeper, { servers: true })).toBe(1);
        const child = found as unknown as number;
        await vi.waitFor(() => expect(() => process.kill(child, 0)).toThrow(), { timeout: 10_000 });
      } finally {
        await keepers.end(keeper, { servers: true }).catch(() => 0);
      }
    },
    60_000,
  );

  it("never asks Windows for a keeper's server when no service is installed", async () => {
    keeperChild = 4321;
    expect((await serviceStatus(parts())).running).toBe(false);
  });

  it.skipIf(!standInsRun)(
    "leaves a keeper whose server is starting to it, never a second one beside it (the Windows 11 test machine: pompom open while the server moved to an update)",
    async () => {
      await installService({ ...parts(), program: program() });
      // The keeper installing starts is waited for, so its mark is never taken for a second one.
      await vi.waitFor(() => expect(existsSync(join(dir, "started"))).toBe(true), {
        timeout: 10_000,
      });
      rmSync(join(dir, "started"), { force: true });
      keepers.ended.length = 0;
      keeperServing = true;
      // Starting, so pompom open waits for its record; nothing ended, nothing started.
      expect(await startService(parts())).toBe(true);
      expect(keepers.ended).toEqual([]);
      expect(existsSync(join(dir, "started"))).toBe(false);
    },
  );

  it("removed, takes its value away, stops the server cleanly and leaves no file", async () => {
    await installService({ ...parts(), program: program() });
    server.pid = 99;
    expect(await removeService(parts())).toBe(true);
    expect(runKey.values).toEqual({});
    expect(server.stops).toBe(1);
    expect(existsSync(join(dir, "machine", "bin", `${runName(vault)}.vbs`))).toBe(false);
    expect(existsSync(join(dir, "machine", "bin", `${runName(vault)}.json`))).toBe(false);
    expect(await removeService(parts())).toBe(false);
    expect(await installedVaults(parts())).toEqual([]);
  });

  it("removed from another logon session (SSH), still stops the desktop's server running() cannot see", async () => {
    await installService({ ...parts(), program: program() });
    server.otherSession = 99;
    expect(await removeService(parts())).toBe(true);
    expect(server.stops).toBe(1);
    expect(server.otherSession).toBe(null);
  });

  it("installed again from another logon session, stops the desktop's server before starting", async () => {
    await installService({ ...parts(), program: program() });
    server.otherSession = 99;
    await installService({ ...parts(), program: program() });
    expect(server.stops).toBe(1);
    expect(server.otherSession).toBe(null);
  });

  it("removed while its server will not stop, says so, with nothing left to start it", async () => {
    await installService({ ...parts(), program: program() });
    server.pid = 99;
    server.stopsOk = false;
    await expect(removeService(parts())).rejects.toThrow(/did not stop/);
    expect(runKey.values).toEqual({});
    expect(existsSync(join(dir, "machine", "bin", `${runName(vault)}.vbs`))).toBe(false);
  });

  it("never touches the user's own registry or programs under the test runner", async () => {
    await expect(serviceStatus({ vault })).rejects.toThrow(/never the real ones/);
  });
});

/**
 * The stand-in PowerShell is a shell script, which Windows cannot run (Windows CI 41837708052:
 * spawn ENOENT); Windows itself runs the real PowerShell in the by-hand passes on the Windows 11 test machine.
 */
const standInsRun = process.platform !== "win32";
describe.skipIf(!standInsRun)("the Run key through PowerShell", () => {
  it("passes names and command lines on its input, never as arguments, and only Pompom's", async () => {
    const ps = join(dir, "powershell");
    const answer = join(dir, "answer");
    writeFileSync(answer, powershellInput(true));
    writeFileSync(
      ps,
      `#!/bin/sh\nprintf '%s\\n' "$@" > "${dir}/args"\ncat > "${dir}/input"\ncat "${answer}"\n`,
    );
    chmodSync(ps, 0o755);
    const key = runKeyThrough(ps);
    const command = 'C:\\Windows\\System32\\wscript.exe //B //Nologo "C:\\Users\\笔记\\k.vbs"';
    await key.set("pompom-0123456789ab", command);
    const input = JSON.parse(
      Buffer.from(readFileSync(join(dir, "input"), "utf8"), "base64").toString(),
    );
    expect(input).toEqual({ name: "pompom-0123456789ab", command });
    expect(readFileSync(join(dir, "args"), "utf8")).not.toContain("wscript");
    await expect(key.set("OneDrive", "x")).rejects.toThrow(/Not one of Pompom's/);
    await expect(key.delete("pompom-x")).rejects.toThrow(/Not one of Pompom's/);
    expect(await key.delete("pompom-0123456789ab")).toBe(true);
    writeFileSync(
      answer,
      powershellInput({ "pompom-0123456789ab": command, "pompom-bad": "x", Other: "y" }),
    );
    expect(await key.list()).toEqual({ "pompom-0123456789ab": command });
  });

  it("copes with a person who has no Run key yet: list finds none, set makes it, delete finds none", async () => {
    const ps = join(dir, "powershell");
    writeFileSync(
      ps,
      `#!/bin/sh\nprintf '%s\\n' "$@" > "${dir}/args"\ncat > /dev/null\nprintf '%s' "${powershellInput(null)}"\n`,
    );
    chmodSync(ps, 0o755);
    const key = runKeyThrough(ps);
    const script = async (act: () => Promise<unknown>) => {
      await act();
      const encoded = readFileSync(join(dir, "args"), "utf8").trim().split("\n").pop() ?? "";
      return Buffer.from(encoded, "base64").toString("utf16le");
    };
    expect(await script(() => key.list())).toContain(
      "Get-Item -LiteralPath 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Run' -ErrorAction SilentlyContinue",
    );
    expect(await script(() => key.set("pompom-0123456789ab", "x"))).toContain(
      "CurrentUser.CreateSubKey('Software\\Microsoft\\Windows\\CurrentVersion\\Run')",
    );
    expect(await script(() => key.delete("pompom-0123456789ab"))).toContain(
      "-ErrorAction SilentlyContinue",
    );
  });
});

describe("stopping the server the service started", () => {
  /** A process standing for whatever has the recorded number now. */
  const someProcess = () => spawn("sleep", ["30"], { stdio: "ignore" });
  const isAlive = (pid: number) => {
    try {
      process.kill(pid, 0);
      return true;
    } catch {
      return false;
    }
  };

  /** A server with the proofs on loopback, saying it is `instance`; its way in, and a record of `pid`. */
  async function recorded(pid: number, says: { instance: string }) {
    const key = newProofKey();
    const http = createServer(
      proofGuard(key, (_req, res) => {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ stopping: true, instance: says.instance }));
      }),
    );
    await new Promise<void>((r) => http.listen({ host: "127.0.0.1", port: 0 }, () => r()));
    const way = join(dir, "machine", "run", "0123456789abcdef.key");
    mkdirSync(join(dir, "machine", "run"), { recursive: true });
    writeFileSync(way, wayInText({ key, port: (http.address() as AddressInfo).port }));
    const cache = join(dir, "cache");
    mkdirSync(cache, { recursive: true });
    writeFileSync(
      join(cache, "server.json"),
      JSON.stringify({ pid, port: 4747, instance: "abc123", vault, socket: way }),
    );
    return { http, program: ["node.exe", "main.js", "serve", "--cache-dir", cache] };
  }

  /** A server with the proofs on loopback answering each request by `answer`; its way in. */
  async function provingServer(
    name: string,
    answer: (method: string, path: string) => { status: number; json: unknown },
  ) {
    const key = newProofKey();
    const asked: string[] = [];
    const http = createServer(
      proofGuard(key, (req, res) => {
        asked.push(`${req.method} ${req.url}`);
        const a = answer(req.method ?? "", req.url ?? "");
        res.writeHead(a.status, { "content-type": "application/json" });
        res.end(JSON.stringify(a.json));
      }),
    );
    await new Promise<void>((r) => http.listen({ host: "127.0.0.1", port: 0 }, () => r()));
    mkdirSync(join(dir, "machine", "run"), { recursive: true });
    const way = join(dir, "machine", "run", `${name}.key`);
    writeFileSync(way, wayInText({ key, port: (http.address() as AddressInfo).port }));
    return { http, way, asked };
  }
  const cache = () => join(dir, "cache");
  const record = (instance: string, way: string) => {
    mkdirSync(cache(), { recursive: true });
    writeFileSync(
      join(cache(), "server.json"),
      JSON.stringify({ pid: process.pid, port: 4747, instance, vault, socket: way }),
    );
  };
  const cached = () => ["node.exe", "main.js", "serve", "--cache-dir", cache()];

  it("asks the running server to restart, then waits for a new one proving itself serving HTTPS", async () => {
    const fresh = await provingServer("0000000000000002", () => ({
      status: 200,
      json: { https: true, unsaved: false, instance: "new" },
    }));
    const old = await provingServer("0000000000000001", (method, path) => {
      // Answers, then ends; its keeper starts the new one, which records itself.
      if (method === "POST" && path === "/control/restart")
        setTimeout(() => record("new", fresh.way), 300);
      return { status: 200, json: { restarting: true, instance: "old" } };
    });
    try {
      record("old", old.way);
      const r = await serverControl({ restartWaitMs: 5000 }).restart(vault, cached());
      expect(r).toBe("restarted");
      expect(old.asked).toEqual(["POST /control/restart"]);
      expect(fresh.asked.at(-1)).toBe("GET /control/https");
    } finally {
      old.http.close();
      fresh.http.close();
    }
  });

  it("leaves a server started by hand running, by its own word, since it would not come back", async () => {
    const byHand = await provingServer("0000000000000003", () => ({
      status: 409,
      json: { byHand: true, instance: "mine" },
    }));
    try {
      record("mine", byHand.way);
      expect(await serverControl({ restartWaitMs: 2000 }).restart(vault, cached())).toBe("by hand");
      // Another instance saying "by hand" is not this server's word: waited for, then not back.
      record("other", byHand.way);
      expect(await serverControl({ restartWaitMs: 800 }).restart(vault, cached())).toBe("not back");
    } finally {
      byHand.http.close();
    }
  });

  it("is not back when the new server serves plain HTTP, says another instance, or never comes", async () => {
    const plain = await provingServer("0000000000000004", () => ({
      status: 200,
      json: { https: false, unsaved: false, instance: "new" },
    }));
    const liar = await provingServer("0000000000000005", () => ({
      status: 200,
      json: { https: true, unsaved: false, instance: "someone" },
    }));
    try {
      const old = await provingServer("0000000000000006", () => ({
        status: 404,
        json: {},
      }));
      record("old", old.way);
      // An older server without the route, and nothing new: not back.
      expect(await serverControl({ restartWaitMs: 800 }).restart(vault, cached())).toBe("not back");
      old.http.close();
      record("new", plain.way);
      expect(await serverControl({ restartWaitMs: 800 }).restart(vault, cached())).toBe("not back");
      record("new", liar.way);
      expect(await serverControl({ restartWaitMs: 800 }).restart(vault, cached())).toBe("not back");
    } finally {
      plain.http.close();
      liar.http.close();
    }
  });

  it("waits for a new server when none was running (one ending as Pompom moved)", async () => {
    const fresh = await provingServer("0000000000000007", () => ({
      status: 200,
      json: { https: true, unsaved: false, instance: "new" },
    }));
    try {
      setTimeout(() => record("new", fresh.way), 300);
      expect(await serverControl({ restartWaitMs: 5000 }).restart(vault, cached())).toBe(
        "restarted",
      );
    } finally {
      fresh.http.close();
    }
  });

  it("never ends a process that took a crashed server's number, nor waits for it", async () => {
    const other = someProcess();
    const pid = other.pid as number;
    const { http, program } = await recorded(pid, { instance: "someone else" });
    try {
      const began = Date.now();
      expect(await serverControl({ waitMs: 5000 }).stop(vault, program)).toBe(false);
      expect(Date.now() - began).toBeLessThan(4000);
      expect(isAlive(pid)).toBe(true);
      // Nothing answering at all (the crash left the record): the same.
      http.close();
      expect(await serverControl({ waitMs: 200 }).stop(vault, program)).toBe(false);
      expect(isAlive(pid)).toBe(true);
    } finally {
      other.kill();
      http.close();
    }
  });

  it("ends the recorded process only when the server, proving itself, says it is that one", async () => {
    const stuck = someProcess();
    const pid = stuck.pid as number;
    const { http, program } = await recorded(pid, { instance: "abc123" });
    try {
      expect(await serverControl({ waitMs: 200 }).stop(vault, program)).toBe(true);
      await new Promise((r) => setTimeout(r, 100));
      expect(isAlive(pid)).toBe(false);
    } finally {
      stuck.kill();
      http.close();
    }
  });
});
