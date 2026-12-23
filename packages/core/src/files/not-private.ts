// A person's answer to the table's Private suggestion, kept with settings, never in a cache.

import { isDeepStrictEqual } from "node:util";
import { PlainError } from "../commands/registry.ts";
import { classifyNote, readPolicy } from "../privacy/classify.ts";
import { inPrivateFolder } from "../vault/private.ts";
import { parseSettings, readSettings, SETTINGS_FILE } from "../vault/settings.ts";
import type { Vault } from "../vault/vault.ts";
import type { ChangeOp } from "../write/journal.ts";
import { type VaultWriter, WriteConflict } from "../write/writer.ts";
import { isMap, isNode, isPair, type Node, parseDocument, visit } from "../yaml-quiet.ts";
import { type PinSnapshot, type PinView, readPinSnapshot, remapPath } from "./pins.ts";

export function notPrivateAsked(vault: Vault): Set<string> {
  return new Set(readSettings(vault).settings.not_private);
}

export function notPrivatePaths(snap: PinSnapshot): string[] {
  return parseSettings(Buffer.from(snap.settings.text)).settings.not_private;
}

/**
 * The settings with this list in place: just its bytes changed where that reads back as the same
 * settings, otherwise (a name, &a, that another setting uses as *a) written again whole, each such
 * use as its own copy. Never text that reads back as anything else.
 */
function withPaths(text: string, paths: string[]): string {
  const wanted = settingsIn(text, paths);
  for (const make of [spliced, rewritten]) {
    const out = wanted === undefined ? undefined : make(text, paths);
    if (out && isDeepStrictEqual(settingsIn(out), wanted)) return out;
  }
  throw new PlainError(
    "refused",
    `${SETTINGS_FILE} does not read as settings; fix it by hand first.`,
  );
}

/** Every setting the text holds, to compare; with the list as given, when it is. */
function settingsIn(text: string, paths?: string[]): unknown {
  try {
    const doc = parseDocument(text, { logLevel: "silent" });
    if (doc.errors.length || (doc.contents !== null && !isMap(doc.contents))) return undefined;
    const { [KEY]: list, ...rest } = (doc.toJS() ?? {}) as Record<string, unknown>;
    return [rest, paths ?? list];
  } catch {
    return undefined;
  }
}

function rewritten(text: string, paths: string[]): string | undefined {
  try {
    const doc = parseDocument(text, { logLevel: "silent" });
    visit(doc, {
      Alias: (_key, alias) => {
        const copy = alias.resolve(doc)?.clone() as Node | undefined;
        if (copy && "anchor" in copy) delete copy.anchor;
        return copy;
      },
    });
    doc.set(KEY, paths);
    return doc.toString({ lineWidth: 0 });
  } catch {
    return undefined;
  }
}

const KEY = "not_private";
/** How far into its line a place in the text is; the mark some editors begin a file with is no column. */
const columnOf = (text: string, at: number) =>
  text.slice(text.lastIndexOf("\n", at - 1) + 1, at).replace("\uFEFF", "").length;

/** Replace just this value's bytes, preserving other keys, comments and spacing as written. */
function spliced(text: string, paths: string[]): string {
  const doc = parseDocument(text, { logLevel: "silent" });
  const value = JSON.stringify(paths); // JSON strings and arrays are YAML too.
  const node = doc.get(KEY, true);
  if (isNode(node) && node.range) {
    const [start, end] = node.range;
    const old = text.slice(start, end);
    // A list starting level with its key ("- A.md" under "not_private:") is good YAML; "[...]" must
    // be further in than the key.
    const pair =
      isMap(doc.contents) && doc.contents.items.find((i) => isPair(i) && String(i.key) === KEY);
    const key = pair && isNode(pair.key) && pair.key.range ? columnOf(text, pair.key.range[0]) : 0;
    const ownLine = text.slice(0, start).split("\n").at(-1)?.trim() === "";
    const space =
      start === end && text[start - 1] === ":"
        ? " "
        : ownLine
          ? " ".repeat(Math.max(0, key + 2 - columnOf(text, start)))
          : "";
    const after = /\r?\n$/.exec(old)?.[0] ?? (text[end] === "#" ? " " : "");
    return text.slice(0, start) + space + value + after + text.slice(end);
  }
  if (isMap(doc.contents) && doc.contents.flow && doc.contents.range) {
    const end = doc.contents.range[1] - 1;
    const last = doc.contents.items.at(-1);
    const lastNode = last?.value ?? last?.key;
    const tail = isNode(lastNode) && lastNode.range ? text.slice(lastNode.range[1], end) : "";
    const comma = last && !tail.replace(/#[^\r\n]*/g, "").includes(",") ? "," : "";
    return `${text.slice(0, end)}${comma} not_private: ${value}${text.slice(end)}`;
  }
  // Before the document end marker, if present. Comments and all other bytes remain untouched.
  const end = /^\.\.\.[ \t]*(?:#.*)?$/m.exec(text)?.index ?? text.length;
  const before = text.slice(0, end);
  // Level with the settings already there, which may all be indented.
  const first = isMap(doc.contents) ? doc.contents.items[0]?.key : undefined;
  const margin = " ".repeat(isNode(first) && first.range ? columnOf(text, first.range[0]) : 0);
  return `${before}${before && !before.endsWith("\n") ? "\n" : ""}${margin}not_private: ${value}\n${text.slice(end)}`;
}

/** Merge into the existing settings operation, so a move and its settings remain one change. */
export function notPrivateOps(
  paths: string[],
  snap: PinSnapshot,
  ops: ChangeOp[] = [],
): ChangeOp[] {
  const before = notPrivatePaths(snap);
  if (paths.length === before.length && paths.every((p, i) => p === before[i])) return ops;
  if (snap.settings.unreadable)
    throw new PlainError(
      "refused",
      `${SETTINGS_FILE} does not read as settings; fix it by hand first.`,
    );
  const at = ops.findIndex((op) => "path" in op && op.path === SETTINGS_FILE);
  const existing = ops[at];
  if (existing && existing.op !== "write" && existing.op !== "create")
    throw new Error("The settings are already being moved in this change.");
  const content = withPaths(existing ? String(existing.content) : snap.settings.text, paths);
  const op: ChangeOp =
    snap.settings.hash === null
      ? { op: "create", path: SETTINGS_FILE, content }
      : { op: "write", path: SETTINGS_FILE, content, expected: snap.settings.hash };
  return at < 0 ? [...ops, op] : ops.map((item, i) => (i === at ? op : item));
}

/** Follow notes and folders, dropping a dismissal when its note is gone or becomes private. */
export function notPrivateAfter(
  view: PinView,
  snap: PinSnapshot,
  changes: readonly { from: string; to: string | null }[],
  textOf: (oldPath: string, newPath: string) => string | null | undefined = () => undefined,
): string[] {
  const paths: string[] = [];
  for (const path of notPrivatePaths(snap)) {
    const change = changes.find((c) => path === c.from || path.startsWith(`${c.from}/`));
    if (change?.to === null) continue;
    const next = change ? remapPath(path, change.from, change.to as string) : path;
    const text = change ? textOf(path, next) : undefined;
    if (/\.md$/i.test(next) && staysPublic(view, next, path, text)) paths.push(next);
  }
  return [...new Set(paths)];
}

/**
 * Whether an answer is kept: its note is still there and public by its own words and folder.
 * Unlike a pin's side, the index is never asked: a note it does not know yet (the cache deleted and
 * being read again) keeps its answer, since its path was public when it was written, and dropping
 * it would lose what the user said (rule 1).
 */
function staysPublic(view: PinView, next: string, at: string, text: string | null | undefined) {
  if (inPrivateFolder(next)) return false;
  const words =
    text !== undefined
      ? text
      : view.texts?.has(next)
        ? (view.texts.get(next) ?? null)
        : read(view.vault, at);
  if (words === null) return false;
  return classifyNote(next, words, view.policy ?? readPolicy(view.vault)) === "public";
}

function read(vault: Vault, path: string): string | null {
  try {
    return vault.read(path);
  } catch {
    return null;
  }
}

/**
 * After a write that may have made a note private (its words put back from history, or an answer
 * written while another editor tagged it): its answer taken out of `pompom.yaml` at once, so a
 * private note's path never stays in a public file. Nothing is done while it is public or unlisted.
 */
export function forgetIfPrivate(w: VaultWriter, view: PinView, path: string, author: string) {
  for (let attempt = 0; attempt <= 3; attempt++) {
    const snap = readPinSnapshot(w, { publicOnly: true });
    const before = notPrivatePaths(snap);
    if (!before.includes(path) || staysPublic(view, path, path, undefined)) return;
    try {
      w.change({
        kind: "settings",
        author,
        reason: "Forgot the answer to the table's Private suggestion for a note now private",
        ops: notPrivateOps(
          before.filter((p) => p !== path),
          snap,
        ),
      });
      return;
    } catch (error) {
      if (!(error instanceof WriteConflict)) throw error;
    }
  }
}
