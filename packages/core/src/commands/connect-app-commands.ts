// The owner's named app connections, shared by the terminal and Settings. No guest route.
import { homedir } from "node:os";
import { z } from "zod";
import { platform } from "../platform/platform.ts";
import type { ConnectedApp } from "../platform/types.ts";
import {
  approveClient,
  ClientError,
  type ClientView,
  CONNECT_APP_NAMES,
  clientsToChange,
  clientTokenAccount,
  listClients,
  requestClient,
  revokeClient,
} from "../privacy/clients.ts";
import { readSettings } from "../vault/settings.ts";
import { appConfig, appPresent, lockAppConfig } from "./app-config-file.ts";
import type { Entry } from "./app-config-format.ts";
import type { Context } from "./context.ts";
import { CommandError, defineCommand, PlainError } from "./registry.ts";

const APPS = CONNECT_APP_NAMES;
const output = z.object({
  connected: z.boolean(),
  /** False when the app's settings folder is not on this computer, so there is nothing to connect. */
  available: z.boolean().optional(),
  clientId: z.string().optional(),
  /**
   * Why Pompom disconnected it by itself: its token was used at the browser's address, or the move
   * to HTTPS cancelled it. Connect works again at once.
   */
  cancelled: z.enum(["browser", "move"]).optional(),
  message: z.string(),
});
/** Settings' words for an app Pompom disconnected by itself. */
const CANCELLED = {
  browser: "Disconnected: it was used at the browser's address",
  move: "Disconnected when Pompom moved to HTTPS",
} as const;
const busy = new Set<ConnectedApp>();
function entryFor(command: string[], ctx: Context, id: string): Entry {
  return {
    command: command[0] as string,
    args: [...command.slice(1), "mcp", "--vault", ctx.vault().root, "--client", id],
  };
}
function equal(a: unknown, b: Entry): boolean {
  if (!a || typeof a !== "object") return false;
  const v = a as Record<string, unknown>;
  return v.command === b.command && JSON.stringify(v.args) === JSON.stringify(b.args);
}
/** The entry is ours by the client id it names, whatever spelling of the paths it carries. */
function clientIdOf(entry: unknown): string | undefined {
  const args = (entry as { args?: unknown } | undefined)?.args;
  if (!Array.isArray(args)) return undefined;
  const at = args.indexOf("--client");
  return at >= 0 && typeof args[at + 1] === "string" ? args[at + 1] : undefined;
}
/** Whether the entry is the one Pompom would write now for this client. */
function asInstalled(config: ReturnType<typeof appConfig>, ctx: Context, id: string): boolean {
  try {
    return equal(config.entry, entryFor(config.installed(), ctx, id));
  } catch {
    return false;
  }
}
async function operate(ctx: Context, app: ConnectedApp, action: string) {
  if (ctx.options.client === "guest")
    throw new PlainError("refused", "Only you can connect an app.");
  if (busy.has(app))
    throw new PlainError("conflict", "This app's connection is being changed. Try again.");
  busy.add(app);
  let release: (() => void) | undefined;
  try {
    const vaultId = readSettings(ctx.vault()).settings.id;
    if (!vaultId) throw new PlainError("refused", "Open this notebook in Pompom first.");
    // A change never takes a list it cannot read for none: it would say "disconnected" of an app
    // that still has access.
    const list = () => (action === "status" ? listClients(vaultId) : clientsToChange(vaultId));
    let all = list();
    let clients = all.filter((c) => c.app === app);
    /** Returns how many of the app's clients still had access. */
    const revoke = async () => {
      const mine = list().filter((c) => c.app === app);
      const open = mine.filter((c) => c.state !== "revoked");
      // All access first: a secret store that refuses one old token leaves no app connected.
      for (const client of open) revokeClient(vaultId, client.id);
      for (const client of mine)
        await ctx.keychain().delete(clientTokenAccount(vaultId, client.id));
      return open.length;
    };
    const closed = async (e: unknown) => {
      if (action !== "disconnect") return e;
      const had = clients.some((c) => c.state !== "revoked");
      await revoke();
      if (!had || !(e instanceof PlainError)) return e;
      return new PlainError(
        e.code,
        `${APPS[app]} can no longer reach Pompom, but its entry is still in the app's settings. ${e.message.replace(" Nothing was changed.", "")}`,
      );
    };
    let present: boolean;
    try {
      present = appPresent(app);
    } catch (e) {
      throw await closed(e);
    }
    if (!present) {
      if (action === "repoint") return { connected: false, message: "" };
      if (action === "connect")
        throw new PlainError(
          "refused",
          `${APPS[app]} was not found on this computer. Install it and open it once, then connect it here.`,
        );
      if (action === "disconnect") {
        await revoke();
        return { connected: false, available: false, message: `${APPS[app]} is disconnected.` };
      }
      const left = clients.find((c) => c.state === "waiting" || c.state === "approved");
      return {
        connected: false,
        available: false,
        ...(left ? { clientId: left.id } : {}),
        message: platform().appSettings(app, homedir(), process.env)
          ? `Not found on this computer. Install ${APPS[app]} and open it once, then connect it here.`
          : `${APPS[app]} is not made for this system.`,
      };
    }
    try {
      if (action !== "status") release = lockAppConfig(app);
    } catch (e) {
      throw await closed(e);
    }
    all = list();
    clients = all.filter((c) => c.app === app);
    let config: ReturnType<typeof appConfig>;
    try {
      config = appConfig(app, action !== "status");
    } catch (e) {
      // parse before making any client or secret
      throw await closed(e);
    }
    const ownId = clientIdOf(config.entry);
    const owner = ownId ? clients.find((c) => c.id === ownId) : undefined;
    // Pompom's own entry for this notebook, exactly as Pompom writes it, whose client is in no
    // record: the list was lost or set aside as damaged. It opens nothing, so Connect and
    // Disconnect may replace it.
    const orphan =
      ownId && /^[0-9a-f]{12}$/.test(ownId) && config.plain && !all.some((c) => c.id === ownId)
        ? ownId
        : undefined;
    const lost = orphan && asInstalled(config, ctx, orphan) ? orphan : undefined;
    const active = clients.filter((c) => c.state === "waiting" || c.state === "approved");
    const connected = !!owner && owner.state === "approved" && owner.scope === "append";
    const state = (on: boolean, client?: ClientView) => ({
      connected: on,
      ...(client ? { clientId: client.id } : {}),
      message: on
        ? app === "antigravity"
          ? // One settings file for the desktop app and its command line (9 December 2026).
            "Connected. Restart the Antigravity app, and any agy that is open, to use Pompom."
          : `Connected. Restart ${APPS[app]} to use Pompom.`
        : `${APPS[app]} is disconnected.`,
    });
    // Disconnected by Pompom itself (Windows HTTPS plan, section 7): Settings says why, and Connect
    // makes a new connection in place of the old entry.
    const cancelled =
      !connected && owner?.state === "revoked" && !active.length ? owner.cancelled : undefined;
    if (action === "repoint") {
      // Only a whole connection, and only Pompom's own entry as Pompom wrote it: one the user
      // changed (switched off, its tools narrowed) is left as it is, never turned back on.
      if (
        !config.plain ||
        !connected ||
        !owner ||
        !(await ctx.keychain().get(clientTokenAccount(vaultId, owner.id)))
      )
        return state(connected, owner);
      const now = entryFor(config.installed(), ctx, owner.id);
      if (equal(config.entry, now)) return state(true, owner);
      config.write(now);
      return { ...state(true, owner), repointed: true };
    }
    if (action === "status")
      return {
        ...state(connected, owner ?? active[0]),
        ...(cancelled ? { cancelled, message: CANCELLED[cancelled] } : {}),
      };
    const afresh = action === "connect" && (cancelled !== undefined || lost !== undefined);
    if (afresh || lost) await revoke();
    else if (config.entry !== undefined && !owner) {
      if (action === "disconnect") await revoke();
      throw new PlainError(
        "conflict",
        "The app already has a Pompom entry for another connection. Its settings were left unchanged.",
      );
    }
    if (lost) await ctx.keychain().delete(clientTokenAccount(vaultId, lost));
    if (action === "disconnect") {
      // Revoke before removing the entry: even a later file-write failure leaves access closed.
      await revoke();
      try {
        config.write();
      } catch (e) {
        throw await closed(e);
      }
      return state(false);
    }
    if (connected && owner && (await ctx.keychain().get(clientTokenAccount(vaultId, owner.id)))) {
      // The vault or the install moved: point the entry at where they are now.
      const now = entryFor(config.installed(), ctx, owner.id);
      if (!equal(config.entry, now)) config.write(now);
      return state(true, owner);
    }
    if (!afresh && (config.entry !== undefined || active.length))
      throw new PlainError(
        "conflict",
        "This app's connection is incomplete. Disconnect it, then connect again.",
      );
    const command = config.installed();
    const { client, token } = requestClient(vaultId, { name: APPS[app], scope: "append", app });
    const account = clientTokenAccount(vaultId, client.id);
    try {
      await ctx.keychain().set(account, token);
      approveClient(vaultId, client.id);
      config.write(entryFor(command, ctx, client.id));
      return state(true, client);
    } catch (e) {
      // The token first: with it gone nothing can use the client, even if the list cannot be changed.
      try {
        await ctx.keychain().delete(account);
      } finally {
        revokeClient(vaultId, client.id);
      }
      throw e;
    }
  } catch (e) {
    // Pompom's own errors (the settings, the secret store) are already in plain words with no secret.
    if (e instanceof CommandError) throw e;
    if (e instanceof ClientError) throw new PlainError(e.busy ? "conflict" : "refused", e.message);
    // A parser or store can include secrets in its errors. Never pass those through.
    throw new PlainError(
      "refused",
      "Pompom could not change the connection. Check that the settings file and secret store are available, then try again.",
    );
  } finally {
    try {
      release?.();
    } finally {
      busy.delete(app);
    }
  }
}
/**
 * Point each app connected to this notebook at the version that runs now, where its entry names
 * another. On Windows an app runs a version's own Node by its real path (the install's `current` is
 * resolved only by Pompom's own launchers), and an update removes the version before last, so an
 * entry left alone stops working (a friend's Windows 11, 30 October 2026). Run as the server starts,
 * so after an update, or going back, the apps start the version current now. Changes only
 * Pompom's own entry of a whole connection; returns the apps whose entry changed.
 */
export async function repointApps(ctx: Context): Promise<ConnectedApp[]> {
  const changed: ConnectedApp[] = [];
  for (const app of Object.keys(APPS) as ConnectedApp[]) {
    try {
      const r = await operate(ctx, app, "repoint");
      if ("repointed" in r && r.repointed) changed.push(app);
    } catch {
      // Left as it was: Settings shows the connection and can mend it.
    }
  }
  return changed;
}

export const APP_COMMANDS = (Object.keys(APPS) as ConnectedApp[]).flatMap((app) =>
  ["connect", "disconnect", "status"].map((action) =>
    defineCommand({
      name: `${app} ${action}`,
      summary: `${action === "connect" ? "Connect" : action === "disconnect" ? "Disconnect" : "Show the connection to"} ${APPS[app]}${app === "antigravity" ? ": the desktop app and agy, its command line" : ""}`,
      input: z.object({}),
      output,
      effects: { vault: "read", cache: "read" },
      forAgents: action === "status" ? "use" : "ask",
      clients: ["cli", "browser"],
      noNoteData: true,
      needsVault: true,
      run: (ctx) => operate(ctx, app, action),
      format: (o) => o.message,
    }),
  ),
);
