// The user's own names for topics. A name is a plain entry in a file, `topics:` in Private/graph.yaml,
// and only there: a name like "Divorce" can never reach a public file, however its topic changes
// later. Each entry is anchored to up to five of the topic's notes, follows them through renames,
// and finds its topic again by overlap when they change. Names an earlier version kept in
// pompom.yaml under `graph: topics` are read until the next owner command moves them.

import { CommandError } from "../commands/registry.ts";
import { type PinSnapshot, pinsOps, readPinSnapshot, remapPath } from "../files/pins.ts";
import type { ChangeOp } from "../write/journal.ts";
import { sha256 } from "../write/records.ts";
import type { VaultWriter } from "../write/writer.ts";
import { type Document, isMap, parse, parseDocument } from "../yaml-quiet.ts";

export const PRIVATE_GRAPH = "Private/graph.yaml";
export const ANCHORS = 5;

export interface Entry {
  name: string;
  notes: string[];
  /** Fields of the entry Pompom does not use, written back as they were. */
  extra?: Record<string, unknown>;
}

/** Entries from a parsed `topics` list; anything that does not make sense is left out. */
export function cleanEntries(raw: unknown): Entry[] {
  if (!Array.isArray(raw)) return [];
  const out: Entry[] = [];
  for (const e of raw) {
    if (typeof e !== "object" || e === null) continue;
    const { name, notes } = e as { name?: unknown; notes?: unknown };
    if (typeof name !== "string" || name.trim() === "" || name.length > 120) continue;
    const list = Array.isArray(notes)
      ? [...new Set(notes.filter((n): n is string => typeof n === "string" && n !== ""))].slice(
          0,
          ANCHORS,
        )
      : [];
    out.push({ name: name.trim(), notes: list });
  }
  return out;
}

/**
 * Why a `topics` value cannot be written back without losing something, or undefined when it can:
 * a list of entries, each a name of at most 120 characters with no space around it, and its notes
 * (at most five, each once). Anything else is the user's to fix by hand; Pompom never writes over it.
 */
export function shapeProblem(raw: unknown): string | undefined {
  if (raw === undefined || raw === null) return undefined;
  if (!Array.isArray(raw)) return "its topics are not a list";
  for (const e of raw) {
    if (typeof e !== "object" || e === null || Array.isArray(e))
      return "a topic in it is not a name with its notes";
    const { name, notes } = e as { name?: unknown; notes?: unknown };
    if (typeof name !== "string" || name.trim() === "" || name.trim() !== name || name.length > 120)
      return "a topic in it has a name Pompom cannot keep as it is";
    if (notes === undefined) continue;
    if (
      !Array.isArray(notes) ||
      notes.length > ANCHORS ||
      notes.some((n) => typeof n !== "string" || n === "") ||
      new Set(notes).size !== notes.length
    )
      return `the topic "${name}" has notes Pompom cannot keep as they are`;
  }
  return undefined;
}

/** The entries of a `topics` value in the expected shape (see `shapeProblem`), with their other fields. */
function keptEntries(raw: unknown): Entry[] {
  if (!Array.isArray(raw)) return [];
  return raw.map((e) => {
    const { name, notes, ...extra } = e as { name: string; notes?: string[] };
    return { name, notes: notes ?? [], ...(Object.keys(extra).length > 0 ? { extra } : {}) };
  });
}

/** An entry as it is written: its name, its notes, then whatever else it had. */
const written = (e: Entry) => ({ name: e.name, notes: e.notes, ...(e.extra ?? {}) });

function parseText(text: string | null): unknown {
  if (text === null || text.trim() === "") return null;
  try {
    return parse(text);
  } catch {
    return null;
  }
}

/** Whether a file holds text that does not read as a map of settings (empty is fine). */
function unreadableText(text: string | null): boolean {
  if (text === null || text.trim() === "") return false;
  try {
    const v = parse(text) as unknown;
    return v !== null && (typeof v !== "object" || Array.isArray(v));
  } catch {
    return true;
  }
}

/** The names as the files hold them now. */
export interface NameFiles {
  /** Names in Private/graph.yaml. */
  priv: Entry[];
  /** Names an earlier version kept in pompom.yaml, still to be moved. */
  legacy: Entry[];
  /** pompom.yaml still has a `graph: topics` key, readable or not. */
  legacyKey: boolean;
  snap: PinSnapshot;
  privHash: string | null;
  /** The Private file is there but does not read; it is never written over. */
  privUnreadable: boolean;
  /** The Private file as it was read. */
  privText?: string;
  /** Why the Private file's topics cannot be written back as they are, if they cannot. */
  privProblem?: string;
  /** The same for the names still in pompom.yaml. */
  legacyProblem?: string;
}

export function readNameFiles(writer: VaultWriter): NameFiles {
  const snap = readPinSnapshot(writer);
  const settings = parseText(snap.settings.unreadable ? null : snap.settings.text) as {
    graph?: { topics?: unknown };
  } | null;
  const graph = settings?.graph;
  const legacyKey =
    typeof graph === "object" && graph !== null && !Array.isArray(graph) && "topics" in graph;
  const privBytes = writer.read(PRIVATE_GRAPH);
  const priv = parseText(privBytes?.toString("utf8") ?? null) as { topics?: unknown } | null;
  const privProblem = shapeProblem(priv?.topics);
  const legacyProblem = legacyKey ? shapeProblem(graph?.topics) : undefined;
  return {
    priv: privProblem ? cleanEntries(priv?.topics) : keptEntries(priv?.topics),
    legacy: !legacyKey
      ? []
      : legacyProblem
        ? cleanEntries(graph?.topics)
        : keptEntries(graph?.topics),
    legacyKey,
    ...(privProblem ? { privProblem } : {}),
    ...(legacyProblem ? { legacyProblem } : {}),
    snap,
    privHash: privBytes ? sha256(privBytes) : null,
    privUnreadable: unreadableText(privBytes?.toString("utf8") ?? null),
    ...(privBytes ? { privText: privBytes.toString("utf8") } : {}),
  };
}

/** Every name, the Private file's first, then any still in pompom.yaml. */
export function namesOf(files: Pick<NameFiles, "priv" | "legacy">): Entry[] {
  return [...files.priv, ...files.legacy];
}

/** Which topic each name belongs to: the one holding most of its anchor notes; one name for each topic. */
export function matchNames(
  names: Entry[],
  topOf: (path: string) => number | undefined,
): Map<number, Entry> {
  const pairs: { i: number; top: number; n: number }[] = [];
  names.forEach((name, i) => {
    const counts = new Map<number, number>();
    for (const p of name.notes) {
      const t = topOf(p);
      if (t !== undefined) counts.set(t, (counts.get(t) ?? 0) + 1);
    }
    for (const [top, n] of counts) pairs.push({ i, top, n });
  });
  pairs.sort((a, b) => b.n - a.n || a.i - b.i || a.top - b.top);
  const out = new Map<number, Entry>();
  const used = new Set<number>();
  for (const p of pairs) {
    if (out.has(p.top) || used.has(p.i)) continue;
    out.set(p.top, names[p.i] as Entry);
    used.add(p.i);
  }
  return out;
}

export interface NameEdit {
  /** The edit to pompom.yaml that takes out an earlier version's names, in the same write as any pin change there. */
  edit?: (doc: Document) => void;
  /** The change to the Private file. */
  ops: ChangeOp[];
}

const same = (a: Entry[], b: Entry[]) => JSON.stringify(a) === JSON.stringify(b);

/**
 * The edits that leave every name in the Private file as `next` (a list over `namesOf(files)`).
 * Names still in pompom.yaml are taken out of it in the same change, so a name is never in both.
 */
export function editsFor(files: NameFiles, next: Entry[]): NameEdit {
  const out: NameEdit = { ops: [] };
  if (files.legacyProblem)
    throw new CommandError(
      "refused",
      `The topic names in pompom.yaml cannot be moved as they are: ${files.legacyProblem}. Fix them by hand first.`,
    );
  if (files.legacyKey)
    out.edit = (doc) => {
      doc.deleteIn(["graph", "topics"]);
      const g = doc.get("graph");
      if (isMap(g) && g.items.length === 0) doc.delete("graph");
    };
  if (!same(next, files.priv)) {
    if (files.privUnreadable)
      throw new CommandError(
        "refused",
        `${PRIVATE_GRAPH} does not read as settings; fix it by hand first.`,
      );
    if (files.privProblem)
      throw new CommandError(
        "refused",
        `${PRIVATE_GRAPH} cannot be changed without losing something: ${files.privProblem}. Fix it by hand first.`,
      );
    // Edited as a document, so any other key in the file stays as it was written.
    const text = files.privHash === null ? "" : (files.privText ?? "");
    const doc = parseDocument(text.trim() === "" ? "{}\n" : text);
    if (isMap(doc.contents) && doc.contents.items.length === 0) doc.contents.flow = false;
    if (next.length === 0) doc.delete("topics");
    else doc.setIn(["topics"], next.map(written));
    const content = doc.toString();
    out.ops.push(
      files.privHash === null
        ? { op: "create", path: PRIVATE_GRAPH, content }
        : { op: "write", path: PRIVATE_GRAPH, content, expected: files.privHash },
    );
  }
  return out;
}

/** The ops of an edit: pompom.yaml through the pin path (so one change never writes it twice), then the Private file. */
export function opsOf(files: NameFiles, edit: NameEdit): ChangeOp[] {
  const ops: ChangeOp[] = [];
  if (edit.edit) ops.push(...pinsOps(files.snap.pins, files.snap, edit.edit));
  ops.push(...edit.ops);
  return ops;
}

/** No edit: the names are left as they are. */
const NONE: NameEdit = { ops: [] };

/**
 * After a note or folder is renamed or moved the anchors that pointed at it follow it. Trashed
 * (`to` null), they are dropped: the name stays while other anchors remain, and goes with its last.
 * Names are only ever in the Private file, so where a note goes never decides where its name is.
 * A names file that cannot be written safely is left as it is, and never stops the move: a name
 * finds its topic again by its other anchors.
 */
export function followRename(
  writer: VaultWriter,
  change:
    | { from: string; to: string | null }
    | { from: string[]; to: null }
    | { moves: Array<{ from: string; to: string }> },
): { files: NameFiles; edit: NameEdit } {
  const files = readNameFiles(writer);
  // Several notes trashed in one action are dropped together, in one edit of the names; several
  // notes and folders moved in one action (`files move`) are followed together, each by its own pair.
  const moves =
    "moves" in change
      ? change.moves
      : change.to === null
        ? null
        : [{ from: change.from as string, to: change.to }];
  const froms = "moves" in change ? change.moves.map((m) => m.from) : [change.from].flat();
  const all = namesOf(files);
  const under = (p: string) => froms.some((f) => p === f || p.startsWith(`${f}/`));
  if (!all.some((e) => e.notes.some(under))) return { files, edit: NONE };
  const remap = (p: string) => {
    const m = moves?.find((x) => p === x.from || p.startsWith(`${x.from}/`));
    return m ? remapPath(p, m.from, m.to) : p;
  };
  const next =
    moves === null
      ? all.flatMap((e) => {
          const notes = e.notes.filter((p) => !under(p));
          return e.notes.length > 0 && notes.length === 0 ? [] : [{ ...e, notes }];
        })
      : all.map((e) => ({ ...e, notes: e.notes.map(remap) }));
  try {
    const edit = editsFor(files, next);
    // pompom.yaml must read for its names to be taken out; if not, the names stay as they are.
    if (edit.edit && files.snap.settings.unreadable) return { files, edit: NONE };
    return { files, edit };
  } catch {
    return { files, edit: NONE };
  }
}
