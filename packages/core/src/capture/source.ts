// Where a captured file came from, as a privacy rule (Stream C, 21 November 2026; found by Codex
// in the Dock's drop): a file taken from inside the vault keeps the vault's privacy. The bytes alone
// cannot say a PDF sat in Private, so the route that still knows the path asks here, and the
// capture is sent as private (`private: true`), whatever its check finds.
import { lstatSync, readFileSync, readlinkSync, realpathSync, statSync } from "node:fs";
import { basename, dirname, isAbsolute, join, parse, relative, resolve, sep } from "node:path";
import { parseNote } from "../markdown/parse.ts";
import { platform } from "../platform/platform.ts";
import type { SystemName } from "../platform/types.ts";
import { answerOf } from "../privacy/answers.ts";
import { classifyNote, type PrivacyPolicy } from "../privacy/classify.ts";

/** Links followed before giving up and counting the file private, as the system's own limit. */
const MOST_LINKS = 40;

/** The path inside `root` as the vault names it ("/"-separated), or null when it is outside. */
function inside(root: string, path: string): string | null {
  // The Mac's and Windows' disks ignore case and Unicode form: compared folded, kept as given.
  const fold = (p: string) => p.normalize("NFC").toLowerCase();
  const rel = relative(fold(root), fold(path));
  if (rel === "") return "";
  if (rel === ".." || rel.startsWith(`..${sep}`) || isAbsolute(rel)) return null;
  // As given when it is the same path folded; otherwise the folded one (judged without case anyway).
  const given = relative(root, path);
  return (fold(given) === rel ? given : rel).split(sep).join("/");
}

/** A folder's identity, exact (bigint: an inode past 2^53 would round as a number). */
type Identity = { dev: bigint; ino: bigint };

/**
 * Where `path` is inside the folder whose identity is `root`, judged by identity: each folder on
 * the way up is asked what it is, so a spelling the path text cannot see (a macOS firmlink such as
 * /System/Volumes/Data/Users/...) is still inside (Stream D's review, 21 November 2026). Null when
 * no folder on the way up is the vault; "unknown" when a folder on the way cannot be asked, which
 * counts as private (Codex review: unknown is not outside), as does a folder with no identity
 * (inode 0). `stat` is the system's, replaced only in tests.
 */
export function insideById(
  root: Identity,
  path: string,
  stat: (path: string) => Identity = (p) => statSync(p, { bigint: true }),
): string | null | "unknown" {
  const names: string[] = [];
  let at = path;
  for (;;) {
    let st: Identity;
    try {
      st = stat(at);
    } catch {
      return "unknown";
    }
    // A folder on the way with no identity (inode 0) cannot be told from the vault (Codex recheck).
    if (st.ino === 0n) return "unknown";
    if (st.dev === root.dev && st.ino === root.ino) return names.reverse().join("/");
    const up = dirname(at);
    if (up === at) return null;
    names.push(basename(at));
    at = up;
  }
}

function real(path: string): string | null {
  try {
    return realpathSync.native(path);
  } catch {
    return null;
  }
}

/**
 * A Windows path in the system's own namespace (\\?\C:\... or \\?\UNC\server\...) in its ordinary
 * spelling, so it is compared with the vault's as the same place. Anything else as it is.
 */
export function plainWindowsPath(path: string, system: SystemName = platform().system): string {
  if (system !== "win32") return path;
  const m = /^[\\/]{2}[?.][\\/](UNC[\\/])?/i.exec(path);
  if (!m) return path;
  return m[1] ? `\\\\${path.slice(m[0].length)}` : path.slice(m[0].length);
}

/**
 * Every place the file is reached through, one name at a time as the system resolves it: each
 * whole path along the way (as given, after each folder or file link, to the last file), so a link
 * anywhere (the vault reached through a link, a folder in Private that is a link elsewhere, a file
 * link) never hides a place on the way. With the last file's path. Null when the links do not end.
 */
function walk(path: string): { places: string[]; last: string } | null {
  const seen = new Set<string>();
  const start = resolve(plainWindowsPath(path));
  let base = parse(start).root;
  let rest = start
    .slice(base.length)
    .split(sep)
    .filter((n) => n !== "");
  let links = 0;
  for (;;) {
    const whole = rest.length > 0 ? join(base, ...rest) : base;
    seen.add(whole);
    const [name, ...after] = rest;
    if (name === undefined) return { places: [...seen], last: whole };
    if (name === ".") {
      rest = after;
      continue;
    }
    if (name === "..") {
      base = dirname(base);
      rest = after;
      continue;
    }
    const next = join(base, name);
    let target: string | undefined;
    try {
      if (lstatSync(next).isSymbolicLink()) target = readlinkSync(next);
    } catch {
      target = undefined;
    }
    if (target === undefined) {
      base = next;
      rest = after;
      continue;
    }
    if (++links > MOST_LINKS) return null;
    const to = resolve(base, target);
    base = parse(to).root;
    rest = [
      ...to
        .slice(base.length)
        .split(sep)
        .filter((n) => n !== ""),
      ...after,
    ];
  }
}

/**
 * Whether a file at `path` must be captured as private because of where it is: anywhere along the
 * way to it inside the vault, and not a public note. A note is judged by its folder and tags as
 * everywhere else, and a saved answer counts as private (its privacy comes from the notes it cites,
 * which only the index knows); any other file in the vault (a picture, a PDF, Pompom's own files,
 * anything in a hidden folder such as the trash) counts as private, since whether it is depends on
 * the notes that use it: fail closed. Anything that cannot be read or resolved counts as private
 * too. `bytes` are the bytes being captured, when the caller has them, so the verdict is about them.
 * Outside the vault, its place says nothing.
 */
export function privateSource(
  root: string,
  policy: PrivacyPolicy,
  path: string,
  bytes?: Uint8Array,
  /** The file read (its device and inode): judged only if the walk ends at it, else private. */
  opened?: { dev: number; ino: number },
): boolean {
  const walked = walk(path);
  if (!walked) return true;
  if (opened) {
    try {
      const st = statSync(walked.last);
      if (st.dev !== opened.dev || st.ino !== opened.ino) return true;
    } catch {
      return true;
    }
  }
  // And the system's own answer for the whole path, as a second opinion beside the walk.
  const whole = real(path);
  const places = whole ? [...walked.places, whole] : walked.places;
  const roots = new Set([resolve(root), real(root) ?? resolve(root)]);
  const at = new Set<string>();
  for (const r of roots)
    for (const p of places) {
      const rel = inside(r, p);
      if (rel !== null) at.add(rel);
    }
  // And by identity, as a third: either saying inside means inside. A vault whose folder has no
  // identity to compare (its stat fails, or its disk numbers every file 0) cannot be told by it:
  // every capture counts as private there, as anything unresolved does.
  let rootId: Identity;
  try {
    rootId = statSync(root, { bigint: true });
  } catch {
    return true;
  }
  if (rootId.ino === 0n) return true;
  for (const p of new Set(places)) {
    const rel = insideById(rootId, p);
    if (rel === "unknown") return true;
    if (rel !== null) at.add(rel);
  }
  if (at.size === 0) return false;
  const ordinaryNote = (rel: string) =>
    rel !== "" && /\.md$/i.test(rel) && !rel.split("/").some((part) => part.startsWith("."));
  if (![...at].every(ordinaryNote)) return true;
  let text: string;
  try {
    text = bytes ? Buffer.from(bytes).toString("utf8") : readFileSync(path, "utf8");
  } catch {
    return true;
  }
  return [...at].some((rel) => {
    if (classifyNote(rel, text, policy) !== "public") return true;
    try {
      return answerOf(parseNote(rel, text)) !== null;
    } catch {
      return true;
    }
  });
}
