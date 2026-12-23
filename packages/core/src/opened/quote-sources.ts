// Any Markdown file (docs/markdown-reader-plan.md, Privacy and AI; decision 6): opened files join
// the quotation check, so a question copying a passage from one is refused. This lists what the
// check covers: every Markdown file a grant reaches now, judged again as every use of a grant is
// (places.ts, reach.ts), read only through the grant's one table, so a file the grant refuses
// (outside it, a link leading out, one of Pompom's own places) is never read. Sources are named
// `opened:<grant id>:<name in the grant>`; a grant id is Crockford base 32, so it holds no `%`,
// `_` or `:` and a prefix names exactly one grant's sources.
import { existsSync, lstatSync, type Stats } from "node:fs";
import { basename, join } from "node:path";
import { listFolder } from "./files.ts";
import { listGrants, readRevision } from "./grants.ts";
import { type OwnPlaces, placeFor } from "./places.ts";
import { reach, readReached } from "./reach.ts";
import { datalessAmong, type FlagsOfMany, flagsWithin } from "./volumes.ts";
import { MAX_READ } from "./writer.ts";

/** At most this many opened files are covered; above it the check is not ready, never partial. */
export const MAX_COVERED = 50_000;

export const OPENED_PREFIX = "opened:";
export const openedSource = (grantId: string, rel: string) => `${OPENED_PREFIX}${grantId}:${rel}`;

export interface OpenedSource {
  src: string;
  /** Changes when the file does: its size and time. */
  sig: string;
  /** Its name, for the check's "as shown" texts (a file's name is shown too). */
  name: string;
  /** Its text, or null if the grant no longer reaches it or it cannot be read now. */
  read: () => string | null;
}

export interface OpenedCover {
  /** The grants file's revision these sources were listed at. */
  revision: number;
  sources: OpenedSource[];
  /** Why the cover is not whole, in fixed words: never a path or a name. */
  why: string[];
}

/** Every opened file the quotation check covers, for this vault's grants. */
export function openedCover(
  vaultId: string,
  own: OwnPlaces,
  look: { flagsOfMany?: FlagsOfMany; lstat?: (path: string) => Stats } = {},
): OpenedCover {
  const lstat = look.lstat ?? lstatSync;
  // One time limit across every grant: this runs on the server's thread.
  const flagsOfMany = look.flagsOfMany ?? flagsWithin();
  const revision = readRevision(vaultId);
  const sources: OpenedSource[] = [];
  const why = new Set<string>();
  const guard = { own, terminal: false };
  for (const grant of listGrants(vaultId)) {
    // A grant that would not be made now reaches nothing (the vault moved under it, a link swapped).
    if (!placeFor(grant.path, grant.kind, own, grant.by).ok) continue;
    let names: string[];
    if (grant.kind === "file") names = [""];
    else {
      const root = reach(grant, "", "list", guard);
      if (!root.ok) continue;
      // Listed past the Files panel's cap and its .gitignore: a file the panel leaves out can
      // still be opened by its name.
      const listing = listFolder(root.real, MAX_COVERED - sources.length, { gitignore: false });
      if (listing.capped) why.add("too many opened files to cover");
      // A folder that could not be read whole holds the check: its files may still be opened.
      if (listing.incomplete) why.add("an opened folder could not be read whole");
      names = listing.files;
    }
    const found: { rel: string; asked: string; st: Stats }[] = [];
    for (const rel of names) {
      const asked = rel === "" ? grant.path : join(grant.path, rel);
      try {
        found.push({ rel, asked, st: lstat(asked) });
      } catch {
        // Gone since it was listed.
      }
    }
    const { away, unknown } = datalessAmong(
      found.map((f) => ({ real: f.asked, st: f.st })),
      own.home,
      flagsOfMany,
    );
    for (const { rel, asked, st } of found) {
      if (sources.length >= MAX_COVERED) {
        why.add("too many opened files to cover");
        return { revision, sources, why: [...why] };
      }
      // Not downloaded: Pompom has not shown it on this Mac, and reading it would download it.
      // No blocks alone does not say so: a downloaded file macOS compressed has none either.
      if (away.has(asked)) continue;
      if (unknown.has(asked)) {
        // Still there, so it may be downloaded and may be opened: the check holds.
        if (existsSync(asked)) why.add("an opened file in the cloud could not be looked at");
        continue;
      }
      if (st.size > MAX_READ) continue;
      sources.push({
        src: openedSource(grant.id, rel === "" ? basename(grant.path) : rel),
        sig: `${st.size}:${st.mtimeMs}`,
        name: rel === "" ? basename(grant.path) : rel,
        read: () => {
          // Judged again at the moment of reading, as `opened read` would.
          const r = reach(grant, rel, "read", guard);
          if (!r.ok || r.kind !== "markdown") return null;
          try {
            const bytes = readReached(r.real, MAX_READ);
            if (bytes.length > MAX_READ) return null;
            return bytes.toString("utf8").replace(/^﻿/, "");
          } catch {
            return null;
          }
        },
      });
    }
  }
  return { revision, sources, why: [...why] };
}
