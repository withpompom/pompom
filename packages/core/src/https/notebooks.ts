// Several notebooks moving to HTTPS together on Windows (docs/windows-https-plan.md, section 4 and
// "After Codex's recheck"). Each notebook has its own keeper and server, all running, so the move
// cannot refuse while another runs, as on the Mac. Instead:
// - a server's start reads the state and leaves a record of itself in the machine folder under
//   the HTTPS lock, so a move, which looks for servers under the same lock, either sees it or it
//   starts after `moved` and serves HTTPS;
// - the move finds every server, each proving its instance over its way in, and refuses, naming
//   it, when one does not answer, is still starting, or was started by hand;
// - just before writing `moved` it asks them all again, and anything changed stops it.
import { readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { dirname, join, win32 } from "node:path";
import { askServer } from "../commands/server-file.ts";
import { makePrivateDir, writePrivateFile } from "../platform/private.ts";
import type { SecretStore } from "../platform/types.ts";
import { HttpsBusy, type HttpsNow, readHttps, readHttpsFile, withHttpsLock } from "./state.ts";

/** The record a starting server leaves beside its way in, until its way in is written. */
export const startingRecord = (socket: string) => `${socket}.starting`;

/**
 * This user's HTTPS state as a server's start reads it. `moved` never goes back, so it is read as
 * it is; otherwise the state is read, and the start recorded beside `socket`, under the HTTPS
 * lock, waiting for as long as a terminal's move holds it (Windows' window may be open).
 */
export async function readHttpsAtStart(o: {
  machine: string;
  secrets: SecretStore;
  /** This server's way in for the CLI: the record goes beside it. */
  socket: string;
  vault: string;
  log?: (line: string) => void;
  /** How long one try waits for the lock; tests shorten it. */
  lockMs?: number;
  /** Told each time it waits for a move in a terminal (the server notes it beside the vault lock). */
  waiting?: () => void;
}): Promise<HttpsNow> {
  const file = readHttpsFile(o.machine);
  if (typeof file !== "string" && file.state === "moved")
    return readHttps(o.machine, o.secrets, { record: true });
  let told = false;
  for (;;) {
    try {
      return await withHttpsLock(
        o.machine,
        async () => {
          const now = await readHttps(o.machine, o.secrets, { record: true, held: true });
          makePrivateDir(dirname(o.socket));
          writePrivateFile(
            startingRecord(o.socket),
            JSON.stringify({ pid: process.pid, vault: o.vault }),
          );
          return now;
        },
        o.lockMs,
      );
    } catch (error) {
      if (!(error instanceof HttpsBusy)) throw error;
      o.waiting?.();
      if (!told) o.log?.("Waiting for the move to HTTPS in a terminal to finish.");
      told = true;
    }
  }
}

/** Removes the starting record once the way in is written (or the start failed). */
export function clearStarting(socket: string): void {
  rmSync(startingRecord(socket), { force: true });
}

/**
 * Said by a server in `/control/https` when it cancels a connected app's token seen at the
 * browser's address (Windows HTTPS plan, section 7). A number, not the version: development builds
 * have no version to compare, and a later rule raises it.
 */
export const APP_TOKEN_RULE = 1;

/** A server found for the move: which notebook, its way in, and the instance it proved. */
export interface Notebook {
  vault: string;
  socket: string;
  instance: string;
  /** Its version, as it said it. */
  version?: string;
  /** Whether it cancels a connected app's token at the browser's address (`APP_TOKEN_RULE`). */
  appTokens: boolean;
}

/** Whether a `/control/https` answer says its server enforces the connected apps' token rule. */
export const keepsAppTokens = (j: { appTokens?: unknown }) =>
  typeof j.appTokens === "number" && j.appTokens >= APP_TOKEN_RULE;

export type NotebooksFound = { found: Notebook[] } | { refused: string };

/** How a notebook is named to the user: its folder's name. */
const named = (vault: string) => `'${win32.basename(vault) || vault}'`;

/** Whether an error asking a server means nothing listens there any more (a server that ended). */
function gone(error: unknown): boolean {
  const code = (error as { code?: unknown }).code;
  if (code === "ECONNREFUSED" || code === "ENOENT") return true;
  // The way-in file cannot be read: no server writes one that way.
  return error instanceof Error && /not running for you/.test(error.message);
}

const AGAIN = "run pompom open again in a minute";

/**
 * Every Pompom server for this user, each answering over its way in with its instance. `mine` is
 * this notebook's own way in: it may have been started by hand (the move then says how to restart
 * it), any other must be started by its keeper, since one started by hand would end at the move
 * and not come back.
 */
export async function findNotebooks(o: {
  /** The folder holding every server's way in (the machine folder's `run`). */
  run: string;
  mine: string;
  ask?: typeof askServer;
  /** Whether a process still runs; tests give their own. */
  alive?: (pid: number) => boolean;
}): Promise<NotebooksFound> {
  const ask = o.ask ?? askServer;
  const alive =
    o.alive ??
    ((pid: number) => {
      try {
        process.kill(pid, 0);
        return true;
      } catch {
        return false;
      }
    });
  let names: string[];
  try {
    names = readdirSync(o.run);
  } catch {
    return { found: [] };
  }
  const found: Notebook[] = [];
  for (const n of names.sort()) {
    const socket = join(o.run, n);
    const starting = /^([0-9a-f]+\.(?:sock|key))\.starting$/.exec(n);
    if (starting) {
      let record: { pid?: unknown; vault?: unknown };
      try {
        record = JSON.parse(readFileSync(socket, "utf8"));
      } catch {
        continue;
      }
      if (typeof record.pid !== "number" || !alive(record.pid)) continue;
      const vault = typeof record.vault === "string" ? record.vault : "another notebook";
      return { refused: `Pompom for ${named(vault)} is starting: ${AGAIN}.` };
    }
    if (!/^[0-9a-f]+\.(sock|key)$/.test(n)) continue;
    let r: Awaited<ReturnType<typeof askServer>>;
    try {
      r = await ask(socket, "GET", "/control/https", undefined, 3000);
    } catch (error) {
      if (gone(error)) continue;
      return { refused: `Pompom for another notebook did not answer: ${AGAIN}.` };
    }
    const j = (r.json ?? {}) as {
      instance?: unknown;
      vault?: unknown;
      byService?: unknown;
      version?: unknown;
      appTokens?: unknown;
    };
    if (r.status !== 200 || typeof j.instance !== "string" || typeof j.vault !== "string")
      return {
        refused: `Pompom for another notebook is of an earlier version: ${AGAIN}, once it has updated.`,
      };
    if (socket !== o.mine && j.byService !== true)
      return {
        refused: `Pompom for ${named(j.vault)} was started by hand (pompom serve). Stop it first: every Pompom on this computer moves to HTTPS together.`,
      };
    found.push({
      vault: j.vault,
      socket,
      instance: j.instance,
      ...(typeof j.version === "string" ? { version: j.version } : {}),
      appTokens: keepsAppTokens(j),
    });
  }
  return { found };
}

/** How long a start may take before its record counts as a crashed start's. */
export const STARTING_MS = 2 * 60 * 1000;

/**
 * The notebooks whose Pompom is running for this user, named as the user knows them: every way
 * in where a Pompom server answers, and every start under way (its process alive, its record
 * younger than `STARTING_MS`). `pompom https remove` refuses while any runs, since a running server
 * keeps serving the certificate being taken out. Only an answer counts: a way in left by a server
 * that ended, whose port another program now holds or that never answers, must never keep the
 * removal refused for good, since the uninstallers leave such files behind (review).
 */
export async function runningNotebooks(o: {
  run: string;
  ask?: typeof askServer;
  alive?: (pid: number) => boolean;
  now?: number;
}): Promise<string[]> {
  const ask = o.ask ?? askServer;
  const now = o.now ?? Date.now();
  const alive =
    o.alive ??
    ((pid: number) => {
      try {
        process.kill(pid, 0);
        return true;
      } catch {
        return false;
      }
    });
  let names: string[];
  try {
    names = readdirSync(o.run);
  } catch {
    return [];
  }
  const running: string[] = [];
  for (const n of names.sort()) {
    const socket = join(o.run, n);
    if (/^[0-9a-f]+\.(?:sock|key)\.starting$/.test(n)) {
      try {
        const r = JSON.parse(readFileSync(socket, "utf8")) as { pid?: unknown; vault?: unknown };
        // A record older than any start is a crashed start's, whatever process now has its number.
        const fresh = now - statSync(socket).mtimeMs < STARTING_MS;
        if (fresh && typeof r.pid === "number" && alive(r.pid))
          running.push(typeof r.vault === "string" ? named(r.vault) : "another notebook");
      } catch {}
      continue;
    }
    if (!/^[0-9a-f]+\.(sock|key)$/.test(n)) continue;
    try {
      const r = await ask(socket, "GET", "/control/https", undefined, 3000);
      const vault = (r.json as { vault?: unknown } | null)?.vault;
      running.push(typeof vault === "string" ? named(vault) : "another notebook");
    } catch {
      // Gone, not Pompom's, or not answering: not a server to stop first.
    }
  }
  return running;
}

/**
 * Asked just before `moved` is written: the same servers, each the same instance. Undefined when
 * nothing changed, else what to say.
 */
export async function notebooksChanged(
  before: Notebook[],
  o: Parameters<typeof findNotebooks>[0],
): Promise<string | undefined> {
  const now = await findNotebooks(o);
  if ("refused" in now) return now.refused;
  const was = new Map(before.map((n) => [n.socket, n]));
  const is = new Map(now.found.map((n) => [n.socket, n]));
  const what = (n: Notebook, how: string) =>
    `Pompom for ${named(n.vault)} ${how} while Pompom was moving to HTTPS: ${AGAIN}.`;
  for (const n of now.found) {
    const old = was.get(n.socket);
    if (!old) return what(n, "started");
    if (old.instance !== n.instance) return what(n, "started again");
  }
  for (const n of before) if (!is.has(n.socket)) return what(n, "stopped");
  return undefined;
}

/**
 * Asked just before `moved` is written, on every system: whether every Pompom server for this
 * user cancels a connected app's token seen at the browser's address, so connected apps may keep
 * their tokens. Every way in in the run folder is asked again, not only the ones the move gated
 * (Codex, step 6): one starting, one that does not answer in time, one of an earlier version or
 * one saying no makes it false. A way in nothing listens at any more is passed over.
 */
export async function everyServerKeepsAppTokens(o: {
  run: string;
  ask?: typeof askServer;
  alive?: (pid: number) => boolean;
}): Promise<boolean> {
  const ask = o.ask ?? askServer;
  const alive =
    o.alive ??
    ((pid: number) => {
      try {
        process.kill(pid, 0);
        return true;
      } catch {
        return false;
      }
    });
  let names: string[];
  try {
    names = readdirSync(o.run);
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "ENOENT";
  }
  for (const n of names) {
    const way = join(o.run, n);
    if (/^[0-9a-f]+\.(?:sock|key)\.starting$/.test(n)) {
      try {
        const record = JSON.parse(readFileSync(way, "utf8")) as { pid?: unknown };
        if (typeof record.pid === "number" && alive(record.pid)) return false;
      } catch {
        // A record that cannot be read was being written: a server is starting.
        return false;
      }
      continue;
    }
    if (!/^[0-9a-f]+\.(sock|key)$/.test(n)) continue;
    try {
      const r = await ask(way, "GET", "/control/https", undefined, 3000);
      if (r.status !== 200 || !keepsAppTokens((r.json ?? {}) as { appTokens?: unknown }))
        return false;
    } catch (error) {
      // Only nothing listening there counts as gone: a way-in file that cannot be read may
      // belong to a server still running (Codex's recheck).
      const code = (error as { code?: unknown }).code;
      if (code === "ECONNREFUSED" || code === "ENOENT") continue;
      return false;
    }
  }
  return true;
}
