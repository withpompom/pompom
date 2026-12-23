// Any Markdown file: making a grant from a path the user gave (the terminal, Finder, the open panel), and
// the context every opened command shares. A grant is made only by the user's own act; the browser acts
// only on grants that already exist, by their ids.
import { existsSync, realpathSync, statSync } from "node:fs";
import { userInfo } from "node:os";
import { dirname, join, resolve } from "node:path";
import { BACKUPS } from "../backup/backup.ts";
import { dropPlace } from "../capture/drop-folder.ts";
import { machineDir } from "../commands/config.ts";
import type { Context } from "../commands/context.ts";
import { CommandError } from "../commands/registry.ts";
import { readSettings } from "../vault/settings.ts";
import { EarlierSaves } from "./earlier.ts";
import { grantById, makeGrant, type OpenedGrant } from "./grants.ts";
import {
  askedForm,
  type GrantedBy,
  inPackage,
  isGuarded,
  type OwnPlaces,
  obsidianVaultOf,
  PACKAGE_REFUSED,
  placeFor,
} from "./places.ts";
import { type Reach, reach } from "./reach.ts";
import { sweepOrphans } from "./writer.ts";

const real = (p: string) => {
  try {
    return realpathSync.native(p);
  } catch {
    return p;
  }
};

export function vaultIdOf(ctx: Context): string {
  const id = readSettings(ctx.vault()).settings.id;
  if (!id) throw new CommandError("refused", "This vault has no id yet; open it in Pompom first.");
  return id;
}

/** Pompom's own places on this Mac, as real paths. */
export function ownPlaces(ctx: Context): OwnPlaces {
  return ownPlacesFor(ctx.vault().root, ctx.cacheDir());
}

/** Pompom's own places for a vault and its cache, as real paths (the server has no Context). */
export function ownPlacesFor(vaultRoot: string, cacheDir: string): OwnPlaces {
  const home = real(userInfo().homedir);
  const vault = real(vaultRoot);
  return {
    home,
    vault,
    cache: real(cacheDir),
    machine: real(machineDir()),
    backups: real(join(dirname(vault), BACKUPS)),
    drop: dropPlace(home),
  };
}

export type Opened = { note: string } | { grant: OpenedGrant; made: boolean; sweptOrphans: number };

/**
 * How `openPath` looks for what is around a place (a package's `Contents/Info.plist`, another app's
 * `.obsidian`): what is there, or undefined. By default it follows links; a caller that must never
 * reach a guarded place through one gives its own (On this Mac's at-once open, Codex review).
 */
export type Probe = (p: string) => { folder: boolean } | undefined;

const followingProbe: Probe = (p) => {
  try {
    return { folder: statSync(p).isDirectory() };
  } catch {
    return undefined;
  }
};

/** Make (or find again) the grant for `path`, given by the user through `by`. */
export function openPath(
  ctx: Context,
  path: string,
  by: GrantedBy,
  probe: Probe = followingProbe,
): Opened {
  const asked = resolve(ctx.options.cwd ?? process.cwd(), path);
  // Its form first, before the disk is asked anything; the real path is judged again below.
  const form = askedForm(asked);
  if (form && !form.ok && "reason" in form)
    throw new CommandError("refused", form.message, { reason: form.reason });
  if (!existsSync(asked)) throw new CommandError("not_found", `Nothing is at ${path}.`);
  const where = realpathSync.native(asked);
  const st = statSync(where);
  const kind = st.isDirectory() ? "folder" : st.isFile() ? "file" : undefined;
  if (!kind) throw new CommandError("refused", "Pompom opens files and folders only.");
  const answer = placeFor(where, kind, ownPlaces(ctx), by);
  if (!answer.ok) {
    if ("note" in answer) return { note: answer.note };
    throw new CommandError("refused", answer.message, { reason: answer.reason });
  }
  if (inPackage(where, kind, (p) => probe(p) !== undefined))
    throw new CommandError("refused", PACKAGE_REFUSED.message, { reason: PACKAGE_REFUSED.reason });
  const otherVault = obsidianVaultOf(where, kind, (p) => probe(p)?.folder === true);
  const { grant, made } = makeGrant(
    vaultIdOf(ctx),
    { kind, path: where, by, ...(otherVault ? { otherVault } : {}) },
    ctx.now,
  );
  const swept = sweepOrphans(kind === "folder" ? where : dirname(where));
  return { grant, made, sweptOrphans: swept };
}

/** Whether anything is at `p` (a package's Contents, its Info.plist); false for anything unreadable. */
export function isThere(p: string): boolean {
  try {
    statSync(p);
    return true;
  } catch {
    return false;
  }
}

/** Whether the asker is the terminal (or any client that is not Pompom's own signed-in page). */
export const isTerminal = (ctx: Context) => ctx.options.client !== "browser";

/**
 * The grant named by `id`, for this client, judged again as if it were being made now: the grants
 * file is in a folder any program running as the user can write, so a record is never trusted for where
 * it points (Claude review). The terminal is trusted as the user only for places it could already read:
 * a grant Finder or the open panel made in a guarded place is not the terminal's.
 */
export function grantFor(ctx: Context, id: string): OpenedGrant {
  const grant = grantById(vaultIdOf(ctx), id);
  if (!grant) throw new CommandError("not_found", "No opened file or folder has that id.");
  const own = ownPlaces(ctx);
  const again = placeFor(grant.path, grant.kind, own, grant.by);
  if (!again.ok)
    throw new CommandError(
      "refused",
      "note" in again ? "That file is now in your vault: open it as a note." : again.message,
    );
  if (isTerminal(ctx) && isGuarded(grant.path, own.home))
    throw new CommandError(
      "refused",
      "macOS guards that place, and it was opened from Finder or the open panel: read it in Pompom's window.",
    );
  return grant;
}

/** Reach a name in a grant, turning every refusal into the command's own error. */
export function reached(
  ctx: Context,
  grant: OpenedGrant,
  rel: string,
  want: "read" | "write" | "create" | "list",
) {
  const r: Reach = reach(grant, rel, want, { own: ownPlaces(ctx), terminal: isTerminal(ctx) });
  if (r.ok) return r;
  if (r.code === "not_found")
    throw new CommandError("not_found", "That file is not there any more.");
  if (r.code === "outside")
    throw new CommandError(
      "refused",
      "That leads outside what you opened, so Pompom does not read it. Open it with Cmd-O.",
    );
  throw new CommandError("refused", r.message);
}

/**
 * Another app's vault the file belongs to, looked for at every use: one inside an opened folder,
 * or made after the grant, counts as much as one found at opening (decision 1, Claude review).
 */
export function otherVaultFor(grant: OpenedGrant, real: string): string | undefined {
  return (
    grant.otherVault ??
    obsidianVaultOf(real, "file", (p) => {
      try {
        return statSync(p).isDirectory();
      } catch {
        return false;
      }
    })
  );
}

export const earlierSaves = (ctx: Context) => new EarlierSaves(ctx.cacheDir(), () => ctx.now);
