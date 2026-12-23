// `pompom pdf read-pending` (docs/capture-step4-1b-plan.md, section 3): read the vault's PDFs into
// the PDF text store and their text into the index, from the terminal with no server running
// (rule 4). A running server reads them itself in the background and is the index's one writer,
// so the command then refuses, as `pompom index` does. Run only when asked, never by itself.
import { join } from "node:path";
import { z } from "zod";
import { PDF_READER_VERSION } from "../capture/pdf/pdf-capture.ts";
import { MOST_PDF_BYTES, pdfJobStep, readPdfsAgain, textVersion } from "../capture/pdf/pdf-job.ts";
import { PdfStore } from "../capture/pdf/pdf-store.ts";
import { queueRoot } from "../capture/place.ts";
import type { PictureReading } from "../capture/read/picture-capture.ts";
import { MOST_PICTURE_BYTES, PICTURE_TEXT_VERSION } from "../capture/read/picture-job.ts";
import { MOST_OUTLINE_WORDS, pictureOutline } from "../capture/read/picture-lines.ts";
import { pictureReading } from "../capture/read/picture-reader.ts";
import { freshlyPublic } from "../files/pin-writes.ts";
import { readGrant } from "../privacy/grants.ts";
import { SearchIndex } from "../search/store.ts";
import { vaultFor } from "./capture-commands.ts";
import type { Context } from "./context.ts";
import { CommandError, defineCommand } from "./registry.ts";
import { recordedServer } from "./server-file.ts";

/** Where the job's snapshots of PDFs are made, inside the cache, removed after each reading. */
export const PDF_SNAPSHOTS = "pdf-snapshots";

export const pdfReadPending = defineCommand({
  name: "pdf read-pending",
  noNoteData: true,
  summary: "Read the vault's PDFs and pictures, so search finds their words",
  input: z.object({}),
  // No counts or paths: they would say how many private PDFs there are.
  output: z.object({ seconds: z.number(), done: z.boolean() }),
  effects: { vault: "read", cache: "write" },
  forAgents: "ask",
  clients: ["cli"],
  local: true,
  needsVault: true,
  async run(ctx) {
    const dir = ctx.cacheDir();
    if (recordedServer(dir))
      throw new CommandError(
        "refused",
        "The server is running for this vault and reads its PDFs itself. Stop it to read them here.",
      );
    const started = Date.now();
    const index = new SearchIndex(ctx.vault(), dir);
    const store = PdfStore.open(dir);
    try {
      index.sync();
      const skip = new Set<string>();
      const refused = new Map<string, string>();
      const pictures = picturesFor(ctx);
      let said = false;
      for (;;) {
        const left = await pdfJobStep({
          index,
          store,
          vaultRoot: ctx.vault().root,
          tmp: join(dir, PDF_SNAPSHOTS),
          skip,
          refused,
          pictures,
        });
        if (!left) break;
        if (!said)
          ctx.progress(pictures?.stageBytes ? "Reading PDFs and pictures…" : "Reading PDFs…");
        said = true;
      }
      return { seconds: Math.round((Date.now() - started) / 10) / 100, done: skip.size === 0 };
    } finally {
      store.close();
      index.close();
    }
  },
  format: (o) =>
    o.done
      ? `Every PDF and picture is read (${o.seconds} s).`
      : `Some files changed while they were read, or another Pompom is reading them; run it again later (${o.seconds} s).`,
});

/**
 * Pompom Read for this vault's scanned PDF pages, staged under its capture queue (the one folder
 * Read may read); none where it cannot read, or for a vault Pompom has not opened yet.
 */
function picturesFor(ctx: Context): PictureReading | null {
  try {
    return pictureReading(queueRoot(vaultFor(ctx)));
  } catch {
    return null;
  }
}

/**
 * Whether this asker may learn of private PDFs: Pompom's own screens, or the terminal with the
 * Private grant (as capture's commands judge it).
 */
function seesPrivate(ctx: Context): boolean {
  if ((ctx.options.client ?? "cli") !== "cli") return true;
  try {
    return readGrant(vaultFor(ctx), "cli").granted;
  } catch {
    // A vault Pompom has not opened yet has no grant.
    return false;
  }
}

export const pdfStatus = defineCommand({
  name: "pdf status",
  noNoteData: true,
  // Its answer, or what it does, depends on the terminal's Private grant (seesPrivate): one
  // granted or revoked while it ran is told nothing (Codex review of merge 1b, finding 4).
  byGrant: true,
  summary: "How many PDFs and pictures are still to be read for search",
  input: z.object({}),
  // A count only, and for the terminal without the grant only the PDFs it may see.
  output: z.object({ left: z.number(), reading: z.boolean() }),
  effects: { vault: "read", cache: "write" },
  forAgents: "ask",
  clients: ["cli"],
  needsVault: true,
  async run(ctx) {
    const sees = seesPrivate(ctx);
    const job = ctx.options.pdfJob;
    if (job && sees) {
      const p = job.progress();
      const left = p ? p.left : 0;
      return { left, reading: left > 0 };
    }
    // The terminal without the grant: counted now from the PDFs public now, never from the job's
    // last step, whose split by privacy can be from before a PDF became private (Codex review of
    // merge 1b, finding 3).
    const store = PdfStore.open(ctx.cacheDir());
    try {
      const reads = !!picturesFor(ctx)?.stageBytes;
      const index = ctx.index();
      const wanting = [
        ...index
          .pdfsWanting(textVersion(PDF_READER_VERSION, reads), store.epoch)
          .filter((p) => p.size <= MOST_PDF_BYTES),
        // The vault's pictures too, where Pompom Read reads them (capture step 5, merge 2).
        ...(reads
          ? index
              .picturesWanting(PICTURE_TEXT_VERSION, store.epoch)
              .filter((p) => p.size <= MOST_PICTURE_BYTES)
          : []),
      ].filter((p) => sees || freshlyPublic(index, ctx.vault(), p.path, { leaving: true }));
      const running = job ? job.progress() !== undefined : false;
      return { left: wanting.length, reading: running && wanting.length > 0 };
    } finally {
      store.close();
    }
  },
  format: (o) =>
    o.left === 0
      ? "Every PDF and picture Pompom reads here is read for search."
      : `${o.left} file${o.left === 1 ? "" : "s"} (PDFs and pictures) still to be read for search${o.reading ? "" : " (run pompom pdf read-pending, or start Pompom)"}.`,
});

export const pdfReadAgain = defineCommand({
  name: "pdf read-again",
  noNoteData: true,
  // Its answer, or what it does, depends on the terminal's Private grant (seesPrivate): one
  // granted or revoked while it ran is told nothing (Codex review of merge 1b, finding 4).
  byGrant: true,
  summary: "Read a PDF again, or every PDF whose reading failed",
  input: z.object({ path: z.string().optional() }),
  output: z.object({ done: z.boolean() }),
  effects: { vault: "read", cache: "read", pdfStore: "write" },
  forAgents: "ask",
  clients: ["cli", "browser"],
  needsVault: true,
  async run(ctx, input) {
    let path: string | undefined;
    if (input.path !== undefined) {
      // Through the vault's path policy first: a path outside it is refused, never looked up.
      ctx.vault().resolve(input.path);
      path = input.path.replace(/^\.\//, "");
    }
    // A private PDF is the same as no PDF to the terminal without the grant.
    const none = () => new CommandError("not_found", "No PDF there has been read yet.");
    if (
      path !== undefined &&
      !seesPrivate(ctx) &&
      !freshlyPublic(ctx.index(), ctx.vault(), path, { leaving: true })
    )
      throw none();
    if (!(await readAgain(ctx, path)) && path !== undefined) throw none();
    return { done: true };
  },
  format: () => "It will be read again.",
});

/** One PDF read again, or with no path everything whose reading failed. False when nothing was. */
async function readAgain(ctx: Context, path?: string): Promise<boolean> {
  const job = ctx.options.pdfJob;
  if (job) return job.readAgain(path);
  const dir = ctx.cacheDir();
  if (recordedServer(dir))
    throw new CommandError(
      "refused",
      "The server is running for this vault and reads its PDFs itself. Stop it to do this here.",
    );
  const index = new SearchIndex(ctx.vault(), dir);
  const store = PdfStore.open(dir);
  try {
    return await readPdfsAgain(index, store, path);
  } finally {
    store.close();
    index.close();
  }
}

/** Everything whose reading failed is read again: what a reader that was not well left behind. */
export const readFailedAgain = (ctx: Context): Promise<boolean> => readAgain(ctx);

/**
 * Where a search's words sit in a picture (docs/capture-step5-plan.md, part B item 3): the boxes
 * of the lines that hold them, for the outline Pompom's screens draw over the picture when a
 * search hit opens it. A terminal without the Private grant gets them only for a picture it may
 * see.
 */
export const pictureOutlineCommand = defineCommand({
  name: "picture outline",
  summary: "Where words found by search sit in a picture, as boxes over it",
  input: z.object({
    path: z.string().min(1).describe("The picture's path in the vault"),
    words: z
      .array(z.string().max(200))
      .max(MOST_OUTLINE_WORDS)
      .default([])
      .describe("The words to find"),
  }),
  output: z.object({
    /** Each line's box as fractions of the picture: left, top, width, height. */
    boxes: z.array(z.tuple([z.number(), z.number(), z.number(), z.number()])),
  }),
  positional: ["path"],
  effects: { vault: "read", cache: "read" },
  forAgents: "use",
  clients: ["cli", "browser"],
  needsVault: true,
  run(ctx, { path, words }) {
    return { boxes: pictureOutline(ctx.index(), ctx.vault(), path, words) };
  },
  async scoped({ scope, settle }, { path, words }) {
    await settle?.();
    return { boxes: scope.pictureOutline(path, words) };
  },
  format: (o) =>
    o.boxes.length === 0
      ? "None of the words is in a line read from the picture."
      : o.boxes.map((b) => b.map((n) => n.toFixed(3)).join(" ")).join("\n"),
});

export const PDF_COMMANDS = [pictureOutlineCommand, pdfReadPending, pdfStatus, pdfReadAgain];
