// A version that will not start goes back by itself (docs/update-resilience-plan.md, 2.1): the
// trial the updater writes, the keepers' counting and going back, run as the system runs them, and
// the earlier version's server finishing it.
import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { keeperSource } from "../service/launcher.ts";
import { systemdKeeperSource } from "../service/systemd.ts";
import { currentName, type Install, moveCurrent } from "./stage.ts";
import {
  notTheVersion,
  notTheVersions,
  proveTrial,
  readTrial,
  StartCount,
  TRIAL_COUNT_VARIABLE,
  TRIAL_FILE,
  TRIAL_STARTS,
  takeBackStart,
  wentBackFrom,
  writeTrial,
} from "./trial.ts";
import { activateStaged, finishGoingBack, readState, setUpdates } from "./updater.ts";

const OLD = "1.0.0";
const NEW = "1.1.0";

let dir: string;
let data: string;
const install = (): Install => ({ data, running: join(data, "versions", OLD) });

/** A version folder whose program says which version it is and what it was given. */
function version(v: string) {
  const folder = join(data, "versions", v);
  for (const sub of ["bin", "libexec", "lib"]) mkdirSync(join(folder, sub), { recursive: true });
  writeFileSync(join(folder, "bin", "pompom"), `#!/bin/sh\necho "${v} $*"\n`, { mode: 0o755 });
  writeFileSync(join(folder, "libexec", process.platform === "win32" ? "node.exe" : "node"), "");
  writeFileSync(join(folder, "lib", "main.js"), "");
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "pompom-trial-"));
  data = join(dir, "Pompom");
  version(OLD);
  version(NEW);
  moveCurrent(install(), OLD);
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const parts = () =>
  readdirSync(data)
    .filter((n) => n.startsWith("update-"))
    .sort();

describe("the trial", () => {
  it("is written before current moves, and a later move starts afresh", async () => {
    writeFileSync(
      join(data, "update-state.json"),
      JSON.stringify({ serials: {}, accepted: {}, rejected: [], staged: NEW }),
    );
    await setUpdates(install(), true, OLD);
    // Parts of an earlier trial, which a new move takes away.
    writeFileSync(join(data, "update-count-0123456789abcdef-svc"), "3\n");
    writeFileSync(join(data, "update-back-0123456789abcdef"), "");
    const moved = await activateStaged(install(), { ask: async () => {} });
    expect(moved.state).toBe("moved");
    const trial = readTrial(install());
    expect(trial).toMatchObject({ from: OLD, to: NEW });
    expect(trial?.id).toMatch(/^[0-9a-f]{16}$/);
    expect(currentName(install())).toBe(NEW);
    expect(parts()).toEqual([TRIAL_FILE, "update-state.json"].sort());
  });

  it("is refused for a version name a keeper could not read safely", () => {
    expect(() => writeTrial(install(), OLD, "1.1.0; rm -rf ~")).toThrow(/cannot read/);
    expect(existsSync(join(data, TRIAL_FILE))).toBe(false);
  });

  it("is not read when it is not whole", () => {
    for (const text of [
      "",
      "abc\n1.0.0\n1.1.0\n",
      "0123456789abcdef\n1.0.0\n",
      "0123456789abcdef\n../x\n1.1.0\n",
    ]) {
      writeFileSync(join(data, TRIAL_FILE), text);
      expect(readTrial(install()), text).toBeUndefined();
    }
  });

  it("is proven only by the version on trial while current leads to it", () => {
    writeTrial(install(), OLD, NEW);
    expect(proveTrial(install(), NEW)).toBe(false); // current still on the old one
    moveCurrent(install(), NEW);
    expect(proveTrial(install(), OLD)).toBe(false);
    expect(proveTrial(install(), NEW)).toBe(true);
    const id = readTrial(install())?.id;
    expect(existsSync(join(data, `update-proven-${id}`))).toBe(true);
  });
});

describe("a start that stops for a cause that is not the version's", () => {
  it("takes back only its own start, never the failed starts before it (ultrareview)", () => {
    const count = join(data, "update-count-0123456789abcdef-svc");
    writeFileSync(count, "3\n");
    takeBackStart({ [TRIAL_COUNT_VARIABLE]: count });
    expect(readFileSync(count, "utf8").trim()).toBe("2");
    writeFileSync(count, "0\n");
    takeBackStart({ [TRIAL_COUNT_VARIABLE]: count });
    expect(readFileSync(count, "utf8").trim()).toBe("0");
    // Only a count file is ever written.
    const other = join(data, "update-state.json");
    writeFileSync(other, "{}");
    takeBackStart({ [TRIAL_COUNT_VARIABLE]: other });
    expect(readFileSync(other, "utf8")).toBe("{}");
  });

  it("taken back once only, however many times it is told", () => {
    const count = join(data, "update-count-0123456789abcdef-svc");
    writeFileSync(count, "3\n");
    const start = StartCount.of({ [TRIAL_COUNT_VARIABLE]: count });
    start?.takeBack();
    start?.takeBack();
    start?.settle();
    start?.failed();
    expect(readFileSync(count, "utf8").trim()).toBe("2");
  });

  it("serving a while takes the start back for now; an end with an error after counts it again (ultrareview)", () => {
    const count = join(data, "update-count-0123456789abcdef-svc");
    writeFileSync(count, "3\n");
    const start = StartCount.of({ [TRIAL_COUNT_VARIABLE]: count });
    start?.settle();
    // A Windows session ended now leaves it taken back: no signal, nothing more runs.
    expect(readFileSync(count, "utf8").trim()).toBe("2");
    start?.failed();
    expect(readFileSync(count, "utf8").trim()).toBe("3");
    // A stop as asked after settling takes nothing more back.
    writeFileSync(count, "3\n");
    const again = StartCount.of({ [TRIAL_COUNT_VARIABLE]: count });
    again?.settle();
    again?.takeBack();
    again?.failed();
    expect(readFileSync(count, "utf8").trim()).toBe("2");
  });

  it("is told by the system's own code, through Pompom's errors' causes", () => {
    const held = Object.assign(new Error("Port taken."), {
      cause: Object.assign(new Error("listen"), { code: "EADDRINUSE" }),
    });
    expect(notTheVersions(held)).toBe(true);
    expect(notTheVersions(Object.assign(new Error("full"), { code: "ENOSPC" }))).toBe(true);
    // SQLite's own word for a full disk, under the server's error for the vault lock (Codex).
    const sqlite = Object.assign(new Error("database or disk is full"), { code: "SQLITE_FULL" });
    expect(notTheVersions(new Error("Could not open the vault.", { cause: sqlite }))).toBe(true);
    // Pompom's own mark, for a fault with no system code (the port held for the service, the
    // vault open elsewhere), also through a cause (ultrareview).
    expect(notTheVersions(notTheVersion(new Error("could not hold port")))).toBe(true);
    expect(notTheVersions(new Error("wrapped", { cause: notTheVersion(new Error("held")) }))).toBe(
      true,
    );
    expect(notTheVersions(new TypeError("x is undefined"))).toBe(false);
    expect(notTheVersions(undefined)).toBe(false);
  });
});

describe("the earlier version's server finishing the going back", () => {
  const begin = () => {
    const trial = writeTrial(install(), OLD, NEW);
    moveCurrent(install(), NEW);
    writeFileSync(join(data, `update-back-${trial.id}`), "");
    return trial;
  };

  it("records the version as gone back from, moves current back, then takes the marker away", async () => {
    begin();
    expect(await finishGoingBack(install())).toBe(
      `${NEW} did not start, so Pompom went back to ${OLD}.`,
    );
    expect(currentName(install())).toBe(OLD);
    expect(readState(install()).rejected).toEqual([NEW]);
    expect(wentBackFrom(install())).toBeUndefined();
    // The trial ends with it, counts and all: the version installed again by hand later is not
    // sent back by them (Claude review).
    expect(readTrial(install())).toBeUndefined();
    expect(parts().filter((n) => /^update-(trial|count|back|proven)/.test(n))).toEqual([]);
    // Nothing more to do the next time.
    expect(await finishGoingBack(install())).toBeUndefined();
  });

  it("leaves a version proven meanwhile by another notebook's server (Claude review)", async () => {
    const trial = begin();
    writeFileSync(join(data, `update-proven-${trial.id}`), "");
    expect(await finishGoingBack(install())).toBeUndefined();
    expect(currentName(install())).toBe(NEW);
    expect(readState(install()).rejected).toEqual([]);
    expect(wentBackFrom(install())).toBeUndefined();
  });

  it("never moves to a version before that is no longer whole, and says so (Claude review)", async () => {
    begin();
    rmSync(join(data, "versions", OLD, "lib"), { recursive: true });
    expect(await finishGoingBack(install())).toMatch(/no longer here.*install line/);
    expect(currentName(install())).toBe(NEW);
    expect(readState(install())).toMatchObject({ stuck: true });
    expect(wentBackFrom(install())).toBeUndefined();
  });

  it("never overwrites a newer version installed meanwhile", async () => {
    begin();
    version("1.2.0");
    moveCurrent(install(), "1.2.0");
    expect(await finishGoingBack(install())).toBeUndefined();
    expect(currentName(install())).toBe("1.2.0");
    expect(readState(install()).rejected).toEqual([]);
    expect(wentBackFrom(install())).toBeUndefined();
  });

  it("does nothing without the marker", async () => {
    writeTrial(install(), OLD, NEW);
    moveCurrent(install(), NEW);
    expect(await finishGoingBack(install())).toBeUndefined();
    expect(currentName(install())).toBe(NEW);
  });
});

/** The Mac's and Linux's keepers, run as their services run them. */
const KEEPERS = [
  {
    system: "macOS",
    source: () => keeperSource("/usr/bin/true", 0),
    args: (program: string) => [
      "gui/501/local.pompom.x",
      join(dir, "LaunchAgents", "local.pompom.x.plist"),
      program,
      "serve",
    ],
    service: "local.pompom.x",
  },
  {
    system: "Linux",
    source: () => systemdKeeperSource("/usr/bin/true", 0),
    args: (program: string) => ["pompom-x", join(dir, "systemd", "user"), program, "serve"],
    service: "pompom-x",
  },
];

describe.skipIf(process.platform === "win32").each(KEEPERS)("$system's keeper", (k) => {
  let keeper: string;
  let link: string;
  beforeEach(() => {
    keeper = join(dir, "pompom-keeper");
    writeFileSync(keeper, k.source(), { mode: 0o700 });
    // The service names the link on the PATH, which leads to current's program.
    mkdirSync(join(dir, "bin"));
    link = join(dir, "bin", "pompom");
    symlinkSync(join(data, "current", "bin", "pompom"), link);
  });
  const start = () => {
    const r = spawnSync(keeper, k.args(link), {
      encoding: "utf8",
      env: { PATH: "/usr/bin:/bin" },
    });
    return { said: r.stdout.trim(), stderr: r.stderr };
  };

  it(`counts each start of the version on trial, and at ${TRIAL_STARTS} with nothing proven starts the one before`, () => {
    const trial = writeTrial(install(), OLD, NEW);
    moveCurrent(install(), NEW);
    for (let n = 1; n <= TRIAL_STARTS; n++) {
      expect(start().said).toBe(`${NEW} serve`);
      expect(readFileSync(join(data, `update-count-${trial.id}-${k.service}`), "utf8").trim()).toBe(
        String(n),
      );
    }
    const back = start();
    expect(back.said).toBe(`${OLD} serve`);
    expect(back.stderr).toContain(`${NEW} did not start`);
    expect(existsSync(join(data, `update-back-${trial.id}`))).toBe(true);
    // The keeper never moves current; the earlier version's server does.
    expect(currentName(install())).toBe(NEW);
    expect(start().said).toBe(`${OLD} serve`);
  });

  it("stops counting once the version is proven", () => {
    const trial = writeTrial(install(), OLD, NEW);
    moveCurrent(install(), NEW);
    proveTrial(install(), NEW);
    for (let n = 0; n < TRIAL_STARTS + 2; n++) expect(start().said).toBe(`${NEW} serve`);
    expect(existsSync(join(data, `update-count-${trial.id}-${k.service}`))).toBe(false);
  });

  it("counts nothing while current does not lead to the version on trial", () => {
    const trial = writeTrial(install(), OLD, NEW);
    for (let n = 0; n < TRIAL_STARTS + 2; n++) expect(start().said).toBe(`${OLD} serve`);
    expect(existsSync(join(data, `update-count-${trial.id}-${k.service}`))).toBe(false);
  });

  it("starts current as usual when the version before has gone", () => {
    writeTrial(install(), OLD, NEW);
    moveCurrent(install(), NEW);
    rmSync(join(data, "versions", OLD), { recursive: true });
    for (let n = 0; n < TRIAL_STARTS + 2; n++) expect(start().said).toBe(`${NEW} serve`);
  });

  it("leaves the start as it was when the trial is damaged", () => {
    moveCurrent(install(), NEW);
    writeFileSync(
      join(data, TRIAL_FILE),
      `0123456789abcdef\n$(touch ${join(dir, "ran")})\n${NEW}\n`,
    );
    writeFileSync(join(data, `update-count-0123456789abcdef-${k.service}`), "9\n");
    expect(start().said).toBe(`${NEW} serve`);
    expect(existsSync(join(dir, "ran"))).toBe(false);
  });

  it("gives the server its count, which a start stopped by a fault not the version's sets back", () => {
    const trial = writeTrial(install(), OLD, NEW);
    moveCurrent(install(), NEW);
    // The program here says the variable the keeper gave it.
    writeFileSync(
      join(data, "versions", NEW, "bin", "pompom"),
      `#!/bin/sh\necho "$${TRIAL_COUNT_VARIABLE}"\n`,
      { mode: 0o755 },
    );
    const count = join(data, `update-count-${trial.id}-${k.service}`);
    expect(start().said).toBe(count);
  });
});

/**
 * Windows' keeper, a VBScript, run by Windows' own cscript with a real Node standing in for each
 * version, which says which version it is and fails. Its Run value is a test key of its own, never
 * the real Run key, so nothing starts at sign-in.
 */
describe.runIf(process.platform === "win32")("Windows' keeper", () => {
  /** The keeper run to `starts` starts of a version on trial, and what it left when it did not get there. */
  async function run(
    damage: (node: string, before: string) => void,
    starts: number,
    { takeAway = false, counted = 0, forMs = 100_000 } = {},
  ) {
    const { keeperBytes, keeperScript } = await import("../service/windows-run.ts");
    const { spawn, spawnSync: call } = await import("node:child_process");
    const { copyFileSync, linkSync } = await import("node:fs");
    const said = join(dir, "said.txt");
    for (const v of [OLD, NEW]) {
      const node = join(data, "versions", v, "libexec", "node.exe");
      rmSync(node, { force: true });
      try {
        linkSync(process.execPath, node);
      } catch {
        copyFileSync(process.execPath, node);
      }
      writeFileSync(
        join(data, "versions", v, "lib", "main.js"),
        `require("node:fs").appendFileSync(${JSON.stringify(said)}, "${v} " + (process.env.${TRIAL_COUNT_VARIABLE} ? "counted" : "-") + "\\n"); process.exit(1);`,
      );
    }
    const nodeOf = (v: string) => join(data, "versions", v, "libexec", "node.exe");
    damage(nodeOf(NEW), nodeOf(OLD));
    const trial = writeTrial(install(), OLD, NEW);
    moveCurrent(install(), NEW);
    const name = `pompom-trialtest${process.pid}`;
    const key = `HKCU\\Software\\PompomTest\\${name}`;
    if (counted) writeFileSync(join(data, `update-count-${trial.id}-${name}`), `${counted}\r\n`);
    const log = join(dir, "keeper.log");
    const source = keeperScript({
      name,
      program: [
        join(data, "current", "libexec", "node.exe"),
        join(data, "current", "lib", "main.js"),
      ],
      env: {},
      log,
      definition: join(dir, "definition.json"),
      waitSeconds: 1,
    }).replace(/^Const RUN_VALUE = .*$/m, `Const RUN_VALUE = "${key}"`);
    const file = join(dir, "keeper.vbs");
    writeFileSync(file, keeperBytes(source));
    const added = call("reg", ["add", "HKCU\\Software\\PompomTest", "/v", name, "/d", "x", "/f"]);
    expect(added.status, String(added.stderr)).toBe(0);
    // Without //B, so an error that ends the keeper is written with its line, not swallowed.
    const keeper = spawn("cscript", ["//Nologo", file], { stdio: ["ignore", "pipe", "pipe"] });
    let words = "";
    for (const out of [keeper.stdout, keeper.stderr])
      out.on("data", (b: Buffer) => {
        words += b.toString();
      });
    const read = (path: string) => (existsSync(path) ? readFileSync(path, "utf8").trim() : "none");
    const lines = () => (existsSync(said) ? readFileSync(said, "utf8").trim().split(/\r?\n/) : []);
    const began = Date.now();
    let first = 0;
    try {
      // A keeper that has ended starts nothing more: no reason to wait for it.
      while (lines().length < starts && keeper.exitCode === null && Date.now() - began < forMs) {
        await new Promise((r) => setTimeout(r, 250));
        if (!first && lines().length) first = Date.now() - began;
      }
      if (takeAway) {
        call("reg", ["delete", "HKCU\\Software\\PompomTest", "/v", name, "/f"]);
        const until = Date.now() + 30_000;
        while (keeper.exitCode === null && Date.now() < until)
          await new Promise((r) => setTimeout(r, 100));
      }
      // Read before the value goes and the keeper is ended: whether it stopped, waits or was refused.
      const value = call("reg", ["query", "HKCU\\Software\\PompomTest", "/v", name]).status === 0;
      const left = [
        `the keeper: ${keeper.exitCode === null ? "still running" : `ended with ${keeper.exitCode}`}`,
        `its Run value: ${value ? "there" : "gone"}`,
        `first start: ${first ? `after ${first} ms` : "none"}, looked for ${Date.now() - began} ms`,
        `counted: ${read(join(data, `update-count-${trial.id}-${name}`))}`,
        `its words: ${words.trim() || "none"}`,
        `its log: ${read(log)}`,
      ].join("\n");
      return {
        lines: lines().slice(0, starts),
        left,
        trial,
        log: read(log),
        ended: keeper.exitCode,
      };
    } finally {
      call("reg", ["delete", "HKCU\\Software\\PompomTest", "/v", name, "/f"]);
      keeper.kill();
    }
  }

  it(`counts each start of the version on trial, and at ${TRIAL_STARTS} with nothing proven starts the one before`, async () => {
    const r = await run(() => {}, TRIAL_STARTS + 1);
    expect(r.lines, r.left).toEqual([
      ...Array.from({ length: TRIAL_STARTS }, () => `${NEW} counted`),
      `${OLD} -`,
    ]);
    expect(existsSync(join(data, `update-back-${r.trial.id}`))).toBe(true);
    expect(currentName(install())).toBe(NEW);
    expect(r.log).toContain(`${NEW} did not start`);
  }, 150_000);

  it.each([
    ["not a program at all", () => Buffer.from("not a program")],
    ["cut short", () => readFileSync(process.execPath).subarray(0, 1_000_000)],
  ])(
    "goes on after a start Windows refuses, so a version whose program is %s goes back too",
    async (_, bytes) => {
      const r = await run((node) => {
        // The link goes first, so the real Node is never written to.
        rmSync(node);
        writeFileSync(node, bytes());
      }, 1);
      expect(r.lines, r.left).toEqual([`${OLD} -`]);
      expect(existsSync(join(data, `update-back-${r.trial.id}`))).toBe(true);
      expect(r.log, r.left).toContain("Windows could not start Pompom (error ");
      expect(r.log).toContain(`${NEW} did not start`);
    },
    150_000,
  );

  it("says once that it goes back, however often Windows then refuses the version before it too", async () => {
    // Its tries come at 0, 2, 6 and 14 seconds.
    const r = await run(
      (...nodes) => {
        for (const node of nodes) {
          rmSync(node);
          writeFileSync(node, "not a program");
        }
      },
      1,
      { counted: TRIAL_STARTS, forMs: 20_000 },
    );
    expect(r.lines, r.left).toEqual([]);
    expect(r.ended, r.left).toBeNull();
    expect(r.log.split(`${NEW} did not start`), r.left).toHaveLength(2);
    expect(r.log.split("Windows could not start Pompom"), r.left).toHaveLength(2);
  }, 150_000);

  it("stops by itself once its Run value is taken away", async () => {
    const r = await run(() => {}, 1, { takeAway: true });
    expect(r.lines, r.left).toEqual([`${NEW} counted`]);
    expect(r.ended, r.left).toBe(0);
    expect(r.left).toContain("its Run value: gone");
  }, 150_000);
});
