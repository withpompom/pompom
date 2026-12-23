// Captures (docs/capture-plan.md section 19; docs/capture-step2-plan.md parts B to E): the queue's
// commands, behind the piece `capture`. `capture submit` takes text, a link or a file from the
// terminal, the browser, or an outside program with the append right; with no server running, the
// terminal's own process stages and checks it against the same queue and claims (rule 4).

import {
  closeSync,
  constants,
  fstatSync,
  openSync,
  readFileSync,
  type Stats,
  writeFileSync,
} from "node:fs";
import { basename, resolve } from "node:path";
import { z } from "zod";
import { checkCapture } from "../capture/check.ts";
import { dockAdmission } from "../capture/dock.ts";
import {
  type Answer,
  cancelKeep,
  carryOut,
  type Destination,
  keepCapture,
  keepFolder,
  keepWhenChecked,
  pendingDue,
  unkeepCapture,
  withPdfStore,
} from "../capture/keep.ts";
import {
  emptyLetGo,
  letGo,
  listCaptures,
  markSeen,
  putBack,
  recheckCapture,
  SEEN_MOST,
  showCapture,
} from "../capture/lifecycle.ts";
import { openQueue, stillMaySend } from "../capture/place.ts";
import { capturePictureCopies, capturePicture as capturePictureOf } from "../capture/preview.ts";
import { type CaptureQueue, CONTENT_LIMIT, ID } from "../capture/queue.ts";
import { SAID } from "../capture/said.ts";
import { isPng } from "../capture/screen/take.ts";
import { journalOf } from "../capture/settle.ts";
import { privateSource } from "../capture/source.ts";
import { type SubmitInput, submitCapture, submitInput } from "../capture/submit.ts";
import { filesAdded, mayBeNamed, refuseIfUsedElsewhere } from "../capture/used-elsewhere.ts";
import { featuresAtStart } from "../features.ts";
import { vaultIdOf } from "../opened/open.ts";
import { classifyNote, readPolicy } from "../privacy/classify.ts";
import { listClients } from "../privacy/clients.ts";
import { readGrant, withGrantLock } from "../privacy/grants.ts";
import { dayOn } from "../tasks/task-writes.ts";
import { dailyPathOf } from "../tasks/tasks.ts";
import { PathError } from "../vault/paths.ts";
import type { Vault } from "../vault/vault.ts";
import { AUTHOR } from "./author.ts";
import type { Context } from "./context.ts";
import { type Attachment, CommandError, defineCommand, PlainError } from "./registry.ts";

const PIECE = "capture" as const;

/**
 * Check a capture in this process (no server running), and carry out a Keep that waited for its
 * check, whichever terminal gave it.
 */
async function checkHere(ctx: Context, queue: CaptureQueue, id: string) {
  const done = await checkCapture(queue, id);
  if (done.checked && done.pending)
    withPdfStore(ctx.cacheDir(), (pdfStore) =>
      carryOut(queue, ctx.vault(), ctx.writer(), id, {
        author: AUTHOR,
        ...(pdfStore ? { pdfStore } : {}),
      }),
    );
}

/** Have a capture checked: by the server's checker, or here. */
export async function checkSoon(ctx: Context, queue: CaptureQueue, id: string) {
  const server = ctx.options.checkCapture;
  if (server) server(id);
  else await checkHere(ctx, queue, id);
}

/** The vault's id, which a capture needs: given when the vault is opened or made, never here. */
export function vaultFor(ctx: Context): string {
  try {
    return vaultIdOf(ctx);
  } catch {
    throw new PlainError("refused", "Open this vault in Pompom first.");
  }
}

/**
 * Whether a file dropped on the Dock app is private by where it lies, as `--from` judges the
 * terminal's (`privateSource`): the descriptor's own path, judged only while it still leads to the
 * file the copy read (its device and inode), and only when the path as dropped is the same (no link
 * on the way). No place told, a link on the way, or any doubt: private (fail closed).
 */
function dockSourcePrivate(ctx: Context, attached: Attachment): boolean {
  const source = attached.source;
  if (!source) return true;
  try {
    // Dropped by a path with a link on the way (it differs from the descriptor's own): what it
    // passed through at the open cannot be known later, as a link may have changed since, so
    // private (Codex's second recheck). Else the one path, judged while it leads to the file read.
    if (source.path !== source.held) return true;
    const vault = ctx.vault();
    return privateSource(vault.root, readPolicy(vault), source.held, attached.bytes, {
      dev: source.dev,
      ino: source.ino,
    });
  } catch {
    return true;
  }
}

const tooLargeFile = () =>
  new CommandError("refused", "That is too large to capture: the limit is 25 MB.");

export const captureSubmit = defineCommand({
  name: "capture submit",
  feature: PIECE,
  summary: "Capture text, a link or a file, to save or discard later",
  input: submitInput,
  output: z.object({ received: z.literal(true), id: z.string() }),
  cliOnly: z.object({
    from: z.string().optional().describe("A file on this computer to capture (the terminal only)"),
  }),
  async prepare(cli, input, cwd, here) {
    if (typeof cli.from !== "string") return input;
    for (const f of ["data", "name", "text", "url"])
      if (input[f] !== undefined)
        throw new CommandError("usage", `--from reads the file itself: leave out --${f}.`);
    const path = resolve(cwd, cli.from);
    // Read once, through one open file: the bytes captured are the bytes judged below.
    let bytes: Buffer;
    let opened: Stats;
    try {
      // Never waiting on a named pipe with no writer: opened without blocking, then refused below.
      const fd = openSync(path, constants.O_RDONLY | (constants.O_NONBLOCK ?? 0));
      try {
        opened = fstatSync(fd);
        if (!opened.isFile()) throw new Error();
        if (opened.size > CONTENT_LIMIT) throw tooLargeFile();
        bytes = readFileSync(fd);
      } finally {
        closeSync(fd);
      }
    } catch (e) {
      if (e instanceof CommandError) throw e;
      throw new CommandError("not_found", `No file is at ${cli.from}.`);
    }
    if (bytes.length > CONTENT_LIMIT) throw tooLargeFile();
    // From a private place in the vault: private from submit, whatever its bytes say. With no vault
    // found, nothing can be captured, so the run fails as it would; any other doubt counts private,
    // and so does a path that no longer leads to the file read (a link changed meanwhile): the walk
    // that finds the places must end at the very file read.
    let marked = input.private === true;
    if (!marked && here) {
      let vault: Vault | undefined;
      try {
        vault = here.vault();
      } catch (e) {
        if (!(e instanceof CommandError)) marked = true;
      }
      if (vault) {
        try {
          marked = privateSource(vault.root, readPolicy(vault), path, bytes, opened);
        } catch {
          marked = true;
        }
      }
    }
    return {
      ...input,
      kind: "file",
      name: basename(path),
      data: bytes.toString("base64"),
      ...(marked ? { private: true } : {}),
    };
  },
  effects: { vault: "read", cache: "none", queue: "write" },
  forAgents: "ask",
  clients: ["cli", "browser"],
  // A program may submit and nothing more: it cannot choose a destination, keep, list or read.
  guest: "append",
  // Where a pasted answer came from is the user's word alone: a program is never shown it.
  ownerOnly: ["said", "private"],
  // Answers ids only, never a capture's words: the terminal without a grant submits too.
  noNoteData: true,
  needsVault: true,
  // A file dropped on the Dock app, run by the server for itself (docs/dock-steps4-6-plan.md, 4.3),
  // and a picture of the screen Pompom Capture took (docs/capture-step5-plan.md, C.2).
  attachable: ["dock", "screen"],
  run: (ctx, given) => runSubmit(ctx, given),
  format: (o) => `Captured (${o.id}). Open Pompom to keep it.`,
});

/**
 * `capture submit`'s work, and `capture screen`'s with `screen` (the terminal's own picture of the
 * screen, staged with the route `screen`, so its note says `source: screen`).
 */
export async function runSubmit(
  ctx: Context,
  given: SubmitInput,
  screen = false,
): Promise<{ received: true; id: string }> {
  {
    const vaultId = vaultFor(ctx);
    const client = ctx.options.client ?? "cli";
    // Handed over inside the server: the bytes and the name are the attachment's, nothing the
    // caller sent, and the route is the attachment's own.
    const attached = ctx.options.attachment;
    if (attached?.route === "dock" && dockAdmission(attached.bytes, attached.name) !== undefined)
      throw new PlainError("refused", "Pompom cannot capture that file from the Dock.");
    // Capture's picture is a PNG it wrote itself into the machine folder: nothing else is taken.
    if (attached?.route === "screen" && !isPng(attached.bytes))
      throw new PlainError("refused", "That is not a picture of the screen.");
    const input: SubmitInput = attached
      ? {
          kind: "file",
          name: attached.name,
          // A picture of the screen is judged by its words, read on this Mac, as any picture is:
          // where a file lies says nothing about it.
          ...(attached.route === "dock" && dockSourcePrivate(ctx, attached)
            ? { private: true }
            : {}),
        }
      : given;
    let program: { id: string; name: string } | undefined;
    if (client === "guest") {
      const id = ctx.options.guest?.id;
      const record = id ? listClients(vaultId).find((c) => c.id === id) : undefined;
      if (!id || !record || record.state !== "approved" || record.scope !== "append")
        throw new PlainError("refused", "This program may not send captures.");
      program = { id, name: record.name };
    }
    // Keep as an answer (docs/chatbot-bridge-plan.md, 4.3): the owner's alone, behind its switch.
    // Refused from a program before anything else, whatever its approval.
    // Only Pompom's own routes know where a file came from, so the card's words stay true.
    if (input.private !== undefined && client === "guest")
      throw new PlainError("refused", "A program cannot say where a capture came from.");
    if (input.said !== undefined) {
      if (client === "guest")
        throw new PlainError("refused", "A program cannot say where a capture came from.");
      if ((ctx.options.features ?? featuresAtStart())["chatbot-bridge"] !== true)
        throw new PlainError("refused", "Keep as an answer is switched off (pompom features).");
    }
    const server = ctx.options.checkCapture;
    // With no server, what a stop left is finished first, here, when anything is.
    let opened: ReturnType<typeof openQueue>;
    try {
      opened = openQueue(ctx.vault().root, vaultId, {
        recover: !server,
        journal: () => journalOf(ctx.writer()),
      });
    } catch (e) {
      // A program is told fixed words, never a path on this computer (a copied vault's refusal).
      if (program && e instanceof CommandError)
        throw new PlainError("refused", "Captures cannot be taken for this vault now.");
      throw e;
    }
    const { queue, recheck } = opened;
    try {
      const out = submitCapture(queue, input, {
        route: attached
          ? attached.route
          : client === "guest"
            ? "program"
            : client === "browser"
              ? "browser"
              : screen
                ? "screen"
                : "terminal",
        ...(attached ? { bytes: attached.bytes } : {}),
        ...(program
          ? {
              program,
              guarded: (publish: () => void) => stillMaySend(vaultId, program.id, publish),
            }
          : {}),
      });
      if (server) server(out.id);
      else {
        for (const id of new Set([...recheck, out.id])) await checkHere(ctx, queue, id);
        // A Keep once checked that a stop left undone (never for a program, which keeps nothing).
        if (!program)
          for (const id of pendingDue(queue))
            withPdfStore(ctx.cacheDir(), (pdfStore) =>
              carryOut(queue, ctx.vault(), ctx.writer(), id, {
                author: AUTHOR,
                ...(pdfStore ? { pdfStore } : {}),
              }),
            );
      }
      return out;
    } finally {
      queue.close();
    }
  }
}

/** A capture's id, as submit answered it. */
const captureId = z.string().regex(ID).describe("The capture's id");

export const capturePublic = defineCommand({
  name: "capture public",
  feature: PIECE,
  summary: "Say a capture that looked private is not private, for the revision you looked at",
  input: z.object({
    id: captureId,
    revision: z.number().int().min(1).describe("The revision you looked at"),
  }),
  output: z.object({ id: z.string(), public: z.literal(true) }),
  positional: ["id"],
  effects: { vault: "read", cache: "none", queue: "write" },
  forAgents: "ask",
  clients: ["cli", "browser"],
  // It declassifies: never for the terminal without the Private grant, and no `scoped` version.
  needsVault: true,
  run(ctx, { id, revision }) {
    const vaultId = vaultFor(ctx);
    const { queue } = writable(ctx, vaultId);
    try {
      // The terminal's grant read under the grant lock at the moment of the change itself.
      if ((ctx.options.client ?? "cli") === "cli")
        withGrantLock(vaultId, () => {
          if (!readGrant(vaultId, "cli").granted)
            throw new PlainError(
              "refused",
              "This terminal cannot see private notes, so it cannot say a capture is not private.",
            );
          queue.makePublic(id, revision);
        });
      else queue.makePublic(id, revision);
      return { id, public: true as const };
    } finally {
      queue.close();
    }
  },
  format: () => "It is not private: it can be kept outside Private.",
});

export const captureKeep = defineCommand({
  name: "capture keep",
  feature: PIECE,
  summary: "Save a capture: as a note in Inbox, privately, added to a note, or to today's note",
  input: z
    .object({
      id: captureId,
      private: z.boolean().optional().describe("Save it in Private/Inbox"),
      note: z.string().min(1).max(1000).optional().describe("Add it to the end of this note"),
      today: z.boolean().optional().describe("Add it to today's note"),
      privateToInbox: z
        .boolean()
        .optional()
        .describe(
          "With today: if the capture is private and today's note is not, save it in Private/Inbox instead",
        ),
      name: z
        .string()
        .max(500)
        .optional()
        .describe(
          "Keep: the note's name, made a safe file name (its title if not given); today: its line's words",
        ),
      folder: z
        .string()
        .max(1000)
        .optional()
        .describe("Keep: the folder it goes in, existing or new (empty for the vault's top)"),
      fullAddress: z
        .boolean()
        .optional()
        .describe("Keep a link's whole address, its query and fragment too"),
      whenChecked: z
        .boolean()
        .optional()
        .describe("If it is still being checked, keep it once checked (within the hour)"),
      byTab: z
        .boolean()
        .optional()
        .describe(
          "With whenChecked, from a page with today's note open: that page carries it out once checked (carryOut); the server does after a short while if it has not",
        ),
      carryOut: z
        .boolean()
        .optional()
        .describe("Carry out the Save given while it was being checked, now that it is checked"),
    })
    .strict()
    .refine((v) => !v.byTab || v.whenChecked === true, {
      message: "byTab goes with whenChecked",
    })
    .refine((v) => !v.carryOut || Object.keys(v).every((k) => k === "id" || k === "carryOut"), {
      message: "carryOut takes the capture's id only",
    })
    .refine((v) => [v.private, v.note !== undefined, v.today].filter(Boolean).length <= 1, {
      message: "one of private, note or today",
    })
    .refine((v) => !v.privateToInbox || v.today === true, {
      message: "privateToInbox goes with today",
    })
    .refine(
      (v) =>
        !(v.note !== undefined || v.today) ||
        (v.folder === undefined && (v.name === undefined || v.today === true)),
      {
        message:
          "a name and a folder are for Keep only, not for adding to a note (today takes a name)",
      },
    ),
  output: z.object({
    id: z.string(),
    state: z.enum(["kept", "keeping", "partly-kept", "pending", "turned-private", "none"]),
    path: z.string().optional(),
    private: z.boolean().optional(),
    changeId: z.number().optional(),
    /** The note's hash after the Keep. */
    hash: z.string().optional(),
  }),
  positional: ["id"],
  effects: { vault: "write", cache: "read", queue: "write" },
  forAgents: "ask",
  clients: ["cli", "browser"],
  // It answers where the capture went and nothing of a note's words; for the terminal without the
  // Private grant it reads the grant itself and keeps only clear captures into public notes.
  noNoteData: true,
  byGrant: true,
  needsVault: true,
  async run(ctx, input) {
    const vaultId = vaultFor(ctx);
    if (input.carryOut) {
      // The Save this page gave while checking, carried out now under its open day's hold: its
      // destination, name, address choice and time are the ones recorded when it was given. Only
      // Pompom's own page, or the terminal with the Private grant: the answer carries the page's
      // sight of private captures, which an ungranted terminal must not borrow (Codex recheck).
      if ((ctx.options.client ?? "cli") === "cli" && !readGrant(vaultId, "cli").granted)
        throw new CommandError(
          "refused",
          "Only Pompom's own page carries out a Save it gave while checking.",
        );
      const { queue } = writable(ctx, vaultId);
      try {
        const row = queue.get(input.id);
        if (!row) throw new CommandError("not_found", "No such capture.");
        const done = withPdfStore(ctx.cacheDir(), (pdfStore) =>
          carryOut(queue, ctx.vault(), ctx.writer(), input.id, {
            author: AUTHOR,
            force: true,
            ...(pdfStore ? { pdfStore } : {}),
          }),
        );
        if (done) return done;
        const now = queue.get(input.id);
        return {
          id: input.id,
          state:
            now?.pending_answer !== null &&
            (now?.state === "checking" || now?.privacy === "checking")
              ? ("pending" as const)
              : ("none" as const),
        };
      } finally {
        queue.close();
      }
    }
    if (input.note !== undefined) ctx.vault().resolve(input.note);
    // The terminal without the Private grant never sees a private capture or note, so it keeps
    // neither one nor into one, where the note's name would be told back to it.
    const seesPrivate =
      (ctx.options.client ?? "cli") !== "cli" || readGrant(vaultId, "cli").granted;
    let folder: string | undefined;
    if (input.folder !== undefined) {
      try {
        // Refused before anything is made or answered about a private folder, now or once checked.
        folder = keepFolder(ctx.vault(), input.folder, seesPrivate);
      } catch (e) {
        // A path the vault refuses is refused plainly, and before anything is made.
        if (e instanceof PathError) throw new CommandError("refused", e.message);
        throw e;
      }
    }
    const named = {
      ...(input.name !== undefined ? { name: input.name } : {}),
      ...(folder !== undefined ? { folder } : {}),
    };
    const to: Destination = input.private
      ? { to: "private", ...named }
      : input.note !== undefined
        ? { to: "note", path: input.note }
        : input.today
          ? {
              to: "today",
              ...(input.name !== undefined ? { name: input.name } : {}),
              ...(input.privateToInbox ? { privateToInbox: true } : {}),
            }
          : { to: "inbox", ...named };
    const { queue } = writable(ctx, vaultId);
    try {
      const answer: Answer = {
        to,
        ...(input.fullAddress ? { fullAddress: true } : {}),
        ...(seesPrivate ? {} : { seesPrivate: false }),
        ...(input.byTab ? { byTab: true as const } : {}),
      };
      const at = ctx.now ?? Date.now();
      if (input.whenChecked && keepWhenChecked(queue, input.id, answer, at) === "pending") {
        const server = ctx.options.checkCapture;
        if (server) {
          // The server's checker carries it out when the check ends. A page that carries it out
          // itself is told the day it goes to, as of now, to hold that day's note even after
          // midnight (Codex recheck).
          server(input.id);
          return {
            id: input.id,
            state: "pending" as const,
            ...(input.byTab && to.to === "today" ? { path: dailyPathOf(dayOn(at)) } : {}),
          };
        }
        // No server: checked here, then carried out here.
        await checkCapture(queue, input.id);
        return (
          withPdfStore(ctx.cacheDir(), (pdfStore) =>
            carryOut(queue, ctx.vault(), ctx.writer(), input.id, {
              author: AUTHOR,
              ...(pdfStore ? { pdfStore } : {}),
            }),
          ) ?? {
            id: input.id,
            state: "pending" as const,
          }
        );
      }
      return withPdfStore(ctx.cacheDir(), (pdfStore) =>
        keepCapture(queue, ctx.vault(), ctx.writer(), input.id, {
          to,
          author: AUTHOR,
          seesPrivate,
          ...(pdfStore ? { pdfStore } : {}),
          ...(input.fullAddress ? { fullAddress: true } : {}),
          ...(ctx.now !== undefined ? { now: ctx.now } : {}),
        }),
      );
    } finally {
      queue.close();
    }
  },
  format: (o) =>
    o.state === "kept"
      ? `Saved in ${o.path}.`
      : o.state === "partly-kept"
        ? "Saved part way. Finish it or undo it on Today."
        : o.state === "pending"
          ? "It is saved once it has been checked."
          : o.state === "turned-private"
            ? "This turned out private, so it was not saved. Save it in Private/Inbox?"
            : `Saved in ${o.path}; Pompom makes sure of it at the next start.`,
});

export const captureUnkeep = defineCommand({
  name: "capture unkeep",
  feature: PIECE,
  summary: "Undo saving a capture: its note undone and the capture waiting again",
  input: z.object({ id: captureId }).strict(),
  output: z.object({ id: z.string(), state: z.enum(["ready", "partly-kept", "unkeeping"]) }),
  positional: ["id"],
  effects: { vault: "write", cache: "read", queue: "write" },
  forAgents: "ask",
  clients: ["cli", "browser"],
  // It answers the capture's id and state only.
  noNoteData: true,
  needsVault: true,
  async run(ctx, { id }) {
    const vaultId = vaultFor(ctx);
    const { queue } = writable(ctx, vaultId);
    try {
      // Undoing a private capture's note is a change to a private note. Every note the change
      // touched is judged as it is now: a pasted answer's Keep made one note and linked it from
      // another, and either may have turned private since (Codex, bridge step 3).
      const row = queue.get(id);
      const writer = ctx.writer();
      // Read anew each time: a grant taken back while this waits counts (Codex).
      const ungranted = () =>
        (ctx.options.client ?? "cli") === "cli" && !readGrant(vaultId, "cli").granted;
      const allPublic = () => {
        if (!row) return true;
        const policy = readPolicy(ctx.vault());
        const touched = new Set<string>(row.note_path ? [row.note_path] : []);
        if (row.change_id !== null)
          for (const f of writer.changeInfo(row.change_id)?.files ?? [])
            if (/\.md$/i.test(f.path)) touched.add(f.path);
        return [...touched].every(
          (path) =>
            classifyNote(path, writer.read(path)?.toString("utf8") ?? null, policy) === "public",
        );
      };
      const CANNOT = "This terminal cannot see private notes.";
      // Asked first, so nothing moves; and again under the writer's lock, just before the change
      // is reversed, so a policy changed in between is judged too (Codex's recheck).
      if (ungranted() && !allPublic()) throw new PlainError("refused", CANNOT);
      const unused = () => {
        const change = queue.get(id)?.change_id;
        if (change) refuseIfUsedElsewhere(() => ctx.index(), writer, change, mayBeNamed(ctx));
      };
      if (row?.state === "kept" && row.change_id && filesAdded(writer, row.change_id).length > 0) {
        // The index must have every save so far: a note showing the picture is found there. Words
        // alone need no such look, so nothing holds their Undo.
        await ctx.options.settle?.();
        unused();
      }
      const out = unkeepCapture(queue, writer, id, {
        author: AUTHOR,
        mayUndo: () => {
          if (ungranted() && !allPublic()) return false;
          unused();
          return true;
        },
        refusal: CANNOT,
      });
      // One rebuilt from its folder was never checked here: checked again now.
      if (queue.get(id)?.state === "checking") await checkSoon(ctx, queue, id);
      return out;
    } finally {
      queue.close();
    }
  },
  format: (o) =>
    o.state === "ready"
      ? "Undone: the capture waits again."
      : o.state === "partly-kept"
        ? "Undone part way. Finish it or undo it on Today."
        : "Undone; Pompom makes sure of it at the next start.",
});

/**
 * The queue opened to write. With no server running, what a stop left is finished first, and a
 * Keep once checked that a stop left undone is carried out here (the server does both itself).
 */
export function writable(ctx: Context, vaultId: string) {
  const opened = openQueue(ctx.vault().root, vaultId, {
    recover: !ctx.options.checkCapture,
    journal: () => journalOf(ctx.writer()),
  });
  if (!ctx.options.checkCapture) {
    try {
      for (const id of pendingDue(opened.queue))
        withPdfStore(ctx.cacheDir(), (pdfStore) =>
          carryOut(opened.queue, ctx.vault(), ctx.writer(), id, {
            author: AUTHOR,
            ...(pdfStore ? { pdfStore } : {}),
          }),
        );
    } catch (e) {
      opened.queue.close();
      throw e;
    }
  }
  return opened;
}

export const captureCancel = defineCommand({
  name: "capture cancel",
  feature: PIECE,
  summary: "Cancel a save asked for while a capture is checked, or the question it left",
  input: z.object({ id: captureId }).strict(),
  output: z.object({ id: z.string(), cancelled: z.boolean() }),
  positional: ["id"],
  effects: { vault: "read", cache: "read", queue: "write" },
  forAgents: "ask",
  clients: ["cli", "browser"],
  // It answers the capture's id and whether an answer was cleared; the terminal without the
  // Private grant reads the grant itself and cancels only captures it may see.
  noNoteData: true,
  byGrant: true,
  needsVault: true,
  run(ctx, { id }) {
    const vaultId = vaultFor(ctx);
    // The terminal without the Private grant cancels only what it may see.
    const scoped = (ctx.options.client ?? "cli") === "cli" && !readGrant(vaultId, "cli").granted;
    const { queue } = writable(ctx, vaultId);
    try {
      return { id, cancelled: cancelKeep(queue, id, { scoped }) };
    } finally {
      queue.close();
    }
  },
  format: (o) =>
    o.cancelled ? "Cancelled: it waits with no answer." : "There was nothing to cancel.",
});

export const captureLetGo = defineCommand({
  name: "capture let-go",
  feature: PIECE,
  summary:
    "Discard a capture: kept under Recently discarded for a day, or empty Recently discarded",
  input: z
    .object({
      id: captureId.optional(),
      empty: z
        .boolean()
        .optional()
        .describe("Empty Recently let go: every capture let go goes now"),
    })
    .strict()
    .refine((v) => (v.id !== undefined) !== (v.empty === true), {
      message: "a capture's id, or --empty",
    }),
  output: z.object({
    id: z.string().optional(),
    state: z.literal("let-go").optional(),
    emptied: z.number().optional(),
  }),
  positional: ["id"],
  effects: { vault: "read", cache: "none", queue: "write" },
  forAgents: "ask",
  clients: ["cli", "browser"],
  // Ids, states and a count only; the terminal without the Private grant reads the grant itself
  // and discards, or empties, only captures it may see (Hunt P, 12 November 2026).
  noNoteData: true,
  byGrant: true,
  needsVault: true,
  run(ctx, { id, empty }) {
    const vaultId = vaultFor(ctx);
    const scoped = (ctx.options.client ?? "cli") === "cli" && !readGrant(vaultId, "cli").granted;
    const { queue } = writable(ctx, vaultId);
    try {
      if (empty) return { emptied: emptyLetGo(queue, ctx.now ?? Date.now(), { scoped }) };
      return letGo(queue, id as string, ctx.now ?? Date.now(), { scoped });
    } finally {
      queue.close();
    }
  },
  format: (o) =>
    o.emptied !== undefined
      ? o.emptied === 1
        ? "Emptied: 1 capture has gone."
        : `Emptied: ${o.emptied} captures have gone.`
      : "Discarded. You can restore it for a day.",
});

export const capturePutBack = defineCommand({
  name: "capture put-back",
  feature: PIECE,
  summary: "Restore a capture you discarded, within a day",
  input: z.object({ id: captureId }).strict(),
  output: z.object({ id: z.string(), state: z.enum(["ready", "checking"]) }),
  positional: ["id"],
  effects: { vault: "read", cache: "none", queue: "write" },
  forAgents: "ask",
  clients: ["cli", "browser"],
  // The terminal without the Private grant puts back only captures it may see.
  noNoteData: true,
  byGrant: true,
  needsVault: true,
  async run(ctx, { id }) {
    const vaultId = vaultFor(ctx);
    const scoped = (ctx.options.client ?? "cli") === "cli" && !readGrant(vaultId, "cli").granted;
    const { queue } = writable(ctx, vaultId);
    try {
      const out = putBack(queue, id, ctx.now ?? Date.now(), { scoped });
      // A check that never finished is run again.
      if (out.state === "checking") await checkSoon(ctx, queue, id);
      return out;
    } finally {
      queue.close();
    }
  },
  format: (o) =>
    o.state === "ready" ? "Put back: it waits for you again." : "Put back: it is being checked.",
});

export const captureSeen = defineCommand({
  name: "capture seen",
  feature: PIECE,
  summary: "Note that captures were seen, which starts their seven days",
  input: z.object({ ids: z.array(captureId).min(1).max(SEEN_MOST) }).strict(),
  output: z.object({ seen: z.number() }),
  effects: { vault: "read", cache: "none", queue: "write", count: false },
  // Pompom's own page only: it alone shows a card or the tray.
  clients: ["browser"],
  noNoteData: true,
  needsVault: true,
  run(ctx, { ids }) {
    const { queue } = writable(ctx, vaultFor(ctx));
    try {
      return { seen: markSeen(queue, ids, ctx.now ?? Date.now()) };
    } finally {
      queue.close();
    }
  },
  format: (o) => `${o.seen} seen.`,
});

export const captureRecheck = defineCommand({
  name: "capture recheck",
  feature: PIECE,
  summary: "Try reading an unread capture still waiting in the tray again",
  input: z.object({ id: captureId }).strict(),
  output: z.object({ id: z.string(), state: z.literal("checking") }),
  positional: ["id"],
  effects: { vault: "read", cache: "none", queue: "write" },
  forAgents: "ask",
  clients: ["cli", "browser"],
  noNoteData: true,
  byGrant: true,
  needsVault: true,
  async run(ctx, { id }) {
    const vaultId = vaultFor(ctx);
    const scoped = (ctx.options.client ?? "cli") === "cli" && !readGrant(vaultId, "cli").granted;
    const { queue } = writable(ctx, vaultId);
    try {
      const out = recheckCapture(queue, id, ctx.now ?? Date.now(), { scoped });
      await checkSoon(ctx, queue, id);
      return out;
    } finally {
      queue.close();
    }
  },
  format: () => "The capture has been asked to check again.",
});

const listed = z.object({
  id: z.string(),
  kind: z.string(),
  route: z.string(),
  sourceName: z.string().nullable(),
  title: z.string(),
  privacy: z.enum(["checking", "clear", "private", "unread"]),
  reasons: z.array(z.string()),
  state: z.string(),
  received: z.number(),
  firstSeen: z.number().nullable(),
  decided: z.number().nullable(),
  notePath: z.string().optional(),
  revision: z.number(),
  picture: z.object({ width: z.number(), height: z.number() }).nullable(),
  words: z.boolean(),
  /** A PDF's page count, once checked. */
  pages: z.number().optional(),
  changeId: z.number().optional(),
  /** A Keep that turned private while checking: the card asks, with the name given. */
  asking: z
    .object({
      name: z.string().optional(),
      fullAddress: z.boolean().optional(),
      requested: z.string(),
      destination: z.literal("Private's Inbox"),
    })
    .strict()
    .optional(),
  pending: z.boolean(),
  back: z.enum(["failed", "changed", "expired"]).optional(),
  /** Private, but said public for this revision: Keep puts it outside Private. */
  saidPublic: z.literal(true).optional(),
  /** A pasted answer: which chatbot the user said it came from (Keep as an answer). */
  said: z.enum(SAID).optional(),
  /** While checking: its file part starts as a picture, by its first bytes (the tray's frame). */
  firstPicture: z.literal(true).optional(),
});

/** The queue opened only to read: no recovery and no housekeeping. */
function readable(ctx: Context, vaultId: string) {
  return openQueue(ctx.vault().root, vaultId).queue;
}

const STATE_WORDS: Record<string, string> = {
  checking: "being checked",
  ready: "waiting",
  keeping: "being saved",
  kept: "saved",
  unkeeping: "being undone",
  "let-go": "discarded",
  "partly-kept": "saving stopped part way",
};

export const captureList = defineCommand({
  name: "capture list",
  feature: PIECE,
  summary: "List the captures waiting, newest first, and those discarded or saved today",
  input: z.object({}).strict(),
  output: z.object({
    captures: z.array(listed),
    hidden: z.number(),
    used: z.number(),
    limit: z.number(),
    goTomorrow: z.number(),
    full: z.boolean(),
  }),
  effects: { vault: "read", cache: "none" },
  // Never for an outside program or an MCP client (capture plan section 19).
  forAgents: "use",
  clients: ["cli", "browser"],
  needsVault: true,
  run(ctx) {
    const queue = readable(ctx, vaultFor(ctx));
    try {
      return listCaptures(queue, ctx.now !== undefined ? { now: ctx.now } : {});
    } finally {
      queue.close();
    }
  },
  // The terminal without the Private grant: only captures checked and found clear.
  scoped(sctx) {
    if (!sctx.captures) throw new PlainError("refused", "Captures cannot be listed here.");
    return sctx.captures.list();
  },
  format: (o) => {
    const lines = o.captures.map(
      (c) =>
        `${c.id}  ${STATE_WORDS[c.state] ?? c.state}  "${c.title}"${c.privacy === "clear" ? "" : `  (${c.privacy})`}${c.back ? `  (save ${c.back})` : ""}`,
    );
    if (o.hidden > 0)
      lines.push(
        o.hidden === 1
          ? "1 more is private or still being checked."
          : `${o.hidden} more are private or still being checked.`,
      );
    if (o.goTomorrow > 0)
      lines.push(
        o.goTomorrow === 1
          ? "1 capture is removed tomorrow unless you save it."
          : `${o.goTomorrow} captures are removed tomorrow unless you save them.`,
      );
    lines.push(`Using ${Math.round(o.used / 1048576)} MB of ${Math.round(o.limit / 1048576)} MB.`);
    return o.captures.length === 0 && o.hidden === 0 ? "No captures." : lines.join("\n");
  },
});

export const captureShow = defineCommand({
  name: "capture show",
  feature: PIECE,
  summary: "Show one capture: its words, its parts and how each was read",
  input: z
    .object({
      id: captureId,
      /** All its words, past the first 200,000 characters: for Copy its text. */
      full: z.boolean().optional(),
    })
    .strict(),
  output: listed.extend({
    publicRev: z.number().nullable(),
    pending: z.boolean(),
    parts: z.array(
      z.object({
        file: z.string(),
        as: z.string(),
        name: z.string().optional(),
        type: z.string().optional(),
        read: z.string().optional(),
        kind: z.string().optional(),
        size: z.number().optional(),
      }),
    ),
    /** Why a PDF was not read in full, in words. */
    notRead: z.array(z.string()).optional(),
    text: z.string(),
    truncated: z.boolean(),
    /** A clip's page: its addresses, how much was read, and why it looks private, in words. */
    page: z
      .object({
        url: z.string(),
        finalUrl: z.string(),
        reasons: z.array(z.string()),
        read: z.enum(["full", "part"]),
        words: z.number(),
        excerpt: z.string(),
        pictures: z.number(),
        picturesNotFetched: z.number(),
      })
      .optional(),
  }),
  positional: ["id"],
  effects: { vault: "read", cache: "none" },
  forAgents: "use",
  clients: ["cli", "browser"],
  needsVault: true,
  run(ctx, { id, full }) {
    const queue = readable(ctx, vaultFor(ctx));
    try {
      return showCapture(queue, id, {
        ...(ctx.now !== undefined ? { now: ctx.now } : {}),
        ...(full ? { full: true } : {}),
      });
    } finally {
      queue.close();
    }
  },
  scoped(sctx, { id, full }) {
    if (!sctx.captures) throw new PlainError("refused", "Captures cannot be shown here.");
    return sctx.captures.show(id, full);
  },
  format: (o) =>
    [
      `"${o.title}"  ${STATE_WORDS[o.state] ?? o.state}, ${o.privacy}, revision ${o.revision}`,
      ...(o.back ? [`Save ${o.back}; waiting for you again.`] : []),
      ...o.parts.map(
        (p) =>
          `  ${p.file}: ${p.as}${p.type ? `, ${p.type}` : ""}${p.read === "none" ? ", not read" : ""}`,
      ),
      ...(o.pages !== undefined ? [`  ${o.pages === 1 ? "1 page" : `${o.pages} pages`}`] : []),
      ...(o.notRead ?? []).map((w) => `  ${w}.`),
      ...(o.changeId !== undefined ? [`Change ${o.changeId} in History.`] : []),
      "",
      o.text + (o.truncated ? "\n..." : ""),
    ].join("\n"),
});

export const capturePicture = defineCommand({
  name: "capture picture",
  feature: PIECE,
  summary: "One capture's picture at a card's width, for Pompom's own screens and the terminal",
  input: z
    .object({
      id: captureId,
      revision: z.number().int().positive().describe("The capture's current revision"),
      width: z
        .number()
        .int()
        .positive()
        .max(10_000)
        .default(960)
        .describe("About how many pixels wide: made at 480, 960 or 1440"),
    })
    .strict(),
  output: z.object({
    /** The picture's type, from its bytes. */
    type: z.string(),
    /** Its bytes, base64, unless they were written to the file `--out` named. */
    data: z.string().optional(),
    /** The file it was written to, in the terminal. */
    out: z.string().optional(),
  }),
  cliOnly: z.object({
    out: z.string().optional().describe("Write the picture to this file (the terminal only)"),
  }),
  // The picture is written in the terminal's own process, never by the server (`deliver`).
  async prepare(_cli, input) {
    return input;
  },
  deliver(cli, output, cwd) {
    const o = output as { type: string; data?: string };
    if (typeof cli.out !== "string" || o.data === undefined) return output;
    const path = resolve(cwd, cli.out);
    // A new file only, never one already there or a link.
    try {
      writeFileSync(path, Buffer.from(o.data, "base64"), { flag: "wx" });
    } catch (e) {
      const code = (e as NodeJS.ErrnoException).code;
      throw new CommandError(
        code === "EEXIST" ? "refused" : "failed",
        code === "EEXIST"
          ? `Something is already at ${cli.out}: name a new file.`
          : `The picture could not be written to ${cli.out}.`,
      );
    }
    return { type: o.type, out: path };
  },
  positional: ["id"],
  // Its preview is published into the capture's folder: a queue write that changes no count.
  effects: { vault: "read", cache: "none", queue: "write", count: false },
  // Never an outside program, MCP or a guest: Pompom's page reaches it by its GET route.
  forAgents: "ask",
  clients: ["cli"],
  needsVault: true,
  async run(ctx, { id, revision, width }) {
    const { queue } = writable(ctx, vaultFor(ctx));
    try {
      const copies = capturePictureCopies(queue.root);
      const got = await capturePictureOf(queue, copies, { id, revision, width });
      if (got === "busy")
        throw new CommandError("conflict", "Pompom is busy making pictures. Try again.");
      if (got === null) throw new CommandError("not_found", "This capture has no picture to show.");
      const bytes = "bytes" in got ? got.bytes : readFileSync(got.file);
      return { type: got.type, data: bytes.toString("base64") };
    } finally {
      queue.close();
    }
  },
  // The terminal without the Private grant: a picture is never read, so never clear for all.
  scoped() {
    throw new CommandError("not_found", "No such capture.");
  },
  format: (o) =>
    o.out ? `Wrote the picture to ${o.out}.` : "Name a file with --out to save the picture.",
});

export const CAPTURE_COMMANDS = [
  captureSubmit,
  capturePublic,
  captureKeep,
  captureUnkeep,
  captureCancel,
  captureRecheck,
  captureLetGo,
  capturePutBack,
  captureSeen,
  captureList,
  captureShow,
  capturePicture,
];
