// A note's aliases, edited in place: only its `aliases` property changes, the rest of the note
// stays as written. Obsidian's format: `aliases:` as a list, or `alias:` with one name, which is
// turned into the list when it changes. Properties that do not read, or that share values through
// YAML anchors, are never guessed at.

import { CommandError } from "../commands/registry.ts";
import {
  propertiesAt,
  topEnding,
  UNCLOSED,
  withoutBlock,
  yamlIn,
} from "../markdown/properties-at.ts";
import { isMap, isScalar, isSeq, parseDocument, visit } from "../yaml-quiet.ts";

/** One alias, as it may be written: one line, no characters that would break a link to it. */
export function checkAlias(alias: string): string {
  const a = alias.normalize("NFC").replace(/\s+/g, " ").trim();
  if (!a) throw new CommandError("usage", "An alias needs at least one character.");
  if (a.length > 200) throw new CommandError("usage", "That alias is too long.");
  if (/[[\]|#^\\/:]/.test(a))
    throw new CommandError("usage", "An alias cannot contain [ ] | # ^ \\ / or :.");
  return a;
}

const same = (a: string, b: string) =>
  a.normalize("NFC").toLowerCase() === b.normalize("NFC").toLowerCase();

/** The note's text with an alias added or removed, and its aliases afterwards. */
export function editAliases(
  text: string,
  change: { add: string } | { remove: string },
): { text: string; aliases: string[] } {
  const at = propertiesAt(text);
  const eol = topEnding(text);
  if (at.kind === "open" && "add" in change) throw new CommandError("refused", UNCLOSED);
  if (at.kind !== "block") {
    if ("remove" in change) return { text, aliases: [] };
    const a = checkAlias(change.add);
    const block = ["---", "aliases:", `  - ${JSON.stringify(a)}`, "---", ""].join(eol);
    return {
      text: `${text.slice(0, at.start)}${block}${eol}${text.slice(at.start)}`,
      aliases: [a],
    };
  }
  const doc = parseDocument(yamlIn(text, at).replace(/\r?\n$/, ""));
  if (doc.errors.length > 0 || (doc.contents !== null && !isMap(doc.contents)))
    throw new CommandError("refused", "The note's properties do not read; fix them by hand first.");
  let shared = false;
  visit(doc, {
    Alias() {
      shared = true;
      return visit.BREAK;
    },
  });
  if (shared)
    throw new CommandError("refused", "The note's properties share values; edit them by hand.");
  // What the note has now, under `aliases` or `alias`.
  const key = doc.has("aliases") ? "aliases" : doc.has("alias") ? "alias" : "aliases";
  const node = doc.get(key, true);
  let current: string[] = [];
  if (node === undefined || node === null) current = [];
  else if (isSeq(node))
    current = node.items.map((i) => (isScalar(i) ? String(i.value ?? "") : "")).filter(Boolean);
  else if (isScalar(node) && typeof node.value === "string") current = [node.value];
  else if (isScalar(node) && node.value === null) current = [];
  else
    throw new CommandError(
      "refused",
      "The note's aliases are not a list of names; fix them by hand.",
    );
  let next: string[];
  if ("add" in change) {
    const a = checkAlias(change.add);
    next = current.some((c) => same(c, a)) ? current : [...current, a];
  } else next = current.filter((c) => !same(c, change.remove));
  if (next.length === current.length && next.every((n, i) => n === current[i]))
    return { text, aliases: current };
  if (key === "alias") doc.delete("alias");
  if (next.length === 0) doc.delete("aliases");
  else doc.set("aliases", doc.createNode(next));
  const body = doc
    .toString()
    .replace(/\r?\n$/, "")
    .replace(/\r?\n/g, eol);
  const empty = body.trim() === "" || body.trim() === "{}";
  return {
    text: empty
      ? withoutBlock(text, at)
      : `${text.slice(0, at.from)}${body}${eol}${text.slice(at.to)}`,
    aliases: next,
  };
}
