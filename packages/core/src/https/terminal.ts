// The move to HTTPS as the terminal runs it (`pompom open`, `pompom doctor --fix`): the move's
// steps given this computer's parts, the vault's server reached through its socket, and the login
// service restarted in place.
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, win32 } from "node:path";
import { machineDir } from "../commands/config.ts";
import type { Context } from "../commands/context.ts";
import {
  askServer,
  recordedServer,
  runningServers,
  socketPathFor,
} from "../commands/server-file.ts";
import { type BrowserName, windowsFirefoxOpen } from "../platform/browsers.ts";
import { platform } from "../platform/platform.ts";
import type { TrustOptions, TrustStore } from "../platform/trust.ts";
import { NotBack } from "../platform/types.ts";
import { listClients } from "../privacy/clients.ts";
import { readSettings } from "../vault/settings.ts";
import { Vault } from "../vault/vault.ts";
import { HOST } from "./certs.ts";
import type { LocalNameParts } from "./local-name.ts";
import type { MoveOptions } from "./move.ts";
import {
  everyServerKeepsAppTokens,
  findNotebooks,
  keepsAppTokens,
  type Notebook,
  notebooksChanged,
} from "./notebooks.ts";

/** Stand-ins for the system's trust and the name, for tests; otherwise this computer's own. */
export interface HttpsOptions {
  trust?: TrustStore;
  trustOptions?: TrustOptions;
  /** The name the certificates are for; tests use one of their own. */
  host?: string;
  /** How long to wait for open tabs to save their words; tests shorten it. */
  gateMs?: number;
  /** Whether the terminal is at the computer's own screen; tests say, else the system is asked. */
  atScreen?: boolean;
  /** Stand-ins for the Mac's name lookup and /etc/hosts (https/local-name.ts); tests only. */
  localName?: LocalNameParts;
  /** Whether Firefox is installed; tests say (GitHub's Mac runner has it), else the Mac is looked at. */
  firefox?: boolean;
  /**
   * Windows: whether Firefox is the default browser, or the one named for this open, and running;
   * tests say, else Windows is asked.
   */
  firefoxOpen?: (named?: BrowserName) => Promise<boolean>;
}

/** What the vault's server says of itself through its socket: HTTPS or not, and unsaved tabs. */
export async function serverHttps(
  ctx: Context,
): Promise<{ https: boolean; unsaved: boolean; appTokens: boolean } | undefined> {
  const record = recordedServer(ctx.cacheDir());
  return record ? httpsAt(record.socket) : undefined;
}

/**
 * What the server at a way in says of itself: HTTPS or not, unsaved tabs, and whether it cancels a
 * connected app's token seen at the browser's address.
 */
async function httpsAt(
  socket: string,
): Promise<{ https: boolean; unsaved: boolean; appTokens: boolean } | undefined> {
  try {
    const r = await askServer(socket, "GET", "/control/https", undefined, 3000);
    const j = r.json as { https?: unknown; unsaved?: unknown; appTokens?: unknown };
    // A server from before HTTPS has no such route: it serves plain, and cannot say about tabs.
    if (r.status !== 200) return { https: false, unsaved: false, appTokens: false };
    return { https: j.https === true, unsaved: j.unsaved === true, appTokens: keepsAppTokens(j) };
  } catch {
    return undefined;
  }
}

/** Whether Firefox (or its Developer Edition or Nightly) is installed on this Mac, for anyone. */
function hasFirefox(): boolean {
  const apps = ["Firefox.app", "Firefox Developer Edition.app", "Firefox Nightly.app"];
  return ["/Applications", join(homedir(), "Applications")].some((d) =>
    apps.some((a) => existsSync(join(d, a))),
  );
}

/**
 * The trust options for this system: on Windows, where the move records the window it raised, so
 * one left by a terminal that disappeared is ended before another is shown (step 1).
 */
export function trustOptionsFor(
  system: string,
  given: TrustOptions | undefined,
): { trustOptions?: TrustOptions } {
  if (system !== "win32") return given ? { trustOptions: given } : {};
  return { trustOptions: { windowRecord: join(machineDir(), "https-window.json"), ...given } };
}

/** The server's plain address, when it serves one, for the words said if Windows refuses. */
const plainAddressOf = (url: string | undefined) =>
  url?.startsWith("http://") ? { plainAddress: url } : {};

/** The move's steps for this terminal, this vault and this computer. */
export function moveOptionsFor(ctx: Context, opens?: { browser?: BrowserName }): MoveOptions {
  const o: HttpsOptions = ctx.options.https ?? {};
  const p = platform();
  const vault = ctx.vault().root;
  /** Each server held behind the gate, by its way in, with the hold's token. */
  const held = new Map<string, string>();
  let renewing: ReturnType<typeof setInterval> | undefined;
  let renewal: Promise<unknown> = Promise.resolve();
  /** Windows: every server the move found, which the gate covers in turn. */
  let found: Notebook[] | undefined;
  const mine = socketPathFor(vault);
  const run = { run: dirname(mine), mine };
  /** The servers the gate covers: every one found on Windows, else this vault's own. */
  const gated = (): string[] => {
    if (found) return found.map((n) => n.socket);
    const record = recordedServer(ctx.cacheDir());
    return record ? [record.socket] : [];
  };
  const holdOne = async (socket: string) => {
    const token = held.get(socket);
    const r = await askServer(
      socket,
      "POST",
      "/control/https/hold",
      token ? { token } : {},
      3000,
    ).catch(() => undefined);
    const got = (r?.json as { token?: unknown } | undefined)?.token;
    // An older server with no hold route cannot safely restart this way.
    if (r?.status !== 200 || typeof got !== "string") return false;
    held.set(socket, got);
    return true;
  };
  /** Holds every gated server in turn; any refusing lets the move go (the holds are released). */
  const holdRestart = async () => {
    for (const socket of gated()) if (!(await holdOne(socket))) return false;
    return true;
  };
  return {
    machine: machineDir(),
    secrets: ctx.keychain(),
    system: p.system,
    trust: o.trust ?? p.trust,
    ...trustOptionsFor(p.system, o.trustOptions),
    host: o.host ?? HOST,
    port: () => recordedServer(ctx.cacheDir())?.port,
    say: (line) => ctx.progress(line),
    // Named when Windows' settings refuse the move, so the user knows where Pompom stays.
    ...plainAddressOf(recordedServer(ctx.cacheDir())?.url),
    atScreen: o.atScreen ?? p.hasDesktop(process.env),
    ...(p.system === "darwin" ? { firefox: o.firefox ?? hasFirefox() } : {}),
    ...(p.system === "win32"
      ? {
          firefoxOpen: () =>
            o.firefoxOpen
              ? o.firefoxOpen(opens?.browser)
              : windowsFirefoxOpen(opens?.browser ? { named: opens.browser } : {}),
        }
      : {}),
    ...(ctx.options.shell?.ask ? { ask: ctx.options.shell.ask } : {}),
    otherServers: async () =>
      (await runningServers()).filter((s) => s.socket !== mine).map((s) => s.vault),
    ...(p.system === "win32"
      ? {
          notebooks: async () => {
            const r = await findNotebooks(run);
            if ("found" in r) found = r.found;
            return r;
          },
          notebooksChanged: async () => (found ? notebooksChanged(found, run) : undefined),
        }
      : {}),
    // Connected apps keep their tokens only when every server running cancels one seen at the
    // browser's address; one that does not answer, or is older, cancels them all (as before).
    // Every notebook's clients the move cancels (Windows moves them all together), each named
    // with its notebook when there are several.
    clientsCancelled: (keepApps) => {
      const vaults = found?.length ? found.map((n) => n.vault) : [vault];
      return vaults.flatMap((root) => {
        let id: string | undefined;
        try {
          id = readSettings(root === vault ? ctx.vault() : new Vault(root)).settings.id;
        } catch {
          return [];
        }
        if (!id) return [];
        return listClients(id)
          .filter((c) => (c.state === "approved" || c.state === "waiting") && !(keepApps && c.app))
          .map((c) => (vaults.length > 1 ? `${c.name} (${win32.basename(root) || root})` : c.name));
      });
    },
    appsKept: async () => {
      for (const socket of gated()) if (!(await httpsAt(socket))?.appTokens) return false;
      return everyServerKeepsAppTokens({ run: run.run });
    },
    tabsSaved: async () => {
      const end = Date.now() + (o.gateMs ?? 2 * 60 * 1000);
      let told = false;
      for (;;) {
        let unsaved = false;
        for (const socket of gated()) if ((await httpsAt(socket))?.unsaved) unsaved = true;
        if (!unsaved) return true;
        if (Date.now() > end) return false;
        if (!told) ctx.progress("Waiting for open Pompom tabs to save their words…");
        told = true;
        await new Promise((r) => setTimeout(r, 1000));
      }
    },
    holdRestart: async () => {
      if (!(await holdRestart())) return false;
      if (held.size && !renewing) {
        renewing = setInterval(() => {
          renewal = renewal.then(holdRestart).catch(() => false);
        }, 10_000);
        renewing.unref();
      }
      return true;
    },
    releaseRestart: async () => {
      clearInterval(renewing);
      renewing = undefined;
      await renewal;
      for (const [socket, token] of held)
        await askServer(socket, "POST", "/control/https/release", { token }, 3000).catch(
          () => undefined,
        );
      held.clear();
    },
    serving: async () => {
      const s = await serverHttps(ctx);
      return s === undefined ? "none" : s.https ? "https" : "plain";
    },
    restart: async () => {
      let restarted = false;
      try {
        restarted = await p.service.restart({ vault, ...(ctx.options.service ?? {}) });
      } catch (error) {
        // Windows: asked, but no new server proved itself serving HTTPS in time; said, and the
        // move keeps what it needs to try again.
        if (error instanceof NotBack) {
          ctx.progress(error.message);
          return "not back";
        }
        restarted = false;
      }
      if (restarted) return "restarted";
      return recordedServer(ctx.cacheDir()) ? "by hand" : "none";
    },
  };
}
