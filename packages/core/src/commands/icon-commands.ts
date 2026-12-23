import { z } from "zod";
import { featuresAtStart } from "../features.ts";
import { editIcon } from "../files/icon.ts";
import { parseNote } from "../markdown/parse.ts";
import { sha256 } from "../write/records.ts";
import { AUTHOR, fileFor, WRITE } from "./file-commands.ts";
import { CommandError, defineCommand } from "./registry.ts";

export const noteIcon = defineCommand({
  name: "note icon",
  summary: "Read, set or clear a note's emoji icon",
  input: z.object({
    note: z.string().min(1).describe("A note's title, alias or path"),
    set: z.string().optional().describe("One emoji to use as the icon"),
    clear: z.boolean().optional().describe("Remove the icon"),
  }),
  output: z.object({ path: z.string(), icon: z.string().nullable() }),
  positional: ["note"],
  effects: WRITE,
  forAgents: "ask",
  clients: ["cli", "browser"],
  needsVault: true,
  feature: "emoji",
  run(ctx, { note, set, clear }) {
    if (!(ctx.options.features ?? featuresAtStart()).emoji)
      throw new CommandError("refused", "The emoji piece is off.");
    if (set !== undefined && clear)
      throw new CommandError("usage", "Choose --set or --clear, not both.");
    const path = fileFor(ctx, note);
    const writer = ctx.writer();
    const bytes = writer.read(path);
    if (!bytes) throw new CommandError("not_found", `No note called "${note}".`);
    const text = bytes.toString("utf8");
    if (set === undefined && !clear) return { path, icon: parseNote(path, text).icon ?? null };
    const edited = editIcon(text, set === undefined ? { clear: true } : { set });
    if (edited.text !== text)
      writer.write({
        path,
        content: edited.text,
        expected: sha256(bytes),
        author: AUTHOR,
        reason: set === undefined ? "Removed the icon" : "Set the icon",
      });
    return { path, icon: edited.icon ?? null };
  },
  format: (o) => o.icon ?? "No icon.",
});

export const ICON_COMMANDS = [noteIcon];
