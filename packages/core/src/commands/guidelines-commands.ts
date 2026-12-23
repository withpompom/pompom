import { z } from "zod";
import { GUIDELINES_PATH, guidelinesAtTop } from "../vault/guidelines.ts";
import { PathError } from "../vault/paths.ts";
import { noteId } from "../vault/settings.ts";
import { WriteConflict } from "../write/writer.ts";
import { AUTHOR, WRITE } from "./file-commands.ts";
import { GUIDELINES } from "./init.ts";
import { CommandError, defineCommand } from "./registry.ts";

const THERE = "Your Guidelines note is back.";
const exists = (ctx: { vault(): { root: string } }) => guidelinesAtTop(ctx.vault().root) !== "none";

/**
 * Make the AGENTS note again when it is missing (agent guidelines plan, section 6): the starter text
 * a new vault gets, as one change with one undo. Never overwrites: refused when the note is there,
 * or another spelling is, since Pompom never makes a second one. For the user only: not a guest
 * command, so an agent over MCP cannot call it.
 */
export const guidelinesMake = defineCommand({
  name: "guidelines make",
  summary: "Make the AGENTS note again, with the text a new vault starts with, when it is missing",
  input: z.object({}),
  output: z.object({ path: z.string(), change: z.number(), durable: z.boolean() }),
  effects: WRITE,
  forAgents: "ask",
  clients: ["cli", "browser"],
  needsVault: true,
  run(ctx) {
    const top = guidelinesAtTop(ctx.vault().root);
    if (top === "here") throw new CommandError("conflict", THERE, { path: GUIDELINES_PATH });
    if (top !== "none")
      throw new CommandError(
        "conflict",
        `Your Guidelines note is named ${top.spelled}. Rename it to AGENTS.md instead.`,
        { path: top.spelled },
      );
    try {
      // One change, so one undo takes it away again; a create is never made over a file that
      // appeared since the look.
      const { id, durable } = ctx.writer().change({
        kind: "guidelines make",
        author: AUTHOR,
        reason: "Made the AGENTS note again",
        ops: [
          {
            op: "create",
            path: GUIDELINES_PATH,
            content: `---\nid: ${noteId()}\ncreated_by: pompom\n---\n\n${GUIDELINES}`,
          },
        ],
      });
      return { path: GUIDELINES_PATH, change: id, durable };
    } catch (error) {
      if (error instanceof WriteConflict || error instanceof PathError || exists(ctx))
        throw new CommandError("conflict", THERE, { path: GUIDELINES_PATH });
      throw error;
    }
  },
  format: () => "Made the AGENTS note again, with the text a new vault starts with.",
});

export const GUIDELINES_COMMANDS = [guidelinesMake];
