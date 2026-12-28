import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, statSync } from "node:fs";
import { basename, join } from "node:path";
import { z } from "zod";
import { captureOfKey, settleCaptureChange, unkeepCapture } from "../capture/keep.ts";
import { openQueue } from "../capture/place.ts";
import type { CaptureQueue, Row } from "../capture/queue.ts";
import { keyOf } from "../capture/settle.ts";
import { filesAdded, mayBeNamed, refuseIfUsedElsewhere } from "../capture/used-elsewhere.ts";
import { featuresAtStart } from "../features.ts";
import { judge, planBlockMove, privacyRefusal, tokenOf } from "../files/block-move.ts";
import { depsOutside, judgeMoves, LIMITS, privacyAt } from "../files/folder.ts";
import { folderIconsBefore, followFolderIcons } from "../files/folder-icons.ts";
import { groupName } from "../files/group.ts";
import { planMove } from "../files/move.ts";
import {
  checkFolder,
  checkName,
  folderOf,
  nameOf,
  newFolders,
  notePath,
  portableFileName,
} from "../files/names.ts";
import { notPrivateAfter, notPrivateOps, notPrivatePaths } from "../files/not-private.ts";
import {
  PRIVATE_PINS,
  pinsAfter,
  pinsOps,
  readPinSnapshot,
  reconciledPins,
} from "../files/pins.ts";
import {
  askable,
  commonFolder,
  type Deletion,
  dueDeletions,
  type Entry,
  entriesOf,
  fileOf,
  KEPT_META,
  type KeptWhy,
  keptFiles,
  listTrash,
  purgeDeletionOps,
  putBackOps,
  readDeletion,
  removeEmptyFolders,
  TRASH_DAYS,
  trashOps,
  trashPickedOps,
  trashReader,
} from "../files/trash.ts";
import {
  cursorOf,
  parseCursor,
  type TrashIndex,
  type TrashNamed,
  trashIndexAt,
} from "../files/trash-index.ts";
import { removeEmptyFolder } from "../files/tree.ts";
import { followRename } from "../graph/own-names.ts";
import { followMapRename } from "../graph/service.ts";
import { fileEmbed } from "../links/file-link.ts";
import { headingKey, linkHeading } from "../links/heading-path.ts";
import { parseNote } from "../markdown/parse.ts";
import { propertiesAt } from "../markdown/properties-at.ts";
import { vaultIdOf } from "../opened/open.ts";
import { platform } from "../platform/platform.ts";
import { privacyNow } from "../privacy/boundary.ts";
import { classifyNote, policyRevision, readPolicy, stricter } from "../privacy/classify.ts";
import { readGrant } from "../privacy/grants.ts";
import { pompomAddress } from "../service/port.ts";
import { PROBLEM_HIDDEN, showMatching, TAGS_HIDDEN } from "../settings/show.ts";
import { readConfig as readUpdateConfig } from "../update/updater.ts";
import {
  GUIDELINES_FIXED,
  GUIDELINES_PATH,
  GUIDELINES_TRASH,
  guidelinesAtTop,
  isGuidelines,
} from "../vault/guidelines.ts";
import { PathError, pathKey } from "../vault/paths.ts";
import { inPrivateFolder, PRIVATE_FOLDER } from "../vault/private.ts";
import {
  checkSetting,
  readSettings,
  type SettingName,
  setSetting,
  withNoteId,
} from "../vault/settings.ts";
import type { ChangeOp } from "../write/journal.ts";
import { expectedFor, sha256 } from "../write/records.ts";
import {
  guardOf,
  TRASH,
  type VaultWriter,
  WriteConflict,
  type WriteResult,
} from "../write/writer.ts";
import { AUTHOR } from "./author.ts";
import type { Context } from "./context.ts";
import { findNote, isPagePath } from "./links-command.ts";
import { refuseNotUtf8 } from "./not-utf8.ts";
import { CommandError, defineCommand, PlainError } from "./registry.ts";
import { installHere } from "./update-commands.ts";

export { AUTHOR };

/** The largest attachment Pompom takes in one go. */
export const MAX_ATTACHMENT = 50 * 1024 * 1024;

export const WRITE = { vault: "write", cache: "read" } as const;
export const READ = { vault: "read", cache: "read" } as const;

/** A path a person typed: inside the vault and not hidden, or refused. */
function userPath(ctx: Context, path: string): string {
  ctx.vault().resolve(path);
  return path;
}

/**
 * A folder something new is written in: the folders on the way that are not there yet are new
 * names, so they must work on every system (release plan, D7).
 */
export function newFolderPath(ctx: Context, folder: string): string {
  if (folder === "") return folder;
  userPath(ctx, folder);
  newFolders(folder, (f) => {
    try {
      return statSync(ctx.vault().resolve(f)).isDirectory();
    } catch {
      return false;
    }
  });
  return folder;
}

/**
 * A folder as the disk spells it: each part already there, typed in another case or Unicode form,
 * takes its name on disk, so `project/rbn` writes into `Project/RBN` rather than being refused as a
 * second spelling (3 November 2026). Parts not there yet stay as typed; anything unclear (more
 * than one match, not a folder, unreadable) leaves the rest as typed, for the writer to judge.
 */
export function folderAsOnDisk(ctx: Context, folder: string): string {
  if (folder === "") return folder;
  const parts = folder.split("/");
  const out: string[] = [];
  for (let i = 0; i < parts.length; i++) {
    const part = parts[i] as string;
    let names: string[];
    try {
      names = readdirSync(out.length ? ctx.vault().resolve(out.join("/")) : ctx.vault().root);
    } catch {
      return [...out, ...parts.slice(i)].join("/");
    }
    if (names.includes(part)) {
      out.push(part);
      continue;
    }
    // The same name in another case or Unicode form only (pathKey), never the wider clashKey: that
    // also joins look-alikes such as a dotless ı with i, so "Private" could be written into a public
    // "Prıvate" (Codex, 4 December 2026). A look-alike stays as typed, and the writer refuses it as a
    // clash with the name already there.
    const same = names.filter((n) => pathKey(n) === pathKey(part));
    let folderHere = false;
    if (same.length === 1)
      try {
        folderHere = statSync(ctx.vault().resolve([...out, same[0]].join("/"))).isDirectory();
      } catch {
        folderHere = false;
      }
    if (!folderHere) return [...out, ...parts.slice(i)].join("/");
    out.push(same[0] as string);
  }
  return out.join("/");
}

/** A path a new file is written at, after its folder. */
function newFilePath(ctx: Context, path: string): string {
  newFolderPath(ctx, folderOf(path));
  return userPath(ctx, path);
}

/** The file a person means: an exact path, the path with `.md` added, or a note's title or alias. */
export function fileFor(ctx: Context, name: string): string {
  const w = ctx.writer();
  for (const p of isPagePath(ctx, name) ? [name] : [name, `${name}.md`]) {
    try {
      if (w.hashOf(userPath(ctx, p)) !== null) return p;
    } catch {
      // Not a path the vault allows; try it as a title.
    }
  }
  return findNote(ctx, name).path;
}

/**
 * Whether a file counts as private: in the Private folder, or a note carrying a tag the settings
 * mark private. Fails closed, as classify.ts does: a note whose private tags cannot be read (the
 * settings unreadable, its own properties broken) or whose text is not there counts as private.
 */
export function isPrivate(ctx: Context, path: string, bytes: Buffer | null): boolean {
  return privacyAt(path, bytes?.toString("utf8") ?? null, readPolicy(ctx.vault())) !== "public";
}

/**
 * Text added at the end of a note as a paragraph of its own. The note's text is kept exactly, with
 * only the line breaks it needs added, in its own line ending; of the new text only blank lines at
 * its start and end go, so indentation and a trailing hard break stay.
 */
export function appended(existing: string, text: string): string {
  const kinds = new Set(existing.match(/\r\n|\r|\n/g));
  const nl = kinds.size === 1 ? ([...kinds][0] as string) : "\n";
  const added = paragraph(text);
  const gap =
    existing === "" || existing.endsWith(`${nl}${nl}`)
      ? ""
      : existing.endsWith(nl)
        ? nl
        : `${nl}${nl}`;
  return `${existing}${gap}${added}${nl}`;
}

/** Text to add, without the blank lines around it: its first line's indentation stays (code). */
const paragraph = (text: string) =>
  text.replace(/^([ \t]*\r?\n)+/, "").replace(/(\r?\n[ \t]*)+$/, "");

/** Today's date on this Mac, as a daily note's name. */
function today(now: number): string {
  return new Intl.DateTimeFormat("en-CA", {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date(now));
}

export const written = z.object({
  path: z.string(),
  hash: z.string(),
  /** Another app changed the file just after it was saved: read it again before going on. */
  changedAfter: z.boolean(),
  /** False if the save may not survive a power cut, because its folder could not be flushed. */
  durable: z.boolean(),
});

/** A write's result as a command reports it, with what the writer noticed. */
export const report = (path: string, r: WriteResult) => ({
  path,
  hash: r.hash,
  changedAfter: r.changedAfter,
  durable: r.durable,
});

/** Text for people, with the writer's warnings. */
export const saved = (verb: string) => (o: z.infer<typeof written>) =>
  [
    `${verb} ${o.path}`,
    o.changedAfter ? "Another app changed it just after; read it again before going on." : "",
    o.durable ? "" : "The disk did not confirm the save; it may not survive a power cut.",
  ]
    .filter(Boolean)
    .join("\n");

/** The most of a page's words `note new` judges a source by (`fromText`). */
const FROM_TEXT_MAX = 4_000_000;

export const noteNew = defineCommand({
  name: "note new",
  summary: "Create a note",
  input: z.object({
    name: z.string().min(1).describe("The note's name"),
    folder: z.string().default("").describe("Its folder, if not the vault's top"),
    text: z.string().default("").describe("What it says"),
    unlessTrashed: z
      .boolean()
      .default(false)
      .describe(
        "Make nothing if a note of that name or path is in the trash and no live note answers to it (what a link click sends)",
      ),
    exact: z
      .boolean()
      .default(false)
      .describe(
        "With unlessTrashed, only a trashed note at this very path counts, whatever else has its name (what Today sends for its day)",
      ),
    from: z
      .string()
      .max(1000)
      .optional()
      .describe(
        "The note a link to it is written in: if that note is private, or its privacy cannot be told, the new note is made in Private",
      ),
    fromText: z
      .string()
      .optional()
      .describe(
        `The note a link to it is written in, as it is now, unsaved words and all: private if these words are or its saved file is; past ${FROM_TEXT_MAX.toLocaleString("en-GB")} characters the saved file alone decides`,
      ),
  }),
  output: written.extend({ id: z.string() }),
  positional: ["name"],
  effects: WRITE,
  forAgents: "ask",
  clients: ["cli", "browser"],
  needsVault: true,
  run(ctx, { name, folder, text, unlessTrashed, exact, from, fromText }) {
    // Words past the cap are not read: the saved file alone decides, a source not there (or with
    // no path) counting as private, so a long note never stops its link (Claude's review, 5 December).
    const words = fromText !== undefined && fromText.length <= FROM_TEXT_MAX ? fromText : undefined;
    // A source with no path yet is judged by its words alone, as a saved note's would be.
    const secret = from
      ? sourcePrivate(ctx, from, words)
      : fromText !== undefined && (words === undefined || textPrivate(ctx, UNSAVED, words));
    const where = secret ? privateFolder(folder) : folder;
    // The trash is asked by the link's own name, as from any note; from a private note, only its
    // private notes are offered back (Stream E's recheck and Codex, 4 to 5 December 2026).
    if (unlessTrashed) refuseIfTrashed(ctx, folder, name, secret, exact);
    return makeNote(ctx, where, name, text, "New note");
  },
  format: (o) => saved("Created")(o),
});

/**
 * The folder for a note made from a link in a private note: the link's own folder under Private,
 * so words written in private never name a public note (rule 8; Codex's reviews of
 * a-link-unwritten, extending the decision of 4 December 2026).
 */
const privateFolder = (folder: string) =>
  inPrivateFolder(folder) ? folder : folder ? `${PRIVATE_FOLDER}/${folder}` : PRIVATE_FOLDER;

/**
 * The path a source with no path yet is judged at: no note can have it (a vault path never starts
 * with "/"), so no indexed note's verdict applies and the words alone decide (Codex's sixth review).
 */
const UNSAVED = "/Untitled.md";

/** Whether words at `path` count as private as the boundary judges them (`privacyNow`): their
 * folder, private tags and, for a saved answer, its sources; unknown counts as private. */
const textPrivate = (ctx: Context, path: string, text: string) =>
  privacyNow(ctx.vault(), path, text, ctx.index()) !== "public";

/**
 * Whether the note a link is written in counts as private (rule 8; Codex's reviews of
 * a-link-unwritten, 4 to 5 December 2026). Unknown counts as private throughout.
 *
 * - A path in the Private folder, its name in any case or Unicode form, is private.
 * - A folder on the way that is there and is a link, or not a folder, or cannot be looked at, or
 *   the file itself a link (looked at without following links, before and after the read, whether
 *   the read found the file or not) makes it private. A folder
 *   that is not there is no way round: nothing can be read through it.
 * - The file there is read exactly at its path and judged by its saved words and by the page's
 *   words (`fromText`), the stricter of the two, so a tag typed a moment ago counts.
 * - The file not there is judged by the page's words alone, and is private without them. Nothing
 *   of it was read, so nothing of a file that appears meanwhile can leave: the verdict rests on what
 *   the page holds, the user's own words on their own screen, and the new note's name comes from
 *   their own link.
 */
function sourcePrivate(ctx: Context, from: string, fromText: string | undefined): boolean {
  ctx.vault().resolve(from);
  if (inPrivateFolder(from)) return true;
  const root = ctx.vault().root;
  if (linkOnTheWay(root, from) || isLink(root, from)) return true;
  let saved: string;
  try {
    saved = ctx.vault().readExact(from).toString("utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") return true;
    if (linkOnTheWay(root, from) || isLink(root, from)) return true;
    return fromText === undefined || textPrivate(ctx, from, fromText);
  }
  if (linkOnTheWay(root, from) || isLink(root, from)) return true;
  return (
    textPrivate(ctx, from, saved) || (fromText !== undefined && textPrivate(ctx, from, fromText))
  );
}

/**
 * Whether the file at `path` under `root`, spelt as asked, is a link, or cannot be looked at. On a
 * disk that keeps case apart, a link to a note of the same name in another case passes the exact
 * read, so the link itself is looked at here (Codex's sixth review).
 */
function isLink(root: string, path: string): boolean {
  try {
    return lstatSync(join(root, path)).isSymbolicLink();
  } catch (error) {
    return (error as NodeJS.ErrnoException).code !== "ENOENT";
  }
}

/**
 * Whether a folder on `path`'s way under `root`, looked at without following links and spelt as
 * asked, is a link, is not a folder or cannot be looked at. The first folder that is not there
 * ends the look: nothing lies beyond it.
 */
function linkOnTheWay(root: string, path: string): boolean {
  let at = root;
  for (const part of path.split("/").slice(0, -1)) {
    at = join(at, part);
    try {
      const st = lstatSync(at);
      if (st.isSymbolicLink() || !st.isDirectory()) return true;
    } catch (error) {
      return (error as NodeJS.ErrnoException).code !== "ENOENT";
    }
  }
  return false;
}

/**
 * A link to a removed note (trash plan 4.6): when nothing live answers to the link's name and a note
 * in the trash does (by title, alias, path or file name), nothing is made; the answer lists every
 * such note, newest first, so the screen offers to put one back. A live note always wins. With
 * `exact`, only this path is asked about: a note of the same name in another folder, live or in the
 * trash, says nothing of this one.
 */
function refuseIfTrashed(
  ctx: Context,
  folder: string,
  name: string,
  onlyPrivate = false,
  exact = false,
): void {
  // The link as the note it would make: names and folders checked and trimmed as `note new` does.
  const path = notePath(folder, name);
  const target = path.replace(/\.md$/i, "");
  const folderPart = folderOf(path);
  // A live note answers first, to the link exactly as written (a name loses its `.md`, an alias
  // keeps it, in the resolver), and only one still on disk: the index may not have seen a note go
  // yet, and another of that name may still answer.
  const written = folderPart ? `${folderPart}/${name.trim()}` : name.trim();
  const live = ctx
    .index()
    .resolver()
    .resolveTarget(written, "", false, (p) => ctx.vault().stat(p) !== undefined);
  if (!exact && live.status === "ok" && live.to) return;
  // The trash's index as Pompom's own changes left it (each trash, restore and removal updates
  // it): a click never reads `.trash`, so it never waits on a large or rebuilt trash; one that
  // came by sync and was not read yet, or a big folder still being read, is not found. One that
  // cannot be opened finds nothing, never failing the click.
  let found: TrashNamed[] = [];
  try {
    if (trashPiece(ctx))
      found = trashIndexAt(ctx.cacheDir()).named(target, folderPart ? undefined : name);
  } catch {
    found = [];
  }
  if (onlyPrivate) found = found.filter((m) => m.private);
  const same = (p: string) => p.normalize("NFC").toLowerCase();
  if (exact) found = found.filter((m) => same(m.path) === same(path));
  if (found.length === 0) return;
  const first = found[0] as TrashNamed;
  throw new CommandError(
    "in_trash",
    found.length === 1
      ? `${first.title} is in the trash. Put it back, or make a new note.`
      : `${found.length} notes of that name are in the trash. Put one back, or make a new note.`,
    { deletions: JSON.stringify(found) },
  );
}

function isFolderAt(ctx: Context, path: string): boolean {
  try {
    return statSync(ctx.vault().resolve(path)).isDirectory();
  } catch {
    return false;
  }
}

/**
 * A new note, through the vault's own safe writes: refused, saying so plainly, if one of that name
 * is there already. Shared by `note new` and Bring into my vault (`opened bring`).
 */
export function makeNote(ctx: Context, folder: string, name: string, text: string, reason: string) {
  // Names checked (and put in one Unicode form) first; then each folder already there as the disk
  // spells it, which may be another form, so the writer finds it as it is.
  const checked = notePath(folder, name);
  const on = folderAsOnDisk(ctx, folderOf(checked));
  // Spelling a folder as the disk does never moves a note into or out of the Private folder.
  if (
    inPrivateFolder(checked) !== inPrivateFolder(on ? `${on}/${nameOf(checked)}` : nameOf(checked))
  )
    throw new CommandError(
      "refused",
      `The folder "${folderOf(checked)}" is spelt "${on}" on disk, and only one of them is the Private folder. Rename one of them first.`,
    );
  const path = newFilePath(ctx, on ? `${on}/${nameOf(checked)}` : nameOf(checked));
  const { text: content, id } = withNoteId(text);
  let r: WriteResult;
  try {
    r = ctx.writer().write({
      path,
      content,
      expected: null,
      author: AUTHOR,
      reason,
    });
  } catch (error) {
    // A note of that name already exists, spelt the same or differing only in case or Unicode
    // form, which Pompom counts as the same name: say so plainly.
    const spelt =
      error instanceof PathError ? /is named "([^"]+)" on disk/.exec(error.message) : null;
    if (error instanceof WriteConflict || spelt?.[1]?.toLowerCase().endsWith(".md")) {
      const inFolder = folderOf(path);
      const there = !spelt ? path : inFolder ? `${inFolder}/${spelt[1]}` : (spelt[1] as string);
      // A folder whose name ends in .md is no note to open.
      if (isFolderAt(ctx, there))
        throw new CommandError(
          "conflict",
          `There is already a folder called "${nameOf(there)}". Choose another name.`,
        );
      throw new CommandError(
        "conflict",
        `There is already a note called "${spelt ? (spelt[1] as string).replace(/\.md$/i, "") : name}". Open it, or choose another name.`,
        { path: there },
      );
    }
    throw error;
  }
  return { ...report(path, r), id };
}

/** Pins and table answers that must change with a save of `path`, when its privacy changes. */
function pinChange(
  ctx: Context,
  path: string,
  text: string,
): { ops: ChangeOp[]; toPrivate: boolean } | undefined {
  const w = ctx.writer();
  const snap = readPinSnapshot(w);
  const all = [...snap.pins.public, ...snap.pins.private];
  // Only an answer or pin to the note itself, or a folder or file it can change the look of.
  if (!all.some((p) => p === path || !/\.md$/i.test(p)) && !notPrivatePaths(snap).includes(path))
    return undefined;
  const view = { index: ctx.index(), vault: w.vault, texts: new Map([[path, text]]) };
  const next = reconciledPins(view, snap);
  const answers = notPrivateAfter(view, snap, []);
  const ops = notPrivateOps(answers, snap, pinsOps(next, snap));
  // Public paths must be removed before saving the words that make their note private.
  const toPrivate =
    next.private.some((p) => !snap.pins.private.includes(p)) ||
    answers.length < notPrivatePaths(snap).length;
  return ops.length > 0 ? { ops, toPrivate } : undefined;
}

/**
 * A save together with the pin changes it brings, as one change; the result is a save's. The ops
 * go in the order that is safe if the change is interrupted and then set aside (the note edited
 * again meanwhile): a pin going to the private file goes before the note is saved, so the note is
 * never saved with its pin still public; pins only becoming public wait for the note.
 */
function savedWithPins(
  w: ReturnType<Context["writer"]>,
  save: { path: string; text: string; expected: string; reason: string },
  pins: { ops: ChangeOp[]; toPrivate: boolean },
): WriteResult {
  const noteOp: ChangeOp = {
    op: "write",
    path: save.path,
    content: save.text,
    expected: save.expected,
    whole: true,
  };
  // The Private file first, then the settings: a pin is in one or both, never in neither.
  const isPrivateFile = (o: ChangeOp) => "path" in o && o.path === PRIVATE_PINS;
  const first = pins.ops.filter(isPrivateFile);
  const rest = pins.ops.filter((o) => !isPrivateFile(o));
  const { durable } = w.change({
    kind: "edit",
    author: AUTHOR,
    reason: save.reason,
    mayOpen: "typed",
    ops: pins.toPrivate ? [...first, ...rest, noteOp] : [noteOp, ...rest, ...first],
  });
  return {
    path: save.path,
    hash: sha256(Buffer.from(save.text, "utf8")),
    previous: save.expected,
    versionId: null,
    changedAfter: false,
    durable,
  };
}

/** How an editor names a save, the same each time it is tried again over the same version. */
export const saveNames = {
  save: z
    .string()
    .regex(/^[0-9a-f-]{32,36}$/)
    .optional()
    .describe(
      "A name of your own for this save: tried again with the same one, its answer lost, it goes on from the try that was made",
    ),
  attempt: z
    .number()
    .int()
    .min(1)
    .default(1)
    .describe(
      "Which try of the save named this is, counted up each time: one not above the last is refused",
    ),
};

export const noteWrite = defineCommand({
  name: "note write",
  summary: "Replace a note's text, if it is still the version you read",
  input: z.object({
    note: z.string().min(1).describe("A note's path, title or alias"),
    text: z.string().describe("The new text"),
    expected: z
      .string()
      .regex(/^[0-9a-f]{64}$/)
      .describe("The hash of the version you read"),
    reason: z
      .string()
      .min(1)
      .max(200)
      .regex(/^[^\r\n]*$/, "One line")
      .optional()
      .describe("What the save did, in words, such as Put back 3 paragraphs and a list"),
    checkpoint: z
      .boolean()
      .default(false)
      .describe(
        "Make this save a checkpoint of its own, named by the reason: what came before it is checkpointed first",
      ),
    ...saveNames,
  }),
  output: written.extend({
    /** The checkpoint this save became, with --checkpoint and the server running. */
    checkpoint: z.string().optional(),
  }),
  positional: ["note"],
  effects: WRITE,
  forAgents: "ask",
  clients: ["cli", "browser"],
  needsVault: true,
  async run(ctx, { note, text, expected: read, reason, checkpoint, save, attempt }) {
    const path = fileFor(ctx, note);
    const w = ctx.writer();
    // Looked at on disk, whatever hash was sent: text read from such bytes has lost their letters.
    refuseNotUtf8(w.read(path));
    // The editing session so far becomes a checkpoint first, so this save is one of its own.
    if (checkpoint) await ctx.settleHistory([path]);
    const before = checkpoint ? w.read(path) : null;
    // Again, as another app may have saved it meanwhile: nothing is awaited from here to the write.
    refuseNotUtf8(before);
    // This very save, tried before and its answer lost: the file holds what that try wrote, so this
    // one goes over it. Known by its name, never by its words, which another window may have saved
    // too; the writer still checks the file holds exactly that version.
    const expected =
      save === undefined
        ? read
        : expectedFor(
            w.records.lastSave(path),
            { hash: w.hashOf(path), made: w.madeOf(path) },
            save,
            attempt,
            read,
          );
    if (expected === undefined) throw new WriteConflict(path, w.hashOf(path));
    // A tag added or taken away may change which pin file a pinned note belongs in: then the save
    // and the move of the pin are one change, so neither can happen without the other.
    const pinOps = pinChange(ctx, path, text);
    const r = pinOps
      ? savedWithPins(w, { path, text, expected, reason: reason ?? "Edited" }, pinOps)
      : w.write({
          path,
          content: text,
          expected,
          author: AUTHOR,
          reason: reason ?? "Edited",
          mayOpen: "typed",
          whole: true,
        });
    if (save !== undefined && !r.changedAfter) {
      try {
        const made = w.madeOf(path);
        if (made && w.hashOf(path) === r.hash)
          w.records.setLastSave(path, { save, attempt, over: read, hash: r.hash, made }, ctx.now);
      } catch {
        // The save is made: without its name, a lost answer is said as a change from elsewhere.
      }
    }
    if (!checkpoint) return report(path, r);
    // The checkpoint holds exactly what this save wrote, never what another app wrote after it,
    // and is named only when it surely holds this save over the version it replaced.
    const bytes = Buffer.from(text, "utf8");
    const made = await ctx.checkpoint([path], {
      author: AUTHOR,
      message: reason ?? `Edited ${path}`,
      contents: new Map([[path, bytes]]),
    });
    const sure =
      made && before?.equals(bytes) === false
        ? await ctx.checkpointHolds(path, made, bytes, before)
        : false;
    return { ...report(path, r), ...(sure && made ? { checkpoint: made } : {}) };
  },
  format: saved("Saved"),
});

/**
 * The file a version is kept for: the note as `fileFor` finds it, or, when it is gone (renamed,
 * moved or removed by another tab, the terminal or another app since the page read it), the path
 * it was named by, if that is a note's path the vault could hold. Words typed in a note that then
 * went were kept nowhere, since the editor's last resort was refused with "no note" (hunt W, 14
 * November 2026); they are kept under the name they were typed at, where `history list` finds
 * them. Nothing is written to the vault either way.
 */
function fileOrGone(ctx: Context, name: string): string {
  // A note's path is that path, there or gone: never matched by title to another note, which
  // would keep the words where nobody looks, or a private note's words under a public one
  // (Claude's review of hunt W, 14 November 2026).
  if (!/\.md$/i.test(name)) return fileFor(ctx, name);
  let path: string;
  try {
    // The vault's own rules for a path a person names: inside it, nothing hidden.
    path = userPath(ctx, name);
  } catch {
    return fileFor(ctx, name);
  }
  return path;
}

export const noteKeep = defineCommand({
  name: "note keep",
  summary: "Keep a version of a note in recent saves without saving it to the note",
  input: z.object({
    note: z.string().min(1).describe("A note's path, title or alias"),
    text: z.string().describe("The version to keep"),
    why: z
      .enum(["theirs", "unsaved"])
      .default("theirs")
      .describe("Set aside for another app's version, or typed but not saved"),
  }),
  output: z.object({ path: z.string(), version: z.number() }),
  positional: ["note"],
  // Through the writer and its lock, as every change to Pompom's records is.
  effects: WRITE,
  forAgents: "ask",
  clients: ["cli", "browser"],
  needsVault: true,
  run(ctx, { note, text, why }) {
    const path = fileOrGone(ctx, note);
    let gone = false;
    try {
      gone = !existsSync(ctx.vault().resolve(path));
    } catch {
      gone = true;
    }
    const version = ctx.writer().records.keepVersion(path, Buffer.from(text, "utf8"), {
      gone,
      author: AUTHOR,
      reason: why === "theirs" ? "Set aside for another app's version" : "Typed but not saved",
      at: ctx.now,
    });
    return { path, version };
  },
  format: (o) => `Kept in the recent saves of ${o.path}.`,
});

export const noteAppend = defineCommand({
  name: "note append",
  summary: "Add a paragraph to the end of a note",
  input: z.object({
    note: z.string().min(1).describe("A note's path, title or alias"),
    text: z.string().min(1).describe("The paragraph to add"),
  }),
  output: written,
  positional: ["note", "text"],
  effects: WRITE,
  forAgents: "ask",
  clients: ["cli", "browser"],
  needsVault: true,
  run(ctx, { note, text }) {
    const path = fileFor(ctx, note);
    const w = ctx.writer();
    const bytes = w.read(path);
    if (!bytes) throw new CommandError("not_found", `${path} is not there.`);
    refuseNotUtf8(bytes);
    const r = w.write({
      path,
      content: appended(bytes.toString("utf8"), text),
      expected: sha256(bytes),
      author: AUTHOR,
      reason: "Added a paragraph",
    });
    return report(path, r);
  },
  format: saved("Added to"),
});

/** Whether a day's note has properties at most, and no words: only a small file is read to tell. */
function blankDay(ctx: Context, path: string): boolean {
  try {
    if (statSync(ctx.vault().resolve(path)).size > 2000) return false;
    const text = ctx.vault().readExact(path).toString("utf8");
    const at = propertiesAt(text);
    return at.kind !== "open" && !/\S/.test(text.slice(at.kind === "block" ? at.end : at.start));
  } catch {
    return false;
  }
}

export const dailyList = defineCommand({
  name: "daily list",
  summary: "Which days of a month have a daily note",
  input: z.object({
    month: z
      .string()
      .regex(/^\d{4}-\d{2}$/)
      .optional()
      .describe("The month, as YYYY-MM; this month when left out"),
  }),
  output: z.object({
    month: z.string(),
    days: z.array(z.string()),
    blank: z
      .array(z.string())
      .default([])
      .describe("Those of them whose note has no words yet: opened, and nothing written"),
  }),
  positional: ["month"],
  effects: READ,
  forAgents: "use",
  clients: ["cli", "browser"],
  needsVault: true,
  run(ctx, { month }) {
    const m = month ?? today(ctx.now).slice(0, 7);
    // Only the Daily folder is read, so this stays quick however large the vault.
    let names: string[] = [];
    try {
      names = readdirSync(ctx.vault().resolve("Daily"));
    } catch {
      names = [];
    }
    const days = names
      .filter((n) => n.startsWith(`${m}-`) && /^\d{4}-\d{2}-\d{2}\.md$/.test(n))
      .map((n) => n.slice(0, 10))
      .sort();
    return { month: m, days, blank: days.filter((d) => blankDay(ctx, `Daily/${d}.md`)) };
  },
  scoped({ scope, now }, { month }) {
    const m = month ?? today(now ?? Date.now()).slice(0, 7);
    return { month: m, days: scope.dailyDays(m), blank: [] };
  },
  format: (o) => (o.days.length ? o.days.join("\n") : `No daily notes in ${o.month}.`),
});

export const dailyShow = defineCommand({
  name: "daily show",
  summary: "Where a day's note is, and whether it exists yet",
  input: z.object({
    date: z
      .string()
      .regex(/^\d{4}-\d{2}-\d{2}$/)
      .optional()
      .describe("The day, as YYYY-MM-DD; today when left out"),
  }),
  output: z.object({ date: z.string(), path: z.string(), exists: z.boolean() }),
  positional: ["date"],
  effects: READ,
  forAgents: "use",
  clients: ["cli", "browser"],
  needsVault: true,
  run(ctx, { date }) {
    const day = date ?? today(ctx.now);
    const path = `Daily/${day}.md`;
    return { date: day, path, exists: ctx.writer().hashOf(path) !== null };
  },
  scoped({ scope, now }, { date }) {
    const day = date ?? today(now ?? Date.now());
    const path = `Daily/${day}.md`;
    return { date: day, path, exists: scope.dailyExists(path) };
  },
  format: (o) => (o.exists ? o.path : `${o.path} (not written yet)`),
});

/**
 * Add a paragraph asked for by name: asked again, it is added only if it is not in. The journal says
 * which, under a key of the name, the day and the words, so one name never stands for other words.
 * Where nothing can tell, the words are said not to be in: there twice, never lost.
 */
function appendOnce(w: VaultWriter, path: string, text: string, once: string) {
  const key = `daily-append:${sha256(Buffer.from([once, path, text].join("\0"), "utf8"))}`;
  const lines = (s: string) => s.replace(/\r\n?/g, "\n").split("\n");
  const words = lines(paragraph(text));
  /** How many times they stand in a text as lines of their own, never as part of other words. */
  const times = (bytes: Buffer | null | undefined) => {
    const all = lines(bytes?.toString("utf8") ?? "");
    return all.filter((_, i) => words.every((line, n) => all[i + n] === line)).length;
  };
  /** The day's answer if the words were added; if they were not, the note they are to go in. */
  const look = (): { added: z.infer<typeof written> } | { note: Buffer | null } => {
    let was = w.changeKeyed(key);
    if (was && !SETTLED.has(was.state)) {
      // Left part way, by a crash or a disk that did not confirm: finished first.
      w.finishLeftovers();
      was = w.changeKeyed(key);
    }
    if (was?.state === "done" || was?.state === "open") {
      // Added, whatever became of the note since: a note that cannot be read just now is no reason
      // to say they were not, and have them added again.
      let hash = "";
      try {
        hash = w.hashOf(path) ?? "";
      } catch {}
      return { added: { path, hash, changedAfter: false, durable: was.state === "done" } };
    }
    // Set aside: another app wrote the note in the same moment, so only the note can say.
    const aside = was?.state === "needs-you" ? was : undefined;
    let note: Buffer | null;
    try {
      note = w.read(path);
    } catch (error) {
      if (!aside) throw error;
      throw new CommandError("failed", "The day's note cannot be read just now.", { ask: "again" });
    }
    // Only now: words already in are said to be in, whatever the note holds since.
    refuseNotUtf8(note);
    // Never asked for, or its write failed and was taken back, or was undone. Never judged by the
    // text then: the same words may be there by another ask, or the user's own.
    if (!aside) return { note };
    const file = w.changeInfo(aside.id)?.files[0];
    const known = file?.op === "create" || !!file?.before;
    if (note && known && times(note) > times(file?.before))
      return { added: { path, hash: sha256(note), changedAfter: true, durable: true } };
    throw new CommandError(
      "conflict",
      "The day's note changed while these words were being added, so they were not.",
    );
  };
  const first = look();
  if ("added" in first) return first.added;
  // The very note judged above is the one written to: changed since, the write is refused.
  const bytes = first.note;
  const content = bytes
    ? appended(bytes.toString("utf8"), text)
    : withNoteId(`${paragraph(text)}\n`).text;
  try {
    const r = w.change({
      kind: "daily append",
      author: AUTHOR,
      reason: bytes ? "Added a paragraph" : "New daily note",
      key,
      // Judged again under the writer's lock: two asks at once add one paragraph.
      precondition: () => (w.changeKeyed(key)?.state ?? "reversed") === "reversed",
      ops: [
        bytes
          ? { op: "write", path, content, expected: sha256(bytes) }
          : { op: "create", path, content },
      ],
    });
    return { path, hash: sha256(Buffer.from(content)), changedAfter: false, durable: r.durable };
  } catch (error) {
    // The journal says how it ended, never the error: another ask may have added them.
    const last = look();
    if ("added" in last) return last.added;
    throw error;
  }
}
/** How a change can have ended, for good. */
const SETTLED = new Set(["done", "reversed", "needs-you"]);

export const dailyAppend = defineCommand({
  name: "daily append",
  summary: "Add a paragraph to today's daily note, creating it if needed",
  input: z.object({
    text: z.string().min(1).describe("The paragraph to add"),
    date: z
      .string()
      .regex(/^\d{4}-\d{2}-\d{2}$/)
      .optional()
      .describe("Another day, as YYYY-MM-DD"),
    once: z
      .string()
      .regex(/^[0-9a-f-]{8,64}$/)
      .optional()
      .describe(
        "With a date: a name for this request, 8 to 64 digits, letters a to f and hyphens, as a UUID. Asked again with the same one within a week, as when no answer came, the paragraph is not added twice",
      ),
  }),
  output: written,
  positional: ["text"],
  effects: WRITE,
  forAgents: "ask",
  clients: ["cli", "browser"],
  needsVault: true,
  run(ctx, { text, date, once }) {
    const path = `Daily/${date ?? today(ctx.now)}.md`;
    const w = ctx.writer();
    if (once) {
      // Asked again after midnight, "today" would be another day, and the words in both.
      if (!date)
        throw new CommandError("usage", "A request with a name needs its day too: --date.");
      return appendOnce(w, path, text, once);
    }
    const bytes = w.read(path);
    refuseNotUtf8(bytes);
    const r = bytes
      ? w.write({
          path,
          content: appended(bytes.toString("utf8"), text),
          expected: sha256(bytes),
          author: AUTHOR,
          reason: "Added a paragraph",
        })
      : w.write({
          path,
          content: withNoteId(`${paragraph(text)}\n`).text,
          expected: null,
          author: AUTHOR,
          reason: "New daily note",
        });
    return report(path, r);
  },
  format: saved("Added to"),
});

const moved = z.object({
  from: z.string(),
  to: z.string(),
  updated: z.array(z.object({ path: z.string(), links: z.number() })),
  /** The change's number: pompom change undo <number> reverses the whole move. */
  change: z.number(),
  /** False if the disk did not confirm the move; it is checked again at the next start. */
  durable: z.boolean(),
  /** The files this move made private: a move into Private asks nothing and says so after. */
  becamePrivate: z.array(z.string()).optional(),
});
const formatMoved = (o: z.infer<typeof moved>) => {
  const links = o.updated.reduce((n, u) => n + u.links, 0);
  return `Moved ${o.from} to ${o.to}${links ? `, and updated ${links} link${links === 1 ? "" : "s"} in ${o.updated.length} note${o.updated.length === 1 ? "" : "s"}` : ""}.${o.becamePrivate?.some((p) => pathKey(p) === pathKey(o.to) || pathKey(p) === pathKey(o.from)) ? " It is now private: kept out of Ask Pompom and notifications." : ""}`;
};

/** Move a file and keep every link reaching it, as one change that finishes whole or not at all. */
/** A file's name as people say it: a note without its `.md`. */
export const titleOf = (path: string) => nameOf(path).replace(/\.md$/i, "");

async function moveFile(
  ctx: Context,
  from: string,
  to: string,
  reason: string,
  privacy?: "accept",
  confirm?: string,
  /** The hash of the version the asker saw: the note moved is that version, or nothing moves. */
  seen?: string,
) {
  // The Guidelines note stays where AI tools look for it, for every route (agent guidelines
  // plan, section 4); a case-only rename of another spelling into it is a move of that note.
  if (isGuidelines(from)) throw new PlainError("guidelines_fixed", GUIDELINES_FIXED);
  userPath(ctx, to);
  // The index must have every change so far, or a link written a moment ago would be missed.
  await ctx.options.settle?.();
  // Asked about privacy here, after the wait and with nothing to wait for before the change, so
  // the note judged is the note moved: an edit or a settings change meanwhile is judged too.
  // An acceptance counts only for this note under these settings: from a browser it must carry
  // the token the question gave, and the terminal's is judged the same way (Codex, 14 October 2026).
  const changedSinceSeen = () =>
    new CommandError(
      "conflict",
      `${titleOf(from)} changed since it was shown, so it was not moved. Look at it again first.`,
    );
  // Seen: judged after the wait too, so a note replaced meanwhile is never the one moved.
  if (seen !== undefined && ctx.writer().hashOf(from) !== seen) throw changedSinceSeen();
  const judged = askPrivacy(ctx, from, to, { privacy, confirm });
  const plan = planMove(ctx.index(), ctx.writer(), from, to);
  if (seen !== undefined) {
    const op = plan.ops.find(
      (o) => (o.op === "move" && o.from === from) || (o.op === "delete" && o.path === from),
    );
    if (!op || !("expected" in op) || op.expected !== seen) throw changedSinceSeen();
  }
  // The note moved is the one judged, under the settings judged: a plain move, or the note
  // deleted here and made there with its own links changed. If either changed, nothing moves.
  if (judged) {
    const moving = plan.ops.find(
      (o) => (o.op === "move" && o.from === from) || (o.op === "delete" && o.path === from),
    );
    const expected = moving && "expected" in moving ? moving.expected : null;
    if (expected !== judged.hash || JSON.stringify(readPolicy(ctx.vault())) !== judged.policy)
      throw new CommandError(
        "conflict",
        "The note changed just now; nothing was moved. Try again.",
      );
  }
  // A note the move rewrites that its privacy was judged from must be the very bytes judged: a
  // sync changing it between the two reads refuses (Codex's second recheck, 18 November 2026).
  const judgedAt = new Map(judged.embedders);
  for (const op of plan.ops)
    if (
      "path" in op &&
      judgedAt.has(op.path) &&
      "expected" in op &&
      op.expected !== judgedAt.get(op.path)
    )
      throw new CommandError(
        "conflict",
        `${op.path} changed just now; nothing was moved. Try again.`,
      );
  // A pin to what moved follows it, in the same change, on the side its privacy puts it.
  const w = ctx.writer();
  const own = w.read(from)?.toString("utf8") ?? null;
  const snap = readPinSnapshot(w);
  // The user's topic names anchored to this note follow it (the Graph).
  const named = followRename(w, { from, to });
  const pinned = notPrivateOps(
    notPrivateAfter({ index: ctx.index(), vault: w.vault }, snap, [{ from, to }], () => own),
    snap,
    [
      ...pinsOps(
        pinsAfter({ index: ctx.index(), vault: w.vault }, snap, { from, to }, () => own),
        snap,
        named.edit.edit,
      ),
      ...named.edit.ops,
    ],
  );
  // Who made the note goes with it, put in place before the move so the index catching up first
  // cannot lose it; taken back if the move does not happen.
  const carried = ctx.index().carryOrigin(from, to);
  let made: { id: number; durable: boolean };
  try {
    made = w.change({
      kind: "move",
      author: AUTHOR,
      reason,
      ops: [...plan.ops, ...pinned],
      // Made only while the notes outside it that its privacy was judged from are as judged: a
      // sync tagging one meanwhile refuses the move (Codex's recheck, 18 November 2026).
      // Bound to the settings judged, embedders or none: a sync changing the private tags after
      // the check above refuses the move rather than making it under other settings (Codex,
      // 23 November 2026, pre-existing; it matters more now a move into Private asks nothing).
      guard: guardOf(JSON.parse(judged.policy), depsOutside(judged.embedders, plan.ops)),
    });
  } catch (error) {
    if (carried) ctx.index().dropOrigin(to);
    throw error;
  }
  const { id, durable } = made;
  // The Graph's map keeps the note's topic and place at its new path, id or no id.
  followMapRename(ctx.index(), { from, to });
  return {
    from,
    to,
    updated: plan.updated,
    change: id,
    durable,
    ...(judged.becomesPrivate.length > 0 ? { becamePrivate: judged.becomesPrivate } : {}),
  };
}

export const noteRename = defineCommand({
  name: "note rename",
  summary: "Rename a note or file, updating the links to it",
  input: z.object({
    note: z.string().min(1).describe("A note's path, title or alias"),
    name: z.string().min(1).describe("The new name"),
  }),
  output: moved,
  positional: ["note", "name"],
  effects: WRITE,
  forAgents: "ask",
  clients: ["cli", "browser"],
  needsVault: true,
  run(ctx, { note, name }) {
    const from = fileFor(ctx, note);
    const folder = folderOf(from);
    const isNote = /\.md$/i.test(from);
    const to = isNote
      ? notePath(folder, name)
      : `${folder ? `${folder}/` : ""}${checkName(name, "A file's name")}`;
    return moveFile(ctx, from, to, `Renamed ${titleOf(from)} to ${titleOf(to)}`);
  },
  format: formatMoved,
});

/** A day's note: `Daily/YYYY-MM-DD.md`. */
const isDailyNote = (path: string) => /^daily\/\d{4}-\d{2}-\d{2}\.md$/.test(pathKey(path));

/**
 * Refuse a move that changes how private a file is, unless accepted. Moving out of Private asks
 * unless the file is certainly private where it goes (a private tag, known to be private): an
 * unknown answer there could turn out public. Moving a public file anywhere it is not public asks.
 */
function privacyOfMove(ctx: Context, from: string, to: string) {
  const w = ctx.writer();
  const bytes = w.read(from);
  const policy = readPolicy(ctx.vault());
  const judged = judgeMoves(
    {
      index: ctx.index(),
      writer: w,
      policy,
      texts: textsOf([from], (p) => (p === from ? bytes : null)),
    },
    [{ from, to }],
  );
  return {
    leaving: judged.becomesPublic.length > 0,
    entering: judged.becomesPrivate.length > 0,
    becomesPublic: judged.becomesPublic,
    becomesPrivate: judged.becomesPrivate,
    hash: bytes ? sha256(bytes) : null,
    embedders: judged.embedders,
    policy,
  };
}

/**
 * The words of the notes among `paths`, for judging their moves: a note, unlike a picture, is
 * judged by its words and its place; a picture by the notes that link to it, as the index judges
 * it, so moving or undoing one asks as a move in Files does (pre-existing, found in the files-many
 * review, 18 November 2026).
 */
function textsOf(paths: string[], read: (path: string) => Buffer | null): Map<string, string> {
  const out = new Map<string, string>();
  for (const p of paths) {
    if (!/\.md$/i.test(p)) continue;
    const bytes = read(p);
    if (bytes) out.set(p, bytes.toString("utf8"));
  }
  return out;
}

function askPrivacy(
  ctx: Context,
  from: string,
  to: string,
  answer?: { privacy?: "accept" | undefined; confirm?: string | undefined },
): {
  hash: string | null;
  policy: string;
  embedders: Array<[string, string | null]>;
  becomesPrivate: string[];
} {
  const { leaving, becomesPublic, becomesPrivate, hash, embedders, policy } = privacyOfMove(
    ctx,
    from,
    to,
  );
  // Bound to the verdict too: a picture that appears meanwhile changes what the answer covers,
  // though no file judged changed (Codex, 18 November 2026).
  const token = tokenOf({ move: from, to, hash, embedders, becomesPublic, becomesPrivate, policy });
  // Only a move that makes something no longer private asks; one that only makes notes private
  // moves at once and says so with Undo (23 November 2026). The verdict still binds the move.
  if (leaving && !(answer && accepted(ctx, answer.privacy, answer.confirm, token)))
    throw new PlainError("privacy_change", privacyWords(becomesPublic, becomesPrivate, from), {
      becomes: leaving ? "public" : "private",
      flag: "--privacy accept",
      token,
    });
  return { hash, policy: JSON.stringify(policy), embedders, becomesPrivate };
}

/** Whether a file is at a path, counting one spelt differently that the disk would open instead. */
export function taken(ctx: Context, path: string): boolean {
  try {
    return ctx.writer().hashOf(path) !== null;
  } catch {
    return true;
  }
}

/** The first free name in a folder after a taken one: "Kick-off 2", then "Kick-off 3". */
function freeName(ctx: Context, folder: string, name: string): string {
  const dot = /\.md$/i.test(name) ? name.length - 3 : name.lastIndexOf(".");
  const stem = dot > 0 ? name.slice(0, dot) : name;
  const ext = dot > 0 ? name.slice(dot) : "";
  for (let n = 2; n < 1000; n++) {
    const candidate = `${stem} ${n}${ext}`;
    if (!taken(ctx, folder ? `${folder}/${candidate}` : candidate)) return candidate;
  }
  throw new CommandError("refused", `Too many files are called ${stem} there.`);
}

/** "2 notes and 1 file": notes and other files counted apart. */
const countOfFiles = (paths: string[]) => {
  const notes = paths.filter((p) => /\.md$/i.test(p)).length;
  const files = paths.length - notes;
  return [
    notes ? `${notes} note${notes === 1 ? "" : "s"}` : "",
    files ? `${files} file${files === 1 ? "" : "s"}` : "",
  ]
    .filter(Boolean)
    .join(" and ");
};

/**
 * The question for a move or an undo: the note's own words when it alone changes, otherwise what
 * changes counted, a picture or PDF named as a file (Claude review, 18 November 2026).
 */
function privacyWords(out: string[], into: string[], self?: string): string {
  const alone = (paths: string[]) =>
    paths.length === 1 && /\.md$/i.test(paths[0] as string) && (!self || paths[0] === self);
  if (out.length > 0)
    return alone(out) && into.length === 0
      ? PRIVACY_OUT
      : `${self ? "After this move" : "Undoing this"}, ${countOfFiles(out)} will no longer be private: ${out.length === 1 ? "it" : "they"} may then be sent to Claude by Ask Pompom, and shown in notifications.${into.length ? ` And ${countOfFiles(into)} will become private.` : ""}`;
  return alone(into)
    ? PRIVACY_IN
    : `${self ? "After this move" : "Undoing this"}, ${countOfFiles(into)} will become private: kept out of Ask Pompom and notifications.`;
}

export const PRIVACY_OUT =
  "Moved out of Private, this note will no longer be private: its words may then be sent to Claude by Ask Pompom, and shown in notifications.";
export const PRIVACY_IN =
  "Moved into Private, this note becomes private: it will be kept out of Ask Pompom and notifications.";
export const DAILY_OUT =
  "This is a daily note. Moved out of Daily, it is no longer that day's note, and its tasks lose their day.";

export const noteMove = defineCommand({
  name: "note move",
  summary: "Move a note or file to another folder, updating the links to it",
  input: z.object({
    note: z.string().min(1).describe("A note's path, title or alias"),
    folder: z.string().describe("The folder to move it to; empty for the vault's top"),
    name: z
      .string()
      .min(1)
      .optional()
      .describe("A new name for it there, such as when its own name is taken"),
    privacy: z
      .enum(["accept"])
      .optional()
      .describe("accept: go ahead when the move changes whether the note is private"),
    daily: z
      .enum(["accept"])
      .optional()
      .describe("accept: go ahead when the move takes a daily note out of Daily"),
    confirm: z
      .string()
      .optional()
      .describe(
        "The token the privacy question gave: the acceptance holds only if nothing changed",
      ),
    expected: z
      .string()
      .optional()
      .describe("The hash of the version you saw: nothing moves if the note changed since"),
  }),
  output: moved,
  positional: ["note", "folder"],
  effects: WRITE,
  forAgents: "ask",
  clients: ["cli", "browser"],
  needsVault: true,
  run(ctx, { note, folder, name, privacy, daily, confirm, expected }) {
    const from = fileFor(ctx, note);
    // Moved only as it was seen (the private suggestion's Move, which answers the privacy
    // question itself, binds it to the note on screen: Codex, 23 November 2026).
    if (expected !== undefined && ctx.writer().hashOf(from) !== expected)
      throw new CommandError(
        "conflict",
        `${titleOf(from)} changed since it was shown, so it was not moved. Look at it again first.`,
      );
    const f = checkFolder(folder);
    const isNote = /\.md$/i.test(from);
    const base =
      name === undefined
        ? nameOf(from)
        : isNote
          ? `${checkName(name.replace(/\.md$/i, ""), "A note's name")}.md`
          : checkName(name, "A file's name");
    const to = f ? `${f}/${base}` : base;
    newFilePath(ctx, to);
    if (from === to) throw new CommandError("usage", "It is already there.");
    // A name taken where it would go: offer the next free one rather than only refusing.
    if (pathKey(from) !== pathKey(to) && taken(ctx, to)) {
      const free = freeName(ctx, f, base);
      throw new CommandError(
        "name_taken",
        `There is already a ${titleOf(base)} in ${f || "the top of the vault"}. The next free name is ${titleOf(free)}.`,
        { name: titleOf(free), flag: `--name "${titleOf(free)}"` },
      );
    }
    // A daily note moved away stops being its day's note: asked first.
    if (daily !== "accept" && isDailyNote(from) && !isDailyNote(to))
      throw new PlainError("daily_change", DAILY_OUT, { flag: "--daily accept" });
    // Whether it changes how private the note is is asked as it moves, after the index has
    // caught up (moveFile): only the folder changes, never the note's tags, so a private tag
    // keeps a note private wherever it goes, and then there is nothing to ask.
    const where = folderOf(to) || "the top of the vault";
    return moveFile(
      ctx,
      from,
      to,
      base === nameOf(from)
        ? `Moved ${titleOf(from)} to ${where}`
        : `Moved ${titleOf(from)} to ${where} as ${titleOf(to)}`,
      privacy,
      confirm,
      expected,
    );
  },
  format: formatMoved,
});

/** Folders a note is not suggested to move into: day notes have their own place. */
const NOT_SUGGESTED = new Set(["daily"]);

export const folders = defineCommand({
  name: "folders",
  summary: "The vault's folders, how many notes each holds, and the likeliest ones for a note",
  input: z.object({
    note: z
      .string()
      .optional()
      .describe("A note to suggest folders for, by where its linked notes live"),
  }),
  output: z.object({
    /** Every folder with notes in it or below it, with how many notes, in name order; "" is the top. */
    folders: z.array(z.object({ path: z.string(), notes: z.number() })),
    /** Where notes were most recently made or moved to, newest first. */
    recent: z.array(z.string()),
    /** Where the notes this note links to and from mostly live, most first. */
    related: z.array(z.string()),
  }),
  positional: ["note"],
  effects: READ,
  forAgents: "use",
  clients: ["cli", "browser"],
  needsVault: true,
  run(ctx, { note }) {
    const db = ctx.index().db;
    const counts = new Map<string, number>();
    const rows = db.prepare("select folder, count(*) n from notes group by folder").all() as {
      folder: string;
      n: number;
    }[];
    let top = 0;
    for (const r of rows) {
      top += r.n;
      if (!r.folder) continue;
      const parts = r.folder.split("/");
      for (let i = 1; i <= parts.length; i++) {
        const p = parts.slice(0, i).join("/");
        counts.set(p, (counts.get(p) ?? 0) + r.n);
      }
    }
    const path = note ? fileFor(ctx, note) : undefined;
    const here = path === undefined ? undefined : folderOf(path);
    const suggested = (f: string) =>
      f !== here &&
      (f === "" || counts.has(f)) &&
      !NOT_SUGGESTED.has(f.split("/")[0]?.toLowerCase() ?? "");

    const recent: string[] = [];
    for (const p of ctx.writer().records.arrivals(200)) {
      if (!/\.md$/i.test(p) || p.startsWith(".")) continue;
      const f = folderOf(p);
      if (suggested(f) && !recent.includes(f)) recent.push(f);
      if (recent.length === 3) break;
    }

    const by = new Map<string, number>();
    if (path !== undefined) {
      const linked = db
        .prepare(
          `select n2.folder f from links l join notes n1 on n1.id = l.src join notes n2 on n2.path = l.dest
             where n1.path = ? and n2.path != n1.path
           union all
           select n1.folder f from links l join notes n1 on n1.id = l.src join notes n2 on n2.path = l.dest
             where n2.path = ? and n1.path != n2.path`,
        )
        .all(path, path) as { f: string }[];
      for (const { f } of linked) if (suggested(f)) by.set(f, (by.get(f) ?? 0) + 1);
    }
    const related = [...by]
      .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
      .slice(0, 3)
      .map(([f]) => f);
    return {
      folders: [{ path: "", notes: top }]
        .concat([...counts].map(([p, notes]) => ({ path: p, notes })))
        .sort((a, b) => a.path.localeCompare(b.path)),
      recent,
      related,
    };
  },
  format: (o) =>
    [
      ...(o.recent.length ? [`Recent: ${o.recent.map((f) => f || "(top)").join(", ")}`] : []),
      ...(o.related.length ? [`Related: ${o.related.map((f) => f || "(top)").join(", ")}`] : []),
      ...o.folders.map((f) => `${f.path || "(top)"}  ${f.notes}`),
    ].join("\n"),
});

const deletion = z.object({
  id: z.string(),
  /** The file; for a folder trashed whole, the folder; for notes removed together, their common folder. */
  path: z.string(),
  deletedAt: z.number(),
  private: z.boolean(),
  /** A folder trashed whole is one deletion: how many files and notes it holds. */
  folder: z.boolean(),
  /** Several notes removed in one action, kept together as one deletion. */
  picked: z.boolean(),
  /** Notes and folders picked together: what was picked, in words ("3 notes and 2 folders"). */
  name: z.string().optional(),
  files: z.number(),
  notes: z.number(),
  /** When it leaves the trash: 30 days after it went, if history holds it by then. */
  leaves: z.number(),
  /** Files past that day that stay, because history does not hold their exact bytes. */
  kept: z.number(),
  /** Files past that day missing from the trash for now (a sync part way), kept listed. */
  missing: z.number(),
  /** Dated more than a day ahead of this clock: a wrong date, which never stops emptying. */
  future: z.boolean(),
  /** A single note's title and first words, once the trash's index has read it. */
  title: z.string().optional(),
  first: z.string().optional(),
});

/** A deletion as `trash list` and `note trash` show it. */
const deletionRow = (d: Deletion, now: number, kept: ReturnType<typeof keptFiles> = new Map()) => {
  const entries = entriesOf(d);
  const here = kept.get(d.id) ?? [];
  const count = (why: KeptWhy) =>
    entries.filter((e) => here.some((k) => k.path === e.path && k.why === why)).length;
  return {
    id: d.id,
    path: d.path,
    deletedAt: d.deletedAt,
    private: d.private,
    folder: d.entries !== undefined && !d.picked,
    picked: d.picked === true,
    ...(d.roots?.length ? { name: groupName(d.roots) } : {}),
    files: entries.length,
    notes: entries.filter((e) => /\.md$/i.test(e.path)).length,
    leaves: d.deletedAt + TRASH_DAYS * DAY,
    kept: count("not in history"),
    missing: count("missing"),
    future: d.deletedAt > now + DAY,
  };
};

const DAY = 24 * 60 * 60 * 1000;

export const noteTrash = defineCommand({
  name: "note trash",
  summary: "Move a note or file to the trash, where it stays for 30 days",
  input: z.object({
    note: z.string().min(1).describe("A note's path, title or alias"),
    also: z
      .array(z.string().min(1))
      .max(LIMITS.notes - 1)
      .optional()
      .describe(
        'Other notes or files removed in the same action, as JSON (["A", "B"]): all of them become one deletion, put back together or each alone',
      ),
    guidelines: z
      .enum(["accept"])
      .optional()
      .describe("accept: go ahead when the AGENTS note, which agents read first, is among them"),
  }),
  output: deletion,
  positional: ["note"],
  effects: WRITE,
  forAgents: "ask",
  clients: ["cli", "browser"],
  needsVault: true,
  async run(ctx, { note, also, guidelines }) {
    const paths: string[] = [];
    for (const name of [note, ...(also ?? [])]) {
      const p = fileFor(ctx, name);
      if (!paths.some((q) => pathKey(q) === pathKey(p))) paths.push(p);
    }
    // The Guidelines note asks once for the whole action (agent guidelines plan, section 5).
    if (guidelines !== "accept" && paths.some(isGuidelines))
      throw new PlainError("guidelines_trash", GUIDELINES_TRASH, { flag: "--guidelines accept" });
    const w = ctx.writer();
    // History is not waited for: the change records each one's last version, its author and its
    // privacy, unsaved typing included (the screen saves first), and history commits that
    // version, then the removal, after the move (trash plan 4.7, 4.12).
    const snap = readPinSnapshot(w);
    // Their pins go with them, in the same change, and are recorded so putting back pins again.
    // A pin is matched in any letter case or Unicode form, as the vault compares names, and is
    // recorded under the note's own spelling, the one it comes back at.
    const byKey = new Map(paths.map((p) => [pathKey(p), p]));
    const taken: Array<{ path: string; private: boolean }> = [];
    const hits: string[] = [];
    for (const [list, priv] of [
      [snap.pins.public, false],
      [snap.pins.private, true],
    ] as const)
      for (const pin of list) {
        const path = byKey.get(pathKey(pin));
        if (path === undefined) continue;
        hits.push(pin);
        if (!taken.some((t) => t.path === path)) taken.push({ path, private: priv });
      }
    const view = { index: ctx.index(), vault: w.vault };
    let pins = snap.pins;
    for (const path of new Set([...paths, ...hits]))
      pins = pinsAfter(view, { ...snap, pins }, { from: path, to: null });
    // A topic name anchored to them loses that anchor, and goes only with its last (the Graph).
    const named = followRename(
      w,
      paths.length === 1 ? { from: paths[0] as string, to: null } : { from: paths, to: null },
    );
    const pinned = notPrivateOps(
      notPrivateAfter(
        view,
        snap,
        paths.map((from) => ({ from, to: null })),
      ),
      snap,
      [...pinsOps(pins, snap, named.edit.edit), ...named.edit.ops],
    );
    if (paths.length === 1) {
      const path = paths[0] as string;
      // A file as the attachment rules judge it too: one only private notes embed is private.
      const judged = w.read(path);
      if (!judged) throw new CommandError("not_found", `${path} is not there.`);
      const priv =
        isPrivate(ctx, path, judged) ||
        (/\.md$/i.test(path)
          ? ctx.index().unsettledKeys().has(pathKey(path))
          : ctx.index().attachmentPrivacy(path) !== "public");
      const { id, ops } = trashOps(w, path, {
        author: AUTHOR,
        now: ctx.now,
        private: priv,
        pins: taken,
        judged,
      });
      w.change({
        kind: "trash",
        author: AUTHOR,
        reason: `Moved ${path} to the trash`,
        ops: [...ops, ...pinned],
      });
      trashChanged(ctx, [id]);
      return deletionRow(
        { id, path, hash: "", deletedAt: ctx.now, private: priv, author: AUTHOR },
        ctx.now,
      );
    }
    // Several, picked together: one grouped deletion, within what one change may hold.
    const policy = readPolicy(ctx.vault());
    const entries: Entry[] = [];
    const unsettled = ctx.index().unsettledKeys();
    let bytes = 0;
    for (const path of paths) {
      const b = w.read(path);
      if (!b) throw new CommandError("not_found", `${path} is not there.`);
      bytes += b.length;
      entries.push({
        path,
        hash: sha256(b),
        // Anything not known to be public stays private in the trash, as a folder's files do.
        // A file by the attachment rules too: one only private notes embed is private.
        private: /\.md$/i.test(path)
          ? privacyAt(path, b.toString("utf8"), policy) !== "public" || unsettled.has(pathKey(path))
          : inPrivateFolder(path) || ctx.index().attachmentPrivacy(path) !== "public",
      });
    }
    if (bytes > LIMITS.bytes)
      throw new CommandError(
        "refused",
        `These hold more than ${LIMITS.bytes / 1024 / 1024} MB, more than one change may hold in this release. Move them to the trash in smaller groups.`,
      );
    const { id, ops } = trashPickedOps(entries, { author: AUTHOR, now: ctx.now, pins: taken });
    w.change({
      kind: "trash",
      author: AUTHOR,
      reason: `Moved ${paths.length} ${entries.every((e) => /\.md$/i.test(e.path)) ? "notes" : "files"} to the trash`,
      ops: [...ops, ...pinned],
    });
    trashChanged(ctx, [id]);
    return deletionRow(
      {
        id,
        path: commonFolder(paths),
        hash: "",
        deletedAt: ctx.now,
        private: entries.some((e) => e.private),
        author: AUTHOR,
        entries,
        picked: true,
      },
      ctx.now,
    );
  },
  format: (o) =>
    o.picked
      ? `Moved ${o.files} ${o.files === o.notes ? "notes" : "files"} to the trash together. pompom trash restore ${o.id} puts them back.`
      : `Moved ${o.path} to the trash. pompom trash restore ${o.id} puts it back.`,
});

/** Whether the trash's search and its index are on (the `trash` piece, trash plan D9). */
export const trashPiece = (ctx: Context) => (ctx.options.features ?? featuresAtStart()).trash;

/**
 * Tell the trash's index that these deletions changed (a trash, a restore, a forget, emptying), or
 * all of it when no ids are named: what changed is read again now, a big folder's files in the
 * background. Never fails the change: the next read brings the index up to date anyway.
 */
export function trashChanged(ctx: Context, ids?: string[]): void {
  if (!trashPiece(ctx)) return;
  try {
    const index = trashIndexAt(ctx.cacheDir());
    const reader = trashReader(ctx.vault().root);
    if (index.update(reader, ids ? { ids } : {}).pending > 0)
      index.finish(reader).catch(() => {
        // Left part read: the next read carries on.
      });
  } catch {
    // The cache cannot be written: reads fall back to the manifests.
  }
}

/** The trash's index brought up to date with `.trash`, or undefined if the cache cannot hold it. */
export function currentTrashIndex(ctx: Context): TrashIndex | undefined {
  if (!trashPiece(ctx)) return undefined;
  try {
    const index = trashIndexAt(ctx.cacheDir());
    index.update(trashReader(ctx.vault().root));
    return index;
  } catch {
    return undefined;
  }
}

/** One page of deletions, newest first, from a list already in that order. */
function pageOf(all: Deletion[], limit: number, after: string | undefined) {
  const c = parseCursor(after);
  const from = c
    ? all.filter((d) => d.deletedAt < c.at || (d.deletedAt === c.at && d.id < c.id))
    : all;
  const deletions = from.slice(0, limit);
  const last = deletions.at(-1);
  return { deletions, ...(from.length > limit && last ? { next: cursorOf(last) } : {}) };
}

export const trashList = defineCommand({
  name: "trash list",
  summary: "What is in the trash, newest first",
  input: z.object({
    limit: z.number().int().min(1).max(1000).default(200).describe("How many on one page"),
    after: z
      .string()
      .optional()
      .describe("Where the page before ended (its `next`), for the page after it"),
  }),
  output: z.object({
    deletions: z.array(deletion),
    /** When the list was read, to tell what is due to leave. */
    at: z.number(),
    /** Where the next page starts, when there is one. */
    next: z.string().optional(),
  }),
  effects: READ,
  forAgents: "use",
  clients: ["cli", "browser"],
  needsVault: true,
  run(ctx, { limit = 200, after }) {
    const w = ctx.writer();
    const kept = keptFiles(w.records.meta(KEPT_META));
    // From the trash's index when it can be brought up to date; otherwise from every manifest.
    const index = currentTrashIndex(ctx);
    const page = index ? index.list({ limit, after }) : pageOf(listTrash(w), limit, after);
    return {
      deletions: page.deletions.map((d) => ({
        ...deletionRow(d, ctx.now, kept),
        ...(!d.entries && index ? index.summary(d.id, d.path, d.hash) : {}),
      })),
      at: ctx.now,
      ...(page.next ? { next: page.next } : {}),
    };
  },
  // The terminal without the Private grant sees only what was public when deleted and is public
  // now, counts included (trash plan 4.11).
  scoped(ctx, { limit = 200, after }) {
    const at = ctx.now ?? Date.now();
    const page = ctx.scope.trashPage({ limit, after });
    return {
      deletions: page.deletions.map((d) => ({ ...deletionRow(d.deletion, at), ...d.summary })),
      at,
      ...(page.next ? { next: page.next } : {}),
    };
  },
  format: (o) =>
    o.deletions.length === 0
      ? "The trash is empty."
      : o.deletions
          .map(
            (d) =>
              `${d.id}  ${
                d.picked
                  ? `${d.name ?? `${d.files} ${d.files === d.notes ? "notes" : "files"}`} removed together${d.path ? ` from ${d.path}` : ""}`
                  : d.path
              }${d.folder ? `, ${d.notes} note${d.notes === 1 ? "" : "s"}` : ""}${d.private ? "  (private)" : ""}${
                d.future
                  ? "  (dated in the future)"
                  : d.kept
                    ? "  (kept: not in history)"
                    : d.missing
                      ? "  (kept: missing from the trash for now)"
                      : d.leaves <= o.at
                        ? "  (due to leave)"
                        : ""
              }`,
          )
          .concat(o.next ? [`More: pompom trash list --after ${o.next}`] : [])
          .join("\n"),
});

/**
 * Putting back from the trash is judged again under today's settings, by what the manifest saved:
 * a file that was private when it went and would be public where it goes is asked about, and so is
 * one that was public and would be private in another folder, as a move asks; once, bound to what
 * is in the trash, where each file goes and the settings. Shared by `trash restore` and by undoing
 * the change that trashed it.
 */
function askPutBack(
  ctx: Context,
  placed: Array<{ id: string; entry: Entry; to: string }>,
  privacy: "accept" | undefined,
  confirm: string | undefined,
): { judgedFrom: Array<[string, string | null]>; into: number; there: number } {
  const w = ctx.writer();
  const policy = readPolicy(ctx.vault());
  let out = 0;
  let into = 0;
  // The notes private where they are put back, whether or not putting back made them so (Codex,
  // 4 December 2026: one put back into Private where it was is private there too).
  let there = 0;
  for (const { id, entry: e, to } of placed) {
    const bytes = w.read(`${TRASH}/${id}/files/${e.path}`);
    const after = privacyAt(to, bytes ? bytes.toString("utf8") : null, policy);
    if (/\.md$/i.test(to) && after !== "public") there++;
    // A single note too (Codex: only folders were asked about). Where it was, unknown stays as
    // private as it was; elsewhere, an unknown answer out of Private could turn out public.
    if (e.private) {
      if (
        after === "public" ||
        (after === "unknown" && to !== e.path && inPrivateFolder(e.path) && !inPrivateFolder(to))
      )
        out++;
    } else if (to !== e.path && after !== "public") into++;
  }
  // The pictures the notes put back show again, judged by every note that shows them now (G2).
  const restored: Array<{ to: string; text: string }> = [];
  for (const { id, entry: e, to } of placed) {
    if (!/\.md$/i.test(to)) continue;
    const bytes = w.read(`${TRASH}/${id}/files/${e.path}`);
    if (bytes) restored.push({ to, text: bytes.toString("utf8") });
  }
  const shown = restored.length
    ? judgeMoves({ index: ctx.index(), writer: w, policy, texts: new Map() }, [], restored)
    : { becomesPublic: [], embedders: [] };
  const files = shown.becomesPublic.length;
  const token = tokenOf({
    putBack: placed.map((p) => [p.id, p.entry.path, p.entry.hash, p.to]),
    policy,
    ...(files ? { shown: shown.becomesPublic, embedders: shown.embedders } : {}),
  });
  // Only what would no longer be private asks, words or the pictures they show; put back into
  // Private, it goes at once and the answer says so (23 November 2026: making something
  // private never asks).
  if (out + files > 0 && !accepted(ctx, privacy, confirm, token)) {
    const s = (n: number) => (n === 1 ? "" : "s");
    throw new PlainError(
      "privacy_change",
      [
        out
          ? `Put back, ${out} private note${s(out)} would no longer be kept private under today's private tags: ${out === 1 ? "its" : "their"} words may then be sent to Claude by Ask Pompom, and shown in notifications.`
          : "",
        files
          ? `Put back, ${files} file${s(files)} now shown only by private notes would no longer be kept private: a note put back shows ${files === 1 ? "it" : "them"} again.`
          : "",
        into
          ? `Put back there, ${into} note${s(into)} would be private: kept out of Ask Pompom and notifications.`
          : "",
      ]
        .filter(Boolean)
        .join(" "),
      {
        becomes: (out || files) && into ? "both" : out || files ? "public" : "private",
        flag: "--privacy accept",
        token,
      },
    );
  }
  if (JSON.stringify(readPolicy(ctx.vault())) !== JSON.stringify(policy))
    throw new CommandError("conflict", "The privacy settings changed just now. Try again.");
  // The notes outside the put-back that the pictures it shows were judged from, with their hashes:
  // the write holds only while they are as judged, a question asked or not (Codex, 24 November 2026).
  return { judgedFrom: shown.embedders, into, there };
}

/** A deletion put back where it was, judged as `askPutBack` judges it. */
const askRestore = (
  ctx: Context,
  d: Deletion,
  privacy: "accept" | undefined,
  confirm: string | undefined,
) =>
  askPutBack(
    ctx,
    entriesOf(d).map((entry) => ({ id: d.id, entry, to: entry.path })),
    privacy,
    confirm,
  );

/**
 * Where a file put back in another folder goes: under that folder as it sat under the deletion
 * (a folder trashed whole keeps its name and shape, notes removed together their places below the
 * folder they shared), or by its own name when only some files of a deletion are put back.
 */
function placeIn(folder: string, e: Entry, d: Deletion, whole: boolean): string {
  const base = d.entries && whole ? (d.picked ? d.path : folderOf(d.path)) : folderOf(e.path);
  const rel =
    base === ""
      ? e.path
      : e.path.startsWith(`${base}/`)
        ? e.path.slice(base.length + 1)
        : nameOf(e.path);
  return folder ? `${folder}/${rel}` : rel;
}

const placedRow = z.object({ id: z.string(), from: z.string(), to: z.string() });

export const trashRestore = defineCommand({
  name: "trash restore",
  summary: "Put deleted notes and files back where they were, or with new names, or elsewhere",
  input: z.object({
    id: z.string().min(1).describe("The deletion's id, from pompom trash list"),
    also: z
      .array(z.string().min(1))
      .max(LIMITS.notes - 1)
      .optional()
      .describe('Other deletions put back in the same change, as JSON (["id", "id"])'),
    path: z
      .string()
      .min(1)
      .optional()
      .describe(
        "One file of a folder or of notes removed together, to put back alone; the rest stay in the trash",
      ),
    paths: z
      .array(z.string().min(1))
      .max(LIMITS.notes)
      .optional()
      .describe('Several files of one folder or group, as JSON (["a.md", "b.md"]); the rest stay'),
    as: z
      .string()
      .min(1)
      .optional()
      .describe("A new name for the one file put back, when its own name is taken"),
    to: z
      .string()
      .optional()
      .describe("Another folder to put it back in; empty for the top of the vault"),
    renameClashes: z
      .boolean()
      .optional()
      .describe("Give anything whose path is taken the next free name there, such as Plan 2"),
    privacy: z
      .enum(["accept"])
      .optional()
      .describe("accept: go ahead when putting back changes whether notes are private"),
    daily: z
      .enum(["accept"])
      .optional()
      .describe("accept: go ahead when putting back takes a daily note out of Daily"),
    confirm: z
      .string()
      .optional()
      .describe("The token the question gave: the acceptance holds only if nothing changed"),
  }),
  output: z.object({
    /** The one file or deletion put back, as before; the first when there are several. */
    path: z.string(),
    /** Each file put back: where it was, and where it is now. */
    placed: z.array(placedRow),
    /** Folders that were gone and were made again. */
    made: z.array(z.string()),
    /** The change's number: pompom change undo <number> takes all of it back to the trash. */
    change: z.number(),
    /** How many notes put back became private there: nothing was asked. */
    madePrivate: z.number().optional(),
    /** How many notes put back are private there, made so by putting back or private before. */
    privateThere: z.number().optional(),
  }),
  positional: ["id"],
  effects: WRITE,
  forAgents: "ask",
  clients: ["cli", "browser"],
  needsVault: true,
  async run(ctx, input) {
    const { id, also, path, paths, as, to, renameClashes, privacy, daily, confirm } = input;
    const w = ctx.writer();
    const only =
      path !== undefined || paths !== undefined
        ? [...(path ? [path] : []), ...(paths ?? [])]
        : undefined;
    if (only && also?.length)
      throw new CommandError(
        "usage",
        "Name files with --path only when putting back one deletion.",
      );
    const picks = [
      { id, ...(only ? { only } : {}) },
      ...(also ?? []).map((other) => ({ id: other })),
    ];
    // A new name is for one file: one named of a group, or a deletion of one file.
    const single = only ? only.length === 1 : readDeletion(w, id)?.entries === undefined;
    if (as !== undefined && (picks.length > 1 || !single))
      throw new CommandError(
        "usage",
        "A new name is for one file: put back one file at a time to name it.",
      );
    const folder = to === undefined ? undefined : newFolderPath(ctx, checkFolder(to));
    const named = (e: Entry) =>
      as === undefined
        ? nameOf(e.path)
        : /\.md$/i.test(e.path)
          ? `${checkName(as.replace(/\.md$/i, ""), "A note's name")}.md`
          : /\.md$/i.test(as)
            ? (() => {
                throw new CommandError(
                  "usage",
                  "A file that is not a note cannot be named as one.",
                );
              })()
            : checkName(as, "A file's name");
    const place =
      as === undefined && folder === undefined
        ? undefined
        : (e: Entry, d: Deletion, whole: boolean) =>
            folder === undefined
              ? `${folderOf(e.path) ? `${folderOf(e.path)}/` : ""}${named(e)}`
              : as === undefined
                ? placeIn(folder, e, d, whole)
                : `${folder ? `${folder}/` : ""}${named(e)}`;
    const plan = putBackOps(w, picks, {
      ...(place ? { place } : {}),
      ...(renameClashes ? { renameClashes: true } : {}),
      keepsName: isDailyNote,
    });
    const files = plan.placed.length;
    // The limits folder trash keeps to (notes and bytes, attachments not counted as notes), for
    // several deletions at once. One deletion, or part of one, always comes back: it went to the
    // trash in one change, so it comes back in one (a single file over 500 MB included).
    const several = plan.deletions.length > 1;
    const notes = plan.placed.filter((p) => /\.md$/i.test(p.entry.path)).length;
    const bytes = plan.placed.reduce(
      (n, p) => n + (w.sizeOf(`.trash/${p.id}/files/${p.entry.path}`) ?? 0),
      0,
    );
    if (several && (notes > LIMITS.notes || bytes > LIMITS.bytes))
      throw new CommandError(
        "refused",
        notes > LIMITS.notes
          ? `That is ${notes.toLocaleString("en-GB")} notes, more than one change may hold in this release (${LIMITS.notes.toLocaleString("en-GB")}). Put back fewer at once.`
          : `That holds more than ${LIMITS.bytes / 1024 / 1024} MB, more than one change may hold in this release. Put back fewer at once.`,
      );
    // Every new path is one the vault allows: inside it, not hidden, not in the trash.
    for (const p of plan.placed) if (p.to !== p.entry.path) userPath(ctx, p.to);
    // A daily note put back elsewhere, or under another name, stops being its day's note.
    if (
      daily !== "accept" &&
      plan.placed.some((p) => isDailyNote(p.entry.path) && !isDailyNote(p.to))
    )
      throw new PlainError("daily_change", DAILY_OUT, { flag: "--daily accept" });
    // What is put back is judged again under today's settings, once, bound to what is in the
    // trash and where each file goes, after the index has every change so far: a link a private
    // note gained a moment ago counts (Codex, 24 November 2026).
    await ctx.options.settle?.();
    const policy = readPolicy(ctx.vault());
    const {
      judgedFrom,
      into: madePrivate,
      there: privateThere,
    } = askPutBack(ctx, plan.placed, privacy, confirm);
    const first = plan.deletions[0] as Deletion;
    const one = plan.placed.length === 1 ? plan.placed[0] : undefined;
    const what =
      one && (only || !first.entries)
        ? one.entry.path
        : plan.deletions.length === 1
          ? first.picked
            ? `${files} notes`
            : first.path
          : `${files} files`;
    const change = w.change({
      kind: "restore",
      author: AUTHOR,
      reason: `Put ${what} back`,
      ops: plan.ops,
      // After a crash the restore is finished only while the settings are as it was judged under,
      // and made only while the notes the pictures it shows were judged from are as judged: a sync
      // tagging one private meanwhile refuses it (Codex, 24 November 2026).
      guard: guardOf(policy, depsOutside(judgedFrom, plan.ops)),
    });
    for (const d of plan.deletions) removeEmptyFolders(w, d.id);
    trashChanged(
      ctx,
      plan.deletions.map((d) => d.id),
    );
    return {
      path: path ?? (one && only ? one.entry.path : first.path),
      placed: plan.placed.map((p) => ({ id: p.id, from: p.entry.path, to: p.to })),
      made: plan.made,
      change: change.id,
      ...(madePrivate > 0 ? { madePrivate } : {}),
      ...(privateThere > 0 ? { privateThere } : {}),
    };
  },
  format: (o) => {
    const moved = o.placed.filter((p) => p.from !== p.to);
    return [
      o.placed.length === 1 && moved.length === 1
        ? `Put ${o.placed[0]?.from} back as ${o.placed[0]?.to}.`
        : o.placed.length > 1
          ? `Put back ${o.placed.length} files.`
          : `Put ${o.placed[0]?.from ?? o.path} back.`,
      ...(o.placed.length > 1 ? moved.slice(0, 5).map((p) => `${p.from} is now ${p.to}.`) : []),
      ...(o.placed.length > 1 && moved.length > 5
        ? [`And ${moved.length - 5} more with new places.`]
        : []),
      ...o.made.map((f) => `${f} was made again.`),
      ...(o.madePrivate
        ? [
            `${o.madePrivate === 1 ? "It is" : `${o.madePrivate} notes are`} now private: kept out of Ask Pompom and notifications.`,
          ]
        : []),
    ].join("\n");
  },
});

export const trashPurge = defineCommand({
  name: "trash purge",
  summary:
    "Remove what has been in the trash for more than 30 days, where history holds it; the server does this at start and daily",
  input: z.object({}),
  output: z.object({
    removed: z.number(),
    /** Files old enough to go that stay: history does not hold their exact bytes, or they are missing for now. */
    kept: z.array(
      z.object({ id: z.string(), path: z.string(), why: z.enum(["not in history", "missing"]) }),
    ),
    /** Deletions that could not be read or emptied, left as they are. */
    failed: z.number(),
    /** The clock is earlier than a deletion it made, or history cannot be read: nothing was emptied. */
    stopped: z.enum(["clock", "history"]).optional(),
  }),
  effects: WRITE,
  forAgents: "ask",
  clients: ["cli"],
  needsVault: true,
  async run(ctx) {
    return emptyOldTrash(ctx);
  },
  format: (o) =>
    [
      o.stopped === "clock"
        ? "The clock is earlier than the newest deletion in the trash, so nothing was removed."
        : o.stopped === "history"
          ? "History cannot be read, so nothing was removed: only what history holds leaves the trash."
          : o.removed
            ? `Removed ${o.removed} old deletion${o.removed === 1 ? "" : "s"}.`
            : "Nothing old enough to remove.",
      ...(o.kept.length
        ? [
            `Kept ${o.kept.length} file${o.kept.length === 1 ? "" : "s"} that history does not hold or that are missing for now: ${o.kept
              .slice(0, 5)
              .map((k) => k.path)
              .join(", ")}${o.kept.length > 5 ? ` and ${o.kept.length - 5} more` : ""}.`,
          ]
        : []),
      ...(o.failed
        ? [
            `${o.failed} deletion${o.failed === 1 ? "" : "s"} could not be read or emptied, and stay.`,
          ]
        : []),
    ].join("\n"),
});

/**
 * Empty the trash of deletions older than 30 days, by "pompom": only files whose exact bytes
 * history holds (trash plan 4.8), so a clock running ahead empties early only what history can
 * still put back; a clock gone back stops it, and so does history that cannot be read (then what
 * was kept is left as last noted). One change for all of them; if that cannot be made, one per
 * deletion, so one that fails leaves the rest to go. What stays is noted in Pompom's records for
 * the trash to show. Run by `trash purge` and by the server at start and once a day.
 */
export async function emptyOldTrash(ctx: Context): Promise<Emptied> {
  try {
    return await emptyDue(ctx);
  } finally {
    // Run at the server's start and daily: the trash's index checked against `.trash` whole.
    trashChanged(ctx);
  }
}

type Emptied = {
  removed: number;
  kept: Array<{ id: string; path: string; why: KeptWhy }>;
  failed: number;
  stopped?: "clock" | "history";
};

async function emptyDue(ctx: Context): Promise<Emptied> {
  const w = ctx.writer();
  const found = dueDeletions(w, ctx.now);
  if (found === "clock") return { removed: 0, kept: [], failed: 0, stopped: "clock" };
  const { due } = found;
  let failed = found.failed;
  if (due.length === 0) {
    if (w.records.meta(KEPT_META) !== undefined) w.records.setMeta(KEPT_META, null);
    return { removed: 0, kept: [], failed };
  }
  let held: Set<string> | null = null;
  try {
    await ctx.changesInHistory();
    held = await ctx.history().trashHeld(due.map(askable));
  } catch {
    held = null;
  }
  // History cannot be read: nothing leaves on its own, and nothing is noted as kept for it.
  if (held === null) return { removed: 0, kept: [], failed, stopped: "history" };
  const plans: Array<{ id: string; ops: ChangeOp[]; whole: boolean }> = [];
  const kept: Array<{ id: string; path: string; why: KeptWhy }> = [];
  for (const d of due) {
    try {
      const p = purgeDeletionOps(w, d, held);
      kept.push(...p.kept);
      if (p.ops.length) plans.push({ id: d.deletion.id, ...p });
    } catch {
      failed++;
    }
  }
  const apply = (ops: ChangeOp[]) =>
    w.change({ kind: "purge", author: "pompom", reason: "Emptied old deletions", ops });
  const done: typeof plans = [];
  if (plans.length > 0) {
    try {
      apply(plans.flatMap((p) => p.ops));
      done.push(...plans);
    } catch {
      for (const p of plans)
        try {
          apply(p.ops);
          done.push(p);
        } catch {
          failed++;
        }
    }
  }
  for (const d of due)
    try {
      removeEmptyFolders(w, d.deletion.id);
    } catch {
      // An empty folder left behind costs nothing.
    }
  w.records.setMeta(KEPT_META, kept.length ? JSON.stringify(kept) : null);
  return { removed: done.filter((p) => p.whole).length, kept, failed };
}

export const settingsShow = defineCommand({
  name: "settings show",
  noNoteData: true,
  byGrant: true,
  summary:
    "The vault's settings, and anything in them that makes no sense; with words, the settings they name",
  input: z.object({
    words: z
      .string()
      .optional()
      .describe(
        "Words naming a setting, such as dark or 拼写: the rows they match, each with its value and how to change it",
      ),
  }),
  positional: ["words"],
  output: z.object({
    settings: z.object({
      version: z.literal(1),
      id: z.string().optional(),
      private_tags: z.array(z.string()),
      theme: z.enum(["system", "light", "dark"]),
      dim_the_rest: z.enum(["on", "off"]),
      spelling: z.enum(["on", "off"]),
      fix_typos: z.enum(["on", "off"]),
      complete_words: z.enum(["on", "off"]),
      complete_phrases: z.enum(["on", "off"]),
      complete_pinyin: z.enum(["on", "off"]),
      english: z.enum(["british", "american"]),
      emoji_skin_tone: z.enum(["none", "light", "medium-light", "medium", "medium-dark", "dark"]),
      at_hand_remember: z.enum(["on", "off"]),
      screenshots_to_cloud: z.enum(["on", "off"]),
      captures_copy: z.enum(["on", "off"]),
      ask_model: z.string(),
    }),
    problems: z.array(z.string()),
    /** The terminal without the Private grant: the private tags' names are left out. */
    private_tags_hidden: z.literal(true).optional(),
    matches: z
      .array(
        z.object({
          id: z.string(),
          title: z.string(),
          where: z.string(),
          value: z.string().optional(),
          change: z.string().optional(),
          address: z.string(),
        }),
      )
      .optional(),
    /**
     * Whether the AGENTS note is at the vault's top (agent guidelines plan, section 6): `here`,
     * only another spelling there, in the Trash (the newest deletion holding exactly it), or missing.
     */
    guidelines: z.union([
      z.literal("here"),
      z.object({ spelled: z.string() }),
      z.object({ trash: z.string() }),
      z.literal("missing"),
    ]),
  }),
  effects: READ,
  // The terminal and Pompom's own pages only: never a guest, so never an MCP tool (section 7).
  forAgents: "ask",
  clients: ["cli", "browser"],
  needsVault: true,
  run(ctx, { words }) {
    const read = readSettings(ctx.vault());
    // The names of the private tags say what the user keeps private: the terminal sees them only with
    // the Private grant (1 November 2026), as it sees those notes.
    const hidden =
      (ctx.options.client ?? "cli") === "cli" && !readGrant(read.settings.id, "cli").granted;
    // A problem can quote the file (a stray line named like a tag, a parser's message): without
    // the grant, the terminal is told only that there is one, and where to see it.
    const problems = hidden && read.problems.length ? [PROBLEM_HIDDEN] : read.problems;
    const settings = hidden ? { ...read.settings, private_tags: [] } : read.settings;
    const kept = {
      ...(hidden ? { private_tags_hidden: true as const } : {}),
      guidelines: guidelinesState(ctx, hidden),
    };
    if (words === undefined || !words.trim()) return { settings, problems, ...kept };
    const install = installHere();
    const matches = showMatching(words, {
      settings,
      updates: install ? readUpdateConfig(install)?.enabled === true : undefined,
      pieces: ctx.options.features ?? featuresAtStart(),
      mac: platform().system === "darwin",
      ownInstall: install !== undefined,
      tagsHidden: hidden,
      base: pompomAddress(ctx.cacheDir()),
    });
    return { settings, problems, ...kept, matches };
  },
  format: (o) =>
    o.matches
      ? o.matches.length
        ? o.matches
            .map((m) =>
              [
                `${m.title} (${m.where})${m.value !== undefined ? `: ${m.value}` : ""}`,
                ...(m.change ? [`  ${m.change}`] : []),
              ].join("\n"),
            )
            .join("\n")
        : "No setting matches those words."
      : [
          `id: ${o.settings.id ?? "(none yet)"}`,
          `private tags: ${o.private_tags_hidden ? TAGS_HIDDEN : o.settings.private_tags.join(", ") || "(none)"}`,
          `theme: ${o.settings.theme}`,
          `dim the rest: ${o.settings.dim_the_rest}`,
          `spelling: ${o.settings.spelling}, fix typos: ${o.settings.fix_typos}, complete words: ${o.settings.complete_words}, next words: ${o.settings.complete_phrases}, Chinese names from Pinyin: ${o.settings.complete_pinyin}, English: ${o.settings.english}`,
          `remember what you open: ${o.settings.at_hand_remember}`,
          `Ask Pompom can use screenshots: ${o.settings.screenshots_to_cloud}`,
          `always copy captures: ${o.settings.captures_copy}`,
          ...o.problems.map((p) => `Problem: ${p}`),
          ...(o.guidelines === "here" ? [] : [guidelinesLine(o.guidelines)]),
        ].join("\n"),
});

/** Where the AGENTS note is: one look at the top's names, then the Trash's index (section 6). */
export function guidelinesState(
  ctx: Context,
  /** The terminal without the Private grant: a deletion private when made is not named to it. */
  publicOnly = false,
): "here" | { spelled: string } | { trash: string } | "missing" {
  const top = guidelinesAtTop(ctx.vault().root);
  if (top !== "none") return top;
  try {
    if (!trashPiece(ctx)) return "missing";
    // Exactly the top's AGENTS.md: never a trashed agents.md or a folder's own AGENTS.md.
    const id = trashIndexAt(ctx.cacheDir()).newestAt(GUIDELINES_PATH, { publicOnly });
    if (!id) return "missing";
    // Without the grant, judged again from the saved copy under today's private tags, as the
    // trash is shown to such a reader (publicTrash): a tag made private since hides it (rule 8).
    if (publicOnly) {
      const bytes = trashReader(ctx.vault().root).read(fileOf(id, GUIDELINES_PATH));
      if (
        !bytes ||
        classifyNote(GUIDELINES_PATH, bytes.toString("utf8"), readPolicy(ctx.vault())) !== "public"
      )
        return "missing";
    }
    return { trash: id };
  } catch {
    return "missing";
  }
}

const guidelinesLine = (g: { spelled: string } | { trash: string } | "missing") =>
  typeof g === "object" && "spelled" in g
    ? `Your Guidelines note is named ${g.spelled}, so AI tools cannot find it. pompom note rename "${g.spelled.replace(/\.md$/i, "")}" AGENTS renames it.`
    : typeof g === "object"
      ? `Your Guidelines note (AGENTS.md) is missing, so AI agents cannot see your instructions. pompom trash restore ${g.trash} --path AGENTS.md puts it back.`
      : "Your Guidelines note (AGENTS.md) is missing, so AI agents cannot see your instructions. pompom guidelines make makes it again.";

export const settingsSet = defineCommand({
  name: "settings set",
  noNoteData: true,
  summary: "Change one setting, keeping the rest of the file as written",
  input: z.object({
    name: z
      .enum([
        "private_tags",
        "theme",
        "ask_model",
        "notifications",
        "dim_the_rest",
        "spelling",
        "fix_typos",
        "complete_words",
        "complete_phrases",
        "complete_pinyin",
        "english",
        "emoji_skin_tone",
        "at_hand_remember",
        "morning_notice",
        "screenshots_to_cloud",
        "captures_copy",
      ])
      .describe(
        "The setting: private_tags, theme, ask_model, notifications, dim_the_rest, spelling, fix_typos, complete_words, complete_phrases, complete_pinyin, english, emoji_skin_tone, at_hand_remember, morning_notice, screenshots_to_cloud or captures_copy",
      ),
    value: z
      .string()
      .describe(
        "Its new value; for private_tags, tags separated by commas; for theme, system, light or dark; for notifications, dim_the_rest, spelling, fix_typos, complete_words, complete_phrases, complete_pinyin, at_hand_remember, screenshots_to_cloud and captures_copy, on or off; for english, british or american; for emoji_skin_tone, none, light, medium-light, medium, medium-dark or dark; for morning_notice, a time such as 09:00, or off",
      ),
  }),
  output: written,
  positional: ["name", "value"],
  effects: WRITE,
  forAgents: "ask",
  clients: ["cli", "browser"],
  needsVault: true,
  run(ctx, { name, value }) {
    const parsed =
      name === "private_tags"
        ? value
            .split(",")
            .map((t) => t.trim().replace(/^#/, ""))
            .filter(Boolean)
        : value;
    // Ask can use words from screenshots (docs/capture-step5-plan.md, part B item 5) lets screenshot text
    // leave for the cloud model, so turning it on needs the authority to read private notes: from
    // the terminal, the grant. Turning it off is always allowed.
    if (
      name === "screenshots_to_cloud" &&
      (ctx.options.client ?? "cli") === "cli" &&
      (value === "on" || value === "true") &&
      !readGrant(readSettings(ctx.vault()).settings.id, "cli").granted
    )
      throw new PlainError(
        "refused",
        "From the terminal, screenshots can be let go to the cloud model only with access to Private notes. Turn it on in Pompom's settings, or let the terminal see Private notes there.",
      );
    // From the terminal without the grant, a private tag can be added but not taken away: taking
    // one away would make its notes public, and so visible to the terminal itself.
    if (name === "private_tags" && (ctx.options.client ?? "cli") === "cli") {
      const now = readSettings(ctx.vault()).settings;
      const kept = new Set((parsed as string[]).map((t) => t.toLowerCase()));
      // If the tags in force cannot be read, what a change would take away is not known: it needs
      // the grant too.
      const uncertain = readPolicy(ctx.vault()).tags === null;
      const dropped =
        uncertain || now.private_tags.some((t) => !kept.has(t.replace(/^#/, "").toLowerCase()));
      if (dropped && !readGrant(now.id, "cli").granted)
        throw new PlainError(
          "refused",
          "From the terminal, a private tag can be added but not removed. Remove it in Pompom's settings, or let the terminal see Private notes there.",
        );
    }
    try {
      // Notes that become private or public take their pins to the other file in the same change,
      // judged under the tags the change sets, so the settings and the pins cannot part.
      if (name === "private_tags") {
        const w = ctx.writer();
        const value = checkSetting(name, parsed) as string[];
        const snap = readPinSnapshot(w);
        const tags = [...new Set(value.map((t) => t.replace(/^#/, "").toLowerCase()))].sort();
        const view = {
          index: ctx.index(),
          vault: w.vault,
          policy: { tags, revision: policyRevision(tags), screenshots: false },
        };
        const next = reconciledPins(view, snap);
        const answers = notPrivateAfter(view, snap, []);
        const same = (a: string[], b: string[]) =>
          a.length === b.length && a.every((x, i) => x === b[i]);
        if (
          !same(next.public, snap.pins.public) ||
          !same(next.private, snap.pins.private) ||
          !same(answers, notPrivatePaths(snap))
        ) {
          const ops = notPrivateOps(
            answers,
            snap,
            pinsOps(next, snap, (doc) => doc.set(name, value)),
          );
          const { durable } = w.change({
            kind: "settings",
            author: AUTHOR,
            reason: `Set ${name}`,
            ops,
          });
          const wrote = ops.find((o) => o.op !== "move" && o.path === "pompom.yaml");
          return {
            path: "pompom.yaml",
            hash: sha256(Buffer.from(String(wrote && "content" in wrote ? wrote.content : ""))),
            changedAfter: false,
            durable,
          };
        }
      }
      return report(
        "pompom.yaml",
        setSetting(ctx.writer(), name as SettingName, parsed, { author: AUTHOR }),
      );
    } catch (error) {
      if (error instanceof CommandError) throw error;
      throw new CommandError("usage", (error as Error).message);
    }
  },
  format: saved("Changed the settings in"),
});

export const attach = defineCommand({
  name: "attach",
  summary: "Add an image or other file to the vault, by default in the Attachments folder",
  input: z.object({
    folder: z
      .string()
      .optional()
      .describe("A folder to put it in, if not Attachments; never the trash or a hidden folder"),
    from: z.string().optional().describe("A file on this computer to copy in (the CLI only)"),
    name: z.string().optional().describe("Its name in the vault, if not the file's own"),
    data: z.string().optional().describe("The file's bytes as base64, instead of --from"),
  }),
  output: written.extend({ link: z.string() }),
  positional: ["from"],
  effects: WRITE,
  forAgents: "ask",
  clients: ["cli", "browser"],
  needsVault: true,
  run(ctx, { folder, from, name, data }) {
    // Where it goes is checked first, as any vault path is: never the trash, `.git` or any hidden folder.
    const into = checkFolder(folder ?? "Attachments");
    newFolderPath(ctx, into);
    let bytes: Buffer;
    if (from !== undefined) {
      // Reading a file from anywhere on the Mac is for you in a terminal, never for a page.
      if ((ctx.options.client ?? "cli") !== "cli")
        throw new CommandError("refused", "Only the CLI can copy a file from this computer.");
      if (statSync(from).size > MAX_ATTACHMENT)
        throw new CommandError("refused", "That file is over 50 MB.");
      bytes = readFileSync(from);
    } else if (data !== undefined) {
      bytes = Buffer.from(data, "base64");
      if (bytes.length > MAX_ATTACHMENT)
        throw new CommandError("refused", "That file is over 50 MB.");
    } else throw new CommandError("usage", "Give a file to copy in, or its bytes.");
    // Dropped files are untrusted: the name is made portable, never refused for its characters.
    // The file's own name: `from` is a path on this computer (C:\Pics\cat.png on Windows).
    const base = portableFileName(name ?? (from ? basename(from) : ""));
    const dot = base.lastIndexOf(".");
    const stem = dot > 0 ? base.slice(0, dot) : base;
    const ext = dot > 0 ? base.slice(dot) : "";
    const w = ctx.writer();
    for (let n = 1; n < 1000; n++) {
      const file = n === 1 ? base : `${stem} ${n}${ext}`;
      const path = into ? `${into}/${file}` : file;
      // A name taken, in any spelling the disk would open instead, gets a new one: never a replacement.
      if (taken(ctx, path)) continue;
      const r = w.write({
        path,
        content: bytes,
        expected: null,
        author: AUTHOR,
        reason: "Attached",
      });
      // The Markdown that embeds it, written the one way Pompom writes it (links/file-link.ts):
      // with as much of its path as the vault's other files of its name make needed.
      let namesakes: string[] = [];
      try {
        namesakes = ctx.index().resolver().namesakes(path);
      } catch {
        // No index to ask: the name alone, as before.
      }
      return { ...report(path, r), link: fileEmbed(path, namesakes) };
    }
    throw new CommandError("refused", `Too many attachments are called ${base}.`);
  },
  format: saved("Added"),
});

export const changeList = defineCommand({
  name: "change list",
  summary: "Recent changes that touched several files, such as renames, newest first",
  input: z.object({}),
  output: z.object({
    changes: z.array(
      z.object({
        id: z.number(),
        kind: z.string(),
        reason: z.string(),
        state: z.string(),
        at: z.number(),
        paths: z.array(z.string()),
      }),
    ),
  }),
  effects: READ,
  forAgents: "use",
  clients: ["cli", "browser"],
  needsVault: true,
  run(ctx) {
    return { changes: ctx.writer().recentChanges(20) };
  },
  format: (o) =>
    o.changes.length === 0
      ? "No changes yet."
      : o.changes.map((c) => `${c.id}  ${c.state}  ${c.reason}`).join("\n"),
});

/**
 * Whether a privacy question was answered: accepted, with the token it was asked with. Only the
 * terminal may accept without one, for the notes as they are when it runs.
 */
export function accepted(
  ctx: Context,
  privacy: string | undefined,
  confirm: string | undefined,
  token: string,
) {
  if (privacy !== "accept") return false;
  if (confirm === undefined) return (ctx.options.client ?? "cli") === "cli";
  return confirm === token;
}

/**
 * Undoing a task move asks before anything is no longer private (Private I21, 23 November
 * 2026): a note that is private now and public as it was, or tasks a private note holds now going
 * back to a note that is not private. Undoing into Private goes ahead at once. Judged line by line:
 * a note's lines the undo removes are the words it gives back, its lines the undo restores are
 * what it takes; a note that only had a task's date relinked gives and takes in place and so is
 * judged against the other notes too, which can ask once more than needed, never once less.
 */
function askTaskMoveUndo(
  ctx: Context,
  id: number,
  files: Array<{ path: string; before: Buffer | null; after: Buffer | null }>,
  privacy?: "accept",
  confirm?: string,
): boolean {
  const policy = readPolicy(ctx.vault());
  const cls = (path: string, b: Buffer | null) =>
    b ? classifyNote(path, b.toString("utf8"), policy) : "public";
  /** Each line's count: a line repeated in a note counts once per time it is written. */
  const lines = (b: Buffer | null) => {
    const n = new Map<string, number>();
    for (const l of b ? b.toString("utf8").split(/\r\n|\n|\r/) : [])
      if (l.trim() !== "") n.set(l, (n.get(l) ?? 0) + 1);
    return n;
  };
  /** Whether `to` lacks a line `from` has, counted: what a note gives up going from one to the other. */
  const gone = (from: Buffer | null, to: Buffer | null) => {
    const keep = lines(to);
    return [...lines(from)].some(([l, n]) => (keep.get(l) ?? 0) < n);
  };
  const parts: string[] = [];
  let unknown = false;
  // A note the index cannot vouch for gives up its words as one of unknown privacy, as a move does.
  const unsettled = ctx.index().unsettledKeys();
  const givers = files.filter(
    (f) =>
      f.after &&
      (cls(f.path, f.after) !== "public" || unsettled.has(pathKey(f.path))) &&
      gone(f.after, f.before),
  );
  const takers = files.filter(
    (f) => f.before && cls(f.path, f.before) !== "private" && gone(f.before, f.after),
  );
  const back = takers.filter((t) => givers.some((g) => g.path !== t.path));
  if (back.length) {
    parts.push(
      `Undoing this puts tasks from ${givers.every((g) => cls(g.path, g.after) === "private") ? (givers.length === 1 ? "a private note" : "private notes") : "a note whose privacy cannot be read now"} back in ${back.map((t) => titleOf(t.path)).join(", ")}, ${back.every((t) => cls(t.path, t.before) === "public") ? "where they may be sent to Claude by Ask Pompom, and shown in notifications" : "whose privacy cannot be read now"}.`,
    );
    if (back.some((t) => cls(t.path, t.before) !== "public")) unknown = true;
  }
  for (const f of files) {
    if (!f.before || !f.after) continue;
    const now = cls(f.path, f.after);
    const then = cls(f.path, f.before);
    if (now !== "public" && then !== "private" && now !== then) {
      parts.push(`After this undo, ${titleOf(f.path)} is no longer private.`);
      if (then !== "public") unknown = true;
    }
  }
  if (!parts.length) return false;
  const token = tokenOf({
    undo: id,
    hashes: files.map((f) => [f.path, f.after ? sha256(f.after) : null]),
    policy,
  });
  if (!accepted(ctx, privacy, confirm, token))
    throw privacyRefusal(
      { message: parts.join(" "), becomes: unknown ? "unknown" : "public", token },
      "undo",
    );
  return false;
}

/**
 * Undoing a block move is the block moving back: from the target as it is now into the source as
 * it will be, judged by today's settings, with both notes' texts from the journal.
 */
/**
 * Undoing any other change asks too, when a note it wrote is private now and would be public as it
 * was: only making something public asks, and an undo can (Desk, 12 December 2026).
 */
function openedByUndo(ctx: Context, id: number): string[] {
  const info = ctx.writer().changeInfo(id);
  // These ask in their own words, above.
  if (!info || info.kind === "task move" || info.kind === "block move") return [];
  const policy = readPolicy(ctx.vault());
  const cls = (path: string, b: Buffer) => classifyNote(path, b.toString("utf8"), policy);
  return info.files
    .filter(
      (f) =>
        /\.md$/i.test(f.path) &&
        f.before &&
        f.after &&
        cls(f.path, f.after) !== "public" &&
        cls(f.path, f.before) === "public",
    )
    .map((f) => f.path);
}

function askOpeningUndo(
  ctx: Context,
  id: number,
  opened: string[],
  privacy?: "accept",
  confirm?: string,
): void {
  const info = ctx.writer().changeInfo(id);
  if (!info || opened.length === 0) return;
  const policy = readPolicy(ctx.vault());
  const token = tokenOf({
    undo: id,
    hashes: info.files.map((f) => [f.path, f.after ? sha256(f.after) : null]),
    policy,
  });
  if (!accepted(ctx, privacy, confirm, token))
    throw privacyRefusal(
      {
        message: `After this undo, ${opened.map(titleOf).join(", ")} ${opened.length === 1 ? "is" : "are"} no longer private.`,
        becomes: "public",
        token,
      },
      "undo",
    );
}

/** Asks before undoing a block move that makes anything public; true if it makes words private. */
function askBlockUndo(ctx: Context, id: number, privacy?: "accept", confirm?: string): boolean {
  const info = ctx.writer().changeInfo(id);
  if (info?.kind === "task move") {
    // Task moves refuse privacy changes instead of offering acceptance. Their whole batch was
    // judged under one policy, including every source and backlink. A different policy needs
    // a fresh judgement, so do not silently undo under it or mint a new recovery guard.
    const change = ctx
      .writer()
      .records.db.prepare("select guard from changes where id = ?")
      .get(id) as { guard: string | null } | undefined;
    if (change?.guard && change.guard !== guardOf(readPolicy(ctx.vault())))
      throw new PlainError(
        "refused",
        "Private settings changed since this task move, so it cannot be undone now.",
      );
    return askTaskMoveUndo(ctx, id, info.files, privacy, confirm);
  }
  if (info?.kind !== "block move") return false;
  const [t, s] = info.files;
  if (!t || !s || !t.after || !s.after || !t.before || !s.before) return false;
  const policy = readPolicy(ctx.vault());
  const cls = (path: string, b: Buffer) => classifyNote(path, b.toString("utf8"), policy);
  const token = tokenOf({ undo: id, t: sha256(t.after), s: sha256(s.after), policy });
  const words = cls(t.path, t.after);
  const q = judge(
    {
      words,
      // The index cannot vouch for the note giving the words back: it asks, as the move does.
      sourceCites:
        words === "public" && ctx.index().unsettledKeys().has(pathKey(t.path))
          ? "privacy"
          : undefined,
      sourceBefore: words,
      sourceAfter: cls(t.path, t.before),
      targetBefore: cls(s.path, s.after),
      targetAfter: cls(s.path, s.before),
    },
    titleOf(t.path),
    titleOf(s.path),
    "undo",
    token,
  );
  // Only an undo that makes words or a note no longer private asks (23 November 2026).
  if (q && q.becomes !== "private" && !accepted(ctx, privacy, confirm, token))
    throw privacyRefusal(q, "undo");
  return q?.becomes === "private";
}

const pendingChange = z.object({
  id: z.number(),
  kind: z.string(),
  reason: z.string(),
  /** In plain words: what finishing it does, such as "Finish moving Projects". */
  finish: z.string(),
  paths: z.array(z.string()),
  changed: z.array(z.string()),
});

/** "Renamed folder Projects to Work" is finished by "Finish renaming Projects". */
export function finishWords(kind: string, reason: string): string {
  const folder = /^(?:Renamed|Moved) folder (.+?)(?: to .*)?$/.exec(reason)?.[1];
  if (kind === "folder rename" && folder) return `Finish renaming ${folder}`;
  if (kind.startsWith("folder") && folder) return `Finish moving ${folder}`;
  return "Finish what was started";
}

export const changePending = defineCommand({
  name: "change pending",
  summary: "Changes a crash interrupted that wait for you: finish them, or put them back",
  input: z.object({}),
  output: z.object({ pending: z.array(pendingChange) }),
  effects: READ,
  forAgents: "use",
  clients: ["cli", "browser"],
  needsVault: true,
  run(ctx) {
    return {
      pending: ctx
        .writer()
        .needsYou()
        .map((c) => ({
          id: c.id,
          kind: c.kind,
          reason: c.reason,
          finish: finishWords(c.kind, c.reason),
          paths: c.paths,
          changed: c.changed,
        })),
    };
  },
  format: (o) =>
    o.pending.length === 0
      ? "Nothing is waiting."
      : o.pending
          .map(
            (c) =>
              `${c.id}  ${c.finish}, or put it back: pompom change settle ${c.id} --how finish|put-back`,
          )
          .join("\n"),
});

export const changeSettle = defineCommand({
  name: "change settle",
  summary: "Finish a change a crash interrupted, or put it back",
  input: z.object({
    id: z.number().int().describe("The change's number, from pompom change pending"),
    how: z.enum(["finish", "put-back"]).describe("finish it, or put it back as it was"),
  }),
  output: z.object({ id: z.number(), settled: z.boolean() }),
  positional: ["id"],
  effects: { ...WRITE, queue: "write" },
  forAgents: "ask",
  clients: ["cli", "browser"],
  needsVault: true,
  async run(ctx, { id, how }) {
    const way = how === "finish" ? "finish" : "put back";
    // Putting back a capture cut short takes its picture away as an Undo does.
    const unused = way === "put back" ? unusedElsewhere(ctx, id) : undefined;
    if (unused) {
      await ctx.options.settle?.();
      unused();
    }
    // A capture's Keep set aside: settled through the queue, so the capture follows at once.
    const routed = viaCapture(ctx, id, (queue, capture, row) =>
      row.state === "partly-kept"
        ? settleCaptureChange(queue, ctx.writer(), capture, id, way, {
            author: AUTHOR,
            ...(unused ? { before: unused } : {}),
          })
        : busy(row),
    );
    if (routed !== undefined) return { id, settled: routed };
    const settled = ctx.writer().settleChange(id, way, AUTHOR, () => {
      unused?.();
      return true;
    });
    return { id, settled };
  },
  format: (o) =>
    o.settled ? `Settled change ${o.id}.` : `Change ${o.id} is still waiting: a file changed.`,
});

export const changeUndo = defineCommand({
  name: "change undo",
  summary: "Undo a whole change, such as a rename and the links it updated",
  input: z.object({
    id: z.number().int().describe("The change's number, from pompom change list"),
    privacy: z
      .enum(["accept"])
      .optional()
      .describe(
        "accept: go ahead when undoing a move changes whether a note or a block is private",
      ),
    confirm: z
      .string()
      .optional()
      .describe(
        "The token the privacy question gave: the acceptance holds only if nothing changed",
      ),
  }),
  output: z.object({
    id: z.number(),
    captureGone: z.literal(true).optional(),
    /** How many notes, files or moved passages the undo made private: nothing was asked. */
    madePrivate: z.number().optional(),
  }),
  positional: ["id"],
  effects: { ...WRITE, queue: "write" },
  forAgents: "ask",
  clients: ["cli", "browser"],
  needsVault: true,
  async run(ctx, input) {
    // The index must have every change so far: a picture's privacy is judged from the notes it
    // names as linking to it, and an undo is a move back, judged as a move is.
    await ctx.options.settle?.();
    try {
      // A capture's change takes its pictures back: refused while a note that stays shows one,
      // asked first, so nothing moves, and again under the writer's lock.
      const unused = unusedElsewhere(ctx, input.id);
      unused?.();
      // A kept capture's change: undone through the queue, so the capture waits again at once.
      const routed = viaCapture(ctx, input.id, (queue, capture, row) =>
        row.state === "kept"
          ? unkeepCapture(queue, ctx.writer(), capture, {
              author: AUTHOR,
              changeId: input.id,
              mayUndo: () => {
                unused?.();
                return true;
              },
            })
          : busy(row, true),
      );
      if (routed !== undefined) return { id: input.id };
      // A capture's change whose capture has gone (24 hours after Keep): the note only.
      const gone = captureGone(ctx, input.id);
      const out = undoWholeChange(ctx, input, unused);
      return gone ? { ...out, captureGone: true as const } : out;
    } catch (error) {
      // A note renamed since to a different letter case (Alpha.md to alpha.md) is found by the old
      // name: a plain refusal, as a folder's is, never "Something went wrong" (the cloud's random
      // testing, 24 October 2026).
      if (error instanceof PathError) throw new CommandError("refused", error.message);
      throw error;
    }
  },
  format: (o) =>
    `Undid change ${o.id}.${o.captureGone ? " The capture itself is no longer kept." : ""}${o.madePrivate ? " What it moved back is private again: kept out of Ask Pompom and notifications." : ""}`,
});

/**
 * A capture's current Keep while it is being kept or undone: History waits for it rather than
 * acting on the change beside the queue (the keeper would then call it kept). Undefined otherwise.
 */
function busy(row: Row, undoing = false): undefined {
  if (row.state === "keeping" || row.state === "unkeeping")
    throw new CommandError(
      "conflict",
      "This capture is being saved or undone right now. Try again in a moment.",
    );
  // A Keep cut short is settled through the queue only (finished or put back), never undone
  // beside it: its settler may have finished the change and be about to call it kept.
  if (undoing && row.state === "partly-kept")
    throw new CommandError(
      "conflict",
      "Saving this capture stopped part way. Finish it or undo it on Today first.",
    );
  return undefined;
}

/** Whether a change is a capture's Keep whose capture has left the queue since. */
function captureGone(ctx: Context, changeId: number): boolean {
  const capture = captureOfKey(ctx.writer().changeKey(changeId));
  if (!capture) return false;
  let vaultId: string;
  try {
    vaultId = vaultIdOf(ctx);
  } catch {
    return false;
  }
  const { queue } = openQueue(ctx.vault().root, vaultId);
  try {
    return queue.get(capture) === undefined;
  } finally {
    queue.close();
  }
}

/**
 * Run `fn` when a change is the one under its capture's exact current key (part D): History's Undo
 * and Settle then go through the queue. A change under an older attempt's key, or a capture purged
 * since, is an ordinary change: undefined, and the caller goes on as for any other.
 */
function viaCapture<T>(
  ctx: Context,
  changeId: number,
  fn: (queue: CaptureQueue, capture: string, row: Row) => T | undefined,
): T | undefined {
  const capture = captureOfKey(ctx.writer().changeKey(changeId));
  if (!capture) return undefined;
  let vaultId: string;
  try {
    vaultId = vaultIdOf(ctx);
  } catch {
    return undefined;
  }
  const { queue } = openQueue(ctx.vault().root, vaultId);
  try {
    const row = queue.get(capture);
    if (!row || keyOf(row.id, row.revision, row.attempt) !== ctx.writer().changeKey(changeId))
      return undefined;
    return fn(queue, capture, row);
  } finally {
    queue.close();
  }
}

/** What refuses to undo a capture's change while another note uses its picture; else undefined. */
function unusedElsewhere(ctx: Context, id: number): (() => void) | undefined {
  const w = ctx.writer();
  if (!captureOfKey(w.changeKey(id)) || filesAdded(w, id).length === 0) return undefined;
  return () => refuseIfUsedElsewhere(() => ctx.index(), w, id, mayBeNamed(ctx));
}

function undoWholeChange(
  ctx: Context,
  {
    id,
    privacy,
    confirm,
  }: { id: number; privacy?: "accept" | undefined; confirm?: string | undefined },
  /** Asked under the writer's lock, just before: it throws what refuses the undo. */
  unused?: () => void,
): { id: number; madePrivate?: number } {
  // Undoing a move is a move back, judged by today's settings: it asks as a move would, even
  // when the move it undoes needed no question; only what makes something public asks.
  // One snapshot of the private-tag settings for every judgement below, taken before the first:
  // a setting removed by a sync between two of them is refused at the write, not judged anew
  // (Codex xhigh, 23 November 2026).
  const policyNow = readPolicy(ctx.vault());
  const wordsPrivate = askBlockUndo(ctx, id, privacy, confirm);
  const w = ctx.writer();
  const moves = w.movesOf(id);
  // Notes it only wrote: asked here, or with the moves' own question, one token for both.
  const opened = openedByUndo(ctx, id);
  if (moves.length === 0) askOpeningUndo(ctx, id, opened, privacy, confirm);
  // Every file the undo moves back is judged, as a folder change judges them; one question,
  // bound to the moves, their hashes as they are now and the policy.
  // The files of a grouped deletion come back as a restore does: judged by what the manifest
  // saved of each, with the same question and token, not by their text in the trash alone.
  const trashed = new Set<string>();
  for (const m of moves) {
    const tid = /^\.trash\/([^/]+)\/files\//.exec(m.to)?.[1];
    if (tid) trashed.add(tid);
  }
  const group = new Set<string>();
  const restoredFrom: Array<[string, string | null]> = [];
  let restoredPrivate = 0;
  for (const tid of trashed) {
    const d = readDeletion(w, tid);
    // A single note's deletion too, by what its manifest remembers (Codex).
    if (d) {
      const r = askRestore(ctx, d, privacy, confirm);
      restoredFrom.push(...r.judgedFrom);
      restoredPrivate += r.into;
      group.add(tid);
    }
  }
  const back = moves.filter((m) => !group.has(/^\.trash\/([^/]+)\/files\//.exec(m.to)?.[1] ?? ""));
  // Judged together, as a move in Files is: a picture by the notes linking to it, and a picture
  // that stays but whose only private note moves back out of Private judged again.
  const bytesNow = new Map(back.map((m) => [m.to, w.read(m.to)]));
  const verdict = judgeMoves(
    {
      index: ctx.index(),
      writer: w,
      policy: policyNow,
      texts: textsOf(
        back.map((m) => m.to),
        (p) => bytesNow.get(p) ?? null,
      ),
    },
    back.map((m) => ({ from: m.to, to: m.from })),
  );
  // A note moved with its words rewritten goes back to the words it had, which the journal holds:
  // judged by those too, not only by the words it has now at its old place (Codex).
  const files = new Map((w.changeInfo(id)?.files ?? []).map((f) => [f.path, f]));
  for (const m of moves) {
    const now = files.get(m.to)?.after;
    const then = files.get(m.from)?.before;
    if (!now || !then || !/\.md$/i.test(m.from) || verdict.becomesPublic.includes(m.to)) continue;
    if (
      classifyNote(m.to, now.toString("utf8"), policyNow) !== "public" &&
      classifyNote(m.from, then.toString("utf8"), policyNow) === "public"
    )
      opened.push(m.to);
  }
  if (moves.length > 0) verdict.becomesPublic.push(...opened);
  const out = verdict.becomesPublic.length;
  const into = verdict.becomesPrivate.length;
  // Asked only when something would no longer be private (23 November 2026).
  if (out > 0) {
    const token = tokenOf({
      undoMoves: id,
      moves: back.map((m) => {
        const b = bytesNow.get(m.to);
        return [m.to, m.from, b ? sha256(b) : null];
      }),
      embedders: verdict.embedders,
      becomesPublic: verdict.becomesPublic,
      becomesPrivate: verdict.becomesPrivate,
      policy: policyNow,
    });
    if (!accepted(ctx, privacy, confirm, token)) {
      throw new PlainError(
        "privacy_change",
        privacyWords(verdict.becomesPublic, verdict.becomesPrivate),
        {
          becomes: out && into ? "both" : out ? "public" : "private",
          flag: "--privacy accept",
          token,
        },
      );
    }
  }
  // A folder's own move or rename, or a group's folders, as asked, kept with the change.
  const folders = w.folderGroupOf(id);
  // The icons file as it was, so the step after the undo never replaces a newer choice.
  const iconsBefore = folders?.folders.some((f) => f.to !== null) ? folderIconsBefore(w) : null;
  // Undone only while the notes outside it that its privacy was judged from are as judged, asked
  // under the writer's lock just before (Codex's recheck, 18 November 2026).
  // The notes the pictures that deletions put back show were judged from count the same (Codex,
  // 24 November 2026).
  const asJudged = [...verdict.embedders, ...restoredFrom];
  // Kept for a restart are only the notes the change itself does not write: one it restores is
  // checked by the journal, and its restored bytes would fail a guard of its bytes now (Codex's
  // third recheck, 18 November 2026).
  const own = new Set<string>(moves.flatMap((m) => [m.from, m.to]));
  for (const f of w.changeInfo(id)?.files ?? []) own.add(f.path);
  const keptFor = asJudged.filter(([path]) => !own.has(path));
  w.undoChange(
    id,
    AUTHOR,
    () => {
      unused?.();
      // The private-tag settings too: an undo judged under other settings is not made (Codex,
      // 23 November 2026, pre-existing; it matters more now an undo into Private asks nothing).
      if (JSON.stringify(readPolicy(ctx.vault())) !== JSON.stringify(policyNow))
        throw new CommandError(
          "conflict",
          "The privacy settings changed just now; nothing was undone. Try again.",
        );
      for (const [path, hash] of asJudged) {
        const b = w.read(path);
        if ((b ? sha256(b) : null) !== hash)
          throw new CommandError(
            "conflict",
            `${path} changed just now; nothing was undone. Try again.`,
          );
      }
      return true;
    },
    keptFor,
  );
  // The folders the undone move had made are empty now, and git keeps no empty folder.
  const away = moves.map((m) => m.to).filter((p) => !p.startsWith(`${TRASH}/`));
  if (away.length > 0) w.tidyFolders(away);
  // A group's empty folders, which no file of the change held: made again where they were, and
  // removed from where they went while still empty (docs/files-many-plan.md, "Odd roots").
  for (const e of folders?.empty ?? []) {
    try {
      for (const f of [e.from, ...e.below.map((b) => `${e.from}/${b}`)])
        mkdirSync(ctx.vault().resolve(f), { recursive: true, mode: 0o755 });
      if (e.to !== null && removeEmptyFolder(ctx.vault(), e.to) === undefined)
        w.tidyFolders([e.to]);
    } catch {
      // A place that cannot be made again (a file in the way) is left: no one's words are lost.
    }
  }
  // A folder's move or rename taken back: its icons go back with it, in a step of their own that
  // never refuses the undo (docs/icons-plan.md, section 3). The folder is the one the change
  // named, never guessed from the files (Codex's review).
  for (const f of [...(folders?.folders ?? [])].reverse())
    if (f.to !== null)
      followFolderIcons(w, {
        from: f.to,
        to: f.from,
        author: AUTHOR,
        clear: false,
        before: iconsBefore,
        stays: (path) => {
          try {
            return statSync(ctx.vault().resolve(path)).isDirectory();
          } catch {
            return false;
          }
        },
      });
  // So are a deletion's folders in the trash.
  const ids = new Set(moves.flatMap((m) => /^\.trash\/([^/]+)\//.exec(m.to)?.[1] ?? []));
  for (const trashed of ids) removeEmptyFolders(w, trashed);
  const madePrivate = into + restoredPrivate + (wordsPrivate ? 1 : 0);
  return madePrivate > 0 ? { id, madePrivate } : { id };
}

const blockMoved = z.object({
  from: z.string(),
  to: z.string(),
  /** The lines it was on, and where its lines are in the other note now. */
  lines: z.tuple([z.number(), z.number()]),
  at: z.tuple([z.number(), z.number()]),
  /** The link left where it was, if one was. */
  link: z.string().optional(),
  updated: z.array(z.object({ path: z.string(), links: z.number() })),
  change: z.number(),
  durable: z.boolean(),
  /** The move made the words, or the note they went to, private: nothing was asked. */
  madePrivate: z.literal(true).optional(),
});

export const blockMove = defineCommand({
  name: "block move",
  summary: "Move a block, a list item or a section to another note, keeping links and task days",
  input: z.object({
    note: z.string().min(1).describe("The note it is in: a path, title or alias"),
    line: z.number().int().positive().describe("A line of the block, from 1"),
    to: z.string().min(1).describe("The note it goes to"),
    under: z.string().min(1).optional().describe("A heading there to put it under"),
    underLine: z
      .number()
      .int()
      .positive()
      .optional()
      .describe("The line of that heading instead, for one of two with the same words"),
    leave: z
      .enum(["link", "nothing"])
      .default("nothing")
      .describe("link: leave a link to its new place where it was"),
    expected: z
      .string()
      .regex(/^[0-9a-f]{64}$/)
      .optional()
      .describe("The hash of the note as you read it"),
    targetExpected: z
      .string()
      .regex(/^[0-9a-f]{64}$/)
      .optional()
      .describe("The hash of the note it goes to as you read it"),
    span: z
      .string()
      .regex(/^\d+-\d+$/)
      .optional()
      .describe(
        "first-last: the lines you mean to move; refused if the block is not exactly those",
      ),
    privacy: z
      .enum(["accept"])
      .optional()
      .describe("accept: go ahead when the move changes whether the words or a note are private"),
    confirm: z
      .string()
      .optional()
      .describe(
        "The token the privacy question gave: the acceptance holds only if nothing changed",
      ),
  }),
  output: blockMoved,
  positional: ["note", "line", "to"],
  effects: WRITE,
  forAgents: "ask",
  clients: ["cli", "browser"],
  needsVault: true,
  async run(ctx, i) {
    const from = fileFor(ctx, i.note);
    const to = fileFor(ctx, i.to);
    // The index must have every change so far, or a link written a moment ago would be missed.
    await ctx.options.settle?.();
    const policy = readPolicy(ctx.vault());
    const span = i.span?.split("-").map(Number) as [number, number] | undefined;
    const plan = planBlockMove(
      { index: ctx.index(), writer: ctx.writer(), policy },
      {
        from,
        line: i.line,
        to,
        under: i.under,
        underLine: i.underLine,
        leave: i.leave,
        expected: i.expected,
        targetExpected: i.targetExpected,
        span,
      },
    );
    const q = plan.question;
    // Only a move that makes words or a note no longer private asks; into a private note, the
    // words go at once and the answer says so (23 November 2026).
    if (q && q.becomes !== "private" && !accepted(ctx, i.privacy, i.confirm, q.token))
      throw privacyRefusal(q, "move");
    // Judged under these settings: if they changed meanwhile, nothing moves.
    if (JSON.stringify(readPolicy(ctx.vault())) !== JSON.stringify(policy))
      throw new CommandError(
        "conflict",
        "The notes changed just now; nothing was moved. Try again.",
      );
    const { id, durable } = ctx.writer().change({
      kind: "block move",
      author: AUTHOR,
      reason: plan.reason,
      mayOpen: "asked",
      // The question was about these two: a note only linking to the block is under the net.
      mayOpenPaths: [from, to],
      ops: plan.ops,
      guard: plan.guard,
    });
    // The moved tasks' reminders are answered now, so a snooze cannot outlive the move.
    const records = ctx.writer().records;
    const answered: string[] = [];
    for (const key of plan.reminderKeys)
      try {
        if (
          records.moveReminder(key, ["open", "missed", "held", "snoozed"], "answered", {
            at: ctx.now,
          })
        )
          answered.push(key);
      } catch {
        // The next check answers it as gone.
      }
    // Their notifications are taken back, as when a reminder is answered.
    if (answered.length) ctx.options.retract?.(answered);
    return {
      from,
      to,
      lines: plan.lines,
      at: plan.at,
      ...(plan.link ? { link: plan.link } : {}),
      updated: plan.updated,
      change: id,
      durable,
      ...(q?.becomes === "private" ? { madePrivate: true as const } : {}),
    };
  },
  format: (o) => {
    const n = o.lines[1] - o.lines[0] + 1;
    const links = o.updated.reduce((k, u) => k + u.links, 0);
    return `Moved ${n} line${n === 1 ? "" : "s"} from ${titleOf(o.from)} to ${titleOf(o.to)}${links ? `, and updated ${links} link${links === 1 ? "" : "s"} in ${o.updated.length} note${o.updated.length === 1 ? "" : "s"}` : ""}. pompom change undo ${o.change} moves it back.${o.madePrivate ? " The words are now kept out of Ask Pompom and notifications." : ""}`;
  },
});

/** A section's first words, for the `[[Note#` menu: its first paragraph, cut at about 60 characters. */
function sectionWords(
  paragraphs: { text: string; line: number }[],
  from: number,
  to: number,
): string {
  const p = paragraphs.find((q) => q.line > from && q.line < to && q.text.trim() !== "");
  const text = (p?.text ?? "").replace(/\s+/g, " ").trim();
  if (text.length <= 60) return text;
  const cut = text.slice(0, 60);
  return `${cut.slice(0, cut.lastIndexOf(" ") > 30 ? cut.lastIndexOf(" ") : 60)}…`;
}

export const noteHeadings = defineCommand({
  name: "note headings",
  summary:
    "A note's headings, with their levels and lines, the note's length in lines, and its hash",
  input: z
    .object({
      note: z.string().min(1).optional().describe("A note's path, title or alias"),
      link: z
        .string()
        .min(1)
        .max(1000)
        .optional()
        .describe(
          "A link's name as written after [[, found as the link would find it from --from, instead of --note",
        ),
      from: z
        .string()
        .min(1)
        .optional()
        .describe(
          "The note being written, by its path: only a private note is given a private note's headings",
        ),
      fromText: z
        .string()
        .max(4_000_000)
        .optional()
        .describe(
          "The note being written as it is now, unsaved changes and all: its privacy is judged by these words",
        ),
    })
    .refine((i) => (i.note === undefined) !== (i.link === undefined), {
      message: "Give a note, or a link's name with --from.",
    })
    .refine((i) => i.link === undefined || i.from !== undefined, {
      message: "A link's name is read from the note it is in: give --from.",
    }),
  output: z.object({
    path: z.string(),
    hash: z.string(),
    /** How many lines the note has, so the last section's length is known too. */
    lines: z.number(),
    headings: z.array(
      z.object({
        level: z.number(),
        text: z.string(),
        line: z.number(),
        /** What a link writes after `#` for it (links/heading-path.ts, `linkHeading`). */
        anchor: z.string(),
        /** An earlier heading has the same words, so a link with them goes there. */
        same: z.boolean(),
        /** The section's first words. */
        words: z.string(),
      }),
    ),
    /** The note is private and the note being written is not: its headings are not given. */
    hidden: z.boolean(),
  }),
  positional: ["note"],
  effects: READ,
  forAgents: "use",
  clients: ["cli", "browser"],
  needsVault: true,
  run(ctx, { note, link, from, fromText }) {
    let path: string;
    // The note being written is named by its exact path (it may not be saved yet), never found by
    // title: "Draft.md" missing must not become "Private/Draft.md".
    const at = from === undefined ? undefined : userPath(ctx, from);
    if (link !== undefined && at !== undefined) {
      const found = ctx.index().resolver().resolveTarget(link, at, false);
      if (found.status !== "ok" || !found.to || !/\.md$/i.test(found.to))
        throw new CommandError("not_found", `No note is called ${link}.`);
      path = found.to;
    } else path = fileFor(ctx, note as string);
    const bytes = ctx.writer().read(path);
    if (!bytes) throw new CommandError("not_found", `${path} is not there.`);
    const text = bytes.toString("utf8");
    // A heading is that note's text: only a note that is surely public gives its headings to a
    // note that is not surely private (unknown counts as private on the one side and as public on
    // the other, rule 8). The note being written is judged by its words as they are now, unsaved
    // changes and all, when the editor sends them; the other note by its bytes as read.
    const policy = readPolicy(ctx.vault());
    const writing =
      at === undefined ? undefined : (fromText ?? ctx.writer().read(at)?.toString("utf8") ?? null);
    // The source is public only if its words say so and the index agrees (it also knows of a
    // name two notes share, held notes and failed reads).
    const source = stricter(
      classifyNote(path, text, policy),
      ctx.index().privacyOf(path) ?? "unknown",
    );
    const hidden =
      at !== undefined &&
      source !== "public" &&
      classifyNote(at, writing ?? null, policy) !== "private";
    // A final line ending ends the last line; it does not start another. Line endings counted as
    // the parser counts them: \r\n, \n or a lone \r.
    const lines =
      text === "" ? 0 : text.split(/\r\n|\r|\n/).length - (/(\r\n|\r|\n)$/.test(text) ? 1 : 0);
    // Nothing of the private note but where the name typed leads: no hash, no length.
    if (hidden) return { path, hash: "", lines: 0, headings: [], hidden };
    const parsed = parseNote(path, text);
    const seen = new Set<string>();
    const headings = parsed.headings.map((h, i) => {
      const anchor = linkHeading(h.text);
      const key = headingKey(h.text);
      const same = seen.has(key);
      seen.add(key);
      const next = parsed.headings[i + 1]?.line ?? Number.POSITIVE_INFINITY;
      return {
        level: h.level,
        text: h.text,
        line: h.line,
        anchor,
        same,
        words: sectionWords(parsed.paragraphs, h.line, next),
      };
    });
    return { path, hash: sha256(bytes), lines, headings, hidden };
  },
  format: (o) =>
    o.hidden
      ? "This note is private: its headings are not shown in a note that is not."
      : o.headings.length
        ? o.headings.map((h) => `${"  ".repeat(h.level - 1)}${h.text}  (line ${h.line})`).join("\n")
        : "No headings.",
});

export const FILE_COMMANDS = [
  noteNew,
  noteWrite,
  noteKeep,
  noteAppend,
  dailyShow,
  dailyList,
  dailyAppend,
  noteRename,
  noteMove,
  blockMove,
  noteHeadings,
  folders,
  noteTrash,
  trashList,
  trashRestore,
  trashPurge,
  changeList,
  changePending,
  changeSettle,
  changeUndo,
  settingsShow,
  settingsSet,
  attach,
];
