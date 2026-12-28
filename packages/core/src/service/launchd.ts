// Keeping the server running: a macOS launch agent, so Pompom starts at login without opening a
// browser and starts again if it stops with an error (decision 14). The agent holds absolute paths
// and no secrets; its log carries what the server logs, paths and counts, never note text.
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { machineDir } from "../commands/config.ts";
import { PlainError } from "../commands/registry.ts";
import { underTests } from "../platform/test-guard.ts";
import type { ServiceOptions, ServiceStatus } from "../platform/types.ts";
import { realPathOf } from "../vault/paths.ts";
import {
  buildLauncher,
  HELD_PORT,
  portArgument,
  refreshKeeper,
  SOCKETS,
  writeKeeper,
} from "./launcher.ts";

export type { ServiceOptions, ServiceStatus };

/** A keeper from before this version, written again (update plan, 1.11). */
export const refreshMacKeeper = (o: Pick<ServiceOptions, "launchctl">) =>
  refreshKeeper(join(machineDir(), "bin"), o.launchctl);

/**
 * The agent's name: one per vault, from its real path as the disk spells it, so a vault typed in
 * another case is the same vault, and one whose folder is gone can still be named and removed.
 */
export function serviceLabel(vault: string): string {
  const id = createHash("sha256").update(realPathOf(vault)).digest("hex").slice(0, 12);
  return `local.pompom.${id}`;
}

const unxml = (s: string) =>
  s
    .replace(/&quot;/g, '"')
    .replace(/&gt;/g, ">")
    .replace(/&lt;/g, "<")
    .replace(/&amp;/g, "&");

const xml = (s: string) =>
  s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

/**
 * The Pompom app's bundle id (macapp/app.ts, apps/open's OWN_BUNDLE): named in the agent so Login
 * Items can show the service under Pompom's name and icon, not its program's file name
 * (`pompom-launcher`, seen in the session of 12 November 2026).
 */
export const APP_BUNDLE_ID = "local.pompom.app";

/** The launch agent's property list. */
export function plistFor(o: {
  label: string;
  program: string[];
  log: string;
  env: Record<string, string>;
  /** A port launchd holds on 127.0.0.1 and ::1 while the agent is installed. */
  port?: number;
}): string {
  const strings = (xs: string[]) => xs.map((x) => `    <string>${xml(x)}</string>`).join("\n");
  const env = Object.entries(o.env)
    .map(([k, v]) => `    <key>${xml(k)}</key>\n    <string>${xml(v)}</string>`)
    .join("\n");
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>${xml(o.label)}</string>
  <key>ProgramArguments</key>
  <array>
${strings(o.program)}
  </array>
  <key>EnvironmentVariables</key>
  <dict>
${env}
  </dict>
${o.port === undefined ? "" : socketsFor(o.port)}  <key>RunAtLoad</key>
  <true/>
  <key>KeepAlive</key>
  <dict>
    <key>SuccessfulExit</key>
    <false/>
  </dict>
  <key>ThrottleInterval</key>
  <integer>30</integer>
  <key>ProcessType</key>
  <string>Interactive</string>
  <key>AssociatedBundleIdentifiers</key>
  <array>
    <string>${APP_BUNDLE_ID}</string>
  </array>
  <key>StandardOutPath</key>
  <string>${xml(o.log)}</string>
  <key>StandardErrorPath</key>
  <string>${xml(o.log)}</string>
</dict>
</plist>
`;
}

/**
 * launchd's sockets: held for this agent alone, whether or not Pompom is running. launchd also
 * starts the agent when a connection arrives, so Pompom stopped by hand starts again on the next
 * visit; `pompom stop` is what stops it for good.
 */
function socketsFor(port: number): string {
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error(`No such port: ${port}`);
  const one = (s: (typeof SOCKETS)[number]) => `    <key>${s.name}</key>
    <dict>
      <key>SockNodeName</key>
      <string>${s.host}</string>
      <key>SockServiceName</key>
      <string>${port}</string>
      <key>SockFamily</key>
      <string>${s.family}</string>
      <key>SockType</key>
      <string>stream</string>
      <key>SockPassive</key>
      <true/>
    </dict>
`;
  return `  <key>Sockets</key>
  <dict>
${SOCKETS.map(one).join("")}  </dict>
`;
}

/**
 * Under the test runner, the user's own launchd and agents folder are never touched: checked
 * before anything is made, not only at launchctl (fresh-eyes review, 4 December 2026), and kept by
 * a test's child that clears VITEST.
 */
function own(o: { launchctl?: string; agentsDir?: string }): void {
  if (underTests() && (!o.launchctl || !o.agentsDir))
    throw new Error("Tests must give their own launchctl and agents folder, never the real ones.");
}

function launchctl(
  o: ServiceOptions,
  args: string[],
): Promise<{ code: number; out: string; err: string }> {
  own(o);
  return new Promise((resolve) => {
    execFile(o.launchctl ?? "/bin/launchctl", args, (error, out, err) =>
      resolve({
        code: error ? ((error as { code?: number }).code ?? 1) : 0,
        out: String(out),
        err: String(err),
      }),
    );
  });
}

const domain = (o: ServiceOptions) => `gui/${o.uid ?? process.getuid?.() ?? 501}`;
const agentsDir = (o: { agentsDir?: string }) =>
  o.agentsDir ?? join(homedir(), "Library", "LaunchAgents");

const logFor = (label: string) => join(machineDir(), "logs", `${label}.log`);

/** Whether the agent is installed and running. */
export async function serviceStatus(o: ServiceOptions): Promise<ServiceStatus> {
  const label = serviceLabel(o.vault);
  const plist = join(agentsDir(o), `${label}.plist`);
  const r = await launchctl(o, ["print", `${domain(o)}/${label}`]);
  const pid = /^\s*pid = (\d+)$/m.exec(r.out)?.[1];
  const text = readFileOr(plist);
  // The program the agent runs: after the keeper's two arguments, or first in an older agent.
  const args = programArguments(text ?? "");
  const keeper = args.findIndex((a) => a.endsWith("/pompom-keeper"));
  const first = keeper >= 0 ? args[keeper + 3] : args[0];
  return {
    label,
    definition: plist,
    installed: text !== null,
    ...(text !== null
      ? {
          // Held only while launchd has the agent loaded, not because the file asks for it.
          holdsPort: r.code === 0 && text.includes("<key>Sockets</key>"),
          programFound: first !== undefined && existsSync(first),
        }
      : {}),
    running: r.code === 0 && pid !== undefined,
    ...(pid ? { pid: Number(pid) } : {}),
    log: logFor(label),
  };
}

/**
 * Install the agent and start it. Installing again replaces it: the old one is stopped first, so
 * there is never more than one.
 */
export async function installService(
  o: ServiceOptions & {
    program: string[];
    env?: Record<string, string>;
    port?: number;
    /** Builds the launcher in `bin` and gives its path: the app's, on a Mac (macapp/app.ts). */
    launcher?: (bin: string) => Promise<string>;
  },
): Promise<ServiceStatus> {
  own(o);
  const label = serviceLabel(o.vault);
  const dir = agentsDir(o);
  mkdirSync(dir, { recursive: true });
  const log = logFor(label);
  mkdirSync(join(machineDir(), "logs"), { recursive: true, mode: 0o700 });
  const plist = join(dir, `${label}.plist`);
  // Pompom is started through the keeper, which removes the agent once Pompom is gone; with a
  // port, launchd holds it and the launcher hands it on first (launcher.ts).
  const bin = join(machineDir(), "bin");
  const kept = [writeKeeper(bin, o.launchctl), `${domain(o)}/${label}`, plist, ...o.program];
  const program = o.port === undefined ? kept : [await (o.launcher ?? buildLauncher)(bin), ...kept];
  const text = plistFor({
    label,
    program,
    log,
    env: {
      PATH: "/usr/bin:/bin:/usr/sbin:/sbin",
      ...(o.env ?? {}),
      // So Pompom knows to expect the sockets, and says so if launchd could not hold them.
      ...(o.port === undefined ? {} : { [HELD_PORT]: String(o.port) }),
    },
    ...(o.port === undefined ? {} : { port: o.port }),
  });
  // The same agent already loaded: restarted in place, so launchd keeps holding the port
  // throughout. Only a changed agent is unloaded and loaded again, which lets the port go for that
  // moment (docs/stage-1-build.md, part 4).
  const target = `${domain(o)}/${label}`;
  if (readFileOr(plist) === text && (await launchctl(o, ["print", target])).code === 0) {
    const k = await launchctl(o, ["kickstart", "-k", target]);
    if (k.code !== 0)
      throw new Error(`macOS did not restart the agent: ${k.err.trim() || `launchctl ${k.code}`}`);
    return serviceStatus(o);
  }
  // An agent already loaded under this name is stopped, and gone, before the new one goes in:
  // launchd finishes a bootout after it returns, and loading again meanwhile fails.
  await stopAndWait(o, label);
  // Owner-only, as everything Pompom writes outside the vault (launchd needs no more).
  writeFileSync(plist, text, { mode: 0o600 });
  chmodSync(plist, 0o600);
  const r = await launchctl(o, ["bootstrap", domain(o), plist]);
  if (r.code !== 0)
    throw new Error(`macOS did not start the agent: ${r.err.trim() || `launchctl ${r.code}`}`);
  return serviceStatus(o);
}

/** An agent's ProgramArguments, read from its property list. */
function programArguments(text: string): string[] {
  const array = /<key>ProgramArguments<\/key>\s*<array>([\s\S]*?)<\/array>/.exec(text)?.[1];
  return [...(array ?? "").matchAll(/<string>([^<]*)<\/string>/g)].map((m) => unxml(m[1] ?? ""));
}

function readFileOr(file: string): string | null {
  try {
    return readFileSync(file, "utf8");
  } catch {
    return null;
  }
}

/** Start the agent now, if it is loaded and not running. True if launchd was asked to. */
export async function startService(o: ServiceOptions): Promise<boolean> {
  const target = `${domain(o)}/${serviceLabel(o.vault)}`;
  if ((await launchctl(o, ["print", target])).code !== 0) return false;
  return (await launchctl(o, ["kickstart", target])).code === 0;
}

/**
 * Restart the agent in place (`kickstart -k`), never by changing its file, so launchd keeps holding
 * the port throughout. True if it was loaded and macOS restarted it.
 */
export async function restartService(o: ServiceOptions): Promise<boolean> {
  const target = `${domain(o)}/${serviceLabel(o.vault)}`;
  if ((await launchctl(o, ["print", target])).code !== 0) return false;
  return (await launchctl(o, ["kickstart", "-k", target])).code === 0;
}

/** The vaults of Pompom's agents installed for this person, as each agent names its vault. */
export async function installedVaults(o: Omit<ServiceOptions, "vault">): Promise<string[]> {
  let names: string[];
  try {
    names = readdirSync(agentsDir(o));
  } catch {
    return [];
  }
  const vaults: string[] = [];
  for (const name of names) {
    if (!/^local\.pompom\.[0-9a-f]{12}\.plist$/.test(name)) continue;
    const list = programArguments(readFileOr(join(agentsDir(o), name)) ?? "");
    const at = list.indexOf("--vault");
    if (at >= 0 && list[at + 1]) vaults.push(list[at + 1] as string);
  }
  return vaults;
}

/** The port the vault's installed agent gives Pompom, or null when none is installed. */
export async function definedPort(o: ServiceOptions): Promise<number | null> {
  const text = readFileOr(join(agentsDir(o), `${serviceLabel(o.vault)}.plist`));
  return text === null ? null : portArgument(programArguments(text));
}

/** The program the vault's installed agent starts (the launcher), or null when none is installed. */
export async function definedProgram(o: ServiceOptions): Promise<string | null> {
  const text = readFileOr(join(agentsDir(o), `${serviceLabel(o.vault)}.plist`));
  return text === null ? null : (programArguments(text)[0] ?? null);
}

/** Stop the agent and remove it; the server it ran stops too. True if there was one. */
export async function removeService(o: ServiceOptions): Promise<boolean> {
  const label = serviceLabel(o.vault);
  const plist = join(agentsDir(o), `${label}.plist`);
  const loaded = await stopAndWait(o, label);
  const had = existsSync(plist);
  rmSync(plist, { force: true });
  return loaded || had;
}

/**
 * Stop the agent if it is loaded, and wait until launchd has let it go: the server shuts down
 * cleanly first, finishing its checkpoint, which can take some seconds. True if it was loaded.
 */
async function stopAndWait(o: ServiceOptions, label: string, waitMs = 30000): Promise<boolean> {
  const target = `${domain(o)}/${label}`;
  const found = await launchctl(o, ["print", target]);
  if (found.code !== 0) {
    // Not loaded is only what launchd says of a service it does not know (Codex: any failure,
    // such as a session that cannot reach launchd, was taken for it).
    // launchctl print exits 113 for a service it does not know ("Could not find service").
    if (found.code === 113 || /could not find service/i.test(`${found.err}${found.out}`))
      return false;
    // Pompom's own fixed words (a PlainError), so they reach the terminal as written, never
    // "Something went wrong (Error)": over ssh, launchctl answers 125 for the gui domain (Day 0,
    // 23 December 2026).
    throw new PlainError(
      "failed",
      "launchd could not be asked whether Pompom runs, so nothing was removed. Try again from your own desktop session.",
    );
  }
  await launchctl(o, ["bootout", target]);
  const end = Date.now() + waitMs;
  // Gone only when launchd says it does not know the service (113); any other failure is not
  // knowing, which is never taken for stopped (Codex).
  for (;;) {
    const r = await launchctl(o, ["print", target]);
    if (r.code === 113 || /could not find service/i.test(`${r.err}${r.out}`)) return true;
    if (Date.now() > end)
      throw new PlainError("failed", "The running server did not stop in time; try again.");
    await new Promise((res) => setTimeout(res, 200));
  }
}

/** The agent's plist as written, for checking. */
export function readPlist(o: ServiceOptions): string | null {
  try {
    return readFileSync(join(agentsDir(o), `${serviceLabel(o.vault)}.plist`), "utf8");
  } catch {
    return null;
  }
}
