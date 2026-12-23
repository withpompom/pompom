// What a code block holds (docs/code-language-guess-plan.md, section 7): the same guess the
// editor's chip offers, for the terminal and outside programs. It reads no note and writes nothing.
import { z } from "zod";
import { guessCode } from "../markdown/code-guess.ts";
import { defineCommand } from "./registry.ts";

export const codeGuess = defineCommand({
  name: "code guess",
  noNoteData: true,
  feature: "code-and-pictures",
  summary: "Say what a code block holds, when that is near certain: a diagram, JSON, a script",
  input: z.object({
    text: z
      .string()
      .describe('The block\'s lines of code, without its fences ("-" reads them from input)'),
  }),
  output: z.object({
    /** The word to write after the fence, or nothing when no guess is near certain. */
    word: z.string().optional(),
    name: z.string().optional(),
    by: z.enum(["mermaid", "json", "shebang", "php", "html"]).optional(),
  }),
  positional: ["text"],
  effects: { vault: "none", cache: "none" },
  forAgents: "use",
  clients: ["cli", "browser"],
  guest: "read",
  needsVault: false,
  run(_ctx, { text }) {
    return guessCode(text) ?? {};
  },
  format: (o) => (o.word ? `${o.name} (write \`${o.word}\` after the fence)` : "No guess."),
});

export const CODE_COMMANDS = [codeGuess];
