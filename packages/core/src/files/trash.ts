import { lstatSync, readdirSync, readFileSync, realpathSync, rmdirSync } from "node:fs";
import { join } from "node:path";
import { CommandError } from "../commands/registry.ts";
import { MAX_TRACKED } from "../history/history.ts";
import { blobId } from "../history/objects.ts";
import { parseNote } from "../markdown/parse.ts";
import { answerOf } from "../privacy/answers.ts";
import { classifyNote, type PrivacyPolicy, readPolicy } from "../privacy/classify.ts";
import { staysHere } from "../search/file-type.ts";
import { pathKey, resolveInVault } from "../vault/paths.ts";
import { inPrivateFolder } from "../vault/private.ts";
import { randomId } from "../vault/settings.ts";
import type { ChangeOp } from "../write/journal.ts";
import { sha256 } from "../write/records.ts";
import { TRASH, type VaultWriter } from "../write/writer.ts";
import { parse, stringify } from "../yaml-quiet.ts";
import { folderOf, nameOf } from "./names.ts";
import { pinsOps, readPinSnapshot } from "./pins.ts";

/** How long a deletion stays in the trash. */
export const TRASH_DAYS = 30;

/** One file of a folder that was trashed whole. */
export interface Entry {
  /** Where the file was in the vault. */
  path: string;
  hash: string;
  /** Whether this file was private when deleted. */
  private: boolean;
}

/** The manifest's version for a folder trashed whole. Single files have no version. */
export const GROUP_VERSION = 2;
/**
 * The manifest's version for several notes removed in one action (`picked: true`): the same list
 * of entries as a folder's, with no folder of its own. Its `path` is the notes' common parent
 * folder, `""` at the top of the vault. A build that knows only version 2 leaves it alone.
 */
export const PICKED_VERSION = 3;

/**
 * What was picked for a group's trash (`files move --trash`): each note or folder as it was picked,
 * so the trash names the row by them ("3 notes and 2 folders"). Optional in a version 3 manifest;
 * a build that does not know it reads past it.
 */
export interface PickedRoot {
  path: string;
  folder: boolean;
}

/** A pin a deletion took with it, and on which side it was. */
export interface TakenPin {
  path: string;
  private: boolean;
}

/**
 * One deletion in the trash: a file, where it was, and when it went; or a folder trashed whole,
 * one deletion with one expiry and a list of the files in it.
 */
export interface Deletion {
  id: string;
  /** Where the file was in the vault; for a folder, the folder. */
  path: string;
  /** The file's hash; empty for a folder. */
  hash: string;
  deletedAt: number;
  /** Whether it was private when deleted: it stays private in the trash. For a folder, whether any file was. */
  private: boolean;
  author: string;
  /** A folder trashed whole, or notes removed together: each file with its own path, hash and private flag. */
  entries?: Entry[];
  /** Several notes removed in one action (version 3), not a folder: `path` is their common parent. */
  picked?: true;
  /** For notes and folders picked together: what was picked, each still holding entries. */
  roots?: PickedRoot[];
  /** The pins it took with it, and on which side each was, so a restore puts them back. */
  pins?: TakenPin[];
  /** The hash of the manifest as it was read, so a change made from it is refused if it changed. */
  manifest?: string;
  /**
   * Its files that are not notes were judged by the attachment rules when it was made (a file only
   * private notes embed is private). An older record judged them by folder alone, so a reader
   * without the grant is shown none of them.
   */
  attachmentsJudged?: true;
}

/** What a manifest says when its files were judged by the attachment rules. */
const JUDGED = { attachments: "judged" } as const;

/** The files a deletion holds: the one file, or every file of the folder. */
export const entriesOf = (d: Deletion): Entry[] =>
  d.entries ?? [{ path: d.path, hash: d.hash, private: d.private }];

const ID = /^\d{8}-\d{6}-[0-9a-z]{4}$/;
/** Whether a name under `.trash` is a deletion's id. */
export const isDeletionId = (name: string) => ID.test(name);
const manifestOf = (id: string) => `${TRASH}/${id}/manifest.yaml`;
/** Where a deletion keeps the saved copy of one of its files, as a vault path. */
export const fileOf = (id: string, path: string) => `${TRASH}/${id}/files/${path}`;

/** A deletion's id: when it happened, then a few random characters. Sorts by time. */
function deletionId(now: number): string {
  const d = new Date(now).toISOString();
  return `${d.slice(0, 10).replaceAll("-", "")}-${d.slice(11, 19).replaceAll(":", "")}-${randomId(4)}`;
}

/** The parts of a change that move a file to the trash, with its record beside it. */
export function trashOps(
  writer: VaultWriter,
  path: string,
  o: {
    author: string;
    now: number;
    private: boolean;
    pins?: TakenPin[];
    /**
     * The bytes `private` was judged from: the move then expects exactly them, so a file changed
     * in between (a sync) is refused rather than trashed under another file's privacy (Codex).
     */
    judged?: Buffer;
  },
): { id: string; ops: ChangeOp[] } {
  const bytes = o.judged ?? writer.read(path);
  if (!bytes) throw new CommandError("not_found", `${path} is not there.`);
  const id = deletionId(o.now);
  const hash = sha256(bytes);
  const manifest = {
    path,
    hash,
    deletedAt: o.now,
    private: o.private,
    author: o.author,
    ...JUDGED,
    // Its pin, so putting it back pins it again (older builds read past it).
    ...(o.pins?.length ? { pins: o.pins } : {}),
  };
  return {
    id,
    ops: [
      { op: "move", from: path, to: fileOf(id, path), expected: hash },
      {
        op: "create",
        path: manifestOf(id),
        content: `# A file moved to Pompom's trash. pompom trash restore ${id} puts it back.\n${stringify(manifest)}`,
      },
    ],
  };
}

/**
 * The parts of a change that move a whole folder to the trash as one grouped deletion: one id, one
 * manifest listing each file with its own path, hash and private flag, one expiry for the group.
 */
export function trashFolderOps(
  folder: string,
  entries: Entry[],
  o: { author: string; now: number; pins?: Array<{ path: string; private: boolean }> },
): { id: string; ops: ChangeOp[] } {
  const id = deletionId(o.now);
  const manifest = {
    version: GROUP_VERSION,
    path: folder,
    deletedAt: o.now,
    private: entries.some((e) => e.private),
    author: o.author,
    ...JUDGED,
    entries,
    ...(o.pins?.length ? { pins: o.pins } : {}),
  };
  return {
    id,
    ops: [
      ...entries.map(
        (e): ChangeOp => ({ op: "move", from: e.path, to: fileOf(id, e.path), expected: e.hash }),
      ),
      {
        op: "create",
        path: manifestOf(id),
        content: `# A folder moved to Pompom's trash as one deletion. pompom trash restore ${id} puts all of it back, or none.\n${stringify(manifest)}`,
      },
    ],
  };
}

/**
 * The parts of a change that move several notes or files, picked together, to the trash as one
 * grouped deletion (version 3): one id, one manifest listing each with its own path, hash and
 * private flag, one expiry; put back together, or each alone.
 */
export function trashPickedOps(
  entries: Entry[],
  o: { author: string; now: number; pins?: TakenPin[]; roots?: PickedRoot[]; path?: string },
): { id: string; ops: ChangeOp[] } {
  const id = deletionId(o.now);
  const manifest = pickedManifest(id, {
    // Named by where what was picked lay; by default the entries' own common folder.
    path: o.path ?? commonFolder(entries.map((e) => e.path)),
    deletedAt: o.now,
    author: o.author,
    entries,
    ...(o.pins?.length ? { pins: o.pins } : {}),
    ...(o.roots ? { roots: o.roots } : {}),
    judged: true,
  });
  return {
    id,
    ops: [
      ...entries.map(
        (e): ChangeOp => ({ op: "move", from: e.path, to: fileOf(id, e.path), expected: e.hash }),
      ),
      { op: "create", path: manifestOf(id), content: manifest },
    ],
  };
}

/** The folder every one of these paths is in, `""` for the top of the vault. */
export function commonFolder(paths: string[]): string {
  const parts = paths.map((p) => p.split("/").slice(0, -1));
  const first = parts[0] ?? [];
  let n = 0;
  while (n < first.length && parts.every((q) => q[n] === first[n])) n++;
  return first.slice(0, n).join("/");
}

/** A version 3 manifest, whole: every field written, so no reader has to guess one. */
function pickedManifest(
  id: string,
  d: {
    path: string;
    deletedAt: number;
    author: string;
    entries: Entry[];
    pins?: TakenPin[];
    roots?: PickedRoot[];
    /** Its files' attachment privacy was judged when trashed; a rewrite never claims it anew. */
    judged: boolean;
  },
): string {
  const roots = d.roots ? rootsHolding(d.roots, d.entries) : undefined;
  const m = {
    version: PICKED_VERSION,
    picked: true,
    path: d.path,
    deletedAt: d.deletedAt,
    private: d.entries.some((e) => e.private),
    author: d.author,
    ...(d.judged ? JUDGED : {}),
    entries: d.entries,
    pins: d.pins ?? [],
    ...(roots?.length ? { roots } : {}),
  };
  return `# ${roots?.some((r) => r.folder) ? "Notes and folders" : "Notes"} moved to Pompom's trash together. pompom trash restore ${id} puts them back.\n${stringify(m)}`;
}

/** The picked roots that still hold entries: a folder with a file below it, a file still listed. */
export function rootsHolding(roots: PickedRoot[], entries: Entry[]): PickedRoot[] {
  const keys = entries.map((e) => pathKey(e.path));
  return roots.filter((r) => {
    const k = pathKey(r.path);
    return r.folder ? keys.some((e) => e.startsWith(`${k}/`)) : keys.includes(k);
  });
}

/** A manifest's `roots`, each read as a vault path, and only those its entries still hold. */
function readRoots(roots: unknown, entries: Entry[]): PickedRoot[] | undefined {
  if (!Array.isArray(roots)) return undefined;
  const out: PickedRoot[] = [];
  for (const r of roots as Array<Partial<PickedRoot>>)
    if (typeof r?.path === "string" && entryPath(r.path))
      out.push({ path: r.path, folder: r.folder === true });
  const held = rootsHolding(out, entries);
  return held.length > 0 ? held : undefined;
}

const readPins = (pins: unknown): TakenPin[] | undefined =>
  Array.isArray(pins)
    ? (pins as Array<Partial<TakenPin>>).flatMap((p) =>
        typeof p?.path === "string" ? [{ path: p.path, private: p.private !== false }] : [],
      )
    : undefined;

/** Every deletion in the trash, newest first. A deletion whose record does not read is skipped. */
export function listTrash(writer: TrashReader): Deletion[] {
  const dir = join(writer.vault.root, TRASH);
  let ids: string[];
  try {
    const st = lstatSync(dir);
    if (!st.isDirectory() || st.isSymbolicLink()) return [];
    ids = readdirSync(dir).filter((n) => ID.test(n));
  } catch {
    return [];
  }
  const out: Deletion[] = [];
  for (const id of ids) {
    const d = readDeletion(writer, id);
    if (d) out.push(d);
  }
  return out.sort((a, b) => b.deletedAt - a.deletedAt || (a.id < b.id ? 1 : -1));
}

export function readDeletion(writer: TrashReader, id: string): Deletion | undefined {
  if (!ID.test(id)) return undefined;
  try {
    const bytes = writer.read(manifestOf(id));
    if (!bytes) return undefined;
    const d = parseManifest(id, bytes);
    return d && { ...d, manifest: sha256(bytes) };
  } catch {
    return undefined;
  }
}

/** What reading the trash needs: the vault, and a file's bytes below `.trash`. */
export interface TrashReader {
  vault: { root: string };
  read(path: string): Buffer | null;
}

/**
 * Whether a manifest's path is a vault path a deletion can hold: relative, no empty, `.` or `..`
 * part, nothing hidden, no backslash, drive or NUL.
 */
function entryPath(path: string): boolean {
  if (path === "" || path.includes("\\") || path.includes("\0") || /^[a-zA-Z]:/.test(path))
    return false;
  return path.split("/").every((p) => p !== "" && !p.startsWith("."));
}

/** A deletion from its manifest's bytes, or undefined when it does not read as one this build knows. */
export function parseManifest(id: string, bytes: Buffer): Deletion | undefined {
  const m = parse(bytes.toString("utf8")) as
    | (Partial<Omit<Deletion, "picked" | "roots">> & {
        version?: unknown;
        picked?: unknown;
        roots?: unknown;
        attachments?: unknown;
      })
    | null;
  if (!m || typeof m !== "object") return undefined;
  if (m.version !== undefined) {
    // A folder trashed whole (2), or notes removed together (3). A version this build does not
    // know is left alone, never guessed.
    const picked = m.version === PICKED_VERSION;
    if (m.version !== GROUP_VERSION && !picked) return undefined;
    if (picked && m.picked !== true) return undefined;
    if (typeof m.path !== "string" || typeof m.deletedAt !== "number") return undefined;
    // Only notes removed together may sit at the top of the vault; a folder always has a name.
    if (!picked && m.path === "") return undefined;
    if (!Array.isArray(m.entries)) return undefined;
    if (m.path !== "" && !entryPath(m.path)) return undefined;
    const entries: Entry[] = [];
    const keys = new Set<string>();
    for (const e of m.entries as Array<Partial<Entry>>) {
      if (typeof e?.path !== "string" || typeof e.hash !== "string") return undefined;
      // A path that leaves the deletion, or one listed twice in any spelling, is a damaged record.
      if (!entryPath(e.path) || keys.has(pathKey(e.path))) return undefined;
      keys.add(pathKey(e.path));
      entries.push({ path: e.path, hash: e.hash, private: e.private !== false });
    }
    if (picked && entries.length === 0) return undefined;
    const pins = readPins(m.pins);
    const roots = picked ? readRoots(m.roots, entries) : undefined;
    return {
      id,
      path: m.path,
      hash: "",
      deletedAt: m.deletedAt,
      private: m.private !== false || entries.some((e) => e.private),
      author: typeof m.author === "string" ? m.author : "",
      entries,
      ...(picked ? { picked: true as const } : {}),
      ...(roots ? { roots } : {}),
      ...(pins ? { pins } : {}),
      ...(m.attachments === "judged" ? { attachmentsJudged: true as const } : {}),
    };
  }
  if (typeof m.path !== "string" || typeof m.hash !== "string" || typeof m.deletedAt !== "number")
    return undefined;
  if (!entryPath(m.path)) return undefined;
  const pins = readPins(m.pins);
  return {
    id,
    path: m.path,
    hash: m.hash,
    deletedAt: m.deletedAt,
    // A record that does not say public is private: unknown counts as private.
    private: m.private !== false,
    author: typeof m.author === "string" ? m.author : "",
    ...(pins?.length ? { pins } : {}),
    ...(m.attachments === "judged" ? { attachmentsJudged: true as const } : {}),
  };
}

/** One deletion, or chosen files of one, to put back or to remove. */
export interface TrashPick {
  id: string;
  /** Files of a grouped deletion; the deletion keeps the rest. All of it when absent. */
  only?: string[];
}

/** Where one file put back goes. */
export interface Placed {
  id: string;
  entry: Entry;
  /** Its path once put back: where it was, unless a new name or another folder was asked for. */
  to: string;
  /** Given the next free name because something else is at the path it would take. */
  renamed: boolean;
}

/** How a put-back places its files. */
export interface PutBackHow {
  /**
   * Where a file goes when not where it was (another folder, or a name given): from the file, its
   * deletion as put back, and whether that is the whole deletion. Where it was when absent.
   */
  place?: (entry: Entry, d: Deletion, whole: boolean) => string;
  /** A file whose path is taken goes in under the next free name in that folder. */
  renameClashes?: boolean;
  /** A file that cannot take another name and stay what it is (a day's note). */
  keepsName?: (path: string) => boolean;
}

/** One deletion as a change takes it: the files chosen, and what stays in the trash. */
interface Part {
  whole: Deletion;
  /** The deletion as taken: only its chosen files, with their pins. */
  d: Deletion;
  rest: Entry[];
}

/** The deletions named, each with the files chosen, refused if any is not there. */
function partsOf(writer: TrashReader, picks: TrashPick[]): Part[] {
  const ids = new Set<string>();
  const parts: Part[] = [];
  for (const pick of picks) {
    if (ids.has(pick.id)) throw new CommandError("usage", `${pick.id} is named twice.`);
    ids.add(pick.id);
    const whole = readDeletion(writer, pick.id);
    if (!whole) throw new CommandError("not_found", `Nothing in the trash is called ${pick.id}.`);
    if (pick.only === undefined) {
      parts.push({ whole, d: whole, rest: [] });
      continue;
    }
    // A deletion of one file named by its own path is that file, put back whole (the AGENTS
    // note's Put it back names it so, whether it went alone or with others).
    if (!whole.entries && pick.only.every((o) => pathKey(o) === pathKey(whole.path))) {
      parts.push({ whole, d: whole, rest: [] });
      continue;
    }
    const chosen: Entry[] = [];
    for (const only of pick.only) {
      // Named in any letter case or Unicode form, as the vault compares names.
      const one = whole.entries?.find((e) => pathKey(e.path) === pathKey(only));
      if (!one)
        throw new CommandError(
          "not_found",
          whole.entries
            ? `${only} is not among what was removed as ${pick.id}.`
            : `${pick.id} holds one file; name no file of it.`,
        );
      if (!chosen.includes(one)) chosen.push(one);
    }
    const rest = (whole.entries ?? []).filter((e) => !chosen.includes(e));
    // Chosen files of a group are judged, moved and pinned as those files alone.
    const d: Deletion =
      rest.length === 0
        ? whole
        : {
            ...whole,
            entries: chosen,
            ...(whole.pins
              ? { pins: whole.pins.filter((p) => chosen.some((e) => e.path === p.path)) }
              : {}),
          };
    parts.push({ whole, d, rest });
  }
  return parts;
}

/** The change to a deletion's record once these files leave it: rewritten, or gone with the last. */
function recordOp(writer: VaultWriter, p: Part): ChangeOp {
  const expected = p.whole.manifest ?? (writer.hashOf(manifestOf(p.whole.id)) as string);
  return p.rest.length > 0
    ? {
        op: "write",
        path: manifestOf(p.whole.id),
        content: manifestWithout(p.whole, p.rest),
        expected,
      }
    : { op: "delete", path: manifestOf(p.whole.id), expected };
}

/** The next free name in a path's folder: "Gripper plan 2.md", then "Gripper plan 3.md". */
export function nextFree(path: string, free: (path: string) => boolean): string {
  const folder = folderOf(path);
  const name = nameOf(path);
  const dot = /\.md$/i.test(name) ? name.length - 3 : name.lastIndexOf(".");
  const stem = dot > 0 ? name.slice(0, dot) : name;
  const ext = dot > 0 ? name.slice(dot) : "";
  for (let n = 2; n < 1000; n++) {
    const candidate = `${folder ? `${folder}/` : ""}${stem} ${n}${ext}`;
    if (free(candidate)) return candidate;
  }
  throw new CommandError("refused", `Too many files are called ${stem} there.`);
}

/** The next free name, or undefined when there is none to be had there. */
function freeOr(path: string, free: (path: string) => boolean): string | undefined {
  try {
    return nextFree(path, free);
  } catch {
    return undefined;
  }
}

const listed = (paths: string[]) =>
  `${paths.slice(0, 5).join(", ")}${paths.length > 5 ? ` and ${paths.length - 5} more` : ""}`;

/**
 * The parts of one change that put back one or several deletions, or chosen files of grouped
 * ones. Nothing in the vault is ever replaced: a path that is taken refuses the whole put-back,
 * unless `renameClashes` gives that file the next free name in its folder (the file's name only:
 * its words, and so its saved hash, are untouched). A day's note is never renamed, since it would
 * stop being that day's note. Every saved file must still be what was saved. A folder that is gone
 * is made again by the move. Pins the deletions took come back on the side today's privacy puts
 * them, at the paths the files take.
 */
export function putBackOps(
  writer: VaultWriter,
  picks: TrashPick[],
  how: PutBackHow = {},
): { deletions: Deletion[]; placed: Placed[]; ops: ChangeOp[]; made: string[] } {
  const parts = partsOf(writer, picks);
  // Where each file goes, and what is in the way: the vault as it is, and what this put-back
  // already gives a path to.
  const claimed = new Set<string>();
  const free = (path: string) => {
    if (claimed.has(pathKey(path))) return false;
    try {
      return writer.hashOf(path) === null;
    } catch {
      return false; // a file is there under another spelling, or in the way
    }
  };
  const placed: Placed[] = [];
  const taken: string[] = [];
  const kept: string[] = [];
  for (const { d, rest } of parts)
    for (const e of entriesOf(d)) {
      let to = how.place ? how.place(e, d, rest.length === 0) : e.path;
      let renamed = false;
      if (!free(to)) {
        if (!how.renameClashes) {
          taken.push(to);
          continue;
        }
        if (how.keepsName?.(e.path)) {
          kept.push(to);
          continue;
        }
        // No free name there (a file in the way of its folder): in the way, as without one.
        const other = freeOr(to, free);
        if (other === undefined) {
          taken.push(to);
          continue;
        }
        to = other;
        renamed = true;
      }
      claimed.add(pathKey(to));
      placed.push({ id: d.id, entry: e, to, renamed });
    }
  if (kept.length > 0) {
    const one = kept.length === 1;
    throw new CommandError(
      "refused",
      how.place
        ? `${listed(kept)} ${one ? "is" : "are"} taken there, and a daily note keeps its day's name, so nothing was put back. Choose another folder.`
        : `${listed(kept)} ${one ? "is a daily note" : "are daily notes"}: under another name ${one ? "it" : "each"} would no longer be that day's note, so nothing was put back. Put ${one ? "it" : "them"} back in another folder.`,
      { path: kept[0] as string },
    );
  }
  if (taken.length > 0) {
    const first = taken[0] as string;
    const one = parts.length === 1 ? parts[0] : undefined;
    const name = freeOr(first, free);
    const data: Record<string, string> = { path: first, ...(name ? { name } : {}) };
    // Where it was, as before: named as the deletion is.
    if (one && !how.place) {
      const what = one.d.picked ? "the notes removed together" : one.d.path;
      throw new CommandError(
        "refused",
        one.d.entries
          ? `${taken.length === 1 ? `${first} exists` : `${listed(taken)} exist`} again, so nothing from ${what} was put back. Rename or move ${taken.length === 1 ? "it" : "them"} first, or put back with new names.`
          : `${one.d.path} exists again, so the deleted one was not put back. Rename or move the new one first, or put it back with a new name.`,
        data,
      );
    }
    throw new CommandError(
      "refused",
      `${listed(taken)} ${taken.length === 1 ? "is" : "are"} there now, so nothing was put back. Put back with new names, or in another folder.`,
      data,
    );
  }
  const ops: ChangeOp[] = [];
  for (const p of placed) {
    const what = parts.find((x) => x.d.id === p.id)?.d;
    const named = what?.picked ? "the notes removed together" : what?.path;
    const file = writer.hashOf(fileOf(p.id, p.entry.path));
    if (file === null)
      throw new CommandError(
        "not_found",
        what?.entries || parts.length > 1
          ? `${p.entry.path} is missing from the trash, so nothing from ${named} was put back.`
          : `The file deleted as ${p.id} is missing.`,
      );
    // Only what was saved comes back, for one file as for a folder (Codex).
    if (file !== p.entry.hash)
      throw new CommandError(
        "refused",
        `${p.entry.path} in the trash is not what was saved, so nothing from ${named} was put back.`,
      );
    ops.push({ op: "move", from: fileOf(p.id, p.entry.path), to: p.to, expected: file });
  }
  for (const p of parts) ops.push(recordOp(writer, p));
  ops.push(...pinsBack(writer, parts, placed));
  return { deletions: parts.map((p) => p.d), placed, ops, made: madeAgain(writer, placed) };
}

/**
 * The pins the deletions took with them (a folder's, or a note's), back in the same change at the
 * paths their files take, on the side today's privacy puts them: private if they were, or if
 * nothing under them is public now.
 */
function pinsBack(writer: VaultWriter, parts: Part[], placed: Placed[]): ChangeOp[] {
  const pins = parts.flatMap((p) => (p.d.pins ?? []).map((pin) => ({ pin, id: p.d.id })));
  if (pins.length === 0) return [];
  const policy = readPolicy(writer.vault);
  const publicNow = placed
    .filter((p) => {
      if (!/\.md$/i.test(p.entry.path)) return !inPrivateFolder(p.to);
      const bytes = writer.read(fileOf(p.id, p.entry.path));
      return classifyNote(p.to, bytes ? bytes.toString("utf8") : null, policy) === "public";
    })
    .map((p) => p.to);
  const snap = readPinSnapshot(writer);
  const next = { public: [...snap.pins.public], private: [...snap.pins.private] };
  for (const { pin, id } of pins) {
    const at = pinnedAt(
      pin.path,
      placed.filter((p) => p.id === id),
    );
    if (at === undefined || next.public.includes(at) || next.private.includes(at)) continue;
    const isPublic = !pin.private && publicNow.some((p) => p === at || p.startsWith(`${at}/`));
    (isPublic ? next.public : next.private).push(at);
  }
  return pinsOps(next, snap);
}

/**
 * Where a pin goes: with its note, or with its folder when the folders under it keep their shape.
 * A folder's pin is mapped by folders only, never by file names, so it follows its folder even
 * when every file in it came back under a new name (Codex).
 */
function pinnedAt(pin: string, placed: Placed[]): string | undefined {
  for (const p of placed) {
    if (p.entry.path === pin) return p.to;
    if (!p.entry.path.startsWith(`${pin}/`)) continue;
    // The folders between the pin and the file, "" when the file sits right in it.
    const below = folderOf(p.entry.path).slice(pin.length);
    const at = folderOf(p.to);
    if (at.endsWith(below) && at.length > below.length)
      return at.slice(0, at.length - below.length);
  }
  return undefined;
}

/** The folders that are gone and that putting these files back makes again, deepest only. */
function madeAgain(writer: VaultWriter, placed: Placed[]): string[] {
  const gone = new Set<string>();
  for (const p of placed) {
    const folder = folderOf(p.to);
    if (!folder || gone.has(folder)) continue;
    try {
      if (lstatSync(join(writer.vault.root, folder)).isDirectory()) continue;
    } catch {
      // Not there: made again.
    }
    gone.add(folder);
  }
  return [...gone].filter((f) => ![...gone].some((g) => g.startsWith(`${f}/`))).sort();
}

/** The parts of a change that put a deletion, or one file of a grouped one, back where it was. */
export function restoreOps(
  writer: VaultWriter,
  id: string,
  /** One file of a grouped deletion to put back alone; the deletion keeps the rest. */
  only?: string,
): { deletion: Deletion; ops: ChangeOp[] } {
  const p = putBackOps(writer, [{ id, ...(only === undefined ? {} : { only: [only] }) }]);
  return { deletion: p.deletions[0] as Deletion, ops: p.ops };
}

/** One file a removal takes from the trash, as it is there now. */
export interface Leaving {
  id: string;
  entry: Entry;
  /** The saved copy's hash now; null when it is missing from the trash already. */
  now: string | null;
}

/**
 * The parts of one change that remove deletions, or chosen files of grouped ones, from the trash
 * for good (history keeps what it holds): each saved copy goes as it is now, and each record is
 * rewritten without them, or goes with its last file. Undone as any change is.
 */
export function removeOps(
  writer: VaultWriter,
  picks: TrashPick[],
): { deletions: Deletion[]; leaving: Leaving[]; ops: ChangeOp[] } {
  const parts = partsOf(writer, picks);
  const leaving: Leaving[] = [];
  const ops: ChangeOp[] = [];
  for (const p of parts) {
    for (const e of entriesOf(p.d)) {
      const now = writer.hashOf(fileOf(p.d.id, e.path));
      leaving.push({ id: p.d.id, entry: e, now });
      if (now !== null) ops.push({ op: "delete", path: fileOf(p.d.id, e.path), expected: now });
    }
    ops.push(recordOp(writer, p));
  }
  return { deletions: parts.map((p) => p.d), leaving, ops };
}

/**
 * Each of these files as history may be asked about it: still as it was saved, with its git blob
 * id; or why history cannot hold it whatever it says (too big for history, missing, not what was
 * saved).
 */
export function lookAt(
  writer: VaultWriter,
  d: Deletion,
  entries: Entry[] = entriesOf(d),
): DueDeletion["entries"] {
  const out: DueDeletion["entries"] = [];
  for (const e of entries) {
    const at = fileOf(d.id, e.path);
    // The size first: a file history cannot hold is never read (a 2 GB video every day).
    const size = writer.sizeOf(at);
    if (size === null) out.push({ path: e.path, hash: e.hash, why: "missing" });
    else if (size > MAX_TRACKED) out.push({ path: e.path, hash: e.hash, why: "not in history" });
    else {
      const bytes = writer.read(at);
      if (!bytes) out.push({ path: e.path, hash: e.hash, why: "missing" });
      // Only what was saved can be matched with history; anything else stays.
      else if (sha256(bytes) !== e.hash)
        out.push({ path: e.path, hash: e.hash, why: "not in history" });
      else out.push({ path: e.path, hash: e.hash, blob: blobId(bytes) });
    }
  }
  return out;
}

const DAY = 24 * 60 * 60 * 1000;

/** Why a file old enough to leave the trash stays. */
export type KeptWhy = "not in history" | "missing";

/** What emptying old deletions looks at: each one due, and each of its files as it is now. */
export interface DueDeletion {
  deletion: Deletion;
  /**
   * Each file of the deletion: still as it was saved, with its git blob id, so history can be asked
   * whether it holds it; or why it stays whatever history says.
   */
  entries: Array<{ path: string; hash: string; blob?: string; why?: KeptWhy }>;
}

/**
 * The deletions old enough to leave the trash, or "clock" when the clock has gone back (now is
 * earlier than a deletion it made), which stops the emptying for this run. A deletion dated more
 * than a day ahead is taken for a wrong date, not a clock gone back: it never stops the rest, and
 * `trash list` shows it as dated in the future. A deletion that cannot be read is counted in
 * `failed` and left alone, never stopping the others.
 */
export function dueDeletions(
  writer: VaultWriter,
  now: number,
): { due: DueDeletion[]; failed: number } | "clock" {
  const all = listTrash(writer);
  if (all.some((d) => d.deletedAt > now && d.deletedAt <= now + DAY)) return "clock";
  const due: DueDeletion[] = [];
  let failed = 0;
  for (const d of all) {
    if (now - d.deletedAt < TRASH_DAYS * DAY) continue;
    try {
      const entries = lookAt(writer, d);
      due.push({ deletion: d, entries });
    } catch {
      failed++;
    }
  }
  return { due, failed };
}

/** The files history may be asked about: those still as saved, with their blobs. */
export const askable = (d: DueDeletion) => ({
  id: d.deletion.id,
  entries: d.entries.flatMap((e) => (e.blob ? [{ path: e.path, blob: e.blob, hash: e.hash }] : [])),
});

/**
 * The parts of a change that empty one old deletion, only where history holds each file's exact
 * bytes (`held`, keys `${id}\0${path}`, from VaultHistory.trashHeld). A file history does not hold
 * (too big for history, trashed before Pompom marked its trash commits, arrived by sync) stays, and
 * so does one missing from the trash for now (a sync part way): each is named in `kept`, and stays
 * listed in the manifest. The manifest goes only when every file in it was emptied here. Null when
 * nothing leaves.
 */
export function purgeDeletionOps(
  writer: VaultWriter,
  due: DueDeletion,
  held: Set<string>,
): { ops: ChangeOp[]; whole: boolean; kept: Array<{ id: string; path: string; why: KeptWhy }> } {
  const d = due.deletion;
  const stay: Entry[] = [];
  const go: ChangeOp[] = [];
  const kept: Array<{ id: string; path: string; why: KeptWhy }> = [];
  for (const e of entriesOf(d)) {
    const seen = due.entries.find((x) => x.path === e.path);
    if (seen?.blob && held.has(`${d.id}\0${e.path}`))
      go.push({ op: "delete", path: fileOf(d.id, e.path), expected: e.hash });
    else {
      stay.push(e);
      kept.push({ id: d.id, path: e.path, why: seen?.why ?? "not in history" });
    }
  }
  if (go.length === 0) return { ops: [], whole: false, kept };
  // Only the manifest these files were checked against: one replaced since (a sync bringing a
  // longer list) is left for the next run, never emptied or deleted on what this run saw.
  const manifest = d.manifest;
  if (!manifest || writer.hashOf(manifestOf(d.id)) !== manifest)
    throw new CommandError("conflict", `The trash's record ${d.id} changed while it was emptied.`);
  if (stay.length === 0)
    return {
      ops: [...go, { op: "delete", path: manifestOf(d.id), expected: manifest }],
      whole: true,
      kept,
    };
  return {
    ops: [
      ...go,
      {
        op: "write",
        path: manifestOf(d.id),
        content: manifestWithout(d, stay),
        expected: manifest,
      },
    ],
    whole: false,
    kept,
  };
}

/** Where emptying keeps its note of files it kept: Pompom's own records, never the vault. */
export const KEPT_META = "trash-kept";

/** The files the last emptying kept, by deletion, with why. */
export function keptFiles(
  meta: string | undefined,
): Map<string, Array<{ path: string; why: KeptWhy }>> {
  const out = new Map<string, Array<{ path: string; why: KeptWhy }>>();
  try {
    const kept = JSON.parse(meta ?? "[]") as Array<{ id?: unknown; path?: unknown; why?: unknown }>;
    for (const k of Array.isArray(kept) ? kept : [])
      if (typeof k?.id === "string" && typeof k.path === "string")
        out.set(k.id, [
          ...(out.get(k.id) ?? []),
          { path: k.path, why: k.why === "missing" ? "missing" : "not in history" },
        ]);
  } catch {
    // A note that does not read marks nothing.
  }
  return out;
}

/**
 * The parts of a change that make the trash forget one file: its saved copy goes, and a folder's
 * deletion no longer lists it (or goes altogether when nothing is left).
 */
export function forgetEntryOps(writer: VaultWriter, d: Deletion, path: string): ChangeOp[] {
  const file = writer.hashOf(fileOf(d.id, path));
  const ops: ChangeOp[] =
    file === null ? [] : [{ op: "delete", path: fileOf(d.id, path), expected: file }];
  const manifest = writer.hashOf(manifestOf(d.id));
  if (manifest === null) return ops;
  const rest = d.entries?.filter((e) => e.path !== path);
  if (d.entries && rest && rest.length > 0) {
    ops.push({
      op: "write",
      path: manifestOf(d.id),
      content: manifestWithout(d, rest),
      expected: manifest,
    });
  } else ops.push({ op: "delete", path: manifestOf(d.id), expected: manifest });
  return ops;
}

/**
 * A saved copy of a deletion's manifest, without one path: null when it listed nothing else,
 * undefined when it did not list it.
 */
export function manifestForgetting(
  manifest: string,
  bytes: Buffer,
  path: string,
): string | null | undefined {
  const id = manifest.split("/")[1] ?? "";
  const d = parseManifest(id, bytes);
  if (!d) return undefined;
  if (!d.entries) return d.path === path ? null : undefined;
  const rest = d.entries.filter((e) => e.path !== path);
  if (rest.length === d.entries.length) return undefined;
  return rest.length ? manifestWithout(d, rest) : null;
}

/** A grouped deletion's manifest holding only `rest` of its entries, its version and flag kept. */
function manifestWithout(whole: Deletion, rest: Entry[]): string {
  // Only the pins of what is still in it: one emptied, forgotten or put back takes its pin along.
  const pins = whole.pins?.filter((p) =>
    rest.some((e) => e.path === p.path || e.path.startsWith(`${p.path}/`)),
  );
  const d: Deletion = { ...whole, ...(pins ? { pins } : {}) };
  if (d.picked)
    return pickedManifest(d.id, {
      path: d.path,
      deletedAt: d.deletedAt,
      author: d.author,
      entries: rest,
      ...(d.pins?.length ? { pins: d.pins } : {}),
      ...(d.roots ? { roots: d.roots } : {}),
      judged: d.attachmentsJudged === true,
    });
  const m = {
    version: GROUP_VERSION,
    path: d.path,
    deletedAt: d.deletedAt,
    private: rest.some((e) => e.private),
    author: d.author,
    ...(d.attachmentsJudged ? JUDGED : {}),
    entries: rest,
    ...(d.pins?.length ? { pins: d.pins } : {}),
  };
  return `# A folder moved to Pompom's trash as one deletion. pompom trash restore ${d.id} puts all of it back, or none.\n${stringify(m)}`;
}

/** Remove a deletion's folders once they are empty. Never follows a link, never removes a file. */
export function removeEmptyFolders(writer: VaultWriter, id: string): void {
  if (!ID.test(id)) return;
  const walk = (dir: string): boolean => {
    let st: ReturnType<typeof lstatSync>;
    try {
      st = lstatSync(dir);
    } catch {
      return true;
    }
    if (st.isSymbolicLink() || !st.isDirectory()) return false;
    let empty = true;
    for (const name of readdirSync(dir)) if (!walk(join(dir, name))) empty = false;
    if (!empty) return false;
    try {
      rmdirSync(dir);
      return true;
    } catch {
      return false;
    }
  };
  walk(join(writer.vault.root, TRASH, id));
}

/**
 * A read-only reader of the trash for those without a writer (the scoped reads): only below a
 * deletion's own folder, never through a link, never outside it.
 */
export function trashReader(root: string): TrashReader {
  return {
    vault: { root },
    read(path: string): Buffer | null {
      const parts = path.split("/");
      if (parts[0] !== TRASH || parts.length < 3 || !ID.test(parts[1] ?? "")) return null;
      try {
        for (const dir of [join(root, TRASH), join(root, TRASH, parts[1] as string)]) {
          const st = lstatSync(dir);
          if (!st.isDirectory() || st.isSymbolicLink()) return null;
        }
        const real = resolveInVault(
          realpathSync(join(root, TRASH, parts[1] as string)),
          parts.slice(2).join("/"),
        );
        const st = lstatSync(real);
        return st.isFile() ? readFileSync(real) : null;
      } catch {
        return null;
      }
    },
  };
}

/**
 * The trash as a reader without the Private grant may see it: only files that were public when
 * deleted and are public under today's policy, judged now from the saved copies (never from flags
 * kept elsewhere), so a change of the private tags hides a row at once. A grouped deletion shows
 * its public files and their count only; one with none is not there. Unknown counts as private.
 */
export function publicTrash(
  reader: TrashReader,
  policy: PrivacyPolicy,
  /** How the attachment rules judge a file now (the notes that embed it); unknown is private. */
  attachment: (path: string) => "public" | "private" | "unknown",
): Deletion[] {
  const shown = (d: Deletion, e: Entry): boolean => {
    if (e.private || inPrivateFolder(e.path)) return false;
    // A file that is not a note: only from a record that judged it by the attachment rules, and
    // only while those rules still call it public.
    // A PDF or picture never goes (`staysHere`; 12 December 2026).
    if (staysHere(e.path)) return false;
    if (!/\.md$/i.test(e.path))
      return d.attachmentsJudged === true && attachment(e.path) === "public";
    const bytes = reader.read(fileOf(d.id, e.path));
    if (!bytes || sha256(bytes) !== e.hash) return false;
    const text = bytes.toString("utf8");
    // A saved answer in the trash has no index to vouch for its sources now, so it is never shown
    // to a restricted reader (docs/answer-privacy-plan.md, section 6).
    return (
      classifyNote(e.path, text, policy) === "public" && answerOf(parseNote(e.path, text)) === null
    );
  };
  const out: Deletion[] = [];
  for (const d of listTrash(reader)) {
    const entries = entriesOf(d).filter((e) => shown(d, e));
    if (entries.length === 0) continue;
    if (!d.entries) {
      out.push({
        id: d.id,
        path: d.path,
        hash: d.hash,
        deletedAt: d.deletedAt,
        private: false,
        author: d.author,
      });
      continue;
    }
    out.push({
      id: d.id,
      // Notes removed together are named by the folder their public ones share.
      path: d.picked ? commonFolder(entries.map((e) => e.path)) : d.path,
      hash: "",
      deletedAt: d.deletedAt,
      private: false,
      author: d.author,
      entries,
      ...(d.picked ? { picked: true as const } : {}),
    });
  }
  return out;
}

/** Each deletion's private names, kept while its manifest and the private tags are the same. */
const namesKept = new Map<string, { stamp: string; names: string[] }>();

/**
 * The names and aliases of the files in the trash that were private when deleted or would be now. A
 * public note's link to one leads nowhere, and would otherwise be taken for a note not written yet
 * (boundary.ts). Undefined while the trash, or a private note in it, cannot be read.
 */
export function privateTrashNames(root: string, policy: PrivacyPolicy): string[] | undefined {
  const dir = join(root, TRASH);
  let ids: string[];
  try {
    const st = lstatSync(dir);
    if (!st.isDirectory() || st.isSymbolicLink()) return undefined;
    ids = readdirSync(dir).filter((n) => ID.test(n));
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === "ENOENT" ? [] : undefined;
  }
  const reader = trashReader(root);
  const here = new Set(ids.map((id) => join(dir, id)));
  for (const key of namesKept.keys())
    if (key.startsWith(join(dir, "/")) && !here.has(key)) namesKept.delete(key);
  const out: string[] = [];
  for (const id of ids) {
    const st = lstatSync(join(root, manifestOf(id)), { throwIfNoEntry: false });
    const stamp = st && `${st.ino} ${st.size} ${st.mtimeMs} ${policy.revision}`;
    const key = join(dir, id);
    const had = namesKept.get(key);
    if (had && had.stamp === stamp) {
      out.push(...had.names);
      continue;
    }
    const d = st && readDeletion(reader, id);
    // With no manifest to say (half synced, or damaged), every file there counts as private.
    const entries = d
      ? entriesOf(d).map((e) => ({ ...e, private: e.private || inPrivateFolder(e.path) }))
      : filesBelow(join(dir, id, "files"))?.map((path) => ({ path, hash: "", private: true }));
    if (!entries || (st && !d && entries.length === 0)) return undefined;
    const names: string[] = [];
    for (const e of entries) {
      const name = nameOf(e.path);
      if (!/\.md$/i.test(e.path)) {
        if (e.private) names.push(name);
        continue;
      }
      const bytes = reader.read(fileOf(id, e.path));
      // Not there, or not all there yet (a sync): whether it is private, and its other names,
      // cannot be told.
      if (!bytes || (e.hash && sha256(bytes) !== e.hash)) return undefined;
      const text = bytes.toString("utf8");
      if (!e.private && classifyNote(e.path, text, policy) === "public") continue;
      names.push(name.replace(/\.md$/i, ""), ...parseNote(e.path, text).aliases);
    }
    if (d && stamp) namesKept.set(key, { stamp, names });
    out.push(...names);
  }
  return out;
}

/** Every file below a folder, as paths in it; none when it is not there, undefined when unread. */
function filesBelow(dir: string): string[] | undefined {
  try {
    return readdirSync(dir, { withFileTypes: true, recursive: true })
      .filter((f) => !f.isDirectory())
      .map((f) =>
        join(f.parentPath, f.name)
          .slice(dir.length + 1)
          .replaceAll("\\", "/"),
      );
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === "ENOENT" ? [] : undefined;
  }
}
