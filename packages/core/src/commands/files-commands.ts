import { z } from "zod";
import { checkFolder } from "../files/names.ts";
import { gitOrigins } from "../files/origins.ts";
import { addPin, movePin, removePin } from "../files/pin-writes.ts";
import { readPinSnapshot } from "../files/pins.ts";
import { listTrash } from "../files/trash.ts";
import {
  filesListOutput,
  folderViewOutput,
  listFolder,
  listPins,
  pinOutput,
  viewFolder,
} from "../files/tree.ts";
import { PathError } from "../vault/paths.ts";
import type { Context } from "./context.ts";
import { AUTHOR, fileFor, READ, WRITE } from "./file-commands.ts";
import { CommandError, defineCommand } from "./registry.ts";

/** A folder a person named: checked as a vault path, never hidden, never the trash. */
function folderPath(ctx: Context, folder: string): string {
  const f = checkFolder(folder);
  if (f !== "")
    try {
      ctx.vault().resolve(f);
    } catch (error) {
      if (error instanceof PathError) throw new CommandError("refused", error.message);
      throw error;
    }
  return f;
}

/** A page starts after the last one or at a place, never both. */
function pageFrom(i: { after?: string | undefined; offset?: number | undefined }) {
  if (i.after !== undefined && i.offset !== undefined)
    throw new CommandError("refused", "Give --after or --offset, not both.");
}

export const filesList = defineCommand({
  name: "files list",
  summary: "One folder's folders, notes and files, for the Files panel",
  input: z.object({
    folder: z.string().default("").describe("The folder; empty for the top of the vault"),
    sort: z.enum(["name", "recent"]).default("name").describe("By name, or recently edited first"),
    limit: z.number().int().positive().max(500).default(100).describe("How many rows"),
    after: z.string().optional().describe("Where the next page starts, from the last page's next"),
    filter: z
      .string()
      .optional()
      .describe("Only notes whose title, aliases or folder match; ignores the folder"),
    files: z
      .boolean()
      .default(false)
      .describe("The folder's other files, not its folders and notes"),
    offset: z
      .number()
      .int()
      .min(0)
      .optional()
      .describe("With --files: start at this place in the folder's order, not after --after"),
    free: z
      .boolean()
      .default(false)
      .describe("With --files: only the files no note embeds or links"),
  }),
  output: filesListOutput,
  positional: ["folder"],
  effects: READ,
  forAgents: "use",
  clients: ["cli", "browser"],
  needsVault: true,
  async run(ctx, i) {
    pageFrom(i);
    const folder = folderPath(ctx, i.folder);
    const input = {
      folder,
      sort: i.sort,
      limit: i.limit,
      after: i.after,
      filter: i.filter,
      files: i.files,
      offset: i.offset,
      free: i.free,
    };
    const out = listFolder(ctx.index(), ctx.vault(), "full", ctx.now, input);
    // A note the records say nothing about may still have been made by an agent: history tells.
    const unknown = out.rows.filter(
      (r) => r.kind === "note" && ctx.index().origin(r.path) === undefined,
    );
    if (unknown.length > 0) {
      try {
        const git = ctx.history().git;
        if (git.exists) {
          const found = await gitOrigins(
            git,
            unknown.map((r) => r.path),
          );
          for (const r of out.rows)
            if (r.kind === "note") {
              const o = found.get(r.path);
              if (o?.creator && !["you", "pompom", "another app"].includes(o.creator.toLowerCase()))
                r.agentMade = !o.byYou;
            }
        }
      } catch {
        // No history to ask: the note counts as yours.
      }
    }
    if (folder === "" && !i.filter && !i.after && !i.files) {
      const gone = listTrash(ctx.writer());
      return {
        ...out,
        trash: { count: gone.length, newest: gone[0]?.deletedAt ?? null },
      };
    }
    return out;
  },
  scoped({ scope, now }, i) {
    pageFrom(i);
    const folder = checkFolder(i.folder);
    // Which files are in no note would tell of the notes behind them, private ones too.
    if (i.free) throw new CommandError("refused", "Only the owner can list the files in no note.");
    return scope.filesList(
      {
        folder,
        sort: i.sort,
        limit: i.limit,
        after: i.after,
        filter: i.filter,
        files: i.files,
        offset: i.offset,
      },
      now ?? Date.now(),
    );
  },
  format: (o) =>
    [
      `${o.folder || "(top)"}: ${o.noteCount} note${o.noteCount === 1 ? "" : "s"}`,
      ...o.rows.map((r) =>
        r.kind === "folder"
          ? `  ${r.name}/  ${r.notes}`
          : r.kind === "note"
            ? `  ${r.title}${r.agentMade ? "  (agent)" : ""}`
            : `  ${r.name}`,
      ),
      ...(o.otherFiles?.count
        ? [
            `  ${o.otherFiles.summary}${o.otherFiles.free ? ` (${o.otherFiles.free} not in a note)` : ""}`,
          ]
        : []),
      ...(o.next ? [`More: --after ${o.next}`] : []),
    ].join("\n"),
});

export const folderView = defineCommand({
  name: "folder view",
  summary: "A folder's notes with their first lines, and its own note's opening if it has one",
  input: z.object({
    path: z.string().default("").describe("The folder; empty for the top of the vault"),
    limit: z.number().int().positive().max(500).default(50).describe("How many notes"),
    after: z.string().optional().describe("Where the next page starts"),
  }),
  output: folderViewOutput,
  positional: ["path"],
  effects: READ,
  forAgents: "use",
  clients: ["cli", "browser"],
  needsVault: true,
  run(ctx, i) {
    const path = folderPath(ctx, i.path);
    const out = viewFolder(ctx.index(), ctx.vault(), "full", {
      path,
      limit: i.limit,
      after: i.after,
    });
    if (!out) throw new CommandError("not_found", `No folder called "${i.path}".`);
    return out;
  },
  scoped({ scope }, i) {
    return scope.folderView({ path: checkFolder(i.path), limit: i.limit, after: i.after });
  },
  format: (o) =>
    [
      `${o.path || "(top)"}: ${o.noteCount} notes`,
      ...(o.note ? [`  Its own note: ${o.note.title}`] : []),
      ...o.notes.map((n) => `  ${n.title}  ${n.firstLine}`),
    ].join("\n"),
});

export const pins = defineCommand({
  name: "pins",
  summary: "The pinned notes and folders",
  input: z.object({}),
  output: z.object({ pins: z.array(pinOutput) }),
  effects: READ,
  forAgents: "use",
  clients: ["cli", "browser"],
  needsVault: true,
  run(ctx) {
    return { pins: listPins(ctx.index(), ctx.vault(), "full") };
  },
  scoped({ scope }) {
    return { pins: scope.pins() };
  },
  format: (o) =>
    o.pins.length === 0
      ? "Nothing is pinned."
      : o.pins.map((p) => `${p.path}${p.gone ? "  (gone)" : ""}`).join("\n"),
});

/** The path a pin means: a note by name, or a folder, or a file, as a vault path. */
function pinTarget(ctx: Context, what: string): string {
  const name = what.trim().replace(/\/+$/, "");
  if (name === "") throw new CommandError("usage", "Say what to pin: a note or a folder.");
  const index = ctx.index();
  if (index.db.prepare("select 1 from folders where path = ?").get(name)) return name;
  if (index.db.prepare("select 1 from files where path = ?").get(name)) return name;
  return fileFor(ctx, name);
}

/** A pinned path named exactly, else what the name means (a pin to something gone, by its path). */
function pinnedTarget(ctx: Context, what: string): string {
  const name = what.trim().replace(/\/+$/, "");
  const now = readPinSnapshot(ctx.writer()).pins;
  if (now.public.includes(name) || now.private.includes(name)) return name;
  try {
    return pinTarget(ctx, name);
  } catch {
    return name;
  }
}

const pinDeps = (ctx: Context) => ({
  index: ctx.index(),
  writer: ctx.writer(),
  author: AUTHOR,
  restricted: false,
});

const below = z
  .string()
  .min(1)
  .optional()
  .describe("Below this pin of the same kind (private or not); first when not given");

export const pinAdd = defineCommand({
  name: "pin add",
  summary: "Pin a note, folder or file, first among the pins of its kind or below another",
  input: z.object({
    path: z.string().min(1).describe("A note's path, title or alias, or a folder"),
    below,
  }),
  output: z.object({ pinned: z.string(), private: z.boolean(), durable: z.boolean() }),
  positional: ["path"],
  effects: WRITE,
  forAgents: "ask",
  clients: ["cli", "browser"],
  needsVault: true,
  async run(ctx, i) {
    await ctx.options.settle?.();
    const target = pinTarget(ctx, i.path);
    return addPin(pinDeps(ctx), {
      target,
      below: i.below === undefined ? undefined : pinnedTarget(ctx, i.below),
    });
  },
  scoped(sctx, i) {
    if (!sctx.pinWrites) throw new CommandError("refused", "Pins cannot be changed here.");
    const target = sctx.scope.pinTarget(i.path);
    return sctx.pinWrites.add({
      target,
      asked: i.path.trim().replace(/\/+$/, ""),
      below: i.below === undefined ? undefined : sctx.scope.pinnedTarget(i.below),
    });
  },
  format: (o) => `Pinned ${o.pinned}${o.private ? " (private)" : ""}.`,
});

export const pinRemove = defineCommand({
  name: "pin remove",
  summary: "Take a pin off",
  input: z.object({ path: z.string().min(1).describe("The pinned path, or a note's title") }),
  output: z.object({ removed: z.string() }),
  positional: ["path"],
  effects: WRITE,
  forAgents: "ask",
  clients: ["cli", "browser"],
  needsVault: true,
  run(ctx, { path }) {
    // A pin to something gone is taken off by the path it was made with.
    return removePin(pinDeps(ctx), { target: pinnedTarget(ctx, path) });
  },
  scoped(sctx, { path }) {
    if (!sctx.pinWrites) throw new CommandError("refused", "Pins cannot be changed here.");
    return sctx.pinWrites.remove({ target: sctx.scope.pinnedTarget(path) });
  },
  format: (o) => `Unpinned ${o.removed}.`,
});

export const pinMove = defineCommand({
  name: "pin move",
  summary: "Put a pin below another pin of its kind, or at the top of its kind",
  input: z
    .object({
      path: z.string().min(1).describe("The pin to move: its path, or a note's title"),
      below: z.string().min(1).optional().describe("The pin it goes below, of the same kind"),
      top: z.boolean().default(false).describe("To the top of the pins of its kind"),
    })
    .refine((i) => (i.below === undefined) !== !i.top, {
      message: "Say where: --below <pin> or --top.",
    }),
  output: z.object({
    moved: z.string(),
    below: z.string().nullable(),
    private: z.boolean(),
    changed: z.boolean(),
  }),
  positional: ["path"],
  effects: WRITE,
  forAgents: "ask",
  clients: ["cli", "browser"],
  needsVault: true,
  run(ctx, i) {
    return movePin(pinDeps(ctx), {
      path: pinnedTarget(ctx, i.path),
      below: i.below === undefined ? null : pinnedTarget(ctx, i.below),
    });
  },
  scoped(sctx, i) {
    if (!sctx.pinWrites) throw new CommandError("refused", "Pins cannot be changed here.");
    return sctx.pinWrites.move({
      path: sctx.scope.pinnedTarget(i.path),
      below: i.below === undefined ? null : sctx.scope.pinnedTarget(i.below),
    });
  },
  format: (o) =>
    !o.changed
      ? `${o.moved} is already there.`
      : o.below === null
        ? `Moved ${o.moved} to the top${o.private ? " of the private pins" : ""}.`
        : `Moved ${o.moved} below ${o.below}.`,
});

export const FILES_COMMANDS = [filesList, folderView, pins, pinAdd, pinRemove, pinMove];
