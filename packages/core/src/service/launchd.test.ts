import { spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PlainError } from "../commands/registry.ts";
import { BUNDLE_IDS } from "../macapp/app.ts";
import {
  APP_BUNDLE_ID,
  definedProgram,
  installService,
  removeService,
  serviceLabel,
  serviceStatus,
} from "./launchd.ts";

/** Another system's code, with POSIX paths or stand-ins, so not run on Windows itself (Windows CI 41877444024). */
const otherSystemsOnly = process.platform === "win32";

let dir: string;
let vault: string;
let calls: string;
let o: { vault: string; launchctl: string; agentsDir: string; uid: number };

/** A stand-in launchctl: it keeps the loaded labels in a file and logs every call. */
function fakeLaunchctl(): string {
  const loaded = join(dir, "loaded");
  writeFileSync(loaded, "");
  const script = join(dir, "launchctl.sh");
  writeFileSync(
    script,
    `#!/bin/sh
echo "$@" >> "${calls}"
case "$1" in
  print) label="\${2##*/}"; if grep -qx "$label" "${loaded}"; then echo "	pid = 4242"; exit 0; else exit 113; fi ;;
  bootstrap) label=$(basename "$3" .plist); if grep -qx "$label" "${loaded}"; then echo "Bootstrap failed: 5: Input/output error" >&2; exit 5; fi; echo "$label" >> "${loaded}" ;;
  bootout) label="\${2##*/}"; (sleep 0.5; grep -vx "$label" "${loaded}" > "${loaded}.new"; mv "${loaded}.new" "${loaded}") >/dev/null 2>&1 & ;;
esac
`,
  );
  chmodSync(script, 0o755);
  return script;
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "pompom-service-"));
  vault = join(dir, "vault");
  mkdirSync(vault);
  calls = join(dir, "calls");
  writeFileSync(calls, "");
  o = { vault, launchctl: fakeLaunchctl(), agentsDir: join(dir, "LaunchAgents"), uid: 501 };
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

// A program that is there, as Pompom would be.
const program = [process.execPath, "/opt/pompom/main.js"];

describe("the launcher the agent names (Login Items, finding 3)", () => {
  it.skipIf(process.platform !== "darwin")(
    "names the app's launcher by its own path, and an agent naming the old link moves to it when installed again",
    async () => {
      const linked = join(dir, "bin", "pompom-launcher");
      const inApp = join(
        dir,
        "Pompom.app",
        "Contents",
        "Helpers",
        "Pompom Service.app",
        "Contents",
        "MacOS",
        "pompom-launcher",
      );
      expect(await definedProgram(o)).toBeNull();
      await installService({ ...o, program, port: 4747, launcher: async () => linked });
      expect(await definedProgram(o)).toBe(linked);
      writeFileSync(calls, "");
      await installService({ ...o, program, port: 4747, launcher: async () => inApp });
      // A changed program: unloaded and loaded again, since launchd reads the file only at load.
      const said = readFileSync(calls, "utf8");
      expect(said).toMatch(/^bootout /m);
      expect(said).toMatch(/^bootstrap /m);
      expect(await definedProgram(o)).toBe(inApp);
      // Installed again unchanged: restarted in place, the port never let go.
      writeFileSync(calls, "");
      await installService({ ...o, program, port: 4747, launcher: async () => inApp });
      expect(readFileSync(calls, "utf8")).not.toMatch(/^bootout /m);
    },
  );
});

describe("the port held for this user", () => {
  it.skipIf(process.platform !== "darwin")(
    "asks launchd to hold 127.0.0.1 and ::1 at the port, and starts Pompom through the launcher",
    async () => {
      await installService({ ...o, program, port: 4747 });
      const plist = readFileSync(join(o.agentsDir, `${serviceLabel(vault)}.plist`), "utf8");
      expect(plist).toMatch(
        /<key>Four<\/key>\s*<dict>\s*<key>SockNodeName<\/key>\s*<string>127\.0\.0\.1<\/string>\s*<key>SockServiceName<\/key>\s*<string>4747<\/string>\s*<key>SockFamily<\/key>\s*<string>IPv4<\/string>/,
      );
      expect(plist).toMatch(
        /<key>Six<\/key>\s*<dict>\s*<key>SockNodeName<\/key>\s*<string>::1<\/string>/,
      );
      const args = [...plist.matchAll(/<string>([^<]*)<\/string>/g)].map((m) => m[1]);
      // The launcher, then the keeper with the agent's target and file, then Pompom.
      const at = args.indexOf(program[0]);
      expect(args[at - 4]).toMatch(/\/bin\/pompom-launcher$/);
      expect(args[at - 4]?.startsWith(process.env.POMPOM_HOME as string)).toBe(true);
      expect(args[at - 3]).toMatch(/\/bin\/pompom-keeper$/);
      expect(args.slice(at - 2, at)).toEqual([
        `gui/501/${serviceLabel(vault)}`,
        join(o.agentsDir, `${serviceLabel(vault)}.plist`),
      ]);
      // So Pompom notices if launchd could not hold the port, rather than taking it itself.
      expect(plist).toMatch(/<key>POMPOM_HELD_PORT<\/key>\s*<string>4747<\/string>/);
      expect(await serviceStatus(o)).toMatchObject({ holdsPort: true, programFound: true });
      // Pompom's own program, not the keeper or the launcher, is what is looked for.
      writeFileSync(
        join(o.agentsDir, `${serviceLabel(vault)}.plist`),
        plist.replace(`<string>${program[0]}</string>`, "<string>/no/such/node</string>"),
      );
      expect(await serviceStatus(o)).toMatchObject({ programFound: false });
      writeFileSync(join(o.agentsDir, `${serviceLabel(vault)}.plist`), plist);
      // Not loaded, launchd holds nothing, whatever the file asks for.
      writeFileSync(join(dir, "loaded"), "");
      expect(await serviceStatus(o)).toMatchObject({ installed: true, holdsPort: false });
    },
  );

  it.skipIf(process.platform !== "darwin")(
    "restarts an unchanged agent in place, so the port is never let go",
    async () => {
      await installService({ ...o, program, port: 4747 });
      writeFileSync(calls, "");
      await installService({ ...o, program, port: 4747 });
      const log = readFileSync(calls, "utf8");
      expect(log).toContain("kickstart -k gui/501/");
      expect(log).not.toContain("bootout");
      expect(log).not.toContain("bootstrap");
    },
  );

  it.skipIf(otherSystemsOnly)("holds nothing when no port is given, as before", async () => {
    await installService({ ...o, program });
    const plist = readFileSync(join(o.agentsDir, `${serviceLabel(vault)}.plist`), "utf8");
    expect(plist).not.toContain("Sockets");
    expect(plist).not.toContain("pompom-launcher");
  });
});

describe.skipIf(otherSystemsOnly)("the launch agent", () => {
  it.each(["initial lookup fails", "lookup fails after bootout", "still loaded after bootout"])(
    "keeps its definition when %s",
    async (fault) => {
      mkdirSync(o.agentsDir);
      const plist = join(o.agentsDir, `${serviceLabel(vault)}.plist`);
      writeFileSync(plist, "original definition");
      const stopped = join(dir, "bootout-requested");
      writeFileSync(
        o.launchctl,
        `#!/bin/sh
echo "$@" >> "${calls}"
case "$1" in
  bootout) touch "${stopped}"; exit 0 ;;
  print)
    ${fault === "initial lookup fails" ? "echo 'Could not print domain: 125: Domain does not support specified action' >&2; exit 125" : ""}
    if [ -e "${stopped}" ]; then
      ${fault === "still loaded after bootout" ? "echo 'pid = 4242'; exit 0" : "echo 'Cannot reach launchd' >&2; exit 5"}
    fi
    echo 'pid = 4242'; exit 0 ;;
esac
`,
      );
      // Expire the polling deadline immediately, without waiting 30 seconds or changing timers.
      const now = vi.spyOn(Date, "now").mockReturnValueOnce(0).mockReturnValue(30_001);
      try {
        const error = await removeService(o).catch((e) => e);
        expect(error.message).toMatch(
          fault === "initial lookup fails" ? /could not be asked/ : /did not stop in time/,
        );
        // Fixed words the terminal shows as written, never "Something went wrong (Error)" (as over
        // ssh, where launchctl answers 125 for the gui domain; Day 0, 23 December 2026).
        expect(error).toBeInstanceOf(PlainError);
        expect(readFileSync(plist, "utf8")).toBe("original definition");
        expect(existsSync(stopped)).toBe(fault !== "initial lookup fails");
      } finally {
        now.mockRestore();
      }
    },
  );

  it.skipIf(otherSystemsOnly)(
    "is written with absolute paths and no secrets, starts at login, and restarts only after a failure",
    async () => {
      const s = await installService({
        ...o,
        program: [...program, "serve", "--vault", vault, "--no-open"],
      });
      expect(s).toMatchObject({ installed: true, running: true, pid: 4242 });
      const plist = readFileSync(s.definition, "utf8");
      if (process.platform === "darwin")
        expect(spawnSync("/usr/bin/plutil", ["-lint", s.definition]).status).toBe(0);
      expect(plist).toContain(`<string>${vault}</string>`);
      expect(plist).toContain("<string>--no-open</string>");
      expect(plist).toMatch(/<key>RunAtLoad<\/key>\s*<true\/>/);
      expect(plist).toMatch(/<key>SuccessfulExit<\/key>\s*<false\/>/);
      // Interactive, so the window it starts types at full speed (the Dock app's spike: under
      // Background its main thread sat in the background band); the heavy readers go low themselves.
      expect(plist).toMatch(/<key>ProcessType<\/key>\s*<string>Interactive<\/string>/);
      // Login Items shows the service as Pompom's, not as its program's file name, by the app's id.
      expect(APP_BUNDLE_ID).toBe(BUNDLE_IDS.open);
      expect(plist).toMatch(
        /<key>AssociatedBundleIdentifiers<\/key>\s*<array>\s*<string>local\.pompom\.app<\/string>\s*<\/array>/,
      );
      // The only setting given is a short PATH: nothing secret, nothing from the user's shell.
      expect(
        plist.match(/<key>EnvironmentVariables<\/key>\s*<dict>([\s\S]*?)<\/dict>/)?.[1],
      ).toMatch(/^\s*<key>PATH<\/key>\s*<string>\/usr\/bin:\/bin:\/usr\/sbin:\/sbin<\/string>\s*$/);
      expect(readFileSync(calls, "utf8")).toContain(`bootstrap gui/501 ${s.definition}`);
    },
  );

  it.skipIf(otherSystemsOnly)(
    "installed again, replaces the one there once launchd has let it go: never two",
    async () => {
      await installService({ ...o, program });
      await installService({ ...o, program: [...program, "again"] });
      const log = readFileSync(calls, "utf8");
      expect(log).toContain(`bootout gui/501/${serviceLabel(vault)}`);
      expect(readdirSync(o.agentsDir)).toHaveLength(1);
      expect(readFileSync(join(o.agentsDir, `${serviceLabel(vault)}.plist`), "utf8")).toContain(
        "again",
      );
    },
  );

  it.skipIf(otherSystemsOnly)(
    "removed while running, stops it and is gone; removed again, says so",
    async () => {
      await installService({ ...o, program });
      expect(await removeService(o)).toBe(true);
      expect(existsSync(join(o.agentsDir, `${serviceLabel(vault)}.plist`))).toBe(false);
      expect((await serviceStatus(o)).running).toBe(false);
      expect(await removeService(o)).toBe(false);
    },
  );

  it("is never the real launchd under the test runner", async () => {
    await expect(serviceStatus({ vault })).rejects.toThrow(/never the real ones/);
  });

  it.skipIf(otherSystemsOnly)("keeps a name with markup in it as text", async () => {
    const odd = join(dir, "a & <b>");
    mkdirSync(odd);
    const s = await installService({ ...o, vault: odd, program: [...program, "--vault", odd] });
    expect(readFileSync(s.definition, "utf8")).toContain("a &amp; &lt;b&gt;");
    if (process.platform === "darwin")
      expect(spawnSync("/usr/bin/plutil", ["-lint", s.definition]).status).toBe(0);
  });
});
