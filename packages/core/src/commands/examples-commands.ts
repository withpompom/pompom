// `examples remove` (docs/examples-day0-plan.md, option 3a, step 3): the person's own command, in
// the terminal and on Pompom's own pages only. No outside client may run it (it has no `guest`
// scope, so it is no MCP tool and no guest route), since it removes files. What it says holds only
// `Examples/` paths and why each was kept, never a word of a note or the notes that link them.
import { existsSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { EXAMPLES_FOLDER, shippedList } from "../examples/bundle.ts";
import { applyRemoval, planRemoval, removalWords } from "../examples/remove.ts";
import { featuresAtStart } from "../features.ts";
import { AUTHOR } from "./author.ts";
import type { Context } from "./context.ts";
import { trashChanged, WRITE } from "./file-commands.ts";
import { defineCommand, PlainError } from "./registry.ts";

const kept = z.object({
  path: z.string(),
  why: z.enum(["changed", "linked", "embedded", "pinned", "named", "not as shipped"]),
});

/** Whether Remove the examples is on for this run: its own piece, apart from the notes themselves. */
const removeOn = (ctx: Context) =>
  (ctx.options.features ?? featuresAtStart())["examples-remove"] === true;

export const examplesRemove = defineCommand({
  name: "examples remove",
  summary:
    "Move the example notes you have not changed or linked to the trash, as one change undone in one step",
  input: z.object({
    preview: z
      .boolean()
      .default(false)
      .describe("Only say what would be removed and kept; nothing is moved"),
  }),
  output: z.object({
    removed: z.array(z.string()),
    kept: z.array(kept),
    /** The change, for `change undo`; null when nothing was removed or on a preview. */
    change: z.number().nullable(),
    /** The trash's deletion, for `trash restore`. */
    deletion: z.string().nullable(),
    folderRemoved: z.boolean(),
    preview: z.boolean(),
    said: z.string(),
  }),
  effects: WRITE,
  forAgents: "ask",
  clients: ["cli", "browser"],
  needsVault: true,
  feature: "examples-remove",
  async run(ctx, { preview }) {
    // Also refused here, whatever the shells offer: a run with the piece off changes nothing.
    if (!removeOn(ctx))
      throw new PlainError(
        "refused",
        "Remove the examples is switched off (pompom features), so nothing was removed. Delete the Examples folder in Files instead.",
      );
    let list: ReturnType<typeof shippedList>;
    try {
      list = shippedList();
    } catch {
      throw new PlainError(
        "failed",
        "Pompom's list of examples cannot be read, so nothing was removed.",
      );
    }
    // The index has every change so far: a link written a moment ago keeps what it links.
    await ctx.options.settle?.();
    const w = ctx.writer();
    const deps = { index: ctx.index(), writer: w };
    const plan = planRemoval(deps, list);
    if (preview) {
      const out = { removed: plan.remove.map((e) => e.path), kept: plan.kept };
      return {
        ...out,
        change: null,
        deletion: null,
        folderRemoved: false,
        preview: true,
        said: removalWords(out, true),
      };
    }
    const r = applyRemoval({ ...deps, author: AUTHOR, now: ctx.now }, plan);
    let folderRemoved = false;
    if (r.deletion) {
      trashChanged(ctx, [r.deletion]);
      // The folder goes only when nothing is left in it (a pinned folder kept all it holds). The
      // writer's tidy never follows a link or leaves the vault.
      w.tidyFolders(r.removed);
      folderRemoved = !existsSync(join(ctx.vault().root, EXAMPLES_FOLDER));
    }
    return { ...r, folderRemoved, preview: false, said: removalWords(r) };
  },
  format: (o) =>
    [
      o.said,
      ...o.kept.map((k) => `  Kept ${k.path} (${k.why})`),
      ...(o.change !== null ? [`Undo: pompom change undo ${o.change}`] : []),
    ].join("\n"),
});

export const EXAMPLES_COMMANDS = [examplesRemove];
