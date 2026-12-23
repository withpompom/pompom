// Related notes by meaning (docs/related-notes-plan.md, section 6): up to five notes close in meaning
// to one, each with its closest passage; the model's status; getting it once; reading a vault in the
// terminal. Behind the `related-notes` piece.
//
// Privacy (rule 8): the list names and quotes private notes as backlinks do, so it is for clients
// that may see Private notes: the user's screens and a terminal with its grant. No `guest` field (never
// MCP) and no `scoped` form, so an ungranted terminal is refused with the fixed message. Status, the
// download and its removal carry no note data.

import { join } from "node:path";
import { z } from "zod";
import { featuresAtStart } from "../features.ts";
import { isDaily } from "../graph/dates.ts";
import { MeaningStore } from "../meaning/store.ts";
import { isPiecesReader, PiecesWriter, piecesReader } from "../related/from-pieces.ts";
import {
  BGE_M3,
  getModel,
  modelDir,
  modelDirOf,
  modelState,
  modelStateOf,
  removeModel,
} from "../related/model.ts";
import { textHash } from "../related/read.ts";
import { RelatedReader, readable as relatedReadable } from "../related/reader.ts";
import { findHere, type RelatedStatus, statusHere } from "../related/service.ts";
import { VectorStore } from "../related/store.ts";
import { FetchFailed } from "../update/stage.ts";
import { machineDir } from "./config.ts";
import type { Context } from "./context.ts";
import { findNote, unlinkedOf } from "./links-command.ts";
import { type Command, CommandError, defineCommand } from "./registry.ts";
import { recordedServer } from "./server-file.ts";

const PIECE = "related-notes" as const;

/** What a list leaves out before the best are taken: links either way, unlinked mentions, days. */
function skipFor(ctx: Context, note: ReturnType<typeof findNote>): string[] {
  const idx = ctx.index();
  const out = new Set<string>();
  for (const r of idx.db
    .prepare("select dest from links where src = ? and status = 'ok' and dest is not null")
    .all(note.id) as { dest: string }[])
    out.add(r.dest);
  for (const r of idx.db
    .prepare(
      "select distinct n.path from links l join notes n on n.id = l.src where l.dest = ? and l.status = 'ok'",
    )
    .all(note.path) as { path: string }[])
    out.add(r.path);
  for (const u of unlinkedOf(idx, note)) out.add(u.from);
  return [...out].filter((p) => p !== note.path);
}

const relatedOut = z.object({
  note: z.string(),
  /** ready: the list as found; thin: too few notes read to trust; unread: this note not read yet; daily: none for a day. */
  state: z.enum(["ready", "thin", "unread", "daily", "no model"]),
  related: z.array(
    z.object({
      path: z.string(),
      title: z.string(),
      /** The line its closest passage starts on, and that passage's first words. */
      line: z.number(),
      preview: z.string(),
      score: z.number(),
    }),
  ),
});

export const related = defineCommand({
  name: "related",
  summary: "Up to five notes close in meaning to one, each with its closest passage",
  input: z.object({ note: z.string().min(1).describe("A note's title, alias or path") }),
  output: relatedOut,
  positional: ["note"],
  effects: { vault: "read", cache: "read" },
  forAgents: "use",
  clients: ["cli", "browser"],
  needsVault: true,
  feature: PIECE,
  async run(ctx, { note: name }) {
    const note = findNote(ctx, name);
    // A daily note has no list: filing your days does the day's side (decision 4).
    if (isDaily(note.path)) return { note: note.path, state: "daily" as const, related: [] };
    const service = ctx.options.related;
    const skip = skipFor(ctx, note);
    const make = ctx.options.makeEmbedder;
    let text: string | undefined;
    try {
      text = service ? undefined : ctx.vault().read(note.path);
    } catch {
      text = undefined;
    }
    const found = service
      ? await service.find(note.path, skip)
      : await findHere(
          ctx.cacheDir(),
          note.path,
          skip,
          // The note's text always goes, so a changed note is never answered by its old row; only
          // reading it again here needs e5-small's file (Codex review: a vault read by search's
          // pieces may have no e5-small file at all).
          text !== undefined
            ? {
                text,
                embedder: () =>
                  make && modelState().state === "here"
                    ? make(modelDir())
                    : Promise.reject(new Error("no model here")),
              }
            : undefined,
        );
    if (
      found.state === "unread" &&
      (service?.status() ?? statusHere(ctx.cacheDir())).model !== "here"
    )
      return { note: note.path, state: "no model" as const, related: [] };
    const titles = ctx.index().db.prepare("select title, icon from notes where path = ?") as {
      get(p: string): { title: string; icon: string | null } | undefined;
    };
    return {
      note: note.path,
      state: found.state,
      related: found.related.map((r) => {
        const n = titles.get(r.path);
        return {
          path: r.path,
          icon: n?.icon ?? null,
          title: n?.title ?? r.path.replace(/^.*\//, "").replace(/\.md$/i, ""),
          line: r.line,
          preview: r.preview,
          score: Math.round(r.score * 1000) / 1000,
        };
      }),
    };
  },
  format: (o) => {
    if (o.state === "daily")
      return "A daily note has no related notes: filing your days links a day to its notes.";
    if (o.state === "no model")
      return "Related notes need a 135 MB file, once. Get it with: pompom related get";
    if (o.state === "unread")
      return "This note has not been read yet. Related notes read your notes in the background.";
    if (o.state === "thin") return "Related notes show once there are a few dozen notes.";
    if (o.related.length === 0) return "No notes close to this one yet.";
    return o.related.map((r) => `${r.title}  (line ${r.line})\n  ${r.preview}`).join("\n");
  },
});

const statusOut = z.object({
  model: z.enum(["here", "missing", "getting", "damaged"]),
  got: z.number(),
  size: z.number(),
  elsewhere: z.boolean(),
  failed: z.string().optional(),
  reading: z.boolean(),
  read: z.number(),
  total: z.number(),
  stopped: z.boolean(),
  notes: z.number(),
  unreadable: z.number(),
  /** Related waits for search by meaning to read the notes; no file of its own is needed. */
  waitsForMeaning: z.boolean().optional(),
});

const statusNow = (ctx: Context): RelatedStatus =>
  ctx.options.related?.status() ?? statusHere(ctx.cacheDir());

const MB = (n: number) => Math.round(n / 1_000_000);

export const relatedStatus = defineCommand({
  name: "related status",
  summary: "Whether related notes' model is here, its download, and how far reading has got",
  input: z.object({}),
  output: statusOut,
  effects: { vault: "none", cache: "read" },
  forAgents: "use",
  clients: ["cli", "browser"],
  needsVault: true,
  noNoteData: true,
  feature: PIECE,
  run: (ctx) => statusNow(ctx),
  format: (o) =>
    [
      o.waitsForMeaning
        ? "Related notes come once search by meaning has read your notes; no other file is needed."
        : o.model === "here"
          ? "The model is on this computer."
          : o.model === "getting"
            ? `Getting the model${o.elsewhere ? " (in another Pompom)" : ""}: ${MB(o.got)} of ${MB(o.size)} MB.`
            : o.model === "damaged"
              ? "The file for related notes is damaged. Get it again with: pompom related get"
              : `The model is not here yet. Get it (135 MB, once) with: pompom related get${o.failed ? `\nThe last try failed: ${o.failed}.` : ""}`,
      o.stopped
        ? "Reading stopped after failing twice. Start it again with: pompom related retry"
        : o.reading
          ? `Reading your notes: ${o.read} of ${o.total}.`
          : `${o.notes} notes read.`,
      ...(o.unreadable ? [`${o.unreadable} could not be read.`] : []),
    ].join("\n"),
});

export const relatedGet = defineCommand({
  name: "related get",
  summary: "Get related notes' model (135 MB, once), or stop or remove it",
  input: z.object({
    stop: z.boolean().default(false).describe("Stop a download under way"),
    remove: z.boolean().default(false).describe("Remove the model from this computer"),
  }),
  output: z.object({ done: z.enum(["getting", "got", "stopped", "removed"]) }),
  effects: { vault: "none", cache: "none" },
  forAgents: "ask",
  clients: ["cli", "browser"],
  needsVault: false,
  noNoteData: true,
  feature: PIECE,
  async run(ctx, { stop, remove }) {
    const service = ctx.options.related;
    try {
      if (stop) {
        if (service) service.stop();
        return { done: "stopped" as const };
      }
      if (remove) {
        if (service) await service.remove();
        else removeModel();
        return { done: "removed" as const };
      }
      // The server gets it in the background, its progress in `related status`; the terminal
      // without a server gets it here, saying how far it has got.
      if (service) {
        service.get();
        return { done: "getting" as const };
      }
      let said = 0;
      await getModel({
        onProgress: (got, total) => {
          const pct = Math.floor((100 * got) / total);
          if (pct >= said + 10 || got === total) {
            said = pct;
            ctx.options.progress?.(`${MB(got)} of ${MB(total)} MB`);
          }
        },
      });
      return { done: "got" as const };
    } catch (e) {
      if (e instanceof FetchFailed)
        throw new CommandError("failed", `Couldn't get the file: ${e.message}.`);
      throw e;
    }
  },
  format: (o) =>
    o.done === "getting"
      ? "Getting the file for related notes. See how far with: pompom related status"
      : o.done === "got"
        ? "The file for related notes is here."
        : o.done === "stopped"
          ? "Stopped."
          : "Removed.",
});

export const relatedFrom = defineCommand({
  name: "related from",
  summary: "Take related notes' model from a folder on this computer, checked as a download is",
  input: z.object({
    folder: z.string().min(1).describe("A folder holding the model's three files"),
  }),
  output: z.object({ done: z.literal("got") }),
  positional: ["folder"],
  effects: { vault: "none", cache: "none" },
  // The terminal's own process only: no request over HTTP can make the server read a path on disk.
  forAgents: "ask",
  clients: ["cli"],
  local: true,
  needsVault: false,
  noNoteData: true,
  feature: PIECE,
  async run(_ctx, { folder }) {
    try {
      await getModel({ from: folder });
    } catch (e) {
      if (e instanceof FetchFailed)
        throw new CommandError("failed", `Couldn't take the file: ${e.message}.`);
      throw e;
    }
    return { done: "got" as const };
  },
  format: () => "The file for related notes is here.",
});

export const relatedRetry = defineCommand({
  name: "related retry",
  summary: "Start related notes' reading again after it stopped",
  input: z.object({}),
  output: z.object({ done: z.literal(true) }),
  effects: { vault: "none", cache: "none" },
  forAgents: "ask",
  clients: ["cli", "browser"],
  needsVault: true,
  noNoteData: true,
  feature: PIECE,
  run(ctx) {
    const service = ctx.options.related;
    if (!service)
      throw new CommandError(
        "refused",
        "Reading happens while Pompom runs. Start it with: pompom start",
      );
    service.retry();
    return { done: true as const };
  },
  format: () => "Reading your notes again.",
});

export const relatedBuild = defineCommand({
  name: "related build",
  summary: "Read the whole vault for related notes here in the terminal, with no server running",
  input: z.object({}),
  output: z.object({
    notes: z.number(),
    /** Made from search by meaning's pieces, on a vault whose Related reads by them (step 9). */
    fromPieces: z.boolean().optional(),
    /** Notes search by meaning has not read since they changed: still being read. */
    unread: z.number().optional(),
  }),
  effects: { vault: "read", cache: "write" },
  forAgents: "ask",
  clients: ["cli"],
  local: true,
  needsVault: true,
  feature: PIECE,
  async run(ctx) {
    const make = ctx.options.makeEmbedder;
    if (!make) throw new CommandError("refused", "This Pompom cannot run the model here.");
    // Never beside a running server, which reads the vault itself (its finder would not see these
    // writes); the lock also refuses it while any other reader holds the vectors.
    if (recordedServer(ctx.cacheDir()))
      throw new CommandError("refused", "Pompom is running and reads your notes itself.");
    const { takeLock, LockHeld } = await import("../related/lock.ts");
    let release: () => void;
    try {
      release = takeLock(join(ctx.cacheDir(), "vectors-lock.db"));
    } catch (e) {
      if (e instanceof LockHeld)
        throw new CommandError("refused", "Pompom is already reading your notes.");
      throw e;
    }
    let embedder: Awaited<ReturnType<typeof make>> | undefined;
    let store: VectorStore | undefined;
    try {
      store = new VectorStore(ctx.cacheDir());
      // A vault that has moved builds from search's pieces, never an e5-small generation that
      // would replace them (step 9, part 5).
      const active = store.activeGen();
      if (active && isPiecesReader(active.reader)) {
        if (meaningHere(ctx)) return await fromPieces(ctx, store, active.reader);
        // Search by meaning's file went, or its piece is off: back to e5-small, as the server goes
        // back (part 7), under Related's lock held above (Codex review).
        store.dropReaders(store.readers().filter(isPiecesReader));
      }
      embedder = await make(modelDir());
      const reader = new RelatedReader({
        vault: ctx.vault(),
        store,
        embedder,
        post: (e) => {
          if (e.type === "progress") ctx.options.progress?.(`${e.read} of ${e.total} notes`);
        },
      });
      await reader.queueAll();
      return { notes: store.count(reader.gen) };
    } finally {
      try {
        store?.close();
        await embedder?.close();
      } finally {
        release();
      }
    }
  },
  format: (o) =>
    o.fromPieces
      ? `Made related notes for ${o.notes} notes from search by meaning's reading.${o.unread ? ` ${o.unread} changed notes are still being read by search by meaning.` : ""}`
      : `Read ${o.notes} notes.`,
});

/** Search by meaning's piece is on and its file is here: the server's test for reading by pieces. */
const meaningHere = (ctx: Context) =>
  (ctx.options.features ?? featuresAtStart())["search-meaning"] === true &&
  modelStateOf(BGE_M3, modelDirOf(BGE_M3, machineDir())).state === "here";

/**
 * `related build` on a vault whose Related reads by search's pieces: each row made again from the
 * pieces read, nothing through a model, holding the meaning lock after Related's (the one order).
 */
async function fromPieces(ctx: Context, store: VectorStore, reader: string) {
  const { takeLock, LockHeld } = await import("../related/lock.ts");
  let release: () => void;
  try {
    release = takeLock(join(ctx.cacheDir(), "meaning-lock.db"));
  } catch (e) {
    if (e instanceof LockHeld)
      throw new CommandError("refused", "Pompom is already reading your notes.");
    throw e;
  }
  const meaning = new MeaningStore(ctx.cacheDir());
  try {
    const answering = meaning.answeringGen();
    // Checked before a writer is made, which would begin a generation for another runner.
    const writer =
      answering && piecesReader(answering.model) === reader
        ? new PiecesWriter({
            store,
            meaning,
            meaningGen: answering.gen,
            model: answering.model,
            dim: store.dimOf(reader),
          })
        : undefined;
    if (!writer)
      throw new CommandError("refused", "Search by meaning has not read your notes yet.");
    const vault = ctx.vault();
    const scan = vault.scan();
    const notes = scan.files.filter((f) => relatedReadable(f.path));
    const present = new Set(notes.map((f) => f.path));
    for (const p of store.readFrom(writer.gen).keys()) if (!present.has(p)) writer.gone(p);
    let unread = 0;
    for (const [i, f] of notes.entries()) {
      let text: string;
      try {
        text = vault.read(f.path);
      } catch {
        continue;
      }
      if (meaning.noteHash(answering?.gen ?? 0, f.path) !== textHash(text)) unread++;
      else if (writer.note(f.path) === "unread") unread++;
      if ((i + 1) % 25 === 0 || i + 1 === notes.length)
        ctx.options.progress?.(`${i + 1} of ${notes.length} notes`);
    }
    await writer.stats(true);
    return { notes: store.count(writer.gen), fromPieces: true, unread };
  } finally {
    meaning.close();
    release();
  }
}

export const RELATED_COMMANDS = [
  related,
  relatedStatus,
  relatedGet,
  relatedFrom,
  relatedRetry,
  relatedBuild,
] as unknown as Command[];
