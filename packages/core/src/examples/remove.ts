// Remove the examples (docs/examples-day0-plan.md, option 3a, step 3). Only files at a shipped
// example's path whose bytes still hash to the shipped hash, and that nothing of the person's links
// to or embeds, go to Pompom's trash: as one change, one grouped deletion, undone in one step.
// Everything else is the person's and stays. What it says names only `Examples/` paths and why each
// was kept, never a word of any note and never the notes that link them (rule 8).

import { CommandError } from "../commands/registry.ts";
import { LIMITS, privacyAt } from "../files/folder.ts";
import { readPinSnapshot } from "../files/pins.ts";
import { commonFolder, type Entry, trashPickedOps } from "../files/trash.ts";
import { namesOf, readNameFiles } from "../graph/own-names.ts";
import { type LinkRef, parseNote } from "../markdown/parse.ts";
import { readPolicy } from "../privacy/classify.ts";
import type { SearchIndex } from "../search/store.ts";
import { pathKey } from "../vault/paths.ts";
import { inPrivateFolder } from "../vault/private.ts";
import { sha256 } from "../write/records.ts";
import { type VaultWriter, WriteConflict } from "../write/writer.ts";
import { EXAMPLES_FOLDER, type ExampleFile } from "./bundle.ts";

/** Why an example was kept, in the words the result uses. */
export type KeptWhy =
  /** Its bytes are not the shipped ones: the person changed it. */
  | "changed"
  /** A note of the person's links to it. */
  | "linked"
  /** A note of the person's, or a kept example, shows it (a picture). */
  | "embedded"
  /** It is pinned. */
  | "pinned"
  /** A topic name on the Graph is anchored to it. */
  | "named"
  /** It cannot be read safely where it was shipped: through a link, in another letter case. */
  | "not as shipped";

export interface Kept {
  path: string;
  why: KeptWhy;
}

export interface RemovalPlan {
  /** The untouched examples nothing of the person's needs, each with the bytes judged. */
  remove: Array<{ path: string; hash: string; bytes: Buffer }>;
  kept: Kept[];
}

const isNote = (path: string) => /\.md$/i.test(path);

/** An example's bytes where it was shipped: null when absent, "unsafe" when the writer refuses the path. */
function readShipped(writer: VaultWriter, path: string): Buffer | null | "unsafe" {
  try {
    return writer.read(path);
  } catch {
    // A link on the way, another spelling on disk, not a plain file: never touched.
    return "unsafe";
  }
}

/**
 * The links of notes the index could not read (failed or held): read from their text now and
 * resolved as the index would, so a note of the person's that did not index still keeps what it
 * links. Only notes not in `skip` (the untouched examples).
 */
function unindexedLinks(
  index: SearchIndex,
  writer: VaultWriter,
  skip: Set<string>,
): Array<{ src: string; dest: string }> {
  const aside = (
    index.db.prepare("select path from failed union select path from held").all() as {
      path: string;
    }[]
  )
    .map((r) => r.path)
    .filter((p) => isNote(p) && !skip.has(pathKey(p)));
  if (aside.length === 0) return [];
  const resolver = index.resolver();
  const out: Array<{ src: string; dest: string }> = [];
  for (const src of aside) {
    let links: LinkRef[];
    try {
      const bytes = writer.read(src);
      if (!bytes) continue;
      links = parseNote(src, bytes.toString("utf8")).links;
    } catch {
      continue;
    }
    for (const l of links) {
      const to = resolver.resolveTarget(l.target, src, l.source === "markdown").to;
      if (to) out.push({ src, dest: to });
    }
  }
  return out;
}

/**
 * What a removal would do now: each shipped example read where it was shipped, through the
 * writer's path rules, and judged by its hash, its pins, its topic names and the index's links.
 * A note is kept when a note of the person's links to or embeds it: any note that is not an
 * untouched example, a changed example included. Untouched examples linking each other do not
 * count, so it is one hop and never transitive. A picture is kept when any note that stays,
 * a kept example included, links to or embeds it. Missing examples are left out of both lists.
 */
export function planRemoval(
  deps: { index: SearchIndex; writer: VaultWriter },
  list: ExampleFile[],
): RemovalPlan {
  const { index, writer } = deps;
  const kept: Kept[] = [];
  const untouched = new Map<string, { path: string; hash: string; bytes: Buffer }>();
  for (const f of list) {
    const bytes = readShipped(writer, f.path);
    if (bytes === null) continue;
    if (bytes === "unsafe") kept.push({ path: f.path, why: "not as shipped" });
    else if (sha256(bytes) !== f.hash) kept.push({ path: f.path, why: "changed" });
    else untouched.set(pathKey(f.path), { path: f.path, hash: f.hash, bytes });
  }
  // The examples still as shipped, before any is kept: every other note, a changed example
  // included, holds the person's words, so what it links stays (one hop, never transitive).
  const asShipped = new Set(untouched.keys());
  const keep = (key: string, why: KeptWhy) => {
    const e = untouched.get(key);
    if (!e) return;
    untouched.delete(key);
    kept.push({ path: e.path, why });
  };

  // Pinned, or anchoring a topic's name: the person chose it. A pinned folder (`Examples`,
  // `Examples/Pictures`) keeps everything in it, so its pin never points at an empty folder.
  const pins = readPinSnapshot(writer).pins;
  for (const p of [...pins.public, ...pins.private]) {
    const pin = pathKey(p).replace(/\/+$/, "");
    for (const key of [...untouched.keys()])
      if (key === pin || key.startsWith(`${pin}/`)) keep(key, "pinned");
  }
  try {
    for (const name of namesOf(readNameFiles(writer)))
      for (const n of name.notes) keep(pathKey(n), "named");
  } catch {
    // Names that cannot be read anchor nothing here.
  }

  // Every link that reaches an untouched example, from the index, and from notes it could not read.
  const dests = [...untouched.values()].map((e) => e.path);
  const rows: Array<{ src: string; dest: string; embed: boolean }> = [];
  for (let i = 0; i < dests.length; i += 400) {
    const batch = dests.slice(i, i + 400);
    rows.push(
      ...(
        index.db
          .prepare(
            `select distinct n.path as src, l.dest as dest, l.embed as embed from links l join notes n on n.id = l.src
             where l.dest in (select value from json_each(?))`,
          )
          .all(JSON.stringify(batch)) as { src: string; dest: string; embed: number }[]
      ).map((r) => ({ src: r.src, dest: r.dest, embed: r.embed === 1 })),
    );
  }
  for (const r of unindexedLinks(index, writer, asShipped)) rows.push({ ...r, embed: false });

  // Notes first: only a note of the person's (one not as shipped) keeps an example note. An
  // untouched example kept by it does not keep what it links in turn.
  for (const r of rows)
    if (isNote(r.dest) && !asShipped.has(pathKey(r.src)))
      keep(pathKey(r.dest), r.embed ? "embedded" : "linked");
  // Then pictures and other files: any note that stays keeps what it shows or links.
  for (const r of rows)
    if (!isNote(r.dest) && !untouched.has(pathKey(r.src)))
      keep(pathKey(r.dest), r.embed ? "embedded" : "linked");

  return {
    remove: [...untouched.values()].sort((a, b) => (a.path < b.path ? -1 : 1)),
    kept: kept.sort((a, b) => (a.path < b.path ? -1 : 1)),
  };
}

export interface RemovalResult {
  removed: string[];
  kept: Kept[];
  /** The change that moved them, for one Undo; null when nothing was removed. */
  change: number | null;
  /** The trash's grouped deletion, for `trash restore`; null when nothing was removed. */
  deletion: string | null;
  /** Whether the `Examples/` folder was left empty and removed. */
  folderRemoved: boolean;
}

/**
 * Remove what a plan found, checked again at the moment of removal: each file is read once more
 * and kept, as changed, when its bytes are no longer the ones judged; the change then expects
 * exactly those bytes, so one changed after this read refuses the change whole, and the removal
 * is planned again (a few times at most) rather than ever trashing a changed file.
 */
export function applyRemoval(
  deps: { index: SearchIndex; writer: VaultWriter; author: string; now: number },
  plan: RemovalPlan,
  o: { tries?: number; beforeChange?: () => void } = {},
): Omit<RemovalResult, "folderRemoved"> {
  const { writer, index } = deps;
  const kept = [...plan.kept];
  let remove = [...plan.remove];
  const tries = o.tries ?? 3;
  for (let attempt = 1; ; attempt++) {
    const now: typeof remove = [];
    for (const e of remove) {
      const bytes = readShipped(writer, e.path);
      if (bytes === null) continue;
      if (bytes === "unsafe") kept.push({ path: e.path, why: "not as shipped" });
      else if (sha256(bytes) !== e.hash) kept.push({ path: e.path, why: "changed" });
      else now.push(e);
    }
    remove = now;
    if (remove.length === 0)
      return { removed: [], kept: sorted(kept), change: null, deletion: null };
    const bytes = remove.reduce((n, e) => n + e.bytes.length, 0);
    if (remove.length > LIMITS.notes || bytes > LIMITS.bytes)
      throw new CommandError("refused", "There are more examples than one change may hold.");
    const policy = readPolicy(writer.vault);
    const entries: Entry[] = remove.map((e) => ({
      path: e.path,
      hash: e.hash,
      // As `note trash` judges several files: anything not known to be public stays private.
      private: isNote(e.path)
        ? privacyAt(e.path, e.bytes.toString("utf8"), policy) !== "public"
        : inPrivateFolder(e.path) || index.attachmentPrivacy(e.path) !== "public",
    }));
    const { id, ops } = trashPickedOps(entries, {
      author: deps.author,
      now: deps.now,
      path: commonFolder(entries.map((e) => e.path)) || EXAMPLES_FOLDER,
    });
    try {
      o.beforeChange?.();
      const r = writer.change({
        kind: "trash",
        author: deps.author,
        reason: `Removed ${remove.length} example${remove.length === 1 ? "" : "s"}`,
        ops,
      });
      return { removed: remove.map((e) => e.path), kept: sorted(kept), change: r.id, deletion: id };
    } catch (error) {
      // A file changed between the read above and the change: nothing was moved. Read again.
      if (error instanceof WriteConflict && attempt < tries) continue;
      throw error;
    }
  }
}

const sorted = (kept: Kept[]) => kept.sort((a, b) => (a.path < b.path ? -1 : 1));

/** The result in plain words: "Removed 27 examples; kept 3 you changed or linked." */
export function removalWords(r: { removed: string[]; kept: Kept[] }, preview = false): string {
  const n = r.removed.length;
  const k = r.kept.length;
  const files = (x: number) => `${x} example${x === 1 ? "" : "s"}`;
  if (n === 0 && k === 0) return "There are no examples to remove.";
  const head =
    n === 0
      ? preview
        ? "No examples would be removed"
        : "No examples were removed"
      : preview
        ? `Would remove ${files(n)}`
        : `Removed ${files(n)}`;
  return k === 0
    ? `${head}.`
    : `${head}; ${preview ? "would keep" : "kept"} ${k} you changed or linked.`;
}
