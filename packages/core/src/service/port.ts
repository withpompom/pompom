// The port Pompom serves at for this person (part 4 finding 12, docs/shared-mac-port-plan.md).
// Loopback ports are shared by every account on a computer, so only one person's Pompom can have
// 4747. The first Pompom here keeps it; another person's gets the next free port, chosen once
// when its login service is first installed and kept for them in the machine folder (outside the
// vault: it belongs to one computer and one account, rule 2).
//
// One rule for ownership: a port is this person's when this person's own running Pompom serves
// it, as its `server.json` names it and its own socket answers for this vault. Never a service
// definition alone, nor a probe alone: a probe only hints.

import { readFileSync } from "node:fs";
import { createServer } from "node:net";
import { join } from "node:path";
import { machineDir } from "../commands/config.ts";
import { PlainError } from "../commands/registry.ts";
import { askServer, recordedServer } from "../commands/server-file.ts";
import { readHttpsFile } from "../https/state.ts";
import type { KeyWait } from "../https/waiting.ts";
import { platform } from "../platform/platform.ts";
import { makePrivateDir, writePrivateFile } from "../platform/private.ts";
import type { ServiceOptions, SystemName } from "../platform/types.ts";

/** Pompom's first port, and the last a second (third…) person's may be given. */
export const FIRST_PORT = 4747;
export const LAST_PORT = 4766;

/** This person's port record: `{ "port": 4748 }`, owner-only. */
export const portFile = (machine = machineDir()) => join(machine, "port.json");

/**
 * The port recorded for this person, or null when none is. A record that names no port Pompom
 * uses is refused with its words: it is never quietly replaced, so Pompom never moves silently.
 */
export function myPort(machine = machineDir()): number | null {
  const file = portFile(machine);
  let text: string;
  try {
    text = readFileSync(file, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw new PlainError(
      "refused",
      `Pompom could not read ${file}, which keeps the port it uses for you. Check who owns it.`,
    );
  }
  let port: unknown;
  try {
    port = (JSON.parse(text) as { port?: unknown } | null)?.port;
  } catch {
    port = undefined;
  }
  if (typeof port === "number" && Number.isInteger(port) && port >= FIRST_PORT && port <= LAST_PORT)
    return port;
  throw new PlainError(
    "refused",
    `${file} does not name a port Pompom uses (${FIRST_PORT} to ${LAST_PORT}). Remove it, then run pompom start to choose one again.`,
  );
}

/** The recorded port, or null when there is none or it cannot be used: for addresses only. */
export function knownPort(machine = machineDir()): number | null {
  try {
    return myPort(machine);
  } catch {
    return null;
  }
}

/** Keep `port` as this person's. */
export function writeMyPort(port: number, machine = machineDir()): void {
  makePrivateDir(machine);
  writePrivateFile(portFile(machine), `${JSON.stringify({ port })}\n`);
}

/** The port this person's Pompom serves at, as far as anything here says: for `serve` and the server. */
export const portForServe = (machine = machineDir()) => myPort(machine) ?? FIRST_PORT;

/**
 * Whether `port` looks taken on this computer's loopback: a hint only, which saves installing a
 * service on a port another program has. Taken is `EADDRINUSE`, and on Windows `EACCES` too
 * (Hyper-V and WSL reserve ranges of ports). A computer with no IPv6 is judged on 127.0.0.1
 * alone, as the server then listens there alone; Linux with IPv6 off is refused by its service
 * install (systemd.ts, IPV6_OFF).
 */
export async function probePort(
  port: number,
  system: SystemName = platform().system,
): Promise<"free" | "taken"> {
  if (takenBy(await bindOnce(port, "127.0.0.1"), system)) return "taken";
  if (takenBy(await bindOnce(port, "::1"), system)) return "taken";
  return "free";
}

/**
 * Whether a bind's error means the port is someone else's. No IPv6 (`EADDRNOTAVAIL`,
 * `EAFNOSUPPORT`) is not: the server then listens on 127.0.0.1 alone.
 */
export const takenBy = (code: string | null, system: SystemName) =>
  code === "EADDRINUSE" || (system === "win32" && code === "EACCES");

/** Bind `host:port` and let it go: null when it could be bound, else the error's code. */
function bindOnce(port: number, host: string): Promise<string | null> {
  return new Promise((resolve) => {
    const s = createServer();
    s.once("error", (e: NodeJS.ErrnoException) => resolve(e.code ?? "ERROR"));
    s.listen({ port, host, exclusive: true }, () => s.close(() => resolve(null)));
  });
}

/**
 * Whether this person's own Pompom, for `vault`, serves `port` now: its `server.json` names the
 * port and its own socket (owner-only, or proved on Windows) answers for this vault.
 */
export async function servedHere(cacheDir: string, vault: string, port: number): Promise<boolean> {
  const r = recordedServer(cacheDir);
  if (!r || r.port !== port) return false;
  try {
    const s = await askServer(r.socket, "GET", "/api/status", undefined, 2000);
    return (s.json as { vault?: unknown }).vault === vault;
  } catch {
    return false;
  }
}

/** Pompom's address for this person at `port`: HTTPS once they have moved to it. */
export function addressAt(port: number, machine = machineDir()): string {
  const https = readHttpsFile(machine);
  // A file that cannot be read means moved (https/state.ts).
  if (https === "unreadable") return `https://pompom.localhost:${port}`;
  if (https !== "none" && https.state === "moved") return `https://${https.host}:${port}`;
  return `http://pompom.localhost:${port}`;
}

/**
 * The address people are given for this vault's Pompom: the running server's own, else the port
 * recorded for this person, else the first.
 */
export function pompomAddress(cacheDir: string, machine = machineDir()): string {
  const r = recordedServer(cacheDir);
  if (r) return r.shown ?? r.url ?? `http://127.0.0.1:${r.port}`;
  return addressAt(knownPort(machine) ?? FIRST_PORT, machine);
}

/** Said when this person's recorded port is held by someone else. */
export const takenWords = (port: number) =>
  `Port ${port}, which Pompom uses for you, is taken by another program or another person on this computer. Close it, or run pompom start --new-port to choose a new one.`;

/** Said once, when the first install finds someone else at 4747. */
export const movedWords = (address: string) =>
  `Someone else on this computer uses Pompom at ${FIRST_PORT}, so yours is at ${address}. Bookmark it.`;

/** Said after `pompom start --new-port`. */
export const newPortWords = (address: string) =>
  `Pompom is now at ${address}. Bookmark it, and if you installed Pompom as an app, install it again from there. Words kept in the browser for the old address (drafts, undo across an update) stay with it.`;

/** Said when every port Pompom may use is taken. */
export const NONE_FREE = `Pompom could not find a free place on this computer (${FIRST_PORT} to ${LAST_PORT} are in use). Close another Pompom, or ask whoever runs it.`;

/** Stand-ins for tests: the probe, the check that this person's Pompom serves, how long to wait. */
export interface PortParts {
  probe?: (port: number) => Promise<"free" | "taken">;
  served?: (port: number) => Promise<boolean>;
  waitMs?: number;
  /** How long a server that keeps running without serving yet is waited for (tests: short). */
  patienceMs?: number;
  /** Whether a process still lives (tests: a stand-in). */
  alive?: (pid: number) => boolean;
  /** Whether the server waits for an HTTPS key it cannot read (tests: a stand-in). */
  waitingForKey?: () => Promise<KeyWait | undefined>;
}

/**
 * Said when the server cannot listen because `port` is in use: by someone else at this person's
 * recorded port, or, with nothing recorded, at the first port, where `pompom start` finds a free
 * one and keeps it.
 */
export function portInUse(port: number, machine = machineDir()): string {
  const recorded = knownPort(machine);
  if (recorded === port)
    return `${takenWords(port)} If Pompom starts at login, its service holds the port even while stopped: pompom open starts it.`;
  if (recorded === null && port === FIRST_PORT)
    return `Port ${port} is in use: by Pompom's own login service (pompom open starts it), or by another program or another person on this computer. Run pompom start, which finds a free port for you and keeps it.`;
  return `Port ${port} is in use. If Pompom starts at login, its service holds the port even while stopped: pompom open starts it. Otherwise choose another port with --port.`;
}

/**
 * This person's recorded port when someone else holds it: no running server is needed to ask,
 * and this vault's own service holding it (launchd or systemd keep it while Pompom restarts) is
 * never blamed. Null otherwise. Tests take part only when they give stand-ins.
 */
export async function recordedPortTaken(
  vault: string,
  service: Omit<ServiceOptions, "vault">,
  parts?: PortParts,
  machine = machineDir(),
): Promise<number | null> {
  if (process.env.VITEST && !parts) return null;
  const recorded = knownPort(machine);
  if (recorded === null) return null;
  // Its own service holding it is a hint only: it counts when it names the recorded port.
  const o = { vault, ...service };
  const own = await Promise.all([platform().service.status(o), platform().service.definedPort?.(o)])
    .then(([s, port]) => s.holdsPort === true && port === recorded)
    .catch(() => false);
  if (own) return null;
  return (await (parts?.probe ?? probePort)(recorded)) === "taken" ? recorded : null;
}
