// `pompom context` (step 17): a bundle of passages about a topic, for another AI tool, each labelled
// with whose words it is. From the terminal only for now: outside clients (step 14) and MCP (Phase
// 4) reuse it with their own grants. Private notes are left out unless the terminal may see them.
import { z } from "zod";
import { type Bundle, bundleText, contextBundle } from "../models/context.ts";
import { BoundaryError } from "../privacy/boundary.ts";
import { readSettings } from "../vault/settings.ts";
import type { Context } from "./context.ts";
import { asCommandError } from "./provider-commands.ts";
import { CommandError, defineCommand, PlainError } from "./registry.ts";

/** A bundle held for a moment says why in fixed text, which names no note: safe for every caller. */
function failed(error: unknown): unknown {
  if (error instanceof BoundaryError && error.reason === "held")
    return new PlainError("conflict", error.message);
  return asCommandError(error);
}

const passage = z.object({
  n: z.number(),
  from: z.enum(["yours", "agent", "outside"]),
  agent: z.string().optional(),
  untrusted: z.boolean(),
  inferred: z.boolean(),
  note: z.string(),
  title: z.string(),
  heading: z.string(),
  link: z.string(),
  text: z.string(),
  /** Words on a PDF's page (with the page) or read from a picture, not a note's. */
  kind: z.enum(["pdf", "picture"]).optional(),
  page: z.number().int().positive().optional(),
});

export const contextCommand = defineCommand({
  name: "context",
  summary:
    "A bundle of passages about a topic, for another AI tool (private notes left out unless the terminal may see them)",
  input: z.object({
    topic: z.string().min(1).max(500).describe("What the bundle is about"),
    maxChars: z
      .number()
      .int()
      .min(500)
      .max(200_000)
      .default(12_000)
      .describe("The bundle's size as printed, in characters"),
    max: z.number().int().min(1).max(100).default(20).describe("At most this many passages"),
  }),
  output: z.object({
    topic: z.string(),
    marker: z.string(),
    passages: z.array(passage),
    notes: z.number(),
    chars: z.number(),
  }),
  positional: ["topic"],
  effects: { vault: "read", cache: "read" },
  forAgents: "use",
  clients: ["cli"],
  guest: "read",
  needsVault: true,
  // The terminal holding the grant, or an outside client; the boundary reads the grant or the
  // client's record again itself.
  async run(ctx: Context, input) {
    const guest = ctx.options.client === "guest" ? ctx.options.guest?.id : undefined;
    if (ctx.options.client === "guest" && !guest)
      throw new PlainError("refused", "Only an approved client runs this.");
    try {
      const b = await contextBundle({
        ...input,
        vault: ctx.vault(),
        index: ctx.index(),
        vaultId: readSettings(ctx.vault()).settings.id as string,
        granted: true,
        ...(guest ? { client: guest } : {}),
      });
      ctx.beforeWrite.push(b.check);
      return b;
    } catch (error) {
      throw failed(error);
    }
  },
  async scoped(sctx, input) {
    if (!sctx.bundle || !sctx.beforeWrite)
      throw new CommandError("refused", "Bundles are not available here.");
    try {
      const b = await sctx.bundle(input);
      sctx.beforeWrite(b.check);
      return b;
    } catch (error) {
      throw failed(error);
    }
  },
  format: (o) => bundleText(o as Bundle),
});

export const CONTEXT_COMMANDS = [contextCommand];
