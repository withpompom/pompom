// `folder icon` (docs/icons-plan.md, section 6): read, set or clear a folder's emoji, or list every
// folder's icon, kept in Private/folder-icons.yaml. For Pompom's screens and a terminal with access
// to Private only: not scoped, so a terminal without the grant is refused, and guests and agents
// over MCP never reach it (`clients`). Behind the emoji switch, as note icons are.
import { statSync } from "node:fs";
import { z } from "zod";
import { featuresAtStart } from "../features.ts";
import { iconOfFolder, readFolderIcons, setFolderIcon } from "../files/folder-icons.ts";
import { pathKey } from "../vault/paths.ts";
import type { Context } from "./context.ts";
import { AUTHOR, WRITE } from "./file-commands.ts";
import { CommandError, defineCommand } from "./registry.ts";

const on = (ctx: Context) => (ctx.options.features ?? featuresAtStart()).emoji;

/**
 * The folder as the vault has it: spelt as on disk, matched as paths are (capitals and Unicode form
 * folded, `pathKey`), or refused when there is no such folder. The path is taken as given, spaces
 * and all: ` Work` and `Work` are two folders.
 */
function folderNamed(ctx: Context, asked: string): string {
  const path = asked.replace(/^\/+|\/+$/g, "");
  if (path.trim() === "") throw new CommandError("usage", "Say which folder.");
  const db = ctx.index().db;
  const exact = db.prepare("select path from folders where path = ?").get(path) as
    | { path: string }
    | undefined;
  if (exact) return exact.path;
  const key = pathKey(path);
  for (const row of db.prepare("select path from folders").iterate() as Iterable<{ path: string }>)
    if (pathKey(row.path) === key) return row.path;
  throw new CommandError("not_found", `No folder called "${asked}".`);
}

/** Whether the folder is on disk now: the index can lag a rename made a moment ago. */
function onDisk(ctx: Context, path: string): boolean {
  try {
    return statSync(ctx.vault().resolve(path)).isDirectory();
  } catch {
    return false;
  }
}

export const folderIcon = defineCommand({
  name: "folder icon",
  summary: "Read, set or clear a folder's emoji icon, or list every folder's",
  input: z.object({
    folder: z.string().optional().describe("The folder's path; left out, every folder's icon"),
    set: z.string().optional().describe("One emoji to use as the icon"),
    clear: z.boolean().optional().describe("Remove the icon"),
  }),
  output: z.object({
    folders: z.array(z.object({ path: z.string(), icon: z.string() })).optional(),
    path: z.string().optional(),
    icon: z.string().nullable().optional(),
  }),
  positional: ["folder"],
  effects: WRITE,
  forAgents: "ask",
  clients: ["cli", "browser"],
  needsVault: true,
  feature: "emoji",
  run(ctx, { folder, set, clear }) {
    if (!on(ctx)) throw new CommandError("refused", "The emoji piece is off.");
    if (set !== undefined && clear)
      throw new CommandError("usage", "Choose --set or --clear, not both.");
    if (folder === undefined) {
      if (set !== undefined || clear) throw new CommandError("usage", "Say which folder.");
      return { folders: [...readFolderIcons(ctx.vault(), { full: true }).values()] };
    }
    const path = folderNamed(ctx, folder);
    if (set === undefined && !clear) {
      const icons = readFolderIcons(ctx.vault(), { full: true });
      return { path, icon: iconOfFolder(icons, path) ?? null };
    }
    // Never an icon for a folder just renamed or moved away, which a later folder of that name
    // would inherit (Codex's review).
    if (set !== undefined && !onDisk(ctx, path))
      throw new CommandError("not_found", `No folder called "${folder}".`);
    const icon = setFolderIcon(ctx.writer(), {
      folder: path,
      icon: set ?? null,
      author: AUTHOR,
      stillThere: () => onDisk(ctx, path),
    });
    return { path, icon };
  },
  format: (o) =>
    o.folders
      ? o.folders.length === 0
        ? "No folder has an icon."
        : o.folders.map((f) => `${f.icon}  ${f.path}`).join("\n")
      : (o.icon ?? "No icon."),
});

export const FOLDER_ICON_COMMANDS = [folderIcon];
