// A note's aliases (8 October 2026): add or remove one in place, as the title is edited, and
// hear when it is already another note's name or alias. Only the `aliases` property changes.
import { z } from "zod";
import { checkAlias, editAliases } from "../files/aliases.ts";
import { sha256 } from "../write/records.ts";
import type { Context } from "./context.ts";
import { AUTHOR, fileFor, WRITE } from "./file-commands.ts";
import { CommandError, defineCommand } from "./registry.ts";

/** Other notes a name already reaches, by their title or one of their aliases. */
function othersCalled(ctx: Context, name: string, path: string): string[] {
  const r = ctx.index().resolver().resolveTarget(name, "", false);
  return r.status === "ok" && r.to && r.to !== path ? [r.to] : [];
}

export const noteAlias = defineCommand({
  name: "note alias",
  summary: "Add or remove one of a note's aliases (other names that link to it)",
  input: z.object({
    note: z.string().min(1).describe("A note's title, alias or path"),
    add: z.string().optional().describe("An alias to add"),
    remove: z.string().optional().describe("An alias to remove"),
  }),
  output: z.object({
    path: z.string(),
    aliases: z.array(z.string()),
    /** Notes the added alias already reaches by their own name or alias. */
    clashes: z.array(z.string()),
  }),
  positional: ["note"],
  effects: WRITE,
  forAgents: "ask",
  clients: ["cli", "browser"],
  needsVault: true,
  run(ctx, { note, add, remove }) {
    if ((add === undefined) === (remove === undefined))
      throw new CommandError("usage", "Give one alias to add, or one to remove.");
    const path = fileFor(ctx, note);
    const w = ctx.writer();
    const bytes = w.read(path);
    if (!bytes) throw new CommandError("not_found", `No note called "${note}".`);
    const change = add !== undefined ? { add: checkAlias(add) } : { remove: remove as string };
    const r = editAliases(bytes.toString("utf8"), change);
    const clashes = add !== undefined ? othersCalled(ctx, checkAlias(add), path) : [];
    if (r.text !== bytes.toString("utf8"))
      w.write({
        path,
        content: r.text,
        expected: sha256(bytes),
        author: AUTHOR,
        reason: add !== undefined ? "Added an alias" : "Removed an alias",
      });
    return { path, aliases: r.aliases, clashes };
  },
  format: (o) =>
    [
      o.aliases.length ? `Also called: ${o.aliases.join(", ")}` : "No aliases.",
      ...o.clashes.map((c) => `Already the name or an alias of ${c}.`),
    ].join("\n"),
});

export const ALIAS_COMMANDS = [noteAlias];
