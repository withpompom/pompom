// Saved views of the Graph: the box's words, the colour and the way in, under a name you give, kept
// as a plain list (rule 2: saved queries are files). Every view is kept in Private/graph.yaml under
// `views`, beside the user's topic names: a view's words are the user's own and can name what is private ("the
// divorce papers", a private tag), so, as with topic names (decided 17 October 2026), no view is
// ever written to a public file (decided 18 October 2026, replacing the plan's pompom.yaml with
// Private/graph.yaml for views that touch something private).

import { CommandError } from "../commands/registry.ts";
import { sha256 } from "../write/records.ts";
import type { VaultWriter } from "../write/writer.ts";
import { isMap, parse, parseDocument } from "../yaml-quiet.ts";
import { PRIVATE_GRAPH } from "./own-names.ts";

export const COLOUR_BY = ["topic", "folder", "age", "tag"] as const;
export type ColourBy = (typeof COLOUR_BY)[number];

export interface View {
  name: string;
  /** What is in the box. */
  text: string;
  colour: ColourBy;
  /** A way in, by its id, when the view is one. */
  way?: string;
}

const MAX_NAME = 80;
const MAX_TEXT = 500;

/** The views a `views` value holds; anything that does not make sense is left out. */
function cleanViews(raw: unknown): View[] {
  if (!Array.isArray(raw)) return [];
  const out: View[] = [];
  for (const v of raw) {
    if (typeof v !== "object" || v === null) continue;
    const { name, text, colour, way } = v as Record<string, unknown>;
    if (typeof name !== "string" || !name.trim() || name.length > MAX_NAME) continue;
    if (out.some((o) => o.name === name.trim())) continue;
    out.push({
      name: name.trim(),
      text: typeof text === "string" ? text.slice(0, MAX_TEXT) : "",
      colour: COLOUR_BY.includes(colour as ColourBy) ? (colour as ColourBy) : "topic",
      ...(typeof way === "string" && way ? { way } : {}),
    });
  }
  return out;
}

/** Why a `views` value cannot be written back without losing something, or undefined. */
function shapeProblem(raw: unknown): string | undefined {
  if (raw === undefined || raw === null) return undefined;
  if (!Array.isArray(raw)) return "its views are not a list";
  const names = new Set<string>();
  for (const v of raw) {
    if (typeof v !== "object" || v === null || Array.isArray(v))
      return "a view in it is not a name with its words";
    const { name, text, colour, way } = v as Record<string, unknown>;
    if (typeof name !== "string" || !name.trim() || name.trim() !== name || name.length > MAX_NAME)
      return "a view in it has a name Pompom cannot keep as it is";
    if (names.has(name)) return `two views in it are called "${name}"`;
    names.add(name);
    if (text !== undefined && (typeof text !== "string" || text.length > MAX_TEXT))
      return `the view "${name}" has words Pompom cannot keep as they are`;
    if (colour !== undefined && !COLOUR_BY.includes(colour as ColourBy))
      return `the view "${name}" has a colour Pompom does not know`;
    if (way !== undefined && typeof way !== "string")
      return `the view "${name}" shows something on the graph Pompom does not know`;
  }
  return undefined;
}

interface ViewsFile {
  views: View[];
  /** The entries as written, each kept as it was unless it is the one changed. */
  raw: unknown[];
  text: string | null;
  hash: string | null;
  unreadable: boolean;
  problem?: string;
}

function readFile(writer: VaultWriter): ViewsFile {
  const bytes = writer.read(PRIVATE_GRAPH);
  const text = bytes?.toString("utf8") ?? null;
  let parsed: unknown = null;
  let unreadable = false;
  if (text !== null && text.trim() !== "") {
    try {
      parsed = parse(text);
      if (parsed !== null && (typeof parsed !== "object" || Array.isArray(parsed)))
        unreadable = true;
    } catch {
      unreadable = true;
    }
  }
  const value = unreadable ? undefined : (parsed as { views?: unknown } | null)?.views;
  const problem = shapeProblem(value);
  return {
    views: cleanViews(value),
    raw: Array.isArray(value) ? value : [],
    text,
    hash: bytes ? sha256(bytes) : null,
    unreadable,
    ...(problem ? { problem } : {}),
  };
}

/** The saved views, in the order they were saved. */
export function readViews(writer: VaultWriter): View[] {
  return readFile(writer).views;
}

const written = (v: View) => ({
  name: v.name,
  text: v.text,
  colour: v.colour,
  ...(v.way ? { way: v.way } : {}),
});

/**
 * Change the list as read once, and write it with that reading's hash, so a change made meanwhile
 * by anyone else is never written over (the write is refused instead, rule 6). Entries not changed
 * are written back exactly as they were; a list that cannot be kept as it is is left for the user to fix.
 */
function changeViews(
  writer: VaultWriter,
  edit: (f: ViewsFile) => { raw: unknown[]; reason: string },
  author: string,
): View[] {
  const f = readFile(writer);
  if (f.unreadable)
    throw new CommandError(
      "refused",
      `${PRIVATE_GRAPH} does not read as settings; fix it by hand first.`,
    );
  if (f.problem)
    throw new CommandError(
      "refused",
      `${PRIVATE_GRAPH} cannot be changed without losing something: ${f.problem}. Fix it by hand first.`,
    );
  const { raw, reason } = edit(f);
  const doc = parseDocument(f.text === null || f.text.trim() === "" ? "{}\n" : f.text);
  if (isMap(doc.contents) && doc.contents.items.length === 0) doc.contents.flow = false;
  if (raw.length === 0) doc.delete("views");
  else doc.setIn(["views"], raw);
  const content = doc.toString();
  writer.change({
    kind: "graph view",
    author,
    reason,
    ops: [
      f.hash === null
        ? { op: "create", path: PRIVATE_GRAPH, content }
        : { op: "write", path: PRIVATE_GRAPH, content, expected: f.hash },
    ],
  });
  return cleanViews(raw);
}

/** Save a view under its name, replacing one of the same name in its place. */
export function saveView(writer: VaultWriter, view: View, author: string): View[] {
  const name = view.name.trim();
  if (!name) throw new CommandError("usage", "Give the view a name.");
  if (name.length > MAX_NAME)
    throw new CommandError("usage", `A view's name can be at most ${MAX_NAME} characters.`);
  if (view.text.length > MAX_TEXT)
    throw new CommandError("usage", `A view's words can be at most ${MAX_TEXT} characters.`);
  const saved = written({ ...view, name });
  return changeViews(
    writer,
    (f) => {
      const at = f.raw.findIndex((v) => (v as { name?: unknown }).name === name);
      return {
        raw: at === -1 ? [...f.raw, saved] : f.raw.map((v, i) => (i === at ? saved : v)),
        reason: `Saved the Graph view ${name}`,
      };
    },
    author,
  );
}

export function deleteView(writer: VaultWriter, name: string, author: string): View[] {
  return changeViews(
    writer,
    (f) => {
      if (!f.raw.some((v) => (v as { name?: unknown }).name === name))
        throw new CommandError("not_found", `No saved view called "${name}".`);
      return {
        raw: f.raw.filter((v) => (v as { name?: unknown }).name !== name),
        reason: `Deleted the Graph view ${name}`,
      };
    },
    author,
  );
}
