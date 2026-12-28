// Keeping the server running at login: a launch agent on a Mac (decision 14), a systemd user
// service on Linux, elsewhere the system's own way, through the platform layer.

import { existsSync, rmSync } from "node:fs";
import { join, resolve } from "node:path";
import { z } from "zod";
import { serverHttps } from "../https/terminal.ts";
import { KEY_WAIT, type KeyWait, STORE_WAIT } from "../https/waiting.ts";
import { withFolderLock } from "../platform/folder-lock.ts";
import { platform } from "../platform/platform.ts";
import { makePrivateDir } from "../platform/private.ts";
import { type ServiceOptions, type ServiceStatus, systemTitle } from "../platform/types.ts";
import { lookForCache } from "../search/cache.ts";
import { SERVICE_FOLDERS } from "../service/launcher.ts";
import {
  addressAt,
  FIRST_PORT,
  LAST_PORT,
  movedWords,
  myPort,
  NONE_FREE,
  newPortWords,
  probePort,
  servedHere,
  takenWords,
  writeMyPort,
} from "../service/port.ts";
import { realPathOf } from "../vault/paths.ts";
import { machineDir } from "./config.ts";
import { type Context, type ShellPowers, VAULT_MARKER } from "./context.ts";
import { waitingForKey } from "./open-command.ts";
import { CommandError, defineCommand, PlainError } from "./registry.ts";
import { askServer, processExists, recordedServer } from "./server-file.ts";

/**
 * How long `start` waits for a server that keeps running but does not serve yet: a busy or slow
 * computer can take minutes to start Pompom (17 November 2026: a start gave up after 45 seconds
 * at a load average of 76, stopped the server still starting, and said the port was someone
 * else's). A server still starting is never stopped for being slow.
 */
export const START_PATIENCE_MS = 5 * 60_000;

/** Said once `start` has waited a while for a server still starting. */
export const STARTING_SLOWLY =
  "Pompom is starting. This computer is busy, so it is taking longer than usual.";

/** Said when the server still runs, but does not serve yet, once `start` has waited its longest. */
export const STILL_STARTING =
  "Pompom is still starting. This computer is very busy, so it is taking longer than usual. Run pompom open in a minute; if it still does not open, pompom doctor says why.";

/** Said when its own server, removed, has not stopped within half a minute on a busy computer. */
export const STILL_STOPPING =
  "Pompom's earlier start is still stopping, as this computer is busy. Run pompom start again in a minute.";

/** Said when the server stopped while starting; its service is kept, so it tries again. */
export const STOPPED_STARTING =
  "Pompom stopped while it was starting. It tries again by itself, and starts whenever you turn on your computer. If pompom open does not open it in a minute, pompom doctor says why.";

const status = z.object({
  label: z.string(),
  definition: z.string(),
  installed: z.boolean(),
  running: z.boolean(),
  pid: z.number().optional(),
  log: z.string(),
  holdsPort: z.boolean().optional(),
  programFound: z.boolean().optional(),
});

const LOCAL = { vault: "read", cache: "read" } as const;

/** The vault, and the system's own service parts or a test's stand-ins. */
function where(ctx: Context) {
  return {
    vault: ctx.vault().root,
    ...(ctx.options.service ?? {}),
  };
}

const keyWaited = (wait: KeyWait): { keyWait: true; storeWait?: true } =>
  wait === "unanswered" ? { keyWait: true, storeWait: true } : { keyWait: true };

/**
 * What installing the login service gives: its state, and the port chosen, with what to say.
 * `serving` is false when it was not seen serving: still starting (`starting`), waiting for its
 * HTTPS key (`keyWait`), or stopped.
 */
export type Installed = ServiceStatus & {
  cleared: string[];
  port: number;
  said: string[];
  serving?: false;
  starting?: true;
  keyWait?: true;
  /** With `keyWait`: the secrets store is locked or does not answer, so unlocking it is the way. */
  storeWait?: true;
};

/**
 * Install this vault's login service, holding Pompom's port, as `start` and `init` do. The port is
 * this person's recorded one, else the one an installed service already names (adopted once this
 * person's Pompom is seen serving it), else the first free one from 4747, found by installing
 * there and checking this person's Pompom serves it (docs/shared-mac-port-plan.md). With `newPort`,
 * a new one is found, keeping the old until the new one is served.
 */
export async function installFor(
  ctx: Context,
  shell: ShellPowers,
  o: { newPort?: boolean } = {},
): Promise<Installed> {
  const vault = ctx.vault().root;
  // Pompom's own folders, if set for this person; never a secret.
  const env: Record<string, string> = {};
  for (const k of SERVICE_FOLDERS) if (process.env[k]) env[k] = process.env[k] as string;
  const service = where(ctx);
  const install = async (port: number): Promise<ServiceStatus> => {
    try {
      return await platform().service.install({
        ...service,
        program: [
          ...shell.selfCommand(),
          "serve",
          "--vault",
          vault,
          "--no-open",
          "--port",
          String(port),
          // A cache chosen for this vault, so the service serves from the same one (Codex).
          ...(ctx.options.cacheDir ? ["--cache-dir", resolve(ctx.options.cacheDir)] : []),
        ],
        env,
        // Held for this user while the service is installed, even while Pompom restarts.
        port,
      });
    } catch (error) {
      throw error instanceof CommandError
        ? error
        : new CommandError("failed", (error as Error).message);
    }
  };
  /** The vault check and stale services, under the lock so two windows never both pass it. */
  const checked = async () => {
    const found = await loginVaults(ctx.options.service ?? {}, vault);
    // One vault starts at login, for now: they would all want the same port.
    const other = found?.others[0];
    if (other)
      throw new PlainError(
        "refused",
        `Pompom already starts at login for the vault at ${other}, on the same port. Run pompom stop --vault "${other}" first; one vault starts at login for now.`,
      );
    return clearStale(ctx.options.service ?? {}, found?.stale ?? []);
  };
  // Tests that give no stand-ins for the port keep the first one, unchecked, as before.
  if (process.env.VITEST && !ctx.options.ports) {
    if (o.newPort) throw new CommandError("refused", "No port stand-ins for --new-port.");
    const cleared = await checked();
    return { ...(await install(FIRST_PORT)), cleared, port: FIRST_PORT, said: [] };
  }
  const parts = ctx.options.ports ?? {};
  const probe = parts.probe ?? ((port: number) => probePort(port));
  const cache = ctx.cacheDir();
  /** This person's Pompom serves `port` now, started by this service (not a pompom serve left running). */
  const servedNow =
    parts.served ??
    (async (port: number) => {
      if (!(await servedHere(cache, vault, port))) return false;
      const pid = (await platform().service.status(service)).pid;
      return pid !== undefined && recordedServer(cache)?.pid === pid;
    });
  /** Wait up to `ms` for it to serve, and never past `until`. */
  const served = async (port: number, ms = parts.waitMs, until = Number.POSITIVE_INFINITY) => {
    // Windows starts Pompom through wscript and its keeper, more slowly.
    const end = Math.min(
      Date.now() + (ms ?? (platform().system === "win32" ? 30_000 : 15_000)),
      until,
    );
    for (;;) {
      if (await servedNow(port)) return true;
      if (Date.now() >= end) return false;
      await new Promise((r) => setTimeout(r, 250));
    }
  };
  const alive = parts.alive ?? ((pid: number) => processExists(pid));
  /**
   * Install at `port` and wait for this person's Pompom to serve it; a failed install is not
   * served. A server that keeps running without serving yet is still starting: waited for, up to
   * START_PATIENCE_MS, and never judged failed for being slow (`starting` at the end).
   */
  const tryPort = async (
    port: number,
  ): Promise<
    | { status: ServiceStatus; served: true }
    | { status: ServiceStatus; starting: true }
    | { status: ServiceStatus; key: KeyWait }
    | { error: CommandError; log?: string; pid?: number }
  > => {
    // One deadline from the install, so a start waits five minutes in all, not after its first
    // waits (Codex review).
    const deadline = Date.now() + (parts.patienceMs ?? START_PATIENCE_MS);
    let status: ServiceStatus;
    try {
      status = await install(port);
    } catch (error) {
      return { error: error as CommandError };
    }
    if (await served(port, parts.waitMs, deadline))
      return { status: await platform().service.status(service), served: true };
    // Running but slow (a large vault, a busy computer): given longer before it is judged. Asked
    // again now, not at the install: on Windows the server starts through wscript and its keeper,
    // so it is often not running yet when the install returns, and was reinstalled under itself.
    let now = status.running ? status : await platform().service.status(service);
    if ((now.running || now.unsure) && (await served(port, (parts.waitMs ?? 15_000) * 2, deadline)))
      return { status: await platform().service.status(service), served: true };
    // Still running: the same process, still starting, is waited for. One that ended, or was
    // started again by its keeper, failed for its own reason. One Windows could not say of (a busy
    // computer) is never taken for stopped: asked again (Claude review).
    if (now.running || now.unsure) {
      // A server waiting for a key it cannot read never serves, however long it is given: said,
      // and its service left to serve once the key is fixed.
      const key = await (parts.waitingForKey ?? (() => waitingForKey(ctx)))();
      if (key) return { status: now, key };
      progress(STARTING_SLOWLY);
      let pid = now.pid;
      const end = Math.max(deadline, Date.now());
      // Served is looked for each second; the service, which on Windows asks PowerShell, every
      // fifth, so a busy computer is not made busier.
      const every = parts.patienceMs === undefined ? 5 : 1;
      for (let round = 1; ; round++) {
        if (await servedNow(port))
          return { status: await platform().service.status(service), served: true };
        const last = Date.now() >= end;
        if (round % every === 0 || last) {
          const fresh = await platform().service.status(service);
          if (!fresh.unsure) {
            now = fresh;
            if (!now.running || (pid !== undefined && now.pid !== pid)) break;
            pid ??= now.pid;
          }
        }
        if (last) return { status: now, starting: true };
        await new Promise((r) => setTimeout(r, parts.patienceMs === undefined ? 1000 : 10));
      }
    }
    // The log's own words are not repeated here: it can name notes, and this text reaches a
    // terminal without the Private grant as it is.
    return {
      error: new PlainError("failed", `Its log says why: ${status.log}`),
      log: status.log,
      ...(now.pid !== undefined ? { pid: now.pid } : {}),
    };
  };
  /** Said once in a start; a test without a progress line hears nothing. */
  let told = false;
  const progress = (words: string) => {
    if (told) return;
    told = true;
    ctx.progress(words);
  };
  /**
   * After `remove`, the server it stopped is waited for to let go of the port (a busy computer
   * stops it slowly), so its own port is never taken for someone else's.
   */
  const letGo = async (pid: number | undefined) => {
    if (pid === undefined) return;
    const end = Date.now() + (parts.patienceMs === undefined ? 30_000 : 50);
    while (alive(pid) && Date.now() < end)
      await new Promise((r) => setTimeout(r, parts.patienceMs === undefined ? 200 : 5));
    // Still there: its port may still be its own, so it is never called someone else's, and no
    // second server is started beside it (Codex review).
    if (alive(pid)) throw new PlainError("failed", STILL_STOPPING);
  };
  /**
   * Remove what an install that was not served left. Its own failure to stop is said, never
   * taken for someone else holding the port.
   */
  const remove = async () => {
    await platform().service.remove(service);
  };
  const machine = machineDir();
  makePrivateDir(machine);
  /** The address to give: the one the verified server sends the browser to. */
  const addressOf = (port: number) => recordedServer(cache)?.shown ?? addressAt(port, machine);
  const busy = "Pompom is being set up in another window. Try again once it has finished.";
  try {
    // Installs by this account are one at a time, so one never replaces the service after another
    // verified it; installs by other accounts are settled by the check after each install.
    return await withFolderLock(
      join(machine, ".port-lock"),
      async () => {
        const cleared = await checked();
        let recorded: number | null = null;
        let unreadable: unknown;
        try {
          recorded = myPort(machine);
        } catch (error) {
          unreadable = error;
        }
        let defined: number | null;
        try {
          defined = (await platform().service.definedPort?.(service)) ?? null;
        } catch (error) {
          // Never a hunt because the service could not be read: that would move the user.
          throw new PlainError(
            "failed",
            `Pompom could not read its login service, so nothing was changed: ${(error as Error).message}`,
          );
        }
        if (!o.newPort) {
          const known = recorded ?? defined;
          if (known === null) {
            if (unreadable) throw unreadable;
            return { ...(await hunt(null)), cleared };
          }
          const tried = await tryPort(known);
          if ("served" in tried) {
            // An install from before ports were recorded is adopted: the user's stays at 4747.
            if (recorded !== known) writeMyPort(known, machine);
            return { ...tried.status, cleared, port: known, said: [] };
          }
          // Still starting on a busy computer: left to start, never stopped, and said so.
          if ("starting" in tried)
            return {
              ...tried.status,
              cleared,
              port: known,
              said: [],
              serving: false,
              starting: true,
            };
          // Waiting for its HTTPS key: installed, kept, and said as such, never a failure.
          if ("key" in tried)
            return {
              ...tried.status,
              cleared,
              port: known,
              said: [],
              serving: false,
              ...keyWaited(tried.key),
            };
          // The install failed before it replaced the service (a launcher that could not be
          // built): the running Pompom is left as it was.
          if (!tried.log && (await servedNow(known))) throw tried.error;
          // Not served. With the service gone (which lets go any port it held), a port still
          // taken is someone else's; a free one means Pompom failed for its own reason: its
          // service is put back to go on trying, as before, unless the install itself failed.
          await remove();
          await letGo(tried.pid);
          if ((await probe(known)) === "taken") throw new PlainError("refused", takenWords(known));
          if (!tried.log) throw tried.error;
          // Put back to go on trying, never said as running: it was not seen serving.
          return { ...(await install(known)), cleared, port: known, said: [], serving: false };
        }
        const old = recorded ?? defined;
        // Only for a port someone else has taken: a Pompom serving you is never moved, so drafts
        // kept in the browser for its address are never left where another could serve them.
        if (old !== null && (await servedNow(old)))
          throw new PlainError(
            "refused",
            `Pompom is serving you at port ${old}, so it was not moved. pompom start --new-port is for when another program or person has taken your port.`,
          );
        await refuseUnsaved();
        let replaced = false;
        try {
          return { ...(await hunt(old, () => (replaced = true))), cleared };
        } catch (error) {
          // The old service put back, so a later start never moves silently; said if it cannot be.
          // Never while a removed server has not stopped: none is started beside it.
          const stopping = error instanceof Error && error.message === STILL_STOPPING;
          if (old !== null && replaced && !stopping) {
            const back = await tryPort(old);
            if ("error" in back) {
              const why =
                (await probe(old)) === "taken"
                  ? takenWords(old)
                  : `Pompom did not start at port ${old}. ${back.error.message}`;
              throw new PlainError(
                "failed",
                `${(error as Error).message} Pompom's old port could not be taken back either: ${why}`,
              );
            }
          }
          throw error;
        }
      },
      { busy },
    );
  } catch (error) {
    if (error instanceof Error && error.message === busy) throw new PlainError("refused", busy);
    throw error;
  }

  /**
   * Find the first free port and install there; `skip` is the port being left (`--new-port`),
   * and `replacing` is told before the first install, which replaces the service.
   */
  async function hunt(
    skip: number | null,
    replacing = () => {},
  ): Promise<Omit<Installed, "cleared">> {
    for (let port = FIRST_PORT; port <= LAST_PORT; port++) {
      if (port === skip || (await probe(port)) === "taken") continue;
      replacing();
      const tried = await tryPort(port);
      // Served, or its own server still starting there on a busy computer (one that could not hold
      // the port would have stopped), or waiting for its HTTPS key: kept, never moved for it.
      if (!("error" in tried)) {
        // A port is recorded once this person's Pompom is seen serving it (or chosen with
        // --new-port); one still starting is kept by its service, which names it, and recorded
        // at the next start that sees it served.
        if ("served" in tried || skip !== null) writeMyPort(port, machine);
        const address = addressOf(port);
        const said =
          skip !== null
            ? [newPortWords(address)]
            : port !== FIRST_PORT
              ? [movedWords(address)]
              : [];
        return {
          ...tried.status,
          port,
          said,
          ...("starting" in tried ? { serving: false as const, starting: true as const } : {}),
          ...("key" in tried ? { serving: false as const, ...keyWaited(tried.key) } : {}),
        };
      }
      await remove();
      await letGo(tried.pid);
      // Taken meanwhile (another person installed at the same moment, or systemd could not hold
      // it): the next one.
      if ((await probe(port)) === "taken") continue;
      // Free, yet not served: a failure of its own, never a reason to try twenty ports.
      throw new PlainError(
        "failed",
        `Pompom did not start at port ${port}, so nothing was kept. ${tried.error.message}`,
      );
    }
    throw new PlainError("refused", NONE_FREE);
  }

  /** Refuse while the running Pompom has a tab with words not saved, or cannot say. */
  async function refuseUnsaved() {
    if (!recordedServer(cache)) return;
    const s = await serverHttps(ctx);
    if (!s || s.unsaved)
      throw new PlainError(
        "refused",
        s
          ? "A tab of Pompom has changes not saved yet. Let them save, or close the tab, then run pompom start --new-port again."
          : "Pompom is running but did not say whether a tab has changes not saved, so it was not moved. Try again in a moment.",
      );
  }
}

/**
 * The login services installed here for vaults other than `vault`: those still vaults, and those
 * whose folder is no longer one (deleted, moved, or a drive not attached). Paths are compared as
 * the disk spells them. Null when this system cannot start Pompom at login yet.
 */
export async function loginVaults(
  service: Omit<ServiceOptions, "vault">,
  vault: string,
): Promise<{ others: string[]; stale: string[] } | null> {
  let all: string[];
  try {
    all = await platform().service.vaults(service);
  } catch {
    return null;
  }
  const mine = realPathOf(vault);
  const rest = all.filter((v) => realPathOf(v) !== mine);
  const isVault = (v: string) => existsSync(join(v, VAULT_MARKER));
  return { others: rest.filter(isVault), stale: rest.filter((v) => !isVault(v)) };
}

/**
 * Remove services left for folders that are no longer vaults: each restarts and fails for ever,
 * and holds the port no other vault can then have. Returns what was removed, to be said.
 */
export async function clearStale(
  service: Omit<ServiceOptions, "vault">,
  stale: string[],
): Promise<string[]> {
  const cleared: string[] = [];
  for (const v of stale)
    if (await platform().service.remove({ ...service, vault: v })) cleared.push(v);
  return cleared;
}

/** What `start` says last; `pompom` alone leaves it out, since it is about to open it. */
export const START_THEN_OPEN = "Run pompom open to open it in the browser.";

/** Said for each service removed because its folder is no longer a vault. */
export const clearedLine = (v: string) =>
  `Removed the login service left for ${v}, which is no longer a vault. If it comes back (a drive attached again), run pompom start there.`;

export const startCommand = defineCommand({
  name: "start",
  noNoteData: true,
  summary: "Start Pompom now and whenever you turn on your computer, without opening the browser",
  input: z.object({
    newPort: z
      .boolean()
      .default(false)
      .describe(
        "Choose a new port, when another program or person on this computer has taken yours",
      ),
  }),
  output: status.extend({
    cleared: z.array(z.string()),
    port: z.number(),
    said: z.array(z.string()),
    /** False when Pompom was not seen serving: still starting (`starting`), or it stopped. */
    serving: z.literal(false).optional(),
    starting: z.literal(true).optional(),
    /** Not serving because it waits for an HTTPS key it cannot read; its service is kept. */
    keyWait: z.literal(true).optional(),
    /** With keyWait: the secrets store is locked or does not answer, so unlocking it is the way. */
    storeWait: z.literal(true).optional(),
  }),
  positional: [],
  effects: LOCAL,
  forAgents: "ask",
  clients: ["cli"],
  local: true,
  needsVault: true,
  async run(ctx, { newPort }) {
    const shell = ctx.options.shell;
    if (!shell) throw new PlainError("refused", "Only the pompom command can start Pompom.");
    return installFor(ctx, shell, { newPort });
  },
  format: (o) =>
    [
      ...o.cleared.map(clearedLine),
      ...o.said,
      ...(o.serving === false
        ? [
            o.keyWait
              ? o.storeWait
                ? STORE_WAIT
                : KEY_WAIT
              : o.starting
                ? STILL_STARTING
                : STOPPED_STARTING,
          ]
        : [
            o.running
              ? `Pompom is running (process ${o.pid}), and starts whenever you turn on your computer.`
              : `Pompom starts whenever you turn on your computer. ${systemTitle(platform().system)} has not started it yet; see the log.`,
            START_THEN_OPEN,
          ]),
      `Log: ${o.log}`,
    ].join("\n"),
});

/** How long a stop waits for the Dock app's window copy to quit, at most (dock-step2-plan 2.7). */
export const QUIT_COPY_WAIT_MS = 10_000;

/**
 * Before a stop, the server running for this vault is asked to quit the Dock app's window copy
 * (docs/dock-step2-plan.md, 2.7): the copy asks its page, and the user only if words are unsaved,
 * and the server clears the hashes it would come back with. A restart or an update never asks, so
 * the copy comes back to the next server. Never holds the stop past `waitMs`, and never fails it:
 * a server with no copy, an older one, or none at all just goes on to the stop.
 */
export async function quitWindowCopy(
  cacheDir: string,
  o: { ask?: typeof askServer; waitMs?: number } = {},
): Promise<void> {
  const record = recordedServer(cacheDir);
  if (!record) return;
  const waitMs = o.waitMs ?? QUIT_COPY_WAIT_MS;
  let timer: NodeJS.Timeout | undefined;
  await Promise.race([
    (o.ask ?? askServer)(record.socket, "POST", "/control/window/quit", {}, waitMs).catch(() => {}),
    new Promise<void>((resolve) => {
      timer = setTimeout(resolve, waitMs);
    }),
  ]);
  clearTimeout(timer);
}

export const stopCommand = defineCommand({
  name: "stop",
  noNoteData: true,
  summary:
    "Stop Pompom, and stop it starting when you turn on your computer; your notes are untouched",
  input: z.object({}),
  output: z.object({ removed: z.boolean() }),
  positional: [],
  effects: LOCAL,
  forAgents: "ask",
  clients: ["cli"],
  local: true,
  needsVault: true,
  async run(ctx) {
    // Only a Mac's server has the Dock app's window copy; asked before the bootout (2.7), and only
    // when launchd says the login service runs: a server run by `pompom serve`, or a launchd that
    // cannot be asked, means a stop that does not happen, so the copy is never quit for it (Fable,
    // Codex recheck, 2.8).
    const mac = platform().system === "darwin";
    // Found, not claimed: a server an older Pompom started with a cache now refused (in or around
    // the vault) can still be stopped, and nothing is removed there (Codex, cache check round 1).
    const { cache, refused } = lookForCache(ctx.vault().root, ctx.options);
    if (mac) {
      const s = await platform().service.status(where(ctx));
      if (s.installed && s.running) await quitWindowCopy(cache);
    }
    const removed = await platform().service.remove(where(ctx));
    // Its re-attach hashes go too, whether or not the server answered (crashed, too slow): the copy
    // can never come back to the next start with them (Codex, 2.7).
    if (mac && removed && !refused) rmSync(join(cache, "window-attach.json"), { force: true });
    return { removed };
  },
  format: (o) =>
    o.removed
      ? "Pompom has stopped, and no longer starts by itself. Your notes are untouched. pompom start starts it again."
      : "Pompom was not set to start by itself, so there was nothing to stop. If you started it with pompom serve, press Ctrl-C in that window.",
});

export const restartCommand = defineCommand({
  name: "restart",
  noNoteData: true,
  summary: "Stop Pompom and start it again, for when it does not answer",
  input: z.object({}),
  output: status,
  positional: [],
  effects: LOCAL,
  forAgents: "ask",
  clients: ["cli"],
  local: true,
  needsVault: true,
  async run(ctx) {
    if (!(await platform().service.restart(where(ctx))))
      throw new PlainError(
        "refused",
        "Pompom does not start by itself here, so there is nothing to restart. pompom start starts it.",
      );
    // Wait a little for it to run again, so the answer says whether it did.
    let s = await platform().service.status(where(ctx));
    for (let i = 0; i < 20 && !s.running; i++) {
      await new Promise((r) => setTimeout(r, 250));
      s = await platform().service.status(where(ctx));
    }
    return s;
  },
  format: (o) =>
    o.running
      ? `Pompom has started again (process ${o.pid}). pompom open opens it in the browser.`
      : `Pompom was stopped, and ${systemTitle(platform().system)} has not started it again yet; see the log: ${o.log}`,
});

export const SERVICE_COMMANDS = [startCommand, stopCommand, restartCommand];
