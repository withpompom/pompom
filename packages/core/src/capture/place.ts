// Where a vault's capture queue lives and how it is opened (docs/capture-step2-plan.md section 2):
// `<machine folder>/captures/<vault id>/`, never inside the vault or the cache, bound to the vault's
// real path so a copied vault cannot take the captures of the one it was copied from.
import { readFileSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { machineDir } from "../commands/config.ts";
import { clientRights } from "../privacy/clients.ts";
import { withGrantLock } from "../privacy/grants.ts";
import { parseSettings, SETTINGS_FILE } from "../vault/settings.ts";
import { housekeep } from "./lifecycle.ts";
import { CaptureQueue, type QueueOptions } from "./queue.ts";

/** A vault's capture folder on this machine. */
export function queueRoot(vaultId: string): string {
  return join(machineDir(), "captures", vaultId);
}

/** The id of the vault at a path, if one is there. */
export function vaultIdAt(path: string): string | undefined {
  try {
    return parseSettings(readFileSync(join(path, SETTINGS_FILE))).settings.id ?? undefined;
  } catch {
    return undefined;
  }
}

/** A program's right to send captures, checked under the grant lock as `publish` runs. */
export function stillMaySend(vaultId: string, submitter: string, publish: () => void): boolean {
  return withGrantLock(vaultId, () => {
    if (clientRights(vaultId, submitter)?.scope !== "append") return false;
    publish();
    return true;
  });
}

/**
 * Open a vault's queue. `recover` finishes what a stop left first, when anything is (one indexed
 * query decides), then housekeeps (expiry and the 24-hour purges), as each writing command does
 * with no server running; `scan` does both always (server start and its hourly round). Neither for
 * a command that only reads: capture list and show read the queue as it is.
 */
export function openQueue(
  vaultRoot: string,
  vaultId: string,
  o: Partial<Pick<QueueOptions, "check" | "journal" | "now" | "queueLimit">> & {
    recover?: boolean;
    scan?: boolean;
  } = {},
): { queue: CaptureQueue; recheck: string[] } {
  let vaultPath = vaultRoot;
  try {
    vaultPath = realpathSync.native(vaultRoot);
  } catch {
    // As given.
  }
  const queue = CaptureQueue.open({
    root: queueRoot(vaultId),
    vaultId,
    vaultPath,
    vaultIdAt,
    ...(o.check ? { check: true } : {}),
    ...(o.journal ? { journal: o.journal } : {}),
    ...(o.now ? { now: o.now } : {}),
    ...(o.queueLimit !== undefined ? { queueLimit: o.queueLimit } : {}),
  });
  let recheck: string[] = [];
  try {
    if (o.scan || (o.recover && queue.needsRecovery()))
      recheck = queue.recover({
        ...(o.scan ? { scan: true } : {}),
        guarded: (submitter, publish) => stillMaySend(vaultId, submitter, publish),
      });
    if (o.scan || o.recover) housekeep(queue, o.now?.());
  } catch (e) {
    queue.close();
    throw e;
  }
  return { queue, recheck };
}
