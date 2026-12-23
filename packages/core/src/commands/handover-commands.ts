// `pompom handover` and `handover check` (docs/chatbot-bridge-plan.md, 4.1 and 5): Copy for another
// AI. For the owner only, from Pompom's own screen or the terminal; no outside client or MCP tool,
// since guests have `context`. The browser gets a receipt and checks it with `handover check` at the
// moment of copying; the terminal checks in the same step it prints. Behind the `chatbot-bridge`
// switch.
import { z } from "zod";
import {
  buildHandover,
  checkReceipt,
  HANDOVER_SIZES,
  type Handover,
  type HandoverMode,
  type HandoverRequest,
} from "../models/handover.ts";
import { BoundaryError } from "../privacy/boundary.ts";
import { visible } from "../privacy/bundle-format.ts";
import { ownerOf } from "./ask-commands.ts";
import type { Context } from "./context.ts";
import { isPagePath } from "./links-command.ts";
import { asCommandError } from "./provider-commands.ts";
import { CommandError, defineCommand, PlainError } from "./registry.ts";

/** A boundary that held for a moment says so in fixed words, naming no note. */
function failed(error: unknown): unknown {
  if (error instanceof BoundaryError)
    return new PlainError(error.reason === "held" ? "conflict" : "refused", error.message);
  return asCommandError(error);
}

const SELECTION = /^(.+)#(\d+)-(\d+)$/;

const input = z.object({
  note: z
    .string()
    .min(1)
    .max(1000)
    .optional()
    .describe("Start from this note: its path, or in the terminal its name"),
  selection: z
    .string()
    .min(1)
    .max(1100)
    .regex(SELECTION, "A selection is <path>#<from>-<to>")
    .optional()
    .describe("Start from a passage: <path>#<from>-<to>, offsets into the note's text"),
  selected: z
    .string()
    .max(4_000_000)
    .optional()
    .describe("The passage as shown, so a note changed since is refused"),
  topic: z.string().min(1).max(500).optional().describe("Start from what the notes say about this"),
  ask: z
    .string()
    .min(1)
    .max(40)
    .optional()
    .describe("Start from a conversation with Claude (Pompom's own screen only)"),
  size: z
    .number()
    .int()
    .refine((n) => (HANDOVER_SIZES as readonly number[]).includes(n), {
      message: `The size is one of ${HANDOVER_SIZES.join(", ")}`,
    })
    .default(12_000)
    .describe(`The size in characters: ${HANDOVER_SIZES.join(", ")}`),
  goal: z.string().max(2000).default("").describe("What you want next, as your words, first"),
});

const output = z.object({
  text: z.string(),
  chars: z.number(),
  size: z.number(),
  private: z.boolean(),
  name: z.string(),
  leftOut: z.object({
    private: z.number().optional(),
    cut: z.number(),
    alone: z.number().optional(),
    turns: z.array(z.number()).optional(),
  }),
  receipt: z.string().optional(),
});

/** The command's input as the handover takes it. */
function requestOf(i: z.infer<typeof input>): HandoverRequest {
  const sel = i.selection ? SELECTION.exec(i.selection) : null;
  return {
    ...(i.note !== undefined ? { note: i.note } : {}),
    ...(sel
      ? {
          selection: {
            path: sel[1] as string,
            from: Number(sel[2]),
            to: Number(sel[3]),
            ...(i.selected !== undefined ? { selected: i.selected } : {}),
          },
        }
      : {}),
    ...(i.topic !== undefined ? { topic: i.topic } : {}),
    ...(i.ask !== undefined ? { ask: i.ask } : {}),
    size: i.size,
    goal: i.goal,
  };
}

const PRIVATE_LINE = "This note is private. What you paste may be kept by that chatbot.";
const n = (x: number) => x.toLocaleString("en-GB");

export const handoverCommand = defineCommand({
  name: "handover",
  summary:
    "Copy for another AI: a note, a passage, a topic or a conversation with Claude as text to paste into another chatbot, each part labelled",
  input,
  output,
  effects: { vault: "read", cache: "read" },
  forAgents: "ask",
  clients: ["cli", "browser"],
  needsVault: true,
  feature: "chatbot-bridge",
  // The browser, or the terminal holding the grant (the terminal without it runs `scoped`).
  async run(ctx: Context, i) {
    const client = ctx.options.client ?? "cli";
    if (client !== "cli" && client !== "browser")
      throw new PlainError("refused", "Only Pompom's own screen or the terminal runs this.");
    const mode: HandoverMode = client === "browser" ? "browser" : "granted";
    try {
      const h = await buildHandover(
        {
          vault: ctx.vault(),
          index: ctx.index(),
          mode,
          now: ctx.now,
          findNote: (name) => findNote(ctx, name),
          threads: {
            threads: ctx.writer().records.threads,
            owner: ownerOf(ctx),
            vault: ctx.vault(),
            index: ctx.index(),
            writer: ctx.writer(),
            now: ctx.now,
          },
        },
        requestOf(i),
      );
      if (mode === "granted") ctx.beforeWrite.push(h.check);
      const { check: _check, ...out } = h;
      return out;
    } catch (error) {
      throw failed(error);
    }
  },
  async scoped(sctx, i) {
    if (!sctx.handover || !sctx.beforeWrite)
      throw new CommandError("refused", "Copy for another AI is not available here.");
    try {
      const h = await sctx.handover(requestOf(i));
      sctx.beforeWrite(h.check);
      const { check: _check, ...out } = h;
      return out;
    } catch (error) {
      throw failed(error);
    }
  },
  format: (o) => o.text,
  notice: (o) => {
    const h = o as Handover;
    return [
      ...(h.private ? [PRIVATE_LINE] : []),
      ...(h.leftOut.private
        ? [`Left out: ${h.leftOut.private} private passage${h.leftOut.private === 1 ? "" : "s"}.`]
        : []),
      ...(h.leftOut.alone ? [`What you chose alone is ${n(h.leftOut.alone)} characters.`] : []),
      ...(h.leftOut.cut
        ? [`Cut to fit: ${h.leftOut.cut} passage${h.leftOut.cut === 1 ? "" : "s"}.`]
        : []),
    ].join("\n");
  },
});

/**
 * The terminal holding the grant finds a note by its path or its name, as Pompom resolves names. A
 * page gives the path of the note it shows, and that note alone is meant: made this moment, or gone,
 * it is not in the index, and a private note of the same name was copied in its place (13 December
 * 2026). It is read from its file, or is no such note.
 */
function findNote(ctx: Context, name: string): string {
  // Before the index is asked: it would take `Memo.md.md` for a `Memo.md` that is not in it.
  if (isPagePath(ctx, name)) return name;
  const index = ctx.index();
  const exact = index.db
    .prepare("select path from notes where path = ? or path = ?")
    .get(name, `${name}.md`) as { path: string } | undefined;
  if (exact) return exact.path;
  const r = index.resolver().resolveTarget(name, "", false);
  if (r.status === "ok" && r.to) return r.to;
  throw new PlainError("not_found", `No note called "${visible(name)}".`);
}

export const handoverCheckCommand = defineCommand({
  name: "handover check",
  summary:
    "Check a handover at the moment of copying: the same text, and nothing it drew on changed",
  input: z.object({
    receipt: z.string().min(1).max(64).describe("The receipt the handover gave"),
    text: z.string().max(4_000_000).describe("The text about to be copied"),
  }),
  output: z.object({ ok: z.literal(true) }),
  effects: { vault: "read", cache: "read" },
  clients: ["browser"],
  needsVault: true,
  feature: "chatbot-bridge",
  run(ctx: Context, i) {
    try {
      checkReceipt(
        {
          vault: ctx.vault(),
          index: ctx.index(),
          threads: {
            threads: ctx.writer().records.threads,
            owner: ownerOf(ctx),
            vault: ctx.vault(),
            index: ctx.index(),
            writer: ctx.writer(),
            now: ctx.now,
          },
        },
        i.receipt,
        i.text,
      );
      return { ok: true as const };
    } catch (error) {
      throw failed(error);
    }
  },
  format: () => "Nothing changed.",
});

export const HANDOVER_COMMANDS = [handoverCommand, handoverCheckCommand];
