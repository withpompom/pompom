import { posix } from "node:path";
import { CommandError } from "../commands/registry.ts";
import { LinkResolver, type NoteNames } from "../links/resolve.ts";
import { type LinkRef, parseNote } from "../markdown/parse.ts";
import { propertiesAt, yamlIn } from "../markdown/properties-at.ts";
import { splitLinkValue } from "../markdown/remark-obsidian.ts";
import { answerOf } from "../privacy/answers.ts";
import { staysHere } from "../search/file-type.ts";
import type { SearchIndex } from "../search/store.ts";
import { pathKey } from "../vault/paths.ts";
import type { ChangeOp } from "../write/journal.ts";
import { sha256 } from "../write/records.ts";
import { savedAsUtf8 } from "../write/saved-as-utf8.ts";
import type { VaultWriter } from "../write/writer.ts";
import { isMap, isScalar, type Node, parseDocument, Scalar, visit } from "../yaml-quiet.ts";
import { folderOf } from "./names.ts";

export interface MovePlan {
  ops: ChangeOp[];
  /** Notes whose links were updated, and how many links in each. */
  updated: Array<{ path: string; links: number }>;
  /** Every file moved, from where to where, and the hash it was read with. */
  moves: Array<{ from: string; to: string; hash: string }>;
  /** The notes (not among those moved) that are rewritten, and the hash each was read with. */
  rewrites: Array<{ path: string; hash: string; links: number }>;
}

/** Characters a markdown link's address cannot carry as they are. */
const encodeUrlPath = (path: string) =>
  path.replace(
    /[ %()<>#?&[\]\\]/g,
    (c) => `%${c.charCodeAt(0).toString(16).toUpperCase().padStart(2, "0")}`,
  );

/** The property keys whose values are never links: the parser reads them as tags and aliases. */
const NOT_LINKS = new Set(["tags", "tag", "aliases", "alias"]);

/**
 * Plan moving or renaming a file so that every link keeps reaching the note it reached before.
 * Every link that could be affected is resolved twice, in the vault as it is and as it would be
 * after the move, and exactly the links that would otherwise reach somewhere else are rewritten,
 * in the shortest form that reaches the right note: links to the moved file, the moved note's own
 * relative links, and links that the new name, or the moved note's aliases, would capture from
 * another note. Links that were broken before are left as written. If any link that needs
 * rewriting cannot be rewritten safely, nothing is planned.
 */
export function planMove(
  index: SearchIndex,
  writer: VaultWriter,
  from: string,
  to: string,
): MovePlan {
  return planMoves(index, writer, [{ from, to }]);
}

/**
 * The same for several files at once, as one plan: the whole old-to-new mapping is worked out
 * first and every link is resolved against the vault as it will be after all of them have moved,
 * and each note's rewrites are combined into one write. A folder change is planned this way.
 */
export function planMoves(
  index: SearchIndex,
  writer: VaultWriter,
  moves: Array<{ from: string; to: string }>,
): MovePlan {
  const map = new Map<string, string>();
  const bytesOf = new Map<string, Buffer>();
  for (const { from, to } of moves) {
    const fromBytes = writer.read(from);
    if (!fromBytes) throw new CommandError("not_found", `${from} is not there.`);
    if (from === to) throw new CommandError("usage", "That is already its name.");
    if (pathKey(from) !== pathKey(to)) {
      let taken: boolean;
      try {
        taken = writer.hashOf(to) !== null;
      } catch {
        taken = true; // a file is there under another spelling, or in the way
      }
      if (taken) throw new CommandError("refused", `${to} already exists.`);
    }
    map.set(from, to);
    bytesOf.set(from, fromBytes);
  }
  const isNoteAt = (p: string) => /\.md$/i.test(p);

  const { files, notes } = index.nameData();
  const known = new Set(files);
  for (const from of map.keys()) if (!known.has(from)) files.push(from);
  const byPath = new Map(notes.map((n) => [n.path, n]));
  for (const from of map.keys()) {
    if (isNoteAt(from) && !byPath.has(from)) {
      const p = parseNote(from, (bytesOf.get(from) as Buffer).toString("utf8"));
      const names = { path: from, aliases: p.aliases, headings: p.headings, blockIds: p.blockIds };
      notes.push(names);
      byPath.set(from, names);
    }
  }
  const before = new LinkResolver(files, notes);
  // Once each: a file moved to a path the index still lists (a rename back before the index has
  // caught up with the first) would otherwise count twice, and a cite to it look like a clash.
  const afterFiles = [...new Set(files.filter((f) => !map.has(f)).concat([...map.values()]))];
  const after = new LinkResolver(
    afterFiles,
    notes.map((n): NoteNames => (map.has(n.path) ? { ...n, path: map.get(n.path) as string } : n)),
  );

  // Links whose target could change: by an old name, a new name, or an alias of a moved note.
  const keys = new Set<string>();
  for (const [from, to] of map) {
    keys.add(LinkResolver.keyOf(from));
    keys.add(LinkResolver.keyOf(to));
    for (const a of byPath.get(from)?.aliases ?? []) keys.add(a.normalize("NFC").toLowerCase());
  }
  const candidates = new Set(index.linkSourcesMany([...keys], [...map.keys()]));

  /**
   * A saved answer's cite means the file at exactly its written path from the vault's root
   * (docs/answer-privacy-plan.md, section 2): it is rewritten exactly when that file moves, to the
   * new full path, never when the resolver would merely pick another file, and never to a
   * namesake. A cite that names no single file, or whose new path no link can hold, is left as
   * written, so the answer counts as unknown until it is written again: that fails closed.
   */
  // Each list keyed by `pathKey` once, and only when a cite is met, so a cite costs two lookups
  // rather than a pass over every file (Codex #10, 13 November 2026).
  const keyed = (list: string[]) => {
    let byKey: Map<string, string[]> | undefined;
    return (target: string) => {
      if (!byKey) {
        byKey = new Map();
        for (const f of list) {
          const fk = pathKey(f);
          const at = byKey.get(fk);
          if (at) at.push(f);
          else byKey.set(fk, [f]);
        }
      }
      const k = pathKey(target);
      const kMd = pathKey(`${target}.md`);
      const out = [...(byKey.get(k) ?? [])];
      if (kMd !== k) out.push(...(byKey.get(kMd) ?? []));
      return out;
    };
  };
  const exactlyBefore = keyed(files);
  const exactlyAfter = keyed(afterFiles);
  const citeRewrite = (target: string): string | undefined => {
    const was = exactlyBefore(target);
    if (was.length !== 1) return undefined;
    const moved = map.get(was[0] as string);
    if (moved === undefined) return undefined;
    // A picture or PDF renamed as a note, or the other way: the cite stays as written, broken, so
    // the answer made from it stays here (Codex, 14 December 2026).
    if (staysHere(was[0] as string) !== staysHere(moved)) return undefined;
    // A note named as a PDF or picture ("Report.pdf.md") keeps its `.md`, as `citesFor` writes it.
    const short = moved.replace(/\.md$/i, "");
    for (const next of staysHere(short) && short !== moved ? [moved] : [short, moved]) {
      if (next === "" || /[[\]|#^\n\r]/.test(next) || !readsBack(`[[${next}]]`, next)) continue;
      if (exactlyAfter(next).length !== 1) continue;
      return next === target ? undefined : next;
    }
    return undefined;
  };
  for (const from of map.keys()) if (isNoteAt(from)) candidates.add(from);

  const ops: ChangeOp[] = [];
  const updated: MovePlan["updated"] = [];
  const rewrites: MovePlan["rewrites"] = [];
  const failures: string[] = [];
  const ownTexts = new Map<string, string>();

  for (const path of [...candidates].sort()) {
    const bytes = bytesOf.get(path) ?? writer.read(path);
    if (!bytes) continue;
    const text = bytes.toString("utf8");
    const where = map.get(path) ?? path;
    const parsed = parseNote(path, text);
    const isAnswer = answerOf(parsed) !== null;
    // A cite whose file went from under it stays as written, broken, whatever now holds its path
    // (Codex recheck 3, 15 November 2026).
    const broken = isAnswer ? index.brokenCites(path) : new Set<string>();
    // An answer the index has not read as it is now (moved or changed outside Pompom, not yet
    // seen) has no known broken cites, and moving it would lose the marks its old row holds:
    // nothing is moved until Pompom has read it (Codex rechecks 4 and 5, 15 November 2026).
    const facts = isAnswer ? index.answerFacts(path) : undefined;
    if (isAnswer && !(facts?.answer === true && facts.hash === sha256(bytes))) {
      failures.push(`${path}, an answer Pompom is still reading (try again in a moment)`);
      continue;
    }
    /** The target that keeps a link reaching what it reached, or undefined if it already does. */
    const rewrite = (target: string, markdown: boolean): string | null | undefined => {
      const was = before.resolveTarget(target, path, markdown).to;
      const want = was === null ? null : (map.get(was) ?? was);
      if (want === null) return undefined; // broken before: left as it is
      if (after.resolveTarget(target, where, markdown).to === want) return undefined;
      return (
        (markdown ? markdownTarget(after, want, where, target) : wikiTarget(after, want, where)) ??
        null
      );
    };

    /** A property's link: an answer's cites by their exact paths, every other by `rewrite`. */
    const rewriteIn = (key: string | undefined, target: string) =>
      isAnswer && key === "cites"
        ? broken.has(pathKey(target))
          ? undefined
          : citeRewrite(target)
        : rewrite(target, false);

    const offsets = offsetMap(text);
    const edits: Array<{ start: number; end: number; text: string }> = [];
    let count = 0;
    for (const link of parsed.links) {
      if (link.source === "property") continue;
      const better = rewrite(link.target, link.source === "markdown");
      if (better === undefined) continue;
      const span = better === null || !offsets ? undefined : targetSpan(offsets.parsed, link);
      if (better === null || !span || !offsets) {
        failures.push(`${path}, line ${link.line}`);
        continue;
      }
      edits.push({
        start: offsets.original(span.start),
        end: offsets.original(span.end),
        text: better,
      });
      count++;
    }

    // The parser's own count of property links that need rewriting must match what the YAML
    // rewrite found, or a link was missed (a shared YAML value, an odd line ending): refuse.
    const needed = parsed.links.filter(
      (l) => l.source === "property" && rewriteIn(l.key, l.target) !== undefined,
    ).length;
    const props = needed === 0 ? { edits: [], count: 0 } : propertyEdits(text, rewriteIn);
    if (props === null || props.count !== needed) failures.push(`${path}, its properties`);
    else {
      edits.push(...props.edits);
      count += props.count;
    }

    if (count === 0) continue;
    if (!savedAsUtf8(bytes)) {
      failures.push(
        `${path}, whose text is not saved as UTF-8 (save it so in the app that made it)`,
      );
      continue;
    }
    edits.sort((a, b) => b.start - a.start);
    if (edits.some((e, i) => i > 0 && e.end > (edits[i - 1] as { start: number }).start)) {
      failures.push(`${path}, links inside links`);
      continue;
    }
    let next = text;
    for (const e of edits) next = next.slice(0, e.start) + e.text + next.slice(e.end);
    if (map.has(path)) ownTexts.set(path, next);
    else {
      ops.push({ op: "write", path, content: next, expected: sha256(bytes) });
      rewrites.push({ path, hash: sha256(bytes), links: count });
    }
    updated.push({ path, links: count });
  }

  if (failures.length > 0)
    throw new CommandError(
      "refused",
      `Some links could not be updated safely, so nothing was moved: ${failures.slice(0, 5).join("; ")}${failures.length > 5 ? ` and ${failures.length - 5} more` : ""}.`,
    );

  const own: ChangeOp[] = [];
  const planned: MovePlan["moves"] = [];
  for (const [from, to] of map) {
    const expected = sha256(bytesOf.get(from) as Buffer);
    planned.push({ from, to, hash: expected });
    const ownText = ownTexts.get(from);
    // A change of case alone never changes how the note's own links resolve: same folder, and
    // names are matched without regard to case.
    if (pathKey(from) === pathKey(to) && ownText !== undefined)
      throw new CommandError(
        "refused",
        "The note's own links would change; rename it in two steps.",
      );
    if (ownText === undefined) own.push({ op: "move", from, to, expected });
    else
      own.push(
        { op: "create", path: to, content: ownText },
        { op: "delete", path: from, expected },
      );
  }
  return { ops: [...own, ...ops], updated, moves: planned, rewrites };
}

/** Whether a link written this way parses back to exactly this target. */
export function readsBack(link: string, target: string): boolean {
  return parseNote("check.md", link).links[0]?.target === target;
}

/**
 * The text as the parser saw it, and a way back to the original's offsets. The parser turns
 * Windows line endings into `\n`, which is mapped back here. Text not in composed Unicode form
 * cannot be mapped safely, so its links are not rewritten and the move is refused.
 */
export function offsetMap(
  text: string,
): { parsed: string; original: (i: number) => number } | undefined {
  if (text.normalize("NFC") !== text) return undefined;
  if (!text.includes("\r")) return { parsed: text, original: (i) => i };
  const back: number[] = [];
  let parsed = "";
  for (let i = 0; i < text.length; i++) {
    back.push(i);
    if (text[i] === "\r") {
      parsed += "\n";
      if (text[i + 1] === "\n") i++;
    } else parsed += text[i];
  }
  back.push(text.length);
  return { parsed, original: (i) => back[i] as number };
}

/** The shortest wikilink target that reaches `want` from `where`: its name, then its full path. */
export function wikiTarget(after: LinkResolver, want: string, where: string): string | undefined {
  const isNote = /\.md$/i.test(want);
  const name = want.slice(want.lastIndexOf("/") + 1);
  for (const c of [
    isNote ? name.replace(/\.md$/i, "") : name,
    isNote ? want.replace(/\.md$/i, "") : want,
  ])
    if (after.resolveTarget(c, where, false).to === want && readsBack(`[[${c}]]`, c)) return c;
  return undefined;
}

/** A markdown link address that reaches `want`, relative if the old one was, or from the vault root. */
export function markdownTarget(
  after: LinkResolver,
  want: string,
  where: string,
  old: string,
): string | undefined {
  let rel = posix.relative(folderOf(where) || ".", want);
  if (!rel.startsWith("../")) rel = `./${rel}`;
  const forms = old.startsWith("./") || old.startsWith("../") ? [rel, want] : [want, rel];
  for (const f of forms) {
    const c = encodeUrlPath(f);
    if (after.resolveTarget(c, where, true).to === want && readsBack(`[x](${c})`, c)) return c;
  }
  return undefined;
}

/**
 * Where a link's target is in the parsed text, so only the target changes and everything else in
 * the link, its heading, display text, size or title, stays exactly as written.
 */
export function targetSpan(
  text: string,
  link: LinkRef,
): { start: number; end: number } | undefined {
  if (link.start === undefined || link.end === undefined) return undefined;
  if (link.source === "body") {
    const span = text.slice(link.start, link.end);
    let i = span.indexOf("[[");
    if (i === -1) return undefined;
    i += 2;
    while (span[i] === " ") i++;
    if (!span.startsWith(link.target, i)) return undefined;
    return { start: link.start + i, end: link.start + i + link.target.length };
  }
  // A markdown link: the address follows the first `](` after the link's own text.
  const from = link.destFrom ?? link.start;
  const j = text.indexOf("](", from);
  if (j === -1 || j >= link.end) return undefined;
  let k = j + 2;
  while (text[k] === " " || text[k] === "\n") k++;
  if (text[k] === "<") k++;
  if (!text.startsWith(link.target, k) || k + link.target.length > link.end) return undefined;
  return { start: k, end: k + link.target.length };
}

/**
 * Rewrite wikilinks in the note's properties, one value at a time. Each value that holds a link to
 * rewrite is replaced whole, written again in its own quoting, so YAML stays valid and comments,
 * tags and aliases are never touched. Returns null if a value cannot be rewritten safely.
 */
function propertyEdits(
  text: string,
  rewrite: (key: string, target: string) => string | null | undefined,
): { edits: Array<{ start: number; end: number; text: string }>; count: number } | null {
  const at = propertiesAt(text);
  if (at.kind !== "block") return { edits: [], count: 0 };
  const base = at.from;
  const doc = parseDocument(yamlIn(text, at), { keepSourceTokens: true });
  // An empty block holds no link.
  if (doc.errors.length === 0 && doc.contents === null) return { edits: [], count: 0 };
  if (doc.errors.length > 0 || !isMap(doc.contents)) return null;
  // A value shared through a YAML anchor would change everywhere it is used: never guessed.
  let shared = false;
  visit(doc, {
    Alias() {
      shared = true;
      return visit.BREAK;
    },
  });
  if (shared) return null;
  const edits: Array<{ start: number; end: number; text: string }> = [];
  let count = 0;
  let unsafe = false;
  for (const pair of doc.contents.items) {
    const key = isScalar(pair.key) ? String(pair.key.value) : "";
    if (NOT_LINKS.has(key) || !pair.value) continue;
    visit(pair.value as Node, {
      Scalar(at, node) {
        // Keys of nested mappings are names, not links: only values are rewritten.
        if (at === "key") return;
        if (typeof node.value !== "string" || !node.range) return;
        let changed = 0;
        const value = node.value.replace(
          /(!?)\[\[([^[\]\n]+)\]\]/g,
          (whole: string, bang: string, raw: string) => {
            const { target } = splitLinkValue(raw);
            const better = rewrite(key, target);
            if (better === undefined) return whole;
            if (better === null) {
              unsafe = true;
              return whole;
            }
            const at = raw.indexOf(target);
            changed++;
            return `${bang}[[${raw.slice(0, at)}${better}${raw.slice(at + target.length)}]]`;
          },
        );
        if (changed === 0) return;
        const written = writeScalar(value, node.type);
        if (written === undefined) {
          unsafe = true;
          return;
        }
        edits.push({ start: base + node.range[0], end: base + node.range[1], text: written });
        count += changed;
      },
    });
  }
  return unsafe ? null : { edits, count };
}

/** A string written as a YAML scalar in the given style, or undefined if that style cannot hold it. */
function writeScalar(value: string, type: Scalar["type"]): string | undefined {
  if (type === Scalar.QUOTE_SINGLE)
    return value.includes("\n") ? undefined : `'${value.replaceAll("'", "''")}'`;
  if (type === Scalar.QUOTE_DOUBLE) return JSON.stringify(value);
  if (type === Scalar.PLAIN) {
    // A plain value stays plain only if it reads back the same; otherwise it is double-quoted.
    const back = parseDocument(`x: ${value}`).toJS() as { x?: unknown } | null;
    return back?.x === value && !value.includes("\n") ? value : JSON.stringify(value);
  }
  return undefined; // block scalars are left alone: refused rather than rewritten
}
