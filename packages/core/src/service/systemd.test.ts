// The Linux login service, with a stand-in systemctl: the user's own systemd is never touched.
// The real one is checked in Linux virtual machines (docs/linux-build.md).
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  definedPort,
  IPV6_OFF,
  installedVaults,
  installService,
  LOG_KEEP,
  removeService,
  restartService,
  serviceStatus,
  serviceUnit,
  socketUnit,
  startService,
  systemdKeeperSource,
  unitName,
  unitWord,
  unitWords,
} from "./systemd.ts";

/** Another system's code, with POSIX paths or stand-ins, so not run on Windows itself (Windows CI 41877444024). */
const otherSystemsOnly = process.platform === "win32";

let dir: string;
let vault: string;
let calls: string;
let o: { vault: string; systemctl: string; unitsDir: string; procDir: string };
/** The systemd the stand-in says it is. */
const version = "systemd 255 (255.4-1ubuntu8)";

/**
 * A stand-in systemctl: it keeps the active units in a file, logs every call, and answers `show`
 * as systemd does.
 */
function fakeSystemctl(): string {
  const active = join(dir, "active");
  writeFileSync(active, "");
  const script = join(dir, "systemctl.sh");
  writeFileSync(
    script,
    `#!/bin/sh
echo "$@" >> "${calls}"
[ "$1" = "--user" ] || { echo "not --user" >&2; exit 9; }
shift
cmd=$1; shift
case "$cmd" in
  --version) cat "${dir}/version" ;;
  show) unit=$1
    if grep -qx "$unit" "${active}"; then echo "LoadState=loaded"; echo "ActiveState=active"; echo "SubState=running";
      case "$unit" in *.service) echo "MainPID=4242";; *) echo "MainPID=0";; esac
    elif [ -e "${o.unitsDir}/$unit" ]; then echo "LoadState=loaded"; echo "ActiveState=inactive"; echo "MainPID=0";
    else echo "LoadState=not-found"; echo "ActiveState=inactive"; echo "MainPID=0"; fi ;;
  start|restart) for u in "$@"; do grep -qx "$u" "${active}" || echo "$u" >> "${active}"; done ;;
  stop) for u in "$@"; do grep -vx "$u" "${active}" > "${active}.new"; mv "${active}.new" "${active}"; done ;;
  disable) [ "$1" = "--now" ] && shift && for u in "$@"; do grep -vx "$u" "${active}" > "${active}.new"; mv "${active}.new" "${active}"; done ;;
esac
exit 0
`,
  );
  writeFileSync(join(dir, "version"), `${version}\n+PAM +AUDIT\n`);
  chmodSync(script, 0o755);
  return script;
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "pompom-systemd-"));
  vault = join(dir, "vault");
  mkdirSync(vault);
  calls = join(dir, "calls");
  writeFileSync(calls, "");
  // A kernel with IPv6 on the loopback, as most have.
  const proc = join(dir, "proc");
  mkdirSync(join(proc, "net"), { recursive: true });
  writeFileSync(
    join(proc, "net", "if_inet6"),
    "00000000000000000000000000000001 01 80 10 80       lo\n",
  );
  o = { vault, systemctl: "", unitsDir: join(dir, "systemd", "user"), procDir: proc };
  o.systemctl = fakeSystemctl();
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

// A program that is there, as Pompom would be.
const program = [process.execPath, "/opt/pompom/main.js"];
const log = () => readFileSync(calls, "utf8");

describe("a unit's words", () => {
  it("are quoted so systemd reads each as it was: spaces, quotes, %, $ and backslashes", () => {
    const odd = ['/home/a b/My "Notes"', "100%", "$HOME", "back\\slash", "中文 笔记"];
    const line = odd.map(unitWord).join(" ");
    expect(line).toContain("100%%");
    expect(line).toContain('"$$HOME"');
    expect(unitWords(line)).toEqual(odd);
  });

  it("refuses a line break, which no unit can carry", () => {
    expect(() => unitWord("a\nb")).toThrow(/line break/);
  });
});

describe.skipIf(otherSystemsOnly)("the systemd user service", () => {
  it.each(["stop fails", "show fails", "state missing", "active", "deactivating"])(
    "keeps both definitions when %s",
    async (fault) => {
      mkdirSync(o.unitsDir, { recursive: true });
      const name = unitName(vault);
      const files = [join(o.unitsDir, `${name}.service`), join(o.unitsDir, `${name}.socket`)];
      for (const file of files) writeFileSync(file, `original ${file}`);
      const stopped = join(dir, "stop-requested");
      writeFileSync(
        o.systemctl,
        `#!/bin/sh
echo "$@" >> "${calls}"
case "$2" in
  disable) touch "${stopped}"; exit ${fault === "stop fails" ? 1 : 0} ;;
  show)
    echo 'LoadState=loaded'
    if [ -e "${stopped}" ]; then
      ${fault === "show fails" ? "exit 1" : fault === "state missing" ? "exit 0" : `echo 'ActiveState=${fault === "stop fails" ? "inactive" : fault}'; exit 0`}
    fi
    echo 'ActiveState=active'; exit 0 ;;
esac
`,
      );
      await expect(removeService(o)).rejects.toThrow(/could not be stopped/);
      expect(existsSync(stopped)).toBe(true);
      for (const file of files) expect(readFileSync(file, "utf8")).toBe(`original ${file}`);
      expect(log()).not.toContain("daemon-reload");
      expect(log()).not.toContain("reset-failed");
    },
  );

  it.skipIf(otherSystemsOnly)(
    "holds 127.0.0.1 and ::1 at the port in a socket unit, and starts Pompom through the keeper",
    async () => {
      const s = await installService({ ...o, program, port: 4747 });
      const name = unitName(vault);
      expect(name).toMatch(/^pompom-[0-9a-f]{12}$/);
      const socket = readFileSync(join(o.unitsDir, `${name}.socket`), "utf8");
      // In this order, so they arrive as descriptors 3 and 4.
      expect(socket).toMatch(
        /ListenStream=127\.0\.0\.1:4747\nListenStream=\[::1\]:4747\nBindIPv6Only=ipv6-only/,
      );
      expect(socket).toContain(`Service=${name}.service`);
      const unit = readFileSync(s.definition, "utf8");
      expect(unit).toContain(`Requires=${name}.socket`);
      expect(unit).toContain("WantedBy=default.target");
      expect(unit).toContain("Restart=on-failure");
      expect(unit).toContain('Environment="POMPOM_HELD_PORT=4747"');
      const words = unitWords(/^ExecStart=(.*)$/m.exec(unit)?.[1] ?? "");
      expect(words[0]).toMatch(/\/bin\/pompom-keeper-systemd$/);
      expect(words[0]?.startsWith(process.env.POMPOM_HOME as string)).toBe(true);
      expect(words.slice(1, 3)).toEqual([name, o.unitsDir]);
      expect(words.slice(3)).toEqual(program);
      // The socket is started before the service, so the port is held before Pompom starts.
      const order = log().split("\n");
      const sock = order.findIndex((l) => l === `--user start ${name}.socket`);
      const svc = order.findIndex((l) => l === `--user start ${name}.service`);
      expect(sock).toBeGreaterThan(-1);
      expect(svc).toBeGreaterThan(sock);
      expect(order).toContain(`--user enable ${name}.socket ${name}.service`);
      expect(s).toMatchObject({ installed: true, running: true, pid: 4242, holdsPort: true });
      expect(s.programFound).toBe(true);
    },
  );

  it.skipIf(otherSystemsOnly)(
    "names the port its service gives Pompom, for keeping an install's port (finding 12)",
    async () => {
      expect(await definedPort(o)).toBeNull();
      await installService({ ...o, program: [...program, "--port", "4748"], port: 4748 });
      expect(await definedPort(o)).toBe(4748);
      expect(readFileSync(join(o.unitsDir, `${unitName(vault)}.socket`), "utf8")).toContain(
        "ListenStream=127.0.0.1:4748\nListenStream=[::1]:4748",
      );
    },
  );

  it.skipIf(otherSystemsOnly)("writes its units and keeper for its owner only", async () => {
    const s = await installService({ ...o, program, port: 4747 });
    const name = unitName(vault);
    expect(statSync(s.definition).mode & 0o777).toBe(0o600);
    expect(statSync(join(o.unitsDir, `${name}.socket`)).mode & 0o777).toBe(0o600);
    const keeper = unitWords(
      /^ExecStart=(.*)$/m.exec(readFileSync(s.definition, "utf8"))?.[1] ?? "",
    )[0];
    expect(statSync(keeper as string).mode & 0o777).toBe(0o700);
    expect(statSync(o.unitsDir).mode & 0o777).toBe(0o700);
  });

  it.skipIf(otherSystemsOnly)(
    "carries no secret and nothing from the user's shell: a short PATH and Pompom's own folders",
    async () => {
      const s = await installService({ ...o, program, env: { POMPOM_HOME: "/h" }, port: 4747 });
      const env = readFileSync(s.definition, "utf8")
        .split("\n")
        .filter((l) => l.startsWith("Environment="));
      expect(env).toEqual([
        'Environment="PATH=/usr/local/bin:/usr/bin:/bin"',
        'Environment="POMPOM_HOME=/h"',
        'Environment="POMPOM_HELD_PORT=4747"',
      ]);
    },
  );

  it.skipIf(otherSystemsOnly)(
    "restarts an unchanged service in place, never stopping the socket, so the port is never let go",
    async () => {
      await installService({ ...o, program, port: 4747 });
      writeFileSync(calls, "");
      await installService({ ...o, program, port: 4747 });
      const name = unitName(vault);
      expect(log()).toContain(`--user restart ${name}.service`);
      expect(log()).not.toMatch(/stop|disable/);
    },
  );

  it.skipIf(otherSystemsOnly)(
    "installed again with another program, keeps the socket and restarts the service: never two",
    async () => {
      await installService({ ...o, program, port: 4747 });
      writeFileSync(calls, "");
      await installService({ ...o, program: [...program, "again"], port: 4747 });
      const name = unitName(vault);
      expect(log()).not.toContain(`stop`);
      expect(log()).toContain("--user daemon-reload");
      expect(log()).toContain(`--user restart ${name}.service`);
      expect(readFileSync(join(o.unitsDir, `${name}.service`), "utf8")).toContain('"again"');
    },
  );

  it.skipIf(otherSystemsOnly)(
    "with another port, stops the old socket before the new one is written",
    async () => {
      await installService({ ...o, program, port: 4747 });
      writeFileSync(calls, "");
      await installService({ ...o, program, port: 4800 });
      const name = unitName(vault);
      expect(log()).toContain(`--user stop ${name}.service ${name}.socket`);
      expect(readFileSync(join(o.unitsDir, `${name}.socket`), "utf8")).toContain("127.0.0.1:4800");
    },
  );

  it.skipIf(otherSystemsOnly)(
    "says when the port is not held, and when the program it starts is gone",
    async () => {
      const s = await installService({ ...o, program: ["/no/such/node", "x"], port: 4747 });
      expect(s.programFound).toBe(false);
      writeFileSync(join(dir, "active"), "");
      expect(await serviceStatus(o)).toMatchObject({
        installed: true,
        running: false,
        holdsPort: false,
      });
    },
  );

  it.skipIf(otherSystemsOnly)(
    "lists the vaults its services serve, from their own command lines",
    async () => {
      const odd = join(dir, 'My "100%" Notes');
      mkdirSync(odd);
      await installService({ ...o, vault: odd, program: [...program, "serve", "--vault", odd] });
      expect(await installedVaults(o)).toEqual([odd]);
    },
  );

  it.skipIf(otherSystemsOnly)("starts only an installed service", async () => {
    expect(await startService(o)).toBe(false);
    await installService({ ...o, program, port: 4747 });
    expect(await startService(o)).toBe(true);
  });

  it.skipIf(otherSystemsOnly)(
    "restarts only an installed service, in place, for the move to HTTPS: the socket stays held",
    async () => {
      expect(await restartService(o)).toBe(false);
      await installService({ ...o, program, port: 4747 });
      writeFileSync(calls, "");
      expect(await restartService(o)).toBe(true);
      const name = unitName(vault);
      expect(log().trim()).toBe(`--user restart ${name}.service`);
    },
  );

  it.skipIf(otherSystemsOnly)(
    "removed, is stopped, disabled and gone with its socket; removed again, says so",
    async () => {
      await installService({ ...o, program, port: 4747 });
      const name = unitName(vault);
      expect(await removeService(o)).toBe(true);
      expect(log()).toContain(`--user disable --now ${name}.socket ${name}.service`);
      expect(existsSync(join(o.unitsDir, `${name}.service`))).toBe(false);
      expect(existsSync(join(o.unitsDir, `${name}.socket`))).toBe(false);
      expect((await serviceStatus(o)).installed).toBe(false);
      expect(await removeService(o)).toBe(false);
    },
  );

  it("is never the real systemd under the test runner", async () => {
    await expect(serviceStatus({ vault })).rejects.toThrow(/never the real ones/);
    await expect(installService({ vault, program })).rejects.toThrow(/never the real ones/);
  });

  it("refuses a port that is not one", () => {
    expect(() => socketUnit({ name: "pompom-x", port: 0 })).toThrow(/No such port/);
    expect(serviceUnit({ name: "pompom-x", program, log: "/l/100%.log", env: {} })).toContain(
      "append:/l/100%%.log",
    );
  });
});

/** A unit file's settings, by section, as systemd reads them. */
function sections(text: string): Map<string, string[]> {
  const out = new Map<string, string[]>();
  let at = "";
  for (const line of text.split("\n")) {
    const head = /^\[(\w+)\]$/.exec(line);
    if (head) {
      at = head[1] as string;
      out.set(at, []);
    } else if (/^\w+=/.test(line)) out.get(at)?.push(line.slice(0, line.indexOf("=")));
  }
  return out;
}

/** Where systemd reads each setting Pompom writes (systemd.unit, .service, .exec, .kill, .socket). */
const SECTION_OF: Record<string, string> = {
  Description: "Unit",
  StartLimitIntervalSec: "Unit",
  Requires: "Unit",
  After: "Unit",
  Type: "Service",
  ExecStart: "Service",
  Environment: "Service",
  UMask: "Service",
  Restart: "Service",
  RestartSec: "Service",
  RestartSteps: "Service",
  RestartMaxDelaySec: "Service",
  TimeoutStopSec: "Service",
  StandardOutput: "Service",
  StandardError: "Service",
  ListenStream: "Socket",
  BindIPv6Only: "Socket",
  Service: "Socket",
  WantedBy: "Install",
};
/** Settings only systemd 254 and later knows; older ones warn and ignore them. */
const SINCE_254 = ["RestartSteps", "RestartMaxDelaySec"];

describe.skipIf(otherSystemsOnly)("the units as systemd reads them", () => {
  for (const [said, v] of [
    ["systemd 255 (255.4-1ubuntu8)", 255],
    ["systemd 249 (249.11-0ubuntu3.12)", 249],
  ] as const)
    it(`puts every setting in its own section, and only what systemd ${v} knows`, async () => {
      writeFileSync(join(dir, "version"), `${said}\n`);
      const s = await installService({ ...o, program, port: 4747 });
      const name = unitName(vault);
      const service = sections(readFileSync(s.definition, "utf8"));
      const socket = sections(readFileSync(join(o.unitsDir, `${name}.socket`), "utf8"));
      for (const unit of [service, socket])
        for (const [section, keys] of unit)
          for (const key of keys)
            expect(`${key} in [${section}]`).toBe(`${key} in [${SECTION_OF[key]}]`);
      // It never gives up, which would take the socket and the port down with it.
      expect(service.get("Unit")).toContain("StartLimitIntervalSec");
      const keys = service.get("Service") ?? [];
      for (const k of SINCE_254) expect(keys.includes(k)).toBe(v >= 254);
      expect(readFileSync(s.definition, "utf8")).toMatch(
        v >= 254 ? /RestartSec=2\n/ : /RestartSec=10\n/,
      );
    });

  // Where systemd itself is here (Linux), it reads the units as written and finds nothing wrong.
  it.skipIf(!existsSync("/usr/bin/systemd-analyze"))("passes systemd-analyze verify", async () => {
    writeFileSync(
      join(dir, "version"),
      `${spawnSync("/usr/bin/systemctl", ["--version"], { encoding: "utf8" }).stdout}`,
    );
    const s = await installService({ ...o, program, port: 4747 });
    const name = unitName(vault);
    const r = spawnSync(
      "/usr/bin/systemd-analyze",
      ["--user", "verify", s.definition, join(o.unitsDir, `${name}.socket`)],
      { encoding: "utf8" },
    );
    expect(r.stderr).toBe("");
    expect(r.status).toBe(0);
  });

  it("with IPv6 turned off, says so plainly and writes nothing", async () => {
    writeFileSync(join(o.procDir, "net", "if_inet6"), "");
    await expect(installService({ ...o, program, port: 4747 })).rejects.toThrow(IPV6_OFF);
    rmSync(join(o.procDir, "net", "if_inet6"));
    await expect(installService({ ...o, program, port: 4747 })).rejects.toThrow(
      /^IPv6 is turned off on this computer/,
    );
    expect(existsSync(o.unitsDir)).toBe(false);
    expect(log()).toBe("");
  });
});

describe("the keeper", () => {
  it.skipIf(otherSystemsOnly)(
    "keeps the log short: past its limit, only its end stays, in the same file",
    () => {
      mkdirSync(join(dir, "bin"));
      mkdirSync(join(dir, "logs"));
      const keeper = join(dir, "bin", "keeper");
      writeFileSync(keeper, systemdKeeperSource(o.systemctl, 1), { mode: 0o700 });
      const file = join(dir, "logs", "pompom-x.log");
      const long = Buffer.alloc(LOG_KEEP.most + 10, "a");
      long.write("the end", long.length - 7);
      writeFileSync(file, long);
      const r = spawnSync(keeper, ["pompom-x", o.unitsDir, "/bin/sh", "-c", "true"], {
        encoding: "utf8",
      });
      expect(r.status).toBe(0);
      expect(statSync(file).size).toBe(LOG_KEEP.kept);
      expect(readFileSync(file, "utf8").endsWith("the end")).toBe(true);
      // A short log is left as it is.
      writeFileSync(file, "short");
      spawnSync(keeper, ["pompom-x", o.unitsDir, "/bin/sh", "-c", "true"]);
      expect(readFileSync(file, "utf8")).toBe("short");
    },
  );

  it.skipIf(otherSystemsOnly)(
    "with Pompom's versions still there, keeps the units and fails so that systemd tries again (1.11)",
    () => {
      mkdirSync(o.unitsDir, { recursive: true });
      writeFileSync(join(o.unitsDir, "pompom-x.service"), "");
      mkdirSync(join(dir, "Pompom", "versions"), { recursive: true });
      const keeper = join(dir, "keeper");
      writeFileSync(keeper, systemdKeeperSource(o.systemctl, 0), { mode: 0o700 });
      const r = spawnSync(
        keeper,
        ["pompom-x", o.unitsDir, join(dir, "Pompom", "current", "bin", "pompom")],
        { encoding: "utf8" },
      );
      expect(r.status).toBe(75);
      expect(r.stderr).toContain("so its login service stays");
      expect(existsSync(join(o.unitsDir, "pompom-x.service"))).toBe(true);
      expect(log()).toBe("");
    },
  );

  it.skipIf(otherSystemsOnly)(
    "run by hand with other arguments, removes nothing and stops nothing (Desk, 24 November 2026)",
    () => {
      mkdirSync(o.unitsDir, { recursive: true });
      for (const f of ["plan", "pompom-x.service", "file.service"])
        writeFileSync(join(o.unitsDir, f), "");
      const keeper = join(dir, "keeper");
      writeFileSync(keeper, systemdKeeperSource(o.systemctl, 0), { mode: 0o700 });
      const tries = [
        ["file", "plan", "--day", "2026-11-24"],
        ["file", o.unitsDir, "/no/such/pompom"],
        ["pompom-x", "units", "/no/such/pompom"],
        ["pompom-../file", o.unitsDir, "/no/such/pompom"],
        // Codex review: a pattern systemctl would widen, a folder not systemd's, no program.
        ["pompom-*", o.unitsDir, "/no/such/pompom"],
        ["pompom-x", join(dir, "backup"), "/no/such/pompom"],
        ["pompom-x", o.unitsDir],
        ["pompom-x", o.unitsDir, ""],
      ];
      for (const args of tries) {
        const r = spawnSync(keeper, args, { encoding: "utf8", cwd: dir });
        expect(r.status).toBe(64);
        expect(r.stderr).toContain("not by hand; nothing was removed");
      }
      for (const f of ["plan", "pompom-x.service", "file.service"])
        expect(existsSync(join(o.unitsDir, f))).toBe(true);
      expect(log()).toBe("");
      // Nor does it cut a log its name leads to outside the logs folder.
      mkdirSync(join(dir, "bin"));
      mkdirSync(join(dir, "logs", "pompom-x"), { recursive: true });
      const placed = join(dir, "bin", "keeper");
      writeFileSync(placed, systemdKeeperSource(o.systemctl, 0), { mode: 0o700 });
      const victim = join(dir, "logs", "victim.log");
      writeFileSync(victim, Buffer.alloc(LOG_KEEP.most + 10, "a"));
      const r = spawnSync(placed, ["pompom-x/../victim", o.unitsDir, "/no/such/pompom"]);
      expect(r.status).toBe(64);
      expect(statSync(victim).size).toBe(LOG_KEEP.most + 10);
    },
  );

  it.skipIf(otherSystemsOnly)(
    "removes the units given the arguments its unit is written with, in a folder with a space and a quote",
    () => {
      const name = unitName(dir);
      const units = join(dir, "config 'q' x", "systemd", "user");
      mkdirSync(units, { recursive: true });
      for (const f of [`${name}.service`, `${name}.socket`]) writeFileSync(join(units, f), "");
      const keeper = join(dir, "keeper");
      writeFileSync(keeper, systemdKeeperSource(o.systemctl, 0), { mode: 0o700 });
      const r = spawnSync(keeper, [name, units, "/no/such/pompom"], { encoding: "utf8" });
      expect(r.stderr).toContain("so its login service is removed");
      expect(existsSync(join(units, `${name}.service`))).toBe(false);
      expect(existsSync(join(units, `${name}.socket`))).toBe(false);
      expect(log()).toContain(`--user disable ${name}.socket ${name}.service`);
      // XDG_CONFIG_HOME set to / gives /systemd/user, which is the unit's folder too (Codex recheck).
      const top = spawnSync(keeper, [name, "/systemd/user", "/no/such/pompom"], {
        encoding: "utf8",
      });
      expect(top.stderr).toContain("so its login service is removed");
    },
  );

  it.skipIf(otherSystemsOnly)("runs Pompom in its own place, so systemd's sockets reach it", () => {
    const keeper = join(dir, "keeper");
    writeFileSync(keeper, systemdKeeperSource(o.systemctl, 1), { mode: 0o700 });
    const r = spawnSync(keeper, ["pompom-x", o.unitsDir, "/bin/sh", "-c", 'echo "$$"'], {
      encoding: "utf8",
    });
    expect(r.status).toBe(0);
    expect(r.stdout.trim()).toMatch(/^\d+$/);
    expect(log()).toBe("");
  });

  it.skipIf(otherSystemsOnly)(
    "once Pompom is gone, disables and deletes the units first and stops them last",
    () => {
      mkdirSync(o.unitsDir, { recursive: true });
      for (const f of ["pompom-x.service", "pompom-x.socket"])
        writeFileSync(join(o.unitsDir, f), "");
      const keeper = join(dir, "keeper");
      writeFileSync(keeper, systemdKeeperSource(o.systemctl, 1), { mode: 0o700 });
      const r = spawnSync(keeper, ["pompom-x", o.unitsDir, "/no/such/pompom"], {
        encoding: "utf8",
      });
      expect(r.stderr).toContain("Pompom is no longer at /no/such/pompom");
      expect(existsSync(join(o.unitsDir, "pompom-x.service"))).toBe(false);
      expect(existsSync(join(o.unitsDir, "pompom-x.socket"))).toBe(false);
      expect(log().trim().split("\n")).toEqual([
        "--user disable pompom-x.socket pompom-x.service",
        "--user daemon-reload",
        "--user --no-block stop pompom-x.socket pompom-x.service",
      ]);
    },
  );
});
