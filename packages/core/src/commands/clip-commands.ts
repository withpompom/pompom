// Clip this page on the capture queue (docs/capture-step2-plan.md part F; docs/preview-additions-plan.md,
// section 2 and appendix A): `capture clip <url>` fetches, reads and stages a page as a capture of
// kind `clip`, has it checked, and prints its card; it is kept with `capture keep` and let go with
// `capture let-go`. `clip`, `clip keep` and `clip let-go` stay as names for them, with the options
// and output they had. For the terminal and the user's own screens only, never a guest or an MCP client;
// with no server running, the CLI does each in its own process against the same queue and claims
// (rule 4). Behind the piece `clipper`, so Clip this page does not change with the `capture` switch.
import { z } from "zod";
import { checkCapture } from "../capture/check.ts";
import { type ClipCard, clipCard, clipPage } from "../capture/clip.ts";
import { MOVED_FROM, moveOldClips } from "../capture/clip-legacy.ts";
import { keepCapture } from "../capture/keep.ts";
import { clearForAll, letGo, markSeen } from "../capture/lifecycle.ts";
import { type CaptureQueue, ID, type Row } from "../capture/queue.ts";
import { readGrant } from "../privacy/grants.ts";
import { checkSoon, vaultFor, writable } from "./capture-commands.ts";
import type { Context } from "./context.ts";
import { AUTHOR } from "./file-commands.ts";
import { CommandError, defineCommand } from "./registry.ts";

const PIECE = "clipper" as const;

/** The queue is outside the vault and the cache; the old table, moved from, is in the cache. */
const EFFECTS = { vault: "read", cache: "read", queue: "write" } as const;

/** How long the card waits for a check another holder took. */
const WAIT_MS = 130_000;

const card = z.object({
  id: z.string(),
  title: z.string(),
  url: z.string(),
  finalUrl: z.string(),
  privateDefault: z.boolean(),
  reasons: z.array(z.string()),
  read: z.enum(["full", "part"]),
  words: z.number(),
  excerpt: z.string(),
  pictures: z.number(),
  picturesNotFetched: z.number(),
});

/**
 * The queue opened to write, with what a stop left finished, and the clips staged before the
 * queue moved into it (each checked, by the server's checker or here).
 */
async function clipQueue(ctx: Context): Promise<CaptureQueue> {
  const { queue, recheck } = writable(ctx, vaultFor(ctx));
  try {
    const moved = moveOldClips(ctx.cacheDir(), queue, ctx.writer());
    for (const id of new Set([...recheck, ...moved])) await checkSoon(ctx, queue, id);
    return queue;
  } catch (e) {
    queue.close();
    throw e;
  }
}

/** The terminal without the Private grant: it acts only on its own clips and on clear ones. */
const scopedOf = (ctx: Context) =>
  (ctx.options.client ?? "cli") === "cli" && !readGrant(vaultFor(ctx), "cli").granted;

const NOT_WAITING = "That clip is not waiting.";
/** What the scoped terminal may act on: its own clips, and clear ones. */
const theTerminals = {
  ok: (row: Row) => row.clipped_by === "terminal" || clearForAll(row),
  refusal: NOT_WAITING,
};

/**
 * A clip's row, refused for any other capture: these names act on clips only. For the scoped
 * terminal, a clip made in Pompom's own page that it may not see is no clip at all (Hunt P).
 */
function clipRow(queue: CaptureQueue, id: string, scoped = false) {
  // An id the old table printed, before its clip moved into the queue.
  const moved = /^[0-9a-f]{16}$/.test(id) ? queue.receipt(MOVED_FROM, id) : undefined;
  const row = queue.get(moved?.state === "published" ? moved.capture : id) ?? queue.get(id);
  if (
    row?.kind !== "clip" ||
    row.state === "staged" ||
    row.state === "purging" ||
    (scoped && !theTerminals.ok(row))
  )
    throw new CommandError("not_found", NOT_WAITING);
  return row;
}

/** Checks a staged clip here, now, so its card can say whether it looks private. */
async function checked(queue: CaptureQueue, id: string): Promise<ClipCard> {
  const row = await settled(queue, id);
  // Seen: its card is shown now, so it goes after seven days if no answer is given.
  markSeen(queue, [row.id]);
  return clipCard(queue, row);
}

/** A clip once its check has landed: checked here, or by whoever holds it. */
async function settled(queue: CaptureQueue, id: string, scoped = false) {
  const until = Date.now() + WAIT_MS;
  let row = clipRow(queue, id, scoped);
  // Checked here; if another holder has it (the server's hourly round), its answer when it
  // lands, or here again once its claim is free (a holder that gave up after an error).
  while (row.state === "checking" && Date.now() < until) {
    await checkCapture(queue, id);
    // Asked again each time: a clip the scoped terminal may act on may not stay so.
    row = clipRow(queue, id, scoped);
    if (row.state === "checking") await new Promise((r) => setTimeout(r, 100));
  }
  if (row.state === "checking")
    throw new CommandError("conflict", "This clip is still being checked.");
  return row;
}

/** `capture clip` and its name `clip`: the same command under each. */
function clipDefinition(name: "capture clip" | "clip") {
  return defineCommand({
    name,
    feature: PIECE,
    summary: "Fetch a web page, read its article and show what it would keep",
    input: z.object({ url: z.string().min(1).max(4096).describe("The page's address") }),
    output: card,
    positional: ["url"],
    effects: EFFECTS,
    forAgents: "ask",
    clients: ["cli", "browser"],
    // A web page fetched now, never a note's words: the terminal without a grant clips too.
    noNoteData: true,
    needsVault: true,
    async run(ctx, { url }) {
      const queue = await clipQueue(ctx);
      try {
        const id = await clipPage(queue, url, {
          log: { dir: ctx.cacheDir(), kind: "clip" },
          // The terminal's own clip: it saw the card, so it may keep or let go what it made.
          ...((ctx.options.client ?? "cli") === "cli" ? { clippedBy: "terminal" as const } : {}),
        });
        return await checked(queue, id);
      } finally {
        queue.close();
      }
    },
    format: (c) =>
      [
        c.title,
        c.url,
        c.read === "part" ? "Only part of this page could be read." : "",
        c.privateDefault ? `Saved as private: ${c.reasons.join("; ")}.` : "",
        "",
        c.excerpt,
        "",
        `pompom clip keep ${c.id}${c.privateDefault ? "" : " [--private]"}   ·   pompom clip let-go ${c.id}`,
      ]
        .filter((l, i, all) => l !== "" || (i > 0 && all[i - 1] !== ""))
        .join("\n"),
  });
}

export const captureClip = clipDefinition("capture clip");
export const clipCommand = clipDefinition("clip");

export const clipKeep = defineCommand({
  name: "clip keep",
  feature: PIECE,
  summary: "Keep a clipped page as a note, with its pictures",
  input: z.object({
    id: z.string().regex(ID).describe("The clip's id, as clip printed it"),
    private: z
      .boolean()
      .optional()
      .describe("Save it in Private (a clip that looks private is anyway)"),
    public: z.boolean().optional().describe("Keep it outside Private though it looked private"),
    fullAddress: z.boolean().optional().describe("Keep the address with its query and fragment"),
  }),
  output: z.object({ path: z.string(), private: z.boolean() }),
  positional: ["id"],
  effects: { vault: "write", cache: "read", queue: "write" },
  forAgents: "ask",
  clients: ["cli", "browser"],
  // A web page fetched now, never a note's words: the terminal without a grant clips too. Only a
  // clip is kept by this name, never a capture that came another way.
  noNoteData: true,
  byGrant: true,
  needsVault: true,
  async run(ctx, input) {
    const queue = await clipQueue(ctx);
    try {
      // A clip just moved from the old table may still be in its check (the server's checker).
      const scoped = scopedOf(ctx);
      const row = await settled(queue, clipRow(queue, input.id, scoped).id, scoped);
      // "It is public", said for the clip as it is now, then Keep (capture public, then keep).
      if (input.public && !input.private && row.privacy !== "clear")
        queue.makePublic(row.id, row.revision);
      const kept = keepCapture(queue, ctx.vault(), ctx.writer(), row.id, {
        to: input.private ? { to: "private" } : { to: "inbox" },
        author: AUTHOR,
        ...(input.fullAddress ? { fullAddress: true } : {}),
        ...(ctx.now !== undefined ? { now: ctx.now } : {}),
        // Judged again on the row as claimed: it may have changed since (Codex).
        ...(scoped ? { allows: theTerminals } : {}),
      });
      return { path: kept.path, private: kept.private };
    } finally {
      queue.close();
    }
  },
  format: (o) => `Saved as ${o.path}${o.private ? " (private)" : ""}`,
});

export const clipLetGo = defineCommand({
  name: "clip let-go",
  feature: PIECE,
  summary:
    "Let a clipped page go, keeping none of its text; its site stays in the Call log for about three months, until cleared",
  input: z.object({ id: z.string().regex(ID).describe("The clip's id") }),
  output: z.object({ done: z.boolean() }),
  positional: ["id"],
  effects: EFFECTS,
  forAgents: "ask",
  clients: ["cli", "browser"],
  // A web page fetched now, never a note's words: the terminal without a grant clips too.
  noNoteData: true,
  byGrant: true,
  needsVault: true,
  async run(ctx, { id }) {
    const queue = await clipQueue(ctx);
    try {
      const scoped = scopedOf(ctx);
      const row = clipRow(queue, id, scoped);
      letGo(queue, row.id, ctx.now ?? Date.now(), scoped ? { allows: theTerminals } : {});
      return { done: true };
    } finally {
      queue.close();
    }
  },
  format: () => "Discarded. You can restore it for a day with pompom capture put-back.",
});

export const CLIP_COMMANDS = [captureClip, clipCommand, clipKeep, clipLetGo];
