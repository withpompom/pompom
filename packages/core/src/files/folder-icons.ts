// Folder icons (docs/icons-plan.md, sections 3 and 4): one emoji per folder, kept in one small
// file inside the Private folder, a map from folder path to emoji, so every entry has the Private
// rule's protection whatever happens to the notes in the folder. Only a reader allowed into Private
// reads it: every other caller is given no icons and the file is never opened for it.
//
// A folder's own move never waits on, fails for, or is undone only with this file: entries follow a
// move in a small step of their own after it (`followFolderIcons`), which gives up quietly.
import { iconOf } from "@pompom/emoji";
import { CommandError } from "../commands/registry.ts";
import { pathKey } from "../vault/paths.ts";
import type { Vault } from "../vault/vault.ts";
import { sha256 } from "../write/records.ts";
import type { VaultWriter } from "../write/writer.ts";
import { WriteConflict } from "../write/writer.ts";
import {
  type Document,
  isMap,
  isScalar,
  type Pair,
  parseDocument,
  type Scalar,
  type YAMLMap,
} from "../yaml-quiet.ts";

export const FOLDER_ICONS = "Private/folder-icons.yaml";

/** How many times a change is tried again when the file changed underneath it, as pins are. */
const RETRIES = 3;

/** The icons as read: each folder by its path key, with its path as written and its emoji. */
export type FolderIcons = Map<string, { path: string; icon: string }>;

const NONE: FolderIcons = new Map();

type Parsed =
  | { ok: true; doc: Document; map: YAMLMap | null; hash: string | null }
  | { ok: false; hash: string | null };

/**
 * The file as one YAML map, read with every scalar a string (so `2024: 📅` is a folder called
 * 2024). Parse errors are looked at here and never logged: a warning could carry a private line.
 */
function parsed(bytes: Buffer | null): Parsed {
  if (bytes === null)
    return { ok: true, doc: parseDocument("", docOptions), map: null, hash: null };
  const hash = sha256(bytes);
  try {
    const doc = parseDocument(bytes.toString("utf8"), docOptions);
    if (doc.errors.length > 0) return { ok: false, hash };
    if (doc.contents === null) return { ok: true, doc, map: null, hash };
    if (!isMap(doc.contents)) return { ok: false, hash };
    return { ok: true, doc, map: doc.contents, hash };
  } catch {
    return { ok: false, hash };
  }
}

const docOptions = { schema: "failsafe", logLevel: "silent", uniqueKeys: false } as const;

const keyOf = (pair: { key: unknown }): string | undefined =>
  isScalar(pair.key) && typeof pair.key.value === "string" ? pair.key.value : undefined;

/** A folder path as an entry names it: no slashes around it. */
const folderPath = (path: string) => path.replace(/^\/+|\/+$/g, "");

function entries(map: YAMLMap | null): FolderIcons {
  const out: FolderIcons = new Map();
  for (const pair of map?.items ?? []) {
    const path = keyOf(pair);
    const value = isScalar(pair.value) ? (pair.value as Scalar).value : undefined;
    const icon = iconOf(value);
    // A bad line is ignored by itself and kept in the file; the first line for a folder counts.
    if (path === undefined || icon === undefined || folderPath(path) === "") continue;
    const key = pathKey(folderPath(path));
    if (!out.has(key)) out.set(key, { path: folderPath(path), icon });
  }
  return out;
}

/**
 * The folder icons this reader may see: all of them for a reader allowed into Private (Pompom's
 * screens, the terminal with the grant), none otherwise, without opening the file. A file that does
 * not read as one map shows no icons.
 */
export function readFolderIcons(vault: Vault, o: { full: boolean }): FolderIcons {
  if (!o.full) return NONE;
  let bytes: Buffer;
  try {
    bytes = vault.readBytes(FOLDER_ICONS);
  } catch {
    // Missing, a folder, a link or unreadable: no icons.
    return NONE;
  }
  const p = parsed(bytes);
  return p.ok ? entries(p.map) : NONE;
}

/** A folder's icon from a reading, matched by path key (capitals and Unicode form folded). */
export const iconOfFolder = (icons: FolderIcons, path: string): string | undefined =>
  icons.get(pathKey(path))?.icon;

/** Set (an emoji) or clear (null) one folder's icon, retried on a changed file, then refused. */
export function setFolderIcon(
  writer: VaultWriter,
  o: {
    folder: string;
    icon: string | null;
    author: string;
    /** Asked again under the writer's lock, just before the file is put in place. */
    stillThere?: () => boolean;
  },
): string | null {
  let icon: string | null = null;
  if (o.icon !== null) {
    const one = iconOf(o.icon);
    if (one === undefined) throw new CommandError("usage", "An icon is one emoji.");
    icon = one;
  }
  for (let n = 0; n <= RETRIES; n++) {
    const p = parsed(writer.read(FOLDER_ICONS));
    if (!p.ok)
      throw new CommandError(
        "refused",
        `${FOLDER_ICONS} does not read as a list of folders and emoji; fix it by hand first.`,
      );
    const key = pathKey(o.folder);
    const doc = p.doc;
    const map = p.map ?? (doc.createNode({}) as YAMLMap);
    const same = map.items.filter((pair) => {
      const k = keyOf(pair);
      return k !== undefined && pathKey(folderPath(k)) === key;
    });
    if (icon === null && same.length === 0) return null;
    if (icon !== null && same.length === 1 && iconOf((same[0]?.value as Scalar)?.value) === icon)
      return icon;
    // Every line for this folder goes, then one is written with the folder's own spelling.
    map.items = map.items.filter((pair) => !same.includes(pair));
    if (icon !== null) map.add(doc.createPair(o.folder, icon));
    doc.contents = map;
    try {
      writer.write({
        path: FOLDER_ICONS,
        content: textOf(doc, map),
        expected: p.hash,
        author: o.author,
        reason: icon === null ? "Removed a folder's icon" : "Set a folder's icon",
        // A folder renamed or moved away meanwhile never gets an icon a later folder of its
        // name would inherit (Codex's review).
        ...(icon !== null && o.stillThere
          ? {
              lastCheck: () => {
                if (!o.stillThere?.())
                  throw new CommandError("not_found", `No folder called "${o.folder}".`);
              },
            }
          : {}),
      });
      return icon;
    } catch (error) {
      if (!(error instanceof WriteConflict)) throw error;
    }
  }
  throw new CommandError("conflict", "The folder icons kept changing; try again.");
}

/** The file's text: an emptied map is written as an empty file, never as `{}`. */
const textOf = (doc: Document, map: YAMLMap) =>
  map.items.length === 0 && !doc.commentBefore && !doc.comment && !map.commentBefore && !map.comment
    ? ""
    : doc.toString();

/** What the file held before a change, line by line (path key and value), to tell newer lines by. */
export type IconsBefore = Set<string> | null;

const lineOf = (key: string, value: unknown) =>
  `${pathKey(folderPath(key))}\u0000${isScalar(value) ? String((value as Scalar).value) : ""}`;

/**
 * The file's lines before a folder's move or its undo, so the step after it can tell a line written
 * meanwhile (a newer choice, which it never replaces) from one already there. Missing: no lines.
 * Unreadable or not one map: null, and the step goes by the file as it finds it.
 */
export function folderIconsBefore(writer: VaultWriter): IconsBefore {
  try {
    const p = parsed(writer.read(FOLDER_ICONS));
    if (!p.ok) return null;
    const out = new Set<string>();
    for (const pair of p.map?.items ?? []) {
      const k = keyOf(pair);
      if (k !== undefined) out.add(lineOf(k, pair.value));
    }
    return out;
  } catch {
    return null;
  }
}

/**
 * Entries follow a folder's move or rename, after it is made: the source's lines are renamed in
 * place (so a comment and a bad line typed by hand go with them), those at and below the
 * destination cleared (a moved folder never inherits a stale icon), except a line written since
 * the move began (`before`), which is a newer choice and wins. Gives up quietly on a file that is
 * missing, does not read or keeps changing: a move never fails for this file. Returns how many
 * icons moved.
 */
export function followFolderIcons(
  writer: VaultWriter,
  change: {
    from: string;
    to: string;
    author: string;
    /**
     * Whether entries at and below the destination that the source does not replace are cleared
     * (a move onto a place with stale entries). An undo leaves them: the folder it brings back was
     * not there meanwhile, and a pair guessed too high must never wipe the folders around it.
     */
    clear?: boolean;
    /** The file's lines before the change (`folderIconsBefore`); left out, every line is old. */
    before?: IconsBefore;
    /**
     * For an undo: whether a folder below the source is still on disk, holding what the undo left
     * behind (made there after the move). Its line stays with it (Codex's recheck).
     */
    stays?: (path: string) => boolean;
  },
): number {
  const from = folderPath(change.from);
  const to = folderPath(change.to);
  if (from === "" || to === "") return 0;
  const below = (path: string, top: string) => {
    const k = pathKey(path);
    const t = pathKey(top);
    return k === t || k.startsWith(`${t}/`);
  };
  const before = change.before ?? null;
  try {
    for (let n = 0; n <= RETRIES; n++) {
      const p = parsed(writer.read(FOLDER_ICONS));
      if (!p.ok || p.map === null) return 0;
      const map = p.map;
      const newer = (pair: Pair) => {
        const k = keyOf(pair);
        return before !== null && k !== undefined && !before.has(lineOf(k, pair.value));
      };
      // The source's lines and where each goes, by parts, not characters: an entry spelt in another
      // Unicode form has other lengths.
      const moving: { pair: Pair; path: string; icon: string | undefined }[] = [];
      const there: Pair[] = [];
      for (const pair of map.items) {
        const k = keyOf(pair);
        if (k === undefined) continue;
        const path = folderPath(k);
        if (below(path, from)) {
          const rest = path.split("/").slice(from.split("/").length);
          if (rest.length > 0 && change.stays?.(path)) continue;
          moving.push({
            pair,
            path: [to, ...rest].join("/"),
            icon: iconOf(isScalar(pair.value) ? pair.value.value : undefined),
          });
        } else if (below(path, to)) there.push(pair);
      }
      const replaced = new Set(
        moving.filter((m) => m.icon !== undefined).map((m) => pathKey(m.path)),
      );
      // A line written since the move began holds its place, and the source's line for it goes;
      // so does a place whose line was taken away since (an icon removed meanwhile stays removed).
      const kept = new Set<string>();
      if (before !== null) {
        const now = new Set(
          map.items.flatMap((pair) => {
            const k = keyOf(pair);
            return k === undefined ? [] : [pathKey(folderPath(k))];
          }),
        );
        for (const line of before) {
          const key = line.slice(0, line.indexOf("\u0000"));
          if (below(key, to) && !below(key, from) && !now.has(key)) kept.add(key);
        }
      }
      const drop = new Set<Pair>();
      for (const pair of there) {
        const key = pathKey(folderPath(keyOf(pair) ?? ""));
        if (newer(pair)) kept.add(key);
        else if (change.clear !== false || replaced.has(key)) drop.add(pair);
      }
      let moved = 0;
      for (const m of moving) {
        if (kept.has(pathKey(m.path))) {
          drop.add(m.pair);
          continue;
        }
        (m.pair.key as Scalar).value = m.path;
        if (m.icon !== undefined) moved++;
      }
      if (moving.length === 0 && drop.size === 0) return 0;
      map.items = map.items.filter((pair) => !drop.has(pair));
      try {
        writer.write({
          path: FOLDER_ICONS,
          content: textOf(p.doc, map),
          expected: p.hash,
          author: change.author,
          reason: "Folder icons follow a moved folder",
        });
        return moved;
      } catch (error) {
        if (!(error instanceof WriteConflict)) return 0;
      }
    }
  } catch {
    // Locked, unreadable, or anything else: the folder shows its drawn folder until set again.
  }
  return 0;
}
