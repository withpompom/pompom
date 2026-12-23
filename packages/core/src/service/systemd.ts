// Keeping the server running on Linux: a systemd user service, so Pompom starts at login without
// opening a browser and starts again if it stops with an error, and a socket unit beside it that
// holds Pompom's port on 127.0.0.1 and ::1 for this user while the service is installed, as launchd's
// sockets do on a Mac (release plan, "Another person on the same computer"). systemd hands the two
// sockets to Pompom as descriptors 3 and 4 (`LISTEN_FDS`), which `takeListenSockets` reads, so no
// launcher program is needed here. The units hold absolute paths and no secrets.
import { execFile } from "node:child_process";
import { existsSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { machineDir } from "../commands/config.ts";
import { CommandError } from "../commands/registry.ts";
import { makePrivateDir, writePrivateFile } from "../platform/private.ts";
import { underTests } from "../platform/test-guard.ts";
import type { ServiceOptions, ServiceStatus } from "../platform/types.ts";
import { KEEPER_TRIAL } from "../update/trial.ts";
import { serviceLabel } from "./launchd.ts";
import {
  cutLog,
  DAMAGED_POINTER_STAYS,
  HELD_PORT,
  KEEPER_BY_HAND,
  keeperComment,
  keeperIsOlder,
  LOG_KEEP,
  portArgument,
} from "./launcher.ts";

/** The unit's name for a vault: one per vault, from its real path, as the Mac's label is. */
export function unitName(vault: string): string {
  return `pompom-${serviceLabel(vault).slice("local.pompom.".length)}`;
}

/** Where this person's own units live: `$XDG_CONFIG_HOME/systemd/user`, unless a test gives another. */
export function unitsDir(o: { unitsDir?: string }): string {
  if (o.unitsDir) return o.unitsDir;
  const config = process.env.XDG_CONFIG_HOME?.startsWith("/")
    ? process.env.XDG_CONFIG_HOME
    : join(homedir(), ".config");
  return join(config, "systemd", "user");
}

/**
 * One word of a unit's command line or environment, quoted as systemd reads it: in double quotes,
 * with `\` and `"` escaped, and `%` and `$` doubled so systemd expands neither a specifier nor a
 * variable. A line break cannot be carried, so it is refused.
 */
export function unitWord(s: string): string {
  if (/[\n\r\0]/.test(s)) throw new Error("A path for Pompom's service cannot hold a line break.");
  return `"${s.replace(/\\/g, "\\\\").replace(/"/g, '\\"').replace(/%/g, "%%").replace(/\$/g, "$$$$")}"`;
}

/** The words of a line written with `unitWord`, as they were. */
export function unitWords(line: string): string[] {
  return [...line.matchAll(/"((?:[^"\\]|\\.)*)"/g)].map((m) =>
    (m[1] ?? "").replace(/\\(.)/g, "$1").replace(/%%/g, "%").replace(/\$\$/g, "$"),
  );
}

/** The first systemd whose restarts can slow down by themselves (`RestartSteps`). */
export const STEPPED_RESTARTS = 254;

/**
 * How the service starts again after a failure. It never gives up (`StartLimitIntervalSec=0`, a
 * [Unit] setting): a service that gives up takes its socket down with it, and the port would be let
 * go. So the restarts slow down instead: from 2 seconds to a minute where systemd can step them
 * (254 and later), else every 10 seconds (Ubuntu 22.04 has 249). The keeper keeps the log short.
 */
function restartLines(version: number): string[] {
  return version >= STEPPED_RESTARTS
    ? ["Restart=on-failure", "RestartSec=2", "RestartSteps=6", "RestartMaxDelaySec=60"]
    : ["Restart=on-failure", "RestartSec=10"];
}

/** The service unit, for the systemd it is written for (its version, from `systemctl --version`). */
export function serviceUnit(o: {
  name: string;
  program: string[];
  log: string;
  env: Record<string, string>;
  /** With a port, the socket unit beside it holds it and the service needs it. */
  port?: number;
  /** systemd's version; an unknown one is taken as old, whose settings every version reads. */
  systemd?: number;
}): string {
  const socket = `${o.name}.socket`;
  return `# Pompom's login service, written by Pompom (pompom start). pompom stop takes it away.
[Unit]
Description=Pompom, your notebook
StartLimitIntervalSec=0
${o.port === undefined ? "" : `Requires=${socket}\nAfter=${socket}\n`}
[Service]
Type=simple
ExecStart=${o.program.map(unitWord).join(" ")}
${Object.entries(o.env)
  .map(([k, v]) => `Environment=${unitWord(`${k}=${v}`)}`)
  .join("\n")}
UMask=0077
${restartLines(o.systemd ?? 0).join("\n")}
TimeoutStopSec=60
StandardOutput=append:${o.log.replace(/%/g, "%%")}
StandardError=append:${o.log.replace(/%/g, "%%")}

[Install]
WantedBy=default.target
`;
}

/**
 * The socket unit: 127.0.0.1 and ::1 at the port, in that order, so they arrive as descriptors 3
 * and 4. systemd keeps them whether or not Pompom is running, and starts the service when a
 * connection arrives, so Pompom stopped by hand starts again on the next visit.
 */
export function socketUnit(o: { name: string; port: number }): string {
  if (!Number.isInteger(o.port) || o.port < 1 || o.port > 65535)
    throw new Error(`No such port: ${o.port}`);
  return `# Pompom's port, held for you while its login service is installed. Written by Pompom.
[Unit]
Description=Pompom's port, held for you

[Socket]
ListenStream=127.0.0.1:${o.port}
ListenStream=[::1]:${o.port}
BindIPv6Only=ipv6-only
Service=${o.name}.service

[Install]
WantedBy=sockets.target
`;
}

/** How long the service's log may grow, and how much of its end is kept when it is cut. */
export { LOG_KEEP };

/**
 * The keeper: the service starts Pompom through it, never directly. It lives in the machine folder,
 * outside the install, so when Pompom has been removed it is still there to remove the service,
 * which systemd would otherwise start again for ever (release plan, Removing). Its arguments: the
 * unit's name, the units' folder, then Pompom's program and arguments. A program missing for a few
 * seconds is waited for: an update relinks it. `exec` keeps the process, so systemd's sockets,
 * given to this process id, reach Pompom. Removing, the units are disabled and deleted first and
 * stopped last, since stopping ends this script too. Each start it cuts the log, which systemd only
 * ever appends to, so a service failing again and again never fills the disk.
 */
export function systemdKeeperSource(systemctl: string, waitSeconds = 10): string {
  const q = (s: string) => `'${s.replace(/'/g, "'\\''")}'`;
  return `#!/bin/sh
${keeperComment("service/systemd.ts")}
unit=$1 dir=$2
shift 2
# The arguments its unit gives: a Pompom unit's name (letters, digits and hyphens, so nothing
# systemctl could take as a pattern), the full path of a systemd/user folder, and a program. With
# others (a keeper run by hand) it cuts no log, deletes no file and stops no service (Desk,
# 24 November 2026).
ok=$unit
case $unit in pompom-|pompom-*[!A-Za-z0-9-]*) ok= ;; pompom-*) ;; *) ok= ;; esac
case $dir in /systemd/user|/*/systemd/user) ;; *) ok= ;; esac
{ [ $# -ge 1 ] && [ -n "$1" ]; } || ok=
if [ -n "$ok" ]; then
# The log (systemd appends to it) is kept under ${LOG_KEEP.most} bytes: past that, its last ${LOG_KEEP.kept} stay.
${cutLog("${0%/*}/../logs/$unit.log")}
fi
n=0
while [ ! -e "$1" ] && [ $n -lt ${waitSeconds} ]; do sleep 1; n=$((n + 1)); done
if [ -e "$1" ]; then
svc=$unit
${KEEPER_TRIAL}
exec "$@"
fi
${DAMAGED_POINTER_STAYS}
if [ -z "$ok" ]; then
${KEEPER_BY_HAND}
fi
echo "Pompom is no longer at $1, so its login service is removed." >&2
${q(systemctl)} --user disable "$unit.socket" "$unit.service"
/bin/rm -f -- "$dir/$unit.service" "$dir/$unit.socket"
${q(systemctl)} --user daemon-reload
exec ${q(systemctl)} --user --no-block stop "$unit.socket" "$unit.service"
`;
}

const SYSTEMCTL = "/usr/bin/systemctl";

/** A keeper from before this version, written again (update plan, 1.11). */
export function refreshKeeper(o: Pick<ServiceOptions, "systemctl">): boolean {
  const keeper = join(machineDir(), "bin", "pompom-keeper-systemd");
  let text: string | null = null;
  try {
    text = readFileSync(keeper, "utf8");
  } catch {
    // None: the service was removed.
  }
  if (!keeperIsOlder(text)) return false;
  writePrivateFile(keeper, systemdKeeperSource(o.systemctl ?? SYSTEMCTL), 0o700);
  return true;
}

/** Under the test runner, the user's own systemd and units are never touched. */
function own(o: { systemctl?: string; unitsDir?: string }): void {
  if (underTests() && (!o.systemctl || !o.unitsDir))
    throw new Error("Tests must give their own systemctl and units folder, never the real ones.");
}

function systemctl(
  o: ServiceOptions,
  args: string[],
): Promise<{ code: number; out: string; err: string }> {
  own(o);
  return new Promise((resolve) => {
    execFile(
      o.systemctl ?? SYSTEMCTL,
      ["--user", ...args],
      { timeout: 120_000 },
      (error, out, err) =>
        resolve({
          code: error ? ((error as { code?: number }).code ?? 1) : 0,
          out: String(out),
          err: String(err),
        }),
    );
  });
}

/** systemd's version, or 0 when it cannot be told (taken as old: every version reads its settings). */
async function systemdVersion(o: ServiceOptions): Promise<number> {
  const r = await systemctl(o, ["--version"]);
  return Number(/^systemd (\d+)/m.exec(r.out)?.[1] ?? 0);
}

/**
 * Whether this computer's loopback has no IPv6 address (IPv6 turned off), so `[::1]` cannot be
 * held. Rule 7 wants both addresses held, so Pompom says so plainly rather than half-installing.
 */
export function ipv6LoopbackOff(proc = "/proc"): boolean {
  const list = readFileOr(join(proc, "net", "if_inet6"));
  return list === null || !/^0{31}1\s/m.test(list);
}

/** Said when IPv6 is off: what it means, and how to turn it on for the loopback alone. */
export const IPV6_OFF =
  "IPv6 is turned off on this computer, so Pompom cannot hold its address on ::1 as well as 127.0.0.1, which keeps another account from taking it. Turn IPv6 on for this computer's own loopback (sudo sysctl -w net.ipv6.conf.lo.disable_ipv6=0, and the same line without -w in /etc/sysctl.d/ to keep it), then install again; or run pompom serve yourself without the login service.";

const logFor = (name: string) => join(machineDir(), "logs", `${name}.log`);

function readFileOr(file: string): string | null {
  try {
    return readFileSync(file, "utf8");
  } catch {
    return null;
  }
}

/** A unit's properties as `systemctl show` gives them. */
async function show(o: ServiceOptions, unit: string): Promise<Record<string, string>> {
  const r = await systemctl(o, ["show", unit, "--property=LoadState,ActiveState,SubState,MainPID"]);
  const props: Record<string, string> = {};
  for (const line of r.out.split("\n")) {
    const at = line.indexOf("=");
    if (at > 0) props[line.slice(0, at)] = line.slice(at + 1).trim();
  }
  return props;
}

/** The program the service runs: after the keeper's two arguments. */
function programOf(text: string): string[] {
  const line = /^ExecStart=(.*)$/m.exec(text)?.[1] ?? "";
  const words = unitWords(line);
  return /\/pompom-keeper(-systemd)?$/.test(words[0] ?? "") ? words.slice(3) : words;
}

/** Whether the service is installed and running, and whether its socket holds the port. */
export async function serviceStatus(o: ServiceOptions): Promise<ServiceStatus> {
  own(o);
  const name = unitName(o.vault);
  const file = join(unitsDir(o), `${name}.service`);
  const text = readFileOr(file);
  const svc = text === null ? {} : await show(o, `${name}.service`);
  const holds = text?.includes(`Requires=${name}.socket`)
    ? (await show(o, `${name}.socket`)).ActiveState === "active"
    : false;
  const pid = Number(svc.MainPID ?? 0);
  const first = text === null ? undefined : programOf(text)[0];
  return {
    label: name,
    definition: file,
    installed: text !== null,
    ...(text !== null
      ? { holdsPort: holds, programFound: first !== undefined && existsSync(first) }
      : {}),
    running: svc.ActiveState === "active" && pid > 0,
    ...(svc.ActiveState === "active" && pid > 0 ? { pid } : {}),
    log: logFor(name),
  };
}

/**
 * Install the service (and the socket holding the port) and start it. Installing again replaces
 * it, so there is never more than one. With the socket unchanged, it is never stopped: the port
 * stays held while the service restarts with its new definition.
 */
export async function installService(
  o: ServiceOptions & { program: string[]; env?: Record<string, string>; port?: number },
): Promise<ServiceStatus> {
  own(o);
  if (o.port !== undefined && ipv6LoopbackOff(o.procDir))
    throw new CommandError("refused", IPV6_OFF);
  const name = unitName(o.vault);
  const dir = makePrivateDir(unitsDir(o));
  const log = logFor(name);
  makePrivateDir(join(machineDir(), "logs"));
  const bin = makePrivateDir(join(machineDir(), "bin"));
  const keeper = join(bin, "pompom-keeper-systemd");
  writePrivateFile(keeper, systemdKeeperSource(o.systemctl ?? SYSTEMCTL), 0o700);
  const serviceFile = join(dir, `${name}.service`);
  const socketFile = join(dir, `${name}.socket`);
  const text = serviceUnit({
    name,
    program: [keeper, name, dir, ...o.program],
    log,
    env: {
      PATH: "/usr/local/bin:/usr/bin:/bin",
      ...(o.env ?? {}),
      // So Pompom knows to expect the sockets, and says so if systemd could not hold the port.
      ...(o.port === undefined ? {} : { [HELD_PORT]: String(o.port) }),
    },
    ...(o.port === undefined ? {} : { port: o.port }),
    systemd: await systemdVersion(o),
  });
  const socket = o.port === undefined ? null : socketUnit({ name, port: o.port });
  const oldService = readFileOr(serviceFile);
  const oldSocket = readFileOr(socketFile);
  const units = socket === null ? [`${name}.service`] : [`${name}.socket`, `${name}.service`];
  // Nothing changed: restarted in place; the socket keeps the port throughout.
  if (oldService === text && oldSocket === socket) {
    const enable = await systemctl(o, ["enable", ...units]);
    if (enable.code !== 0) throw failed("enable", enable);
    if (socket !== null) await systemctl(o, ["start", `${name}.socket`]);
    const r = await systemctl(o, ["restart", `${name}.service`]);
    if (r.code !== 0) throw failed("restart", r);
    return serviceStatus(o);
  }
  // A socket that changes (another port, or none) is stopped before its file is replaced; one that
  // stays the same keeps holding the port.
  if (oldSocket !== null && oldSocket !== socket) {
    await systemctl(o, ["stop", `${name}.service`, `${name}.socket`]);
    if (socket === null) {
      await systemctl(o, ["disable", `${name}.socket`]);
      rmSync(socketFile, { force: true });
    }
  }
  // Owner-only, as everything Pompom writes outside the vault (systemd needs no more).
  if (socket !== null) writePrivateFile(socketFile, socket);
  writePrivateFile(serviceFile, text);
  const reload = await systemctl(o, ["daemon-reload"]);
  if (reload.code !== 0) throw failed("read", reload);
  const enable = await systemctl(o, ["enable", ...units]);
  if (enable.code !== 0) throw failed("enable", enable);
  // The socket first, so the port is held before Pompom starts; a running service restarts.
  if (socket !== null) {
    const s = await systemctl(o, ["start", `${name}.socket`]);
    if (s.code !== 0) throw failed("start", s);
  }
  const r = await systemctl(o, [oldService === null ? "start" : "restart", `${name}.service`]);
  if (r.code !== 0) throw failed("start", r);
  return serviceStatus(o);
}

function failed(what: string, r: { code: number; err: string }): Error {
  return new Error(
    `systemd did not ${what} Pompom's service: ${r.err.trim().split("\n")[0] || `systemctl ${r.code}`}`,
  );
}

/** Start the service now, if it is installed and not running. True if systemd was asked to. */
export async function startService(o: ServiceOptions): Promise<boolean> {
  own(o);
  const name = unitName(o.vault);
  if (!existsSync(join(unitsDir(o), `${name}.service`))) return false;
  return (await systemctl(o, ["start", `${name}.service`])).code === 0;
}

/**
 * Restart the service in place (`systemctl --user restart`), never by changing its units, so the
 * socket unit keeps holding the port throughout. True if it was installed and systemd restarted it.
 */
export async function restartService(o: ServiceOptions): Promise<boolean> {
  own(o);
  const name = unitName(o.vault);
  if (!existsSync(join(unitsDir(o), `${name}.service`))) return false;
  return (await systemctl(o, ["restart", `${name}.service`])).code === 0;
}

/** The vaults of Pompom's services installed for this person, as each service names its vault. */
export async function installedVaults(o: Omit<ServiceOptions, "vault">): Promise<string[]> {
  own(o);
  let names: string[];
  try {
    names = readdirSync(unitsDir(o));
  } catch {
    return [];
  }
  const vaults: string[] = [];
  for (const name of names) {
    if (!/^pompom-[0-9a-f]{12}\.service$/.test(name)) continue;
    const list = programOf(readFileOr(join(unitsDir(o), name)) ?? "");
    const at = list.indexOf("--vault");
    if (at >= 0 && list[at + 1]) vaults.push(list[at + 1] as string);
  }
  return vaults;
}

/** The port the vault's installed service gives Pompom, or null when none is installed. */
export async function definedPort(o: ServiceOptions): Promise<number | null> {
  own(o);
  const text = readFileOr(join(unitsDir(o), `${unitName(o.vault)}.service`));
  return text === null ? null : portArgument(programOf(text));
}

/**
 * Stop the service and its socket and remove them; the server stops too, cleanly, and the port is
 * let go. True if there was one.
 */
export async function removeService(o: ServiceOptions): Promise<boolean> {
  own(o);
  const name = unitName(o.vault);
  const dir = unitsDir(o);
  const files = [join(dir, `${name}.service`), join(dir, `${name}.socket`)];
  const had = files.some((f) => existsSync(f));
  const units = [`${name}.socket`, `${name}.service`];
  const loaded = (await show(o, `${name}.service`)).LoadState === "loaded";
  if (had || loaded) {
    // Stopping waits for the server to shut down cleanly, finishing its checkpoint. If systemd
    // cannot be asked, or the server does not stop, nothing is deleted and it is said (Codex:
    // the units went and "stopped" was said while the server still ran).
    const stopped = await systemctl(o, ["disable", "--now", ...units]);
    const still = (await show(o, `${name}.service`)).ActiveState;
    if (stopped.code !== 0 || still === undefined || still === "active" || still === "deactivating")
      throw new Error(
        "Pompom's service could not be stopped from here (systemd did not answer, or the server is still running). Nothing was removed; try again from your desktop session.",
      );
    for (const f of files) rmSync(f, { force: true });
    await systemctl(o, ["daemon-reload"]);
    await systemctl(o, ["reset-failed", ...units]);
  }
  return had || loaded;
}
