// The example notes a new vault gets (docs/examples-day0-plan.md, option 3a). They ship beside the
// code in `packages/core/examples/` (the bundle copies that folder to its `share/`, each note under
// its shipped name, shipped-name.ts), with a list of their paths and hashes made from the files
// themselves (`list.json`, written by scripts/examples-list.ts and checked by bundle.test.ts). With no
// dates in them, every install's examples are the same bytes, so the list is all Remove needs to tell
// an untouched example from one the person changed: nothing new lives in the vault.

import { randomBytes } from "node:crypto";
import {
  linkSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { badWindowsName } from "../opened/places.ts";
import { shipped } from "../platform/shipped.ts";
import { sha256 } from "../write/records.ts";
import { shippedName } from "./shipped-name.ts";

/** Where the examples are kept in the repository, and under the bundle's `share/`. */
export const EXAMPLES_SOURCE = "packages/core/examples";
/** The list's file name, beside the `Examples/` folder it lists. */
export const LIST_FILE = "list.json";
/** The folder the examples go in, in the vault and in the source alike. */
export const EXAMPLES_FOLDER = "Examples";

/** One shipped example: its vault path (forward slashes) and the SHA-256 of its bytes. */
export interface ExampleFile {
  path: string;
  hash: string;
}

/** The examples' source folder: the repository's while developing, the bundle's once installed. */
export const examplesRoot = (): string => shipped(EXAMPLES_SOURCE);

/**
 * The list as the files make it: every file under `Examples/`, hidden files skipped, sorted by
 * path. A picture not drawn yet is simply not there, so not listed.
 */
export function listFromFiles(root = examplesRoot()): ExampleFile[] {
  const out: ExampleFile[] = [];
  const walk = (rel: string) => {
    let entries: import("node:fs").Dirent[];
    try {
      entries = readdirSync(join(root, rel), { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      if (e.name.startsWith(".")) continue;
      const path = `${rel}/${e.name}`;
      if (e.isDirectory()) walk(path);
      else if (e.isFile()) out.push({ path, hash: sha256(readFileSync(join(root, path))) });
    }
  };
  walk(EXAMPLES_FOLDER);
  return out.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
}

/** The list as it is written to `list.json`. */
export const listText = (list: ExampleFile[]): string => `${JSON.stringify(list, null, 2)}\n`;

/**
 * A listed example's bytes: under its shipped name in the installed bundle, its own in the
 * repository. Throws when neither can be read.
 */
function readExample(root: string, path: string): Buffer {
  try {
    return readFileSync(join(root, shippedName(path)));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    return readFileSync(join(root, path));
  }
}

/**
 * Why `path` may not be an example's vault path, or undefined: it must be under `Examples/`, in
 * forward slashes, with no empty, `.` or `..` part, no backslash, and every part a name Windows
 * reads as itself (no colon, no drive, no device name). So nothing in a list can write outside
 * `Examples/` in the vault, whatever the list holds.
 */
export function badExamplePath(path: string): string | undefined {
  const parts = path.split("/");
  if (parts[0] !== EXAMPLES_FOLDER || parts.length < 2) return `not under ${EXAMPLES_FOLDER}/`;
  if (path.includes("\\")) return "holds a backslash";
  for (const part of parts) {
    if (part === "" || part === "." || part === "..") return "has an empty, . or .. part";
    const bad = badWindowsName(part);
    if (bad) return bad;
  }
  return undefined;
}

const listSchema = z.array(
  z
    .object({
      path: z.string().superRefine((p, c) => {
        const bad = badExamplePath(p);
        if (bad) c.addIssue({ code: "custom", message: `${p}: ${bad}` });
      }),
      hash: z.string().regex(/^[0-9a-f]{64}$/, "not a SHA-256"),
    })
    .strict(),
);

/**
 * The shipped list, as checked in, checked as it is read: a list of `{ path, hash }`, each path a
 * safe one under `Examples/` (`badExamplePath`). Throws, saying why, when the list is missing,
 * unreadable or holds anything else.
 */
export function shippedList(root = examplesRoot()): ExampleFile[] {
  let text: string;
  try {
    text = readFileSync(join(root, LIST_FILE), "utf8");
  } catch (error) {
    throw new Error(`the examples' list cannot be read (${(error as NodeJS.ErrnoException).code})`);
  }
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    throw new Error("the examples' list is not JSON");
  }
  const parsed = listSchema.safeParse(data);
  if (!parsed.success)
    throw new Error(
      `the examples' list is not a list of safe example paths and hashes (${parsed.error.issues[0]?.message})`,
    );
  return parsed.data;
}

/**
 * Write a new file, never replacing one: the bytes go to a temporary file first, then a hard link
 * puts them in place, which fails if anything appeared at that path in the meantime. False when
 * something is already there.
 */
export function createOnly(path: string, bytes: string | Uint8Array): boolean {
  const tmp = `${path}.${process.pid}.${randomBytes(4).toString("hex")}.tmp`;
  writeFileSync(tmp, bytes, { flag: "wx" });
  try {
    linkSync(tmp, path);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "EEXIST") return false;
    throw error;
  } finally {
    unlinkSync(tmp);
  }
}

/**
 * Make `rel`'s folders in the vault, one at a time, and say whether each is a real folder there: never
 * a link or a Windows junction, which would put the examples outside the vault (Codex, 24 December 2026).
 */
export function realFolders(vault: string, rel: string[]): boolean {
  let at = vault;
  for (const part of rel) {
    at = join(at, part);
    try {
      mkdirSync(at);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    }
    if (!lstatSync(at).isDirectory()) return false;
  }
  return true;
}

/**
 * Write the shipped examples into a new vault. Each file is created only where nothing is (never
 * overwritten), so a run after a crash finishes only what is still absent. A source file whose
 * bytes no longer match the list is left out rather than written unlisted. Returns the vault paths
 * written; undefined, stopping there, at a folder that is a link in the vault.
 */
export function writeExamples(
  vault: string,
  root = examplesRoot(),
  list: ExampleFile[] = shippedList(root),
): string[] | undefined {
  const written: string[] = [];
  for (const f of list) {
    let bytes: Buffer;
    try {
      bytes = readExample(root, f.path);
    } catch {
      continue;
    }
    if (sha256(bytes) !== f.hash) continue;
    const parts = f.path.split("/");
    if (!realFolders(vault, parts.slice(0, -1))) return undefined;
    if (createOnly(join(vault, ...parts), bytes)) written.push(f.path);
  }
  return written;
}
