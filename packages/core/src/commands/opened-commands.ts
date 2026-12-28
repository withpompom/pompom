// Any Markdown file (docs/markdown-reader-plan.md, Commands): files and folders opened from outside
// the vault. `open <path>` makes a grant (the terminal; Finder and the panel through the server);
// these act only on grants that already exist, by their ids, for the terminal and Pompom's own
// pages. None is open to outside clients, and nothing here reaches a model, a notification or any
// other route out (rule 8: opened files count as private for every route out). They carry
// `noNoteData`: no vault note is ever reached through a grant, since every use judges the grant
// again and refuses Pompom's own places (opened/open.ts, reach.ts).
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { statSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname } from "node:path";
import { z } from "zod";
import { featuresAtStart } from "../features.ts";
import { listFolder, MAX_FILES } from "../opened/files.ts";
import { closeGrant, grantById, listGrants, type OpenedGrant } from "../opened/grants.ts";
import {
  earlierSaves,
  grantFor,
  isTerminal,
  otherVaultFor,
  ownPlaces,
  reached,
  vaultIdOf,
} from "../opened/open.ts";
import { parentOf, parts } from "../opened/path-shape.ts";
import { isGuarded } from "../opened/places.ts";
import { ReachMoved } from "../opened/reach.ts";
import { forgetOpenedNames, renderOpened } from "../opened/render.ts";
import { removeSearch, searchOpened } from "../opened/search.ts";
import {
  badText,
  bytesFor,
  createOpened,
  MAX_BYTES,
  OpenedConflict,
  OpenedExists,
  OpenedNotDownloaded,
  OpenedSaveError,
  readOpened,
  saveOpened,
} from "../opened/writer.ts";
import { platform } from "../platform/platform.ts";
import { withNoteId } from "../vault/settings.ts";
import { expectedFor, type LastSave, madeOf } from "../write/records.ts";
import type { Context } from "./context.ts";
import { folderAsOnDisk, makeNote, saveNames } from "./file-commands.ts";
import { CommandError, defineCommand } from "./registry.ts";

const READS = { vault: "read", cache: "read" } as const;
/**
 * The opened commands touch neither the vault nor the index: Earlier saves keep a store of their
 * own in the cache, under its own lock, so the server may run them for Pompom's page.
 */
const WRITES = { vault: "read", cache: "read" } as const;
const BOTH = ["cli", "browser"] as const;

/** A save's failure in fixed words: never a path, nor a program's own message (Claude review). */
function saveError(e: unknown): CommandError {
  if (e instanceof OpenedConflict) return new CommandError("conflict", e.message);
  if (e instanceof ReachMoved || e instanceof OpenedSaveError)
    return new CommandError("refused", e.message);
  if (e instanceof Error && e.message.startsWith("Pompom could not keep"))
    return new CommandError("refused", e.message);
  return new CommandError("refused", "Pompom could not save this file.");
}

/**
 * Read an opened file for a command, each failure in fixed words: a cloud file still downloading
 * says so, with data the page uses to ask again in a moment.
 */
function readFor(grant: OpenedGrant, real: string) {
  try {
    return readOpened(real, otherVaultFor(grant, real));
  } catch (e) {
    if (e instanceof OpenedNotDownloaded)
      throw new CommandError("refused", e.message, { downloading: "yes" });
    if (e instanceof ReachMoved) throw new CommandError("refused", e.message);
    if (e instanceof Error && e.message.startsWith("This file is over 20 MB"))
      throw new CommandError("refused", e.message);
    throw new CommandError("refused", "Pompom could not read this file.");
  }
}

/** A place for people: under the home folder as `~`, never sent as an address. */
const shown = (p: string) => {
  const home = homedir();
  return p === home ? "~" : p.startsWith(`${home}/`) ? `~${p.slice(home.length)}` : p;
};

export const grantRow = z.object({
  id: z.string(),
  kind: z.enum(["file", "folder"]),
  name: z.string(),
  where: z.string(),
  by: z.enum(["cli", "finder", "panel"]),
  at: z.number(),
  readOnly: z.boolean(),
});

const rowOf = (g: ReturnType<typeof listGrants>[number]) => ({
  id: g.id,
  kind: g.kind,
  name: basename(g.path),
  where: shown(g.kind === "file" ? dirname(g.path) : g.path),
  by: g.by,
  at: g.at,
  readOnly: g.otherVault !== undefined,
});

/** What `pompom open <path>` answers: the note it is, or the grant made or found again. */
export const openedResult = z.union([
  z.object({ note: z.string() }),
  z.object({ grant: grantRow, made: z.boolean() }),
]);
export const openedRow = rowOf;
export const openedLine = (o: z.infer<typeof openedResult>) =>
  "note" in o
    ? `That file is in your vault: it is the note ${o.note}.`
    : `${o.made ? "Opened" : "Already open:"} ${o.grant.name} (${o.grant.where} · Not in your vault), id ${o.grant.id}.${o.grant.readOnly ? " Read only: it is part of an Obsidian vault." : ""}`;

/**
 * The files and folders opened from outside the vault, as this asker may be told of them: the
 * terminal does not learn the names of guarded places Finder or the panel opened.
 */
export function openedFor(ctx: Context): z.infer<typeof grantRow>[] {
  return listGrants(vaultIdOf(ctx))
    .filter((g) => toldOfGrant(ctx, g))
    .map(rowOf);
}

/** Whether this asker may be told of a grant, its name included. */
export function toldOfGrant(ctx: Context, g: { by: string; path: string }): boolean {
  return !isTerminal(ctx) || g.by === "cli" || !isGuarded(g.path, ownPlaces(ctx).home);
}

export const openedList = defineCommand({
  name: "opened list",
  noNoteData: true,
  feature: "opened-files",
  summary: "The files and folders opened from outside the vault",
  input: z.object({}),
  output: z.object({ grants: z.array(grantRow) }),
  effects: READS,
  forAgents: "use",
  clients: [...BOTH],
  needsVault: true,
  run(ctx) {
    return { grants: openedFor(ctx) };
  },
  format: (o) =>
    o.grants.length === 0
      ? "Nothing is opened from outside the vault."
      : o.grants.map((g) => `${g.id}  ${g.name}  ${g.where}`).join("\n"),
});

export const openedClose = defineCommand({
  name: "opened close",
  noNoteData: true,
  feature: "opened-files",
  summary:
    "Close a file or folder outside the vault, or all of them with --all: Pompom can open them no more",
  input: z
    .object({
      id: z.string().optional().describe("The id of one to close, as `opened list` shows it"),
      // Close all (30 November 2026: "better provide the option to close them all").
      all: z.boolean().default(false).describe("Close every file and folder `opened list` shows"),
      only: z
        .array(z.string())
        .max(10_000)
        .optional()
        .describe("With --all: close only these ids, the ones the asker was shown"),
      earlier: z
        .enum(["keep", "forget"])
        .default("keep")
        .describe("Keep its Earlier saves for their seven days, or forget them now"),
    })
    .refine((i) => (i.id !== undefined) !== i.all, {
      message: "Give the id of one to close, or --all.",
    })
    .refine((i) => i.only === undefined || i.all, { message: "--only goes with --all." }),
  positional: ["id"],
  output: z.object({
    closed: z.boolean(),
    count: z.number(),
    /** The ids closed, so the server stops watching each and tells every page. */
    ids: z.array(z.string()),
    forgotten: z.number(),
    /** Of one closed by its id: its name in `opened render`'s `top`, so words kept of it are found. */
    top: z.string().optional(),
    /** With --all: the ids that could not be closed (the rest are). */
    failed: z.array(z.string()).optional(),
    /** Forgetting earlier saves was asked for and could not be done for one or more (the close stands). */
    forgetFailed: z.boolean().optional(),
  }),
  effects: WRITES,
  forAgents: "ask",
  clients: [...BOTH],
  needsVault: true,
  run(ctx, { id, all, only, earlier }) {
    // Only what this asker is shown (opened list), by id too: the terminal never closes a grant it
    // may not be told of (Claude's review).
    const shown = openedFor(ctx).map((g) => g.id);
    if (!all) {
      const one = id as string;
      const grant = shown.includes(one) ? grantById(vaultIdOf(ctx), one) : undefined;
      if (!grant || !closeGrant(vaultIdOf(ctx), one))
        throw new CommandError("not_found", "No opened file or folder has that id.");
      const t = tidy(ctx, one, grant, earlier);
      return {
        closed: true,
        count: 1,
        ids: [one],
        forgotten: t.forgotten,
        top: placeOf(vaultIdOf(ctx), grant.path),
        ...(t.forgetFailed ? { forgetFailed: true } : {}),
      };
    }
    // The page sends the ids it showed, so one opened while its question was up stays open.
    const asked = only ? new Set(only) : undefined;
    const ids = asked ? shown.filter((g) => asked.has(g)) : shown;
    const closed: string[] = [];
    const failed: string[] = [];
    let forgotten = 0;
    let forgetFailed = false;
    // Each on its own: one that fails leaves the others closed and told (Claude's review). Only a
    // close that throws has failed; one already closed by another request meanwhile has not (r2).
    for (const one of ids) {
      const grant = grantById(vaultIdOf(ctx), one);
      if (!grant) continue;
      let shut: boolean;
      try {
        shut = closeGrant(vaultIdOf(ctx), one);
      } catch {
        failed.push(one);
        continue;
      }
      if (!shut) continue;
      closed.push(one);
      const t = tidy(ctx, one, grant, earlier);
      forgotten += t.forgotten;
      forgetFailed ||= t.forgetFailed;
    }
    // The grants store read as empty for a moment (unreadable) looks like a grant closed meanwhile:
    // one still listed now was not closed, so it is a failure, never passed over (Codex review).
    const still = new Set(listGrants(vaultIdOf(ctx)).map((g) => g.id));
    for (const one of ids)
      if (still.has(one) && !closed.includes(one) && !failed.includes(one)) failed.push(one);
    return {
      closed: closed.length > 0,
      count: closed.length,
      ids: closed,
      forgotten,
      ...(failed.length ? { failed } : {}),
      ...(forgetFailed ? { forgetFailed: true } : {}),
    };
  },
  format: (o) => {
    const failed = o.failed?.length ?? 0;
    const head =
      o.count > 1
        ? `Closed ${o.count}.`
        : o.count === 1
          ? "Closed."
          : failed
            ? ""
            : "Nothing to close.";
    const parts = [
      head,
      o.forgotten ? `${o.forgotten} earlier save${o.forgotten === 1 ? "" : "s"} forgotten.` : "",
      o.forgetFailed ? "Earlier saves could not all be forgotten." : "",
      failed
        ? o.count === 0
          ? `None could be closed.`
          : `${failed === 1 ? "One" : failed} could not be closed.`
        : "",
    ];
    return parts.filter(Boolean).join(" ");
  },
});

/**
 * A grant closed: its search index goes with it, before the close is reported; Earlier saves stay
 * for their seven days unless forgotten. A step that fails
 * leaves the grant closed (Claude's review: counted as closed, never retried as open).
 */
function tidy(
  ctx: Context,
  id: string,
  grant: { path: string; kind: "file" | "folder" },
  earlier: "keep" | "forget",
): { forgotten: number; forgetFailed: boolean } {
  try {
    removeSearch(ctx.cacheDir(), id);
  } catch {
    // Unreachable once the grant is gone; never in the way of the close.
  }
  forgetOpenedNames(id);
  if (earlier !== "forget") return { forgotten: 0, forgetFailed: false };
  // Asked for and not done is said, never passed over (Claude's review r2): the close still stands.
  try {
    return { forgotten: earlierSaves(ctx).forget(grant.path, grant.kind), forgetFailed: false };
  } catch {
    return { forgotten: 0, forgetFailed: true };
  }
}

const fileIn = {
  id: z.string(),
  file: z.string().default("").describe("The file's name inside an opened folder"),
};

export const openedRead = defineCommand({
  name: "opened read",
  noNoteData: true,
  feature: "opened-files",
  summary: "Read an opened file",
  input: z.object(fileIn),
  positional: ["id", "file"],
  output: z.object({
    file: z.string(),
    text: z.string(),
    hash: z.string(),
    readOnly: z.string().optional(),
  }),
  effects: READS,
  forAgents: "use",
  clients: [...BOTH],
  needsVault: true,
  run(ctx, { id, file }) {
    const grant = grantFor(ctx, id);
    const r = reached(ctx, grant, file, "read");
    if (r.kind !== "markdown") throw new CommandError("refused", "Pompom reads Markdown as text.");
    const o = readFor(grant, r.real);
    return {
      file: r.rel,
      text: o.text,
      hash: o.hash,
      ...(o.readOnly ? { readOnly: o.readOnly } : {}),
    };
  },
  format: (o) => o.text,
});

/**
 * The last named save of each opened file, as `note write` keeps a note's: in memory only, as no
 * record of Pompom's names a file outside the vault. After a restart a save tried again is said as
 * a change from elsewhere, and nothing is written over.
 */
const lastSaves = new Map<string, LastSave>();
const MAX_LAST_SAVES = 200;

export const openedWrite = defineCommand({
  name: "opened write",
  noNoteData: true,
  feature: "opened-files",
  summary: "Save an opened file, if it has not changed since it was read",
  input: z.object({
    ...fileIn,
    text: z.string(),
    hash: z.string().describe("The hash it had when it was read"),
    ...saveNames,
  }),
  positional: ["id", "file"],
  output: z.object({ hash: z.string() }),
  effects: WRITES,
  forAgents: "ask",
  clients: [...BOTH],
  needsVault: true,
  run(ctx, { id, file, text, hash: read, save, attempt }) {
    const grant = grantFor(ctx, id);
    const r = reached(ctx, grant, file, "write");
    // The file's own shape (BOM, line separator) from the bytes about to be checked.
    const bad = badText(text);
    if (bad) throw new CommandError("usage", bad);
    const now = readFor(grant, r.real);
    // This very save, tried before and its answer lost: it goes over what that try wrote.
    const hash =
      save === undefined
        ? read
        : expectedFor(
            lastSaves.get(r.real),
            { hash: now.hash, made: madeOf(r.real) },
            save,
            attempt,
            read,
          );
    if (hash === undefined || now.hash !== hash)
      throw new CommandError("conflict", new OpenedConflict().message);
    if (now.readOnly) throw new CommandError("refused", now.readOnly);
    try {
      const wrote = saveOpened(r.real, bytesFor(text, now), hash, { earlier: earlierSaves(ctx) });
      lastSaves.delete(r.real);
      const made = madeOf(r.real);
      // Still this save's: another app may have written the file just after (Gemini's review).
      if (save !== undefined && made && readFor(grant, r.real).hash === wrote)
        lastSaves.set(r.real, { save, attempt, over: read, hash: wrote, made });
      if (lastSaves.size > MAX_LAST_SAVES)
        for (const oldest of lastSaves.keys()) {
          lastSaves.delete(oldest);
          break;
        }
      return { hash: wrote };
    } catch (e) {
      throw saveError(e);
    }
  },
  format: () => "Saved.",
});

export const openedNew = defineCommand({
  name: "opened new",
  noNoteData: true,
  feature: "opened-files",
  summary: "Make a new Markdown file in an opened folder",
  input: z.object({ id: z.string(), file: z.string(), text: z.string().default("") }),
  positional: ["id", "file"],
  output: z.object({ file: z.string(), hash: z.string() }),
  effects: WRITES,
  forAgents: "ask",
  clients: [...BOTH],
  needsVault: true,
  run(ctx, { id, file, text }) {
    const grant = grantFor(ctx, id);
    const r = reached(ctx, grant, file, "create");
    // Another app's vault opens read only, new files too, however deep it is (Codex).
    if (otherVaultFor(grant, r.real))
      throw new CommandError(
        "refused",
        "This is part of an Obsidian vault: Pompom shows its files; Import brings a copy into Pompom.",
      );
    const bad = badText(text);
    if (bad) throw new CommandError("usage", bad);
    try {
      return { file: r.rel, hash: createOpened(r.real, Buffer.from(text, "utf8")) };
    } catch (e) {
      if (e instanceof OpenedExists) throw new CommandError("refused", e.message);
      if (e instanceof ReachMoved) throw new CommandError("refused", e.message);
      throw new CommandError("refused", "Pompom could not make this file.");
    }
  },
  format: (o) => `Made ${o.file}.`,
});

export const openedVersions = defineCommand({
  name: "opened versions",
  noNoteData: true,
  feature: "opened-files",
  summary: "Earlier saves of an opened file, newest first",
  input: z.object(fileIn),
  positional: ["id", "file"],
  output: z.object({
    versions: z.array(z.object({ version: z.string(), at: z.number(), size: z.number() })),
  }),
  effects: READS,
  forAgents: "use",
  clients: [...BOTH],
  needsVault: true,
  run(ctx, { id, file }) {
    const grant = grantFor(ctx, id);
    const r = reached(ctx, grant, file, "read");
    return {
      versions: earlierSaves(ctx)
        .list(r.real)
        .map((s) => ({ version: s.id, at: s.at, size: s.size })),
    };
  },
  format: (o) =>
    o.versions.length === 0
      ? "No earlier saves."
      : o.versions
          .map((v) => `${v.version}  ${new Date(v.at).toLocaleString()}  ${v.size} bytes`)
          .join("\n"),
});

export const openedRestore = defineCommand({
  name: "opened restore",
  noNoteData: true,
  feature: "opened-files",
  summary: "Put an earlier save back: itself a save, keeping the version it replaces",
  input: z.object({ ...fileIn, version: z.string(), hash: z.string() }),
  positional: ["id", "file"],
  output: z.object({ hash: z.string() }),
  effects: WRITES,
  forAgents: "ask",
  clients: [...BOTH],
  needsVault: true,
  run(ctx, { id, file, version, hash }) {
    const grant = grantFor(ctx, id);
    const r = reached(ctx, grant, file, "write");
    const store = earlierSaves(ctx);
    const kept = store.list(r.real).find((s) => s.id === version);
    const bytes = kept && store.bytes(r.real, kept.id);
    if (!bytes) throw new CommandError("not_found", "That earlier save is not kept any more.");
    const now = readFor(grant, r.real);
    if (now.readOnly) throw new CommandError("refused", now.readOnly);
    try {
      const put = saveOpened(r.real, bytes, hash, { earlier: store });
      // A save tried again never goes over a version put back on purpose.
      lastSaves.delete(r.real);
      return { hash: put };
    } catch (e) {
      throw saveError(e);
    }
  },
  format: () => "Put back.",
});

/**
 * One answer for every folder below a grant that cannot be listed: missing, left out by a
 * .gitignore, hidden, holding no Markdown, a file, beyond the listing's cap, a link out, or a name
 * that is not one. The same code and words for all, so the answer never tells whether a folder the
 * listing leaves out is there (Codex, outside files step 0).
 */
export const NOT_LISTED = () =>
  new CommandError("not_found", "Pompom cannot show that folder: it is not among what you opened.");

/**
 * The Markdown below `folder` (a name inside the grant, "" for its own folder) in a whole listing,
 * and the folders right below it that hold some, by name with how many files each holds: one pass.
 */
export function folderPart(all: readonly string[], folder: string) {
  const start = folder ? `${folder}/` : "";
  const files: string[] = [];
  const counts = new Map<string, number>();
  for (const f of all) {
    if (!f.startsWith(start)) continue;
    files.push(f);
    const cut = f.indexOf("/", start.length);
    if (cut > start.length) {
      const name = f.slice(start.length, cut);
      counts.set(name, (counts.get(name) ?? 0) + 1);
    }
  }
  return { files, folders: [...counts].map(([name, count]) => ({ name, count })) };
}

/**
 * A folder below a folder grant, checked against the grant as a file is (reach.ts: no `..`, no
 * absolute path, no hidden folder, no link or mount leading out). Any failure is the one answer of NOT_LISTED; the grant's own failures (closed, moved,
 * guarded) are said as before, by the caller's check of the root first.
 */
function subfolderOf(ctx: Context, grant: OpenedGrant, folder: string): void {
  if (folder === "") return;
  try {
    reached(ctx, grant, folder, "list");
  } catch (e) {
    if (e instanceof CommandError) throw NOT_LISTED();
    throw e;
  }
}

/**
 * The part of a grant's listing below `rel` (as asked, so every step of it is a folder the listing
 * holds by that name); a folder the listing does not hold is NOT_LISTED.
 */
export function listedPart(listing: { files: string[]; capped: boolean }, rel: string) {
  const part = folderPart(listing.files, rel);
  // Only what the listing holds is shown: never a folder past the cap, or one it leaves out.
  if (rel !== "" && part.files.length === 0) throw NOT_LISTED();
  return { ...part, capped: listing.capped, folder: rel };
}

export const openedFiles = defineCommand({
  name: "opened files",
  noNoteData: true,
  feature: "opened-files",
  summary: "The Markdown files in an opened folder, or in a folder below it",
  input: z.object({
    id: z.string(),
    /** A folder inside the grant, by its names with `/` between them; "" for the grant's own. */
    folder: z.string().default(""),
  }),
  positional: ["id", "folder"],
  output: z.object({
    /** Every Markdown file below the folder, by its name inside the grant. */
    files: z.array(z.string()),
    capped: z.boolean(),
    /** The folder listed, by its name inside the grant as the listing holds it ("" for its own). */
    folder: z.string(),
    /** The folders right below it holding Markdown, hidden ones never, with their files' count. */
    folders: z.array(z.object({ name: z.string(), count: z.number() })),
    /**
     * For a file opened alone, its folder's name as this system names it (the place line's one
     * quiet step); never a path.
     */
    folderName: z.string().optional(),
  }),
  effects: READS,
  forAgents: "use",
  clients: [...BOTH],
  needsVault: true,
  run(ctx, { id, folder }) {
    const grant = grantFor(ctx, id);
    if (grant.kind !== "folder") {
      if (folder !== "") throw NOT_LISTED();
      return {
        files: [basename(grant.path)],
        capped: false,
        folder: "",
        folders: [],
        folderName: folderNameOf(grant.path),
      };
    }
    const root = reached(ctx, grant, "", "list");
    subfolderOf(ctx, grant, folder);
    // The whole grant's listing, so a folder's page leaves out what the grant's Files tree does
    // (.gitignore above it included), then the part below the folder. The folder is looked for in
    // it as asked, every step of the way: a link inside a left-out folder leading to a listed one
    // is as unknown as a missing folder (Codex recheck).
    return listedPart(listFolder(root.real), folder);
  },
  format: (o) =>
    `${[...o.folders.map((f) => `${f.name}/`), ...o.files].join("\n")}${o.capped ? `\nOnly the first ${MAX_FILES.toLocaleString("en-GB")} files are listed.` : ""}`,
});

/**
 * The name of the folder holding `path`, by the path's own shape (a Windows path's separators on
 * Windows, `/` elsewhere): a backslash is a separator only in a Windows path, since a Mac's name
 * may hold one.
 */
export function folderNameOf(path: string): string {
  const up = parentOf(path);
  const names = parts(up);
  return names[names.length - 1] ?? up;
}

export const openedSearch = defineCommand({
  name: "opened search",
  noNoteData: true,
  feature: "opened-files",
  summary: "Search the Markdown in an opened folder, or in a folder below it (never the vault)",
  input: z.object({
    id: z.string(),
    query: z.string(),
    limit: z.number().int().min(1).max(200).default(50),
    /** A folder inside the grant to search alone, checked as `opened files` checks it. */
    folder: z.string().default(""),
  }),
  positional: ["id", "query"],
  output: z.object({
    hits: z.array(z.object({ file: z.string(), title: z.string(), excerpt: z.string() })),
    capped: z.boolean(),
  }),
  // The index is the grant's own file in the cache, not the vault's index.
  effects: READS,
  forAgents: "use",
  clients: [...BOTH],
  needsVault: true,
  run(ctx, { id, query, limit, folder }) {
    const grant = grantFor(ctx, id);
    if (grant.kind !== "folder")
      throw new CommandError("refused", "Search is for an opened folder; this is one file.");
    const root = reached(ctx, grant, "", "list");
    subfolderOf(ctx, grant, folder);
    const found = searchOpened(
      ctx.cacheDir(),
      grant,
      { own: ownPlaces(ctx), terminal: isTerminal(ctx) },
      root.real,
      query,
      limit,
      {},
      // As asked, as the listing holds it: the index has nothing below a folder it leaves out.
      folder,
    );
    // The index holds what the listing holds: a folder it has nothing below is not listed.
    if (found.listed === false) throw NOT_LISTED();
    return { hits: found.hits, capped: found.capped };
  },
  format: (o) =>
    o.hits.length === 0
      ? "Nothing in this folder matches."
      : `${o.hits.map((h) => `${h.file}  ${h.title}\n  ${h.excerpt}`).join("\n")}${o.capped ? `\nOnly the first ${MAX_FILES.toLocaleString("en-GB")} files are searched.` : ""}`,
});

const renderShape = z.object({
  file: z.string(),
  title: z.string(),
  html: z.string(),
  warnings: z.array(z.string()),
  /** Where it is, for people ("~/project/docs"), and that it is not in the vault. */
  where: z.string(),
  /** The same for one file however often it is closed and opened again: what unsaved words are kept under. */
  place: z.string(),
  /** The same for what the grant opened: the file itself, or the folder the file is in. */
  top: z.string(),
  readOnly: z.string().optional(),
  source: z.object({ text: z.string(), hash: z.string() }).optional(),
  blocks: z.array(z.record(z.string(), z.unknown())).optional(),
  links: z.array(z.record(z.string(), z.unknown())).optional(),
});

/** A name for the file itself, telling nothing of where it is: the page never sees a real path. */
const placeOf = (vault: string, real: string) =>
  createHash("sha256").update(`${vault}\0${real}`).digest("hex").slice(0, 32);

export const openedRender = defineCommand({
  name: "opened render",
  noNoteData: true,
  feature: "opened-files",
  summary: "Render an opened file as Pompom's page sets it",
  input: z.object({
    ...fileIn,
    text: z
      .string()
      .max(MAX_BYTES)
      .optional()
      .describe("Render this text instead of the saved file: what the editor has not saved yet"),
  }),
  positional: ["id", "file"],
  output: renderShape,
  effects: READS,
  forAgents: "use",
  clients: [...BOTH],
  needsVault: true,
  run(ctx, { id, file, text }) {
    const grant = grantFor(ctx, id);
    const r = reached(ctx, grant, file, "read");
    if (r.kind !== "markdown") throw new CommandError("refused", "Pompom reads Markdown as text.");
    const saved = text === undefined ? readFor(grant, r.real) : undefined;
    const shownText = text ?? saved?.text ?? "";
    const out = renderOpened(
      grant,
      r.rel,
      shownText,
      { own: ownPlaces(ctx), terminal: isTerminal(ctx) },
      {
        codeAndPictures: (ctx.options.features ?? featuresAtStart())["code-and-pictures"],
        emoji: (ctx.options.features ?? featuresAtStart()).emoji,
      },
    );
    return {
      file: r.rel,
      title: out.title,
      html: out.html,
      warnings: out.warnings,
      where: shown(dirname(r.real)),
      place: placeOf(vaultIdOf(ctx), r.real),
      top: placeOf(vaultIdOf(ctx), grant.path),
      ...(saved?.readOnly ? { readOnly: saved.readOnly } : {}),
      ...(saved ? { source: { text: saved.text, hash: saved.hash } } : {}),
      ...(out.blocks ? { blocks: out.blocks as unknown as Record<string, unknown>[] } : {}),
      ...(out.links ? { links: out.links as unknown as Record<string, unknown>[] } : {}),
    };
  },
  format: (o) => o.html,
});

export const openedReveal = defineCommand({
  name: "opened reveal",
  noNoteData: true,
  feature: "opened-files",
  summary: "Show an opened file or folder in Finder (File Explorer or the file manager)",
  input: z.object({
    ...fileIn,
    preview: z.boolean().default(false).describe("Say what would open, and open nothing"),
  }),
  positional: ["id", "file"],
  // The command run is said to the terminal alone: the page never sees a real path.
  output: z.object({ opened: z.boolean(), command: z.string().optional() }),
  effects: READS,
  forAgents: "use",
  clients: [...BOTH],
  needsVault: true,
  run(ctx, { id, file, preview }) {
    const grant = grantFor(ctx, id);
    // A folder grant's own folder, or a file in it; a file grant's one file.
    const r = reached(ctx, grant, file, grant.kind === "folder" && file === "" ? "list" : "read");
    let isDir = false;
    try {
      isDir = statSync(r.real).isDirectory();
    } catch {
      throw new CommandError("not_found", "That file is not there any more.");
    }
    const [cmd, args] = platform().reveal(r.real, isDir);
    if (!preview) execFile(cmd, args, () => {}).unref();
    return {
      opened: !preview,
      ...(isTerminal(ctx) ? { command: [cmd, ...args].join(" ") } : {}),
    };
  },
  format: (o) => (o.opened ? "Shown on disk." : `Would run ${o.command ?? "the file manager"}`),
});

export const openedBring = defineCommand({
  name: "opened bring",
  noNoteData: true,
  feature: "opened-files",
  summary: "Bring a copy of an opened file into the vault as a new note; the file stays as it is",
  input: z.object({
    ...fileIn,
    folder: z.string().default("").describe("The vault folder the copy goes in"),
    preview: z
      .boolean()
      .default(false)
      .describe(
        "Say what the copy would be called and which links would lead nowhere; write nothing",
      ),
  }),
  positional: ["id", "file"],
  output: z.object({
    /** The new note's path, or the path it would have. */
    path: z.string(),
    /** Links to files beside it that will not lead anywhere from the copy. */
    left: z.array(z.string()),
    brought: z.boolean(),
    /**
     * Lines added at the copy's top (its id property): a line of the file is this many lines
     * further down in the copy.
     */
    shift: z.number(),
  }),
  effects: { vault: "write", cache: "read" },
  forAgents: "ask",
  clients: [...BOTH],
  needsVault: true,
  run(ctx, { id, file, folder, preview }) {
    const grant = grantFor(ctx, id);
    const r = reached(ctx, grant, file, "read");
    if (r.kind !== "markdown")
      throw new CommandError("refused", "Pompom brings in Markdown files.");
    const o = readFor(grant, r.real);
    // Links to files beside it stay in the copy as written; from the vault they lead nowhere.
    const out = renderOpened(grant, r.rel, o.text, {
      own: ownPlaces(ctx),
      terminal: isTerminal(ctx),
    });
    const own = r.rel === "" ? basename(grant.path) : r.rel;
    const left = [
      ...new Set(
        (out.links ?? [])
          .filter((l) => (l.kind === "note" || l.kind === "file") && l.path && l.path !== own)
          .map((l) => l.path as string),
      ),
    ];
    const name = basename(own).replace(/\.(md|markdown|mdown|mkd)$/i, "");
    // As the disk spells it, so the preview names the folder the copy really goes in.
    const clean = folderAsOnDisk(ctx, folder.replace(/^\/+|\/+$/g, ""));
    if (preview)
      return { path: clean ? `${clean}/${name}.md` : `${name}.md`, left, brought: false, shift: 0 };
    const made = makeNote(ctx, clean, name, o.text, "Brought in from outside the vault");
    // makeNote adds only an id property at the top (withNoteId), the same for any id.
    const lines = (t: string) => t.split("\n").length;
    const shift = lines(withNoteId(o.text, "x").text) - lines(o.text);
    return { path: made.path, left, brought: true, shift };
  },
  format: (o) =>
    `${o.brought ? "Brought in as" : "Would bring in as"} ${o.path}.${o.left.length ? ` ${o.left.length} link${o.left.length === 1 ? "" : "s"} to files beside it will lead nowhere from the copy.` : ""}`,
});

export const OPENED_COMMANDS = [
  openedRender,
  openedFiles,
  openedSearch,
  openedList,
  openedClose,
  openedRead,
  openedWrite,
  openedNew,
  openedVersions,
  openedRestore,
  openedReveal,
  openedBring,
];
