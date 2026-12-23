// Backups of Pompom's own records and the vault's history, beside the vault, encrypted.
import { z } from "zod";
import { backupFolder, listBackups, makeBackup, markRecoveryKept } from "../backup/backup.ts";
import { restoreBackup } from "../backup/restore.ts";
import { WrongKey } from "../backup/seal.ts";
import { platform } from "../platform/platform.ts";
import { ensureVaultId, readSettings } from "../vault/settings.ts";
import { VaultLock } from "../write/lock.ts";
import { READ, WRITE } from "./file-commands.ts";
import { CommandError, defineCommand } from "./registry.ts";

const when = (ms: number) =>
  new Intl.DateTimeFormat("en-GB", {
    day: "numeric",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
  }).format(new Date(ms));

export const backup = defineCommand({
  name: "backup",
  noNoteData: true,
  summary: "Make an encrypted copy of Pompom's records and the vault's history now",
  input: z.object({
    kept: z
      .boolean()
      .default(false)
      .describe(
        "Say you have kept the recovery key: it stops being shown, and hourly copies start",
      ),
  }),
  output: z.object({
    file: z.string().optional(),
    kind: z.enum(["full", "incremental"]).optional(),
    /** Until you say you have kept it: the key a new Mac needs to open the copies. */
    recoveryKey: z.string().optional(),
    kept: z.boolean().optional(),
  }),
  positional: [],
  effects: WRITE,
  forAgents: "ask",
  clients: ["cli", "browser"],
  needsVault: true,
  async run(ctx, { kept }) {
    const history = await ctx.historyReady();
    const w = ctx.writer();
    const deps = {
      root: ctx.vault().root,
      vaultId: ensureVaultId(w),
      cacheDir: ctx.cacheDir(),
      records: w.records,
      history,
      keychain: ctx.keychain(),
      now: () => ctx.now,
    };
    if (kept) {
      if (!(await markRecoveryKept(deps)))
        throw new CommandError("refused", "There is no backup key yet: run pompom backup first.");
      return { kept: true };
    }
    const r = await makeBackup(deps, { force: true, create: true });
    if (!r.file || !r.kind) throw new CommandError("failed", r.reason ?? "No copy was made.");
    return { file: r.file, kind: r.kind, ...(r.recoveryKey ? { recoveryKey: r.recoveryKey } : {}) };
  },
  format: (o) =>
    o.kept
      ? "Noted: the recovery key is kept. Hourly copies start while Pompom runs."
      : [
          `Copied to ${o.file}`,
          ...(o.recoveryKey
            ? [
                "",
                "Your recovery key:",
                "",
                `    ${o.recoveryKey}`,
                "",
                "Keep it in your password manager: a new computer needs it to open these copies,",
                `and the key itself stays in ${platform().secretsName} on this one. When you have kept`,
                "it, run pompom backup --kept. Until then it is shown with each copy you make, and",
                "hourly copies wait.",
              ]
            : []),
        ].join("\n"),
});

export const backupList = defineCommand({
  name: "backup list",
  noNoteData: true,
  summary: "The vault's backup copies, newest first",
  input: z.object({}),
  output: z.object({
    folder: z.string(),
    copies: z.array(z.object({ file: z.string(), at: z.number(), kind: z.string() })),
  }),
  positional: [],
  effects: READ,
  forAgents: "ask",
  clients: ["cli", "browser"],
  needsVault: true,
  run(ctx) {
    const id = readSettings(ctx.vault()).settings.id;
    if (!id) return { folder: "", copies: [] };
    const folder = backupFolder(ctx.vault().root, id);
    return { folder, copies: listBackups(folder).reverse() };
  },
  format: (o) =>
    o.copies.length
      ? o.copies.map((c) => `${when(c.at)}  ${c.kind}  ${c.file}`).join("\n")
      : "No copies yet. Run pompom backup to make the first.",
});

export const restore = defineCommand({
  name: "restore",
  summary: "Put back a copy of Pompom's records and the history it holds, with the server stopped",
  input: z.object({
    file: z
      .string()
      .optional()
      .describe("A copy's file name, from backup list; the newest if left out"),
    recoveryKey: z
      .string()
      .optional()
      .describe('The recovery key, on a new Mac; "-" reads it from input'),
  }),
  output: z.object({
    file: z.string(),
    at: z.number(),
    copies: z.number(),
    changedSince: z.number(),
    setAside: z.number(),
    refs: z.object({
      moved: z.array(z.string()),
      made: z.array(z.string()),
      apart: z.array(z.string()),
    }),
    previous: z.string().nullable(),
  }),
  positional: ["file"],
  effects: { vault: "write", cache: "write" },
  forAgents: "ask",
  clients: ["cli"],
  local: true,
  needsVault: true,
  async run(ctx, { file, recoveryKey }) {
    const root = ctx.vault().root;
    const id = readSettings(ctx.vault()).settings.id;
    if (!id)
      throw new CommandError(
        "refused",
        "This vault has no id in pompom.yaml, so no copy can be matched to it.",
      );
    // The whole restore holds the vault lock: no server, no other command, meanwhile.
    const lock = VaultLock.tryAcquire(root, "pompom restore");
    if (!(lock instanceof VaultLock))
      throw new CommandError("refused", "Pompom is running on this vault. Stop it, then restore.");
    try {
      return await restoreBackup({
        root,
        vaultId: id,
        cacheDir: ctx.cacheDir(),
        keychain: ctx.keychain(),
        ...(file ? { file } : {}),
        ...(recoveryKey ? { recoveryKey } : {}),
        now: () => ctx.now,
      });
    } catch (error) {
      if (error instanceof WrongKey) throw new CommandError("refused", error.message);
      if (error instanceof CommandError) throw error;
      throw new CommandError("failed", (error as Error).message);
    } finally {
      lock.release();
    }
  },
  format: (o) =>
    [
      `Put back the copy of ${when(o.at)}${o.copies > 1 ? `, from ${o.copies} copies` : ""}.`,
      o.refs.moved.length + o.refs.made.length
        ? `History brought forward: ${[...o.refs.made, ...o.refs.moved].join(", ")}.`
        : "History was already complete.",
      ...(o.refs.apart.length
        ? [`Kept apart, as they went another way: ${o.refs.apart.join(", ")}.`]
        : []),
      o.changedSince
        ? `${o.changedSince} file${o.changedSince === 1 ? "" : "s"} changed since the copy; the vault keeps them as they are.`
        : "Every note is as the copy knew it.",
      ...(o.setAside
        ? [
            `${o.setAside} unfinished change${o.setAside === 1 ? " was" : "s were"} set aside: see pompom change list.`,
          ]
        : []),
      ...(o.previous ? [`The records that were here are kept at ${o.previous}.`] : []),
      "The search index is rebuilt the next time it is used.",
    ].join("\n"),
});

export const BACKUP_COMMANDS = [backup, backupList, restore];
