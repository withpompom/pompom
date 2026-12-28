// A computer shared by two people (part 4 finding 12, docs/shared-mac-port-plan.md): the first
// Pompom keeps 4747, another person's gets the next free port, kept for them; a port is this
// person's only once their own Pompom serves it.

import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { createServer as createHttpServer } from "node:http";
import { createServer, type Server } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { Context, type ShellPowers } from "../commands/context.ts";
import { PlainError } from "../commands/registry.ts";
import {
  STARTING_SLOWLY,
  STILL_STARTING,
  STILL_STOPPING,
  STOPPED_STARTING,
  startCommand,
  stopCommand,
} from "../commands/service-commands.ts";
import { KEY_WAIT, type KeyWait, STORE_WAIT } from "../https/waiting.ts";
import { addressOf } from "../settings/show.ts";
import { serviceLabel } from "./launchd.ts";
import { portArgument } from "./launcher.ts";
import {
  addressAt,
  FIRST_PORT,
  knownPort,
  LAST_PORT,
  myPort,
  NONE_FREE,
  pompomAddress,
  portFile,
  portForServe,
  portInUse,
  probePort,
  recordedPortTaken,
  servedHere,
  takenBy,
  takenWords,
  writeMyPort,
} from "./port.ts";

const mac = process.platform === "darwin";
const ENV = ["HOME", "POMPOM_HOME", "POMPOM_CACHE"];
const saved: Record<string, string | undefined> = {};
let dir: string;
let machine: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "pompom-port-"));
  for (const k of ENV) saved[k] = process.env[k];
  process.env.HOME = join(dir, "home");
  mkdirSync(process.env.HOME);
  machine = join(dir, "machine");
  process.env.POMPOM_HOME = machine;
  process.env.POMPOM_CACHE = join(dir, "caches");
});
afterEach(() => {
  for (const k of ENV)
    if (saved[k] === undefined) delete process.env[k];
    else process.env[k] = saved[k];
  rmSync(dir, { recursive: true, force: true });
});

describe("the port record", () => {
  it("is none when absent, the port when good, and refused when it names no port Pompom uses", () => {
    expect(myPort(machine)).toBeNull();
    expect(portForServe(machine)).toBe(FIRST_PORT);
    writeMyPort(4748, machine);
    expect(myPort(machine)).toBe(4748);
    expect(portForServe(machine)).toBe(4748);
    expect(readFileSync(portFile(machine), "utf8")).toBe('{"port":4748}\n');
    for (const bad of ['{"port":80}', '{"port":4767}', '{"port":"4748"}', "not json", "null"]) {
      writeFileSync(portFile(machine), bad);
      expect(() => myPort(machine), bad).toThrow(
        /does not name a port Pompom uses \(4747 to 4766\)/,
      );
      expect(knownPort(machine), bad).toBeNull();
    }
  });

  it("is owner-only", () => {
    if (process.platform === "win32") return;
    writeMyPort(4750, machine);
    expect((statSync(portFile(machine)).mode & 0o777).toString(8)).toBe("600");
  });
});

describe("the probe", () => {
  let held: Server | undefined;
  afterEach(() => held?.close());

  /** Listen on `host` at a port of the system's choosing; null when `host` cannot be used. */
  const listenOn = (host: string) =>
    new Promise<number | null>((r) => {
      const s = createServer();
      held = s;
      s.once("error", () => r(null));
      s.listen(0, host, () => r((s.address() as { port: number }).port));
    });

  it("finds a port someone listens on taken, and a free one free", async () => {
    const port = (await listenOn("127.0.0.1")) as number;
    expect(await probePort(port)).toBe("taken");
    await new Promise((r) => held?.close(r));
    held = undefined;
    expect(await probePort(port)).toBe("free");
  });

  it("finds a port held on ::1 alone taken too", async () => {
    const port = await listenOn("::1");
    if (port === null) return; // No IPv6 here.
    expect(await probePort(port)).toBe("taken");
  });
});

describe("whose port it is", () => {
  it("counts a taken port by its error, Windows' reserved ranges too, never a computer without IPv6", () => {
    expect(takenBy("EADDRINUSE", "darwin")).toBe(true);
    expect(takenBy("EACCES", "win32")).toBe(true);
    expect(takenBy("EACCES", "linux")).toBe(false);
    for (const code of ["EADDRNOTAVAIL", "EAFNOSUPPORT", null])
      expect(takenBy(code, "win32"), String(code)).toBe(false);
  });

  it("is this person's only when their own server, by its socket, answers for this vault at that port", async () => {
    if (process.platform === "win32") return;
    const cache = join(dir, "cache");
    mkdirSync(cache);
    const socket = join(dir, "own.sock");
    let answers: unknown = { vault: "/notes" };
    const server = createHttpServer((_req, res) => {
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify(answers));
    });
    await new Promise<void>((r) => server.listen(socket, r));
    const record = (o: Record<string, unknown>) =>
      writeFileSync(
        join(cache, "server.json"),
        JSON.stringify({
          pid: process.pid,
          port: 4748,
          instance: "i",
          vault: "/notes",
          socket,
          ...o,
        }),
      );
    try {
      expect(await servedHere(cache, "/notes", 4748)).toBe(false); // No record.
      record({});
      expect(await servedHere(cache, "/notes", 4748)).toBe(true);
      // Another port than the record names, or another vault answering: not this one's.
      expect(await servedHere(cache, "/notes", 4747)).toBe(false);
      answers = { vault: "/other" };
      expect(await servedHere(cache, "/notes", 4748)).toBe(false);
      answers = { vault: "/notes" };
      // A record whose process has gone, or whose socket nothing answers on.
      record({ pid: 2 ** 22 - 3 });
      expect(await servedHere(cache, "/notes", 4748)).toBe(false);
      record({ socket: join(dir, "nobody.sock") });
      expect(await servedHere(cache, "/notes", 4748)).toBe(false);
    } finally {
      await new Promise((r) => server.close(r));
    }
  });
});

describe("what is said", () => {
  it("names the port and --new-port when the recorded one is taken", () => {
    expect(takenWords(4748)).toMatch(
      /^Port 4748, which Pompom uses for you, is taken by another program or another person on this computer\. Close it, or run pompom start --new-port/,
    );
    writeMyPort(4748, machine);
    expect(portInUse(4748, machine)).toMatch(/pompom start --new-port.*pompom open starts it/);
    expect(portInUse(5000, machine)).toMatch(/choose another port with --port/);
  });

  it("says to run pompom start when nothing is recorded and 4747 is in use", () => {
    expect(portInUse(4747, machine)).toMatch(/Run pompom start, which finds a free port for you/);
    expect(portInUse(4747, machine)).not.toMatch(/--port/);
  });
});

describe("addresses", () => {
  it("come from the running server, else the recorded port, with HTTPS once moved", () => {
    const cache = join(dir, "cache");
    mkdirSync(cache);
    expect(pompomAddress(cache, machine)).toBe("http://pompom.localhost:4747");
    writeMyPort(4749, machine);
    expect(pompomAddress(cache, machine)).toBe("http://pompom.localhost:4749");
    writeFileSync(
      join(machine, "https.json"),
      JSON.stringify({ v: 1, state: "moved", host: "pompom.localhost", authorities: [] }),
    );
    expect(addressAt(4749, machine)).toBe("https://pompom.localhost:4749");
    // A running server (this process) on another port, as server.json names it: its own address.
    writeFileSync(
      join(cache, "server.json"),
      JSON.stringify({
        pid: process.pid,
        port: 4750,
        instance: "i",
        vault: "v",
        socket: "s",
        url: "https://pompom.localhost:4750",
      }),
    );
    expect(pompomAddress(cache, machine)).toBe("https://pompom.localhost:4750");
    // The address the server sends the browser to, when it says.
    const r = JSON.parse(readFileSync(join(cache, "server.json"), "utf8"));
    writeFileSync(
      join(cache, "server.json"),
      JSON.stringify({ ...r, url: "http://127.0.0.1:4750", shown: "http://pompom.localhost:4750" }),
    );
    expect(pompomAddress(cache, machine)).toBe("http://pompom.localhost:4750");
    expect(addressOf(pompomAddress(cache, machine), "theme")).toBe(
      "http://pompom.localhost:4750/#/settings/theme",
    );
  });

  it("read the port a service definition gives Pompom", () => {
    expect(portArgument(["/n", "serve", "--port", "4748", "--cache-dir", "c"])).toBe(4748);
    expect(portArgument(["/n", "serve"])).toBeNull();
    expect(portArgument(["/n", "serve", "--port", "x"])).toBeNull();
  });
});

/**
 * Installing the service through `pompom start`, with a stand-in launchctl and stand-ins for the
 * probe and for this person's Pompom serving: `taken` is what the probe finds, `serves` whether
 * Pompom, once installed at a port, serves it.
 */
describe.skipIf(!mac)("choosing the port at install", { timeout: 60_000 }, () => {
  let vault: string;
  let agents: string;
  let launchctl: string;
  let taken: (port: number, nth: number) => boolean;
  let serves: (port: number) => boolean;
  let probed: number[];
  let alive: (pid: number) => boolean;
  let said: string[];
  let keyWait: KeyWait | undefined;

  beforeEach(() => {
    vault = join(dir, "vault");
    mkdirSync(vault);
    writeFileSync(join(vault, "pompom.yaml"), "version: 1\n");
    agents = join(dir, "LaunchAgents");
    const loaded = join(dir, "loaded");
    writeFileSync(loaded, "");
    launchctl = join(dir, "launchctl.sh");
    writeFileSync(
      launchctl,
      `#!/bin/sh
echo "$@" >> "${join(dir, "calls")}"
case "$1" in
  kickstart) if [ -f "${join(dir, "fail-kick")}" ]; then echo "Kickstart failed: 5" >&2; exit 5; fi ;;
  print) label="\${2##*/}"; if grep -qx "$label" "${loaded}"; then [ -f "${join(dir, "pid-now")}" ] && p=$(cat "${join(dir, "pid-now")}") && echo "	pid = \${p:-4242}"; exit 0; else exit 113; fi ;;
  bootout) label="\${2##*/}"; grep -vx "$label" "${loaded}" > "${loaded}.new"; mv "${loaded}.new" "${loaded}" ;;
  bootstrap)
    [ -f "${join(dir, "slow-install")}" ] && sleep 0.5
    if [ -f "${join(dir, "fail-at")}" ] && grep -q "<string>$(cat "${join(dir, "fail-at")}")</string>" "$3"; then
      echo "Bootstrap failed: 5: Input/output error" >&2; exit 5
    fi
    basename "$3" .plist >> "${loaded}" ;;
esac
`,
    );
    chmodSync(launchctl, 0o755);
    taken = () => false;
    serves = () => true;
    probed = [];
    alive = () => false;
    said = [];
    keyWait = undefined;
  });

  /** The port the installed agent gives Pompom, or null when none is installed. */
  const installedPort = (): number | null => {
    if (!existsSync(agents)) return null;
    const file = readdirSync(agents).find((n) => n.endsWith(".plist"));
    if (!file) return null;
    const m = /<string>--port<\/string>\s*<string>(\d+)<\/string>/.exec(
      readFileSync(join(agents, file), "utf8"),
    );
    return m ? Number(m[1]) : null;
  };

  const shell: ShellPowers = {
    startServer: () => Promise.reject(new Error("never")),
    selfCommand: () => ["/usr/local/bin/node", "/opt/pompom/main.js"],
    untilStopped: () => Promise.resolve(),
  };

  async function start(newPort = false, patienceMs = 40) {
    const counts = new Map<number, number>();
    const ctx = new Context({
      vault,
      cacheDir: join(dir, "cache"),
      shell,
      service: { launchctl, agentsDir: agents, uid: 501 },
      ports: {
        probe: async (port) => {
          probed.push(port);
          const n = (counts.get(port) ?? 0) + 1;
          counts.set(port, n);
          return taken(port, n) ? "taken" : "free";
        },
        served: async (port) => installedPort() === port && serves(port),
        waitMs: 0,
        patienceMs,
        alive: (pid) => alive(pid),
        waitingForKey: async () => keyWait,
      },
      progress: (words) => said.push(words),
    });
    try {
      return await startCommand.run(ctx, { newPort });
    } finally {
      ctx.close();
    }
  }

  it("keeps 4747 for the first person, and says nothing of ports", async () => {
    const o = await start();
    expect(o.port).toBe(4747);
    expect(o.said).toEqual([]);
    expect(myPort(machine)).toBe(4747);
    expect(installedPort()).toBe(4747);
  });

  it("gives a second person the next free port, kept, and says so once", async () => {
    taken = (port) => port === 4747;
    const o = await start();
    expect(o.port).toBe(4748);
    expect(myPort(machine)).toBe(4748);
    expect(installedPort()).toBe(4748);
    expect(o.said).toEqual([
      "Someone else on this computer uses Pompom at 4747, so yours is at http://pompom.localhost:4748. Bookmark it.",
    ]);
    expect(startCommand.format?.(o)).toMatch(/yours is at http:\/\/pompom\.localhost:4748/);
    // Started again later, with 4747 free by then: it stays at 4748, and says nothing.
    taken = () => false;
    const again = await start();
    expect(again.port).toBe(4748);
    expect(again.said).toEqual([]);
  });

  it("adopts an install from before ports were recorded: the user's stays at 4747", async () => {
    await start();
    rmSync(portFile(machine));
    probed = [];
    // The user's Pompom answers only once restarted, and 4747 looks taken meanwhile (launchd holds it):
    // without adoption, a hunt would move the user to 4748.
    const restarts = () =>
      (readFileSync(join(dir, "calls"), "utf8").match(/^kickstart/gm) ?? []).length;
    serves = () => restarts() > 0;
    taken = (port) => port === 4747;
    const o = await start();
    expect(o.port).toBe(4747);
    expect(myPort(machine)).toBe(4747);
    expect(installedPort()).toBe(4747);
    expect(probed).toEqual([]);
    expect(o.said).toEqual([]);
  });

  it("moves on when the system cannot hold a candidate (another person took it), removing the half-install", async () => {
    writeFileSync(join(dir, "fail-at"), "4747");
    taken = (port, nth) => port === 4747 && nth > 1;
    const o = await start();
    expect(o.port).toBe(4748);
    expect(installedPort()).toBe(4748);
  });

  it("leaves a Pompom that still serves as it was when an install fails before replacing it", async () => {
    await start();
    writeFileSync(join(dir, "fail-kick"), "");
    await expect(start()).rejects.toThrow(/macOS did not restart the agent: Kickstart failed/);
    expect(installedPort()).toBe(4747);
    expect(myPort(machine)).toBe(4747);
    expect(readFileSync(join(dir, "calls"), "utf8")).not.toMatch(/bootout/);
  });

  it("says the install's own failure when the port is free, keeping nothing", async () => {
    writeFileSync(join(dir, "fail-at"), "4747");
    await expect(start()).rejects.toThrow(
      /Pompom did not start at port 4747, so nothing was kept\. macOS did not start the agent: Bootstrap failed/,
    );
    expect(myPort(machine)).toBeNull();
  });

  it("names --new-port, not the system's error, when a recorded port cannot be held", async () => {
    writeMyPort(4748, machine);
    writeFileSync(join(dir, "fail-at"), "4748");
    taken = (port) => port === 4748;
    serves = () => false;
    await expect(start()).rejects.toThrow(takenWords(4748));
    expect(myPort(machine)).toBe(4748);
  });

  it("removes an install on 4748 with pompom stop, keeping its port for the next start", async () => {
    taken = (port) => port === 4747;
    await start();
    const ctx = new Context({
      vault,
      cacheDir: join(dir, "cache"),
      service: { launchctl, agentsDir: agents, uid: 501 },
    });
    try {
      expect((await stopCommand.run(ctx, {})).removed).toBe(true);
    } finally {
      ctx.close();
    }
    expect(installedPort()).toBeNull();
    expect(myPort(machine)).toBe(4748);
    taken = () => false;
    expect((await start()).port).toBe(4748);
  });

  it("moves on when a candidate is taken by someone else meanwhile, removing the half-install", async () => {
    // 4747 looks free at first, but someone else's Pompom took it as this one installed.
    taken = (port, nth) => port === 4747 && nth > 1;
    serves = (port) => port !== 4747;
    const o = await start();
    expect(o.port).toBe(4748);
    expect(installedPort()).toBe(4748);
    expect(readFileSync(join(dir, "calls"), "utf8")).toMatch(/bootout/);
  });

  it("stops naming its log when a free candidate is not served, keeping nothing, and never quotes it", async () => {
    serves = () => false;
    mkdirSync(join(machine, "logs"), { recursive: true });
    const log = join(machine, "logs", `${serviceLabel(realpathSync(vault))}.log`);
    writeFileSync(log, "Could not read Private/diary.md\n");
    const error = await start().catch((e: Error) => e);
    // Fixed words, as the terminal without the Private grant may have them: the log can name notes.
    expect(error).toBeInstanceOf(PlainError);
    expect((error as Error).message).toBe(
      `Pompom did not start at port 4747, so nothing was kept. Its log says why: ${log}`,
    );
    expect(myPort(machine)).toBeNull();
    expect(installedPort()).toBeNull();
    expect(probed).toEqual([4747, 4747]);
  });

  it("gives its refusals as fixed words, which reach a terminal without the Private grant", async () => {
    taken = () => true;
    expect(await start().catch((e: Error) => e)).toBeInstanceOf(PlainError);
  });

  it("refuses plainly when every port is taken", async () => {
    taken = () => true;
    await expect(start()).rejects.toThrow(NONE_FREE);
    expect(probed).toHaveLength(LAST_PORT - FIRST_PORT + 1);
    expect(myPort(machine)).toBeNull();
  });

  it("never moves a recorded port silently: taken by someone else, start refuses naming it", async () => {
    writeMyPort(4748, machine);
    taken = (port) => port === 4748;
    serves = () => false;
    await expect(start()).rejects.toThrow(takenWords(4748));
    expect(myPort(machine)).toBe(4748);
    expect(installedPort()).toBeNull();
  });

  it("keeps the service on its recorded port when Pompom fails for its own reason", async () => {
    writeMyPort(4748, machine);
    serves = () => false;
    const o = await start();
    expect(o.port).toBe(4748);
    expect(o.running).toBe(false);
    expect(installedPort()).toBe(4748);
  });

  it("gives a server that started after the install returned longer, never installing it again under itself", async () => {
    writeMyPort(4747, machine);
    let asked = 0;
    // Not served at the first look; the server is running by then (Windows' wscript and keeper
    // start it after the install returns), and serves at the longer wait.
    serves = () => {
      asked += 1;
      if (asked === 1) writeFileSync(join(dir, "pid-now"), "");
      return asked > 1;
    };
    const o = await start();
    expect(o.port).toBe(4747);
    expect(o.running).toBe(true);
    const calls = readFileSync(join(dir, "calls"), "utf8");
    expect(calls.match(/^bootstrap /gm)?.length).toBe(1);
    expect(calls).not.toMatch(/^bootout /m);
  });

  it("waits for a server still starting on a busy computer, never stops it, and says so (17 November 2026)", async () => {
    writeMyPort(4747, machine);
    // Running, the same process throughout, and never serving within the wait: still starting.
    writeFileSync(join(dir, "pid-now"), "4242");
    serves = () => false;
    const o = await start();
    expect(o.port).toBe(4747);
    expect(o.serving).toBe(false);
    expect(o.starting).toBe(true);
    expect(installedPort()).toBe(4747);
    expect(readFileSync(join(dir, "calls"), "utf8")).not.toMatch(/^bootout /m);
    expect(said).toEqual([STARTING_SLOWLY]);
    const words = startCommand.format?.(o) ?? "";
    expect(words).toContain(STILL_STARTING);
    expect(words).not.toContain("Pompom is running");
  });

  it("says a server waiting for its HTTPS key is waiting for it, not that the computer is busy, and keeps its service", async () => {
    writeMyPort(4747, machine);
    writeFileSync(join(dir, "pid-now"), "4242");
    serves = () => false;
    keyWait = "key";
    const o = await start();
    expect(o).toMatchObject({ port: 4747, serving: false, keyWait: true, installed: true });
    const words = startCommand.format?.(o) ?? "";
    expect(words).toContain(KEY_WAIT);
    expect(words).not.toContain(STILL_STARTING);
    expect(installedPort()).toBe(4747);
    expect(readFileSync(join(dir, "calls"), "utf8")).not.toMatch(/^bootout /m);
    // The keyring locked: unlocking it is the way, and doctor --fix, which cannot help, is not named.
    keyWait = "unanswered";
    const locked = await start();
    expect(locked).toMatchObject({ serving: false, keyWait: true, storeWait: true });
    expect(startCommand.format?.(locked)).toContain(STORE_WAIT);
    expect(startCommand.format?.(locked)).not.toContain("doctor --fix");
  });

  it("--new-port keeps the new port's service waiting for its HTTPS key, never putting the taken old one back (Codex review)", async () => {
    await start();
    // Someone else has taken 4747; at 4748 Pompom runs, waiting for its key.
    serves = () => false;
    taken = (port) => port === 4747;
    writeFileSync(join(dir, "pid-now"), "4242");
    keyWait = "key";
    const o = await start(true);
    expect(o).toMatchObject({ port: 4748, serving: false, keyWait: true });
    expect(installedPort()).toBe(4748);
    expect(myPort(machine)).toBe(4748);
  });

  it("five minutes in all: the wait for a server still starting counts from the install (Codex review)", async () => {
    writeMyPort(4747, machine);
    writeFileSync(join(dir, "pid-now"), "4242");
    // The install itself takes longer than the whole patience (0.5 s against 0.3 s).
    writeFileSync(join(dir, "slow-install"), "");
    let looks = 0;
    serves = () => {
      looks++;
      return false;
    };
    const o = await start(false, 300);
    expect(o.starting).toBe(true);
    // The install's two looks, then one last look: never another 0.3 s of them.
    expect(looks).toBe(3);
  });

  it("--new-port never puts the old service back beside a removed server that has not stopped (Claude review)", async () => {
    await start();
    const before = readFileSync(join(dir, "calls"), "utf8").length;
    writeFileSync(join(dir, "pid-now"), "4242");
    let asked = 0;
    // 4747 someone else's now; at 4748 the server is started again by its keeper (4343), which
    // does not stop within the wait.
    serves = () => {
      if (++asked === 4) writeFileSync(join(dir, "pid-now"), "4343");
      return false;
    };
    taken = (port) => port === 4747;
    alive = (pid) => pid === 4343;
    await expect(start(true)).rejects.toThrow(STILL_STOPPING);
    const calls = readFileSync(join(dir, "calls"), "utf8").slice(before);
    // The 4748 install only: 4747 was not installed again beside the server still stopping.
    expect(calls.split("\n").filter((l) => l.startsWith("bootstrap")).length).toBe(1);
  });

  it("never probes or starts again while its own removed server has not stopped (Codex review)", async () => {
    writeMyPort(4747, machine);
    writeFileSync(join(dir, "pid-now"), "4242");
    let asked = 0;
    serves = () => {
      if (++asked === 3) writeFileSync(join(dir, "pid-now"), "4343");
      return false;
    };
    // 4343 never stops within the wait, and still holds the port.
    alive = (pid) => pid === 4343;
    taken = () => true;
    await expect(start()).rejects.toThrow(STILL_STOPPING);
    const calls = readFileSync(join(dir, "calls"), "utf8");
    // Removed once, never installed again beside it.
    expect(calls.split("\n").filter((l) => l.startsWith("bootstrap")).length).toBe(1);
  });

  it("keeps a first install still starting on its port, recording it only once seen serving", async () => {
    writeFileSync(join(dir, "pid-now"), "4242");
    serves = () => false;
    const o = await start();
    expect(o.starting).toBe(true);
    expect(o.port).toBe(4747);
    expect(installedPort()).toBe(4747);
    expect(myPort(machine)).toBeNull();
  });

  it("a slow start that serves within the wait is running, as ever", async () => {
    writeMyPort(4747, machine);
    writeFileSync(join(dir, "pid-now"), "4242");
    let asked = 0;
    // Not at the install's two looks; served at the first look of the longer wait.
    serves = () => ++asked > 2;
    const o = await start();
    expect(o.serving).toBeUndefined();
    expect(o.running).toBe(true);
    expect(readFileSync(join(dir, "calls"), "utf8")).not.toMatch(/^bootout /m);
  });

  it("never calls its own stopping server someone else's: waits for it to let go of the port", async () => {
    writeMyPort(4747, machine);
    writeFileSync(join(dir, "pid-now"), "4242");
    let asked = 0;
    // Its keeper starts it again while it is waited for (pid 4343): it failed for its own reason.
    serves = () => {
      if (++asked === 3) writeFileSync(join(dir, "pid-now"), "4343");
      return false;
    };
    // Process 4343 still holds the port for a while after its service is removed.
    let lives = 3;
    alive = (pid) => pid === 4343 && lives-- > 0;
    taken = () => lives > 0;
    const o = await start();
    expect(o.serving).toBe(false);
    expect(o.starting).toBeUndefined();
    expect(installedPort()).toBe(4747);
    const words = startCommand.format?.(o) ?? "";
    expect(words).toContain(STOPPED_STARTING);
    expect(words).not.toContain("Pompom is running");
  });

  it("refuses a recorded port it cannot read, unless an installed service gives the port", async () => {
    mkdirSync(machine, { recursive: true });
    writeFileSync(portFile(machine), "nonsense");
    await expect(start()).rejects.toThrow(/does not name a port Pompom uses/);
    expect(installedPort()).toBeNull();
  });

  it("--new-port finds another port, says the new address, and keeps the old if none is found", async () => {
    await start();
    // Pompom serving you at 4747: never moved.
    await expect(start(true)).rejects.toThrow(
      /Pompom is serving you at port 4747, so it was not moved/,
    );
    expect(installedPort()).toBe(4747);
    // Someone else has taken 4747 since.
    serves = (port) => port !== 4747;
    taken = (port) => port === 4747 || port === 4748;
    const moved = await start(true);
    expect(moved.port).toBe(4749);
    expect(myPort(machine)).toBe(4749);
    expect(moved.said[0]).toMatch(
      /^Pompom is now at http:\/\/pompom\.localhost:4749\. Bookmark it, and if you installed Pompom as an app, install it again from there\./,
    );
    // Every other port taken: nothing replaced, so nothing to put back.
    serves = (port) => port !== 4749;
    taken = () => true;
    const before = readFileSync(join(dir, "calls"), "utf8").length;
    await expect(start(true)).rejects.toThrow(NONE_FREE);
    expect(myPort(machine)).toBe(4749);
    expect(installedPort()).toBe(4749);
    expect(readFileSync(join(dir, "calls"), "utf8").slice(before)).not.toMatch(
      /bootout|bootstrap|kickstart/,
    );
  });

  it("--new-port puts the old service back when a candidate it installed is not served", async () => {
    await start();
    // 4747 not served when asked (someone else had it), served again once 4748 has failed.
    const tries = (port: number) => probed.filter((p) => p === port).length;
    serves = (port) => port === 4747 && tries(4748) >= 2;
    await expect(start(true)).rejects.toThrow(
      /Pompom did not start at port 4748, so nothing was kept/,
    );
    expect(myPort(machine)).toBe(4747);
    expect(installedPort()).toBe(4747);
  });

  it("--new-port says so when the old port cannot be taken back", async () => {
    await start();
    serves = () => false;
    taken = (port, nth) => port === 4747 && nth > 0;
    await expect(start(true)).rejects.toThrow(
      /Pompom's old port could not be taken back either: Port 4747, which Pompom uses for you, is taken/,
    );
    expect(myPort(machine)).toBe(4747);
  });

  it("blames someone else for a taken recorded port only when this vault's service does not hold it", async () => {
    const service = { launchctl, agentsDir: agents, uid: 501 };
    const real = realpathSync(vault);
    const parts = { probe: async () => "taken" as const };
    expect(await recordedPortTaken(real, service, parts)).toBeNull();
    writeMyPort(4748, machine);
    expect(await recordedPortTaken(real, service, parts)).toBe(4748);
    taken = (port) => port === 4747;
    await start();
    // Its own service, loaded and holding 4748: never someone else's.
    expect(await recordedPortTaken(real, service, parts)).toBeNull();
    expect(await recordedPortTaken(real, service, { probe: async () => "free" })).toBeNull();
  });

  it("--new-port is refused while a tab has words not saved", async () => {
    await start();
    serves = () => false;
    const socket = join(dir, "s.sock");
    const server = createHttpServer((req, res) => {
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify(req.url === "/control/https" ? { https: false, unsaved: true } : {}));
    });
    await new Promise<void>((r) => server.listen(socket, r));
    try {
      mkdirSync(join(dir, "cache"), { recursive: true });
      writeFileSync(
        join(dir, "cache", "server.json"),
        JSON.stringify({ pid: process.pid, port: 4747, instance: "i", vault, socket }),
      );
      await expect(start(true)).rejects.toThrow(/A tab of Pompom has changes not saved yet/);
      expect(myPort(machine)).toBe(4747);
    } finally {
      await new Promise((r) => server.close(r));
    }
  });
});
