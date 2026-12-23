// Plain Markdown exports become a vault-shaped source for the shared planner. Only selected local
// files are read; app settings, external references and bundle URLs never grant access to anything.
import { lstatSync } from "node:fs";
import { basename, posix } from "node:path";
import type { ImageReference, LinkReference, Nodes } from "mdast";
import { visit } from "unist-util-visit";
import { portableName } from "../files/names.ts";
import { hidesProperties, parseNote } from "../markdown/parse.ts";
import { holdsClosingKey, outsideCode, propertiesAt } from "../markdown/properties-at.ts";
import { splitLinkValue } from "../markdown/remark-obsidian.ts";
import { sanitiseHtml } from "../render/render.ts";
import { clashKey } from "../vault/paths.ts";
import { isMap, isNode, isScalar, parseDocument, visit as visitYaml } from "../yaml-quiet.ts";
import { convertLogseq, type ImportWarning } from "./logseq.ts";
import {
  checkOutput,
  hashOf,
  type ImportRead,
  LIMITS,
  listFolder,
  readListed,
  SourceError,
  type SourceFile,
  type SourceListing,
} from "./source.ts";
import { Spool, SpoolTexts } from "./spool.ts";
import { Budget, ENTRY_LIMIT, Zip } from "./zip.ts";

const isNote = (path: string) => /\.(md|markdown)$/i.test(path);

interface Raw {
  path: string;
  size: number;
  mtimeMs: number;
  read: () => Buffer;
}

export interface MarkdownRead extends ImportRead {}

function gather(path: string, warnings: ImportWarning[]) {
  const st = lstatSync(path);
  if (st.isSymbolicLink())
    throw new SourceError("Choose the Markdown folder or archive itself, not a link.");
  const files: Raw[] = [];
  let listing: SourceListing = {
    root: path,
    files: [],
    skipped: [],
    leftOut: [],
    notDownloaded: [],
  };
  let close = () => {};
  if (st.isDirectory()) {
    listing = listFolder(path, { skipDir: (p) => /(^|\/)logseq$/.test(p), unlimited: true });
    for (const f of listing.files)
      files.push({
        ...f,
        read: () => readListed(listing, f, isNote(f.path) ? LIMITS.note : ENTRY_LIMIT),
      });
  } else {
    if (!st.isFile() || !/\.(zip|textpack)$/i.test(path))
      throw new SourceError("Choose a Markdown folder, .zip or .textpack export.");
    const zip = Zip.open(path, new Budget(Infinity, LIMITS.files));
    close = () => zip.close();
    try {
      for (const e of zip.entries) {
        if (e.refused) {
          warnings.push({ path: e.name, why: `Unsafe archive entry (${e.refused}); not read` });
          continue;
        }
        if (e.folder) continue;
        if (e.name.split("/").some((s) => s.startsWith(".") || s === "logseq")) {
          warnings.push({ path: e.name, why: "Hidden files and app settings not carried over" });
          continue;
        }
        if (e.name.split("/").length > LIMITS.depth)
          throw new SourceError("The archive's folders nest too deeply.");
        files.push({
          path: e.name,
          size: e.size,
          mtimeMs: st.mtimeMs,
          read: () => zip.read(e, isNote(e.name) ? LIMITS.note : ENTRY_LIMIT),
        });
      }
      for (const p of zip.oddNames)
        warnings.push({ path: p, why: "Archive name not UTF-8; read as best it could be" });
    } catch (error) {
      close();
      throw error;
    }
  }
  return { files, listing, close };
}

function decode(bytes: Buffer): string {
  const encoding =
    bytes[0] === 255 && bytes[1] === 254
      ? "utf-16le"
      : bytes[0] === 254 && bytes[1] === 255
        ? "utf-16be"
        : "utf-8";
  const text = new TextDecoder(encoding, { fatal: true }).decode(bytes);
  if (text.includes("\0")) throw new SourceError("Binary text");
  return text;
}

/** Whether the lines are properties themselves, a closing one among them, whatever looks like code. */
function closesAsYaml(yaml: string): boolean {
  if (!holdsClosingKey(yaml)) return false;
  // Too long to read: told by its lines alone.
  if (yaml.length > 50_000) return true;
  const doc = parseDocument(yaml);
  return doc.errors.length === 0 && isMap(doc.contents);
}

/** Keep YAML's unknown values and spelling; add canonical properties only when absent. */
function properties(path: string, text: string, warnings: ImportWarning[]): string | null {
  if (/^(\+\+\+\n|\{(?:\s*\n|[^\n]*":))/.test(text)) {
    warnings.push({
      path,
      why: "Unsupported TOML or JSON metadata; note not imported, original kept",
    });
    return null;
  }
  // Spaces after either line count, as the parser reads them: else a second block went above the
  // note's own, and its private tag read as words in the vault's copy (rule 8, 12 December 2026).
  const at = propertiesAt(text);
  // Ended by `...`, which YAML allows and the parser does not read: the copy's ends by `---`. A rule
  // further down is the words' own, and the words up to it stay words. With a property that closes a
  // note anywhere under it (not in fenced code), the note is left as written, which no reader takes
  // for public; but not when only `#` lines stand before the rule: YAML's comments, a #tag lost.
  const ended = /^---[ \t]*\n(?:([\s\S]*?)\n)??\.\.\.[ \t]*(?:\n|$)/.exec(text);
  const past = ended?.[0].length ?? 0;
  const early =
    ended !== null &&
    (at.kind !== "block" ||
      (past <= at.to &&
        (/^(?:[ \t]*(?:#[^\n]*)?\n)*$/.test(text.slice(past, at.to)) ||
          (!holdsClosingKey(outsideCode(text.slice(past))) &&
            !closesAsYaml(text.slice(past, at.to))))));
  const dots = early ? ended : null;
  const yaml = dots ? (dots[1] ?? "") : at.kind === "block" ? text.slice(at.from, at.to) : "";
  const words = dots ? dots[0].length : at.kind === "block" ? at.end : 0;
  if (/^---[ \t]*\n/.test(text) && words === 0) {
    warnings.push({ path, why: "Unclosed YAML metadata kept as written" });
    return text;
  }
  const doc = parseDocument(yaml);
  try {
    doc.toJS({ maxAliasCount: 100 });
  } catch {
    warnings.push({ path, why: "YAML metadata cannot be read safely; kept as written" });
    return text;
  }
  if (doc.errors.length || (doc.contents && !isMap(doc.contents))) {
    warnings.push({ path, why: "Invalid YAML metadata kept as written" });
    return text;
  }
  for (const [key, variants] of [
    ["created", ["created_time", "created-time", "creation-date", "date"]],
    ["modified", ["updated", "updated_time", "modified_time", "modification-date"]],
    ["tags", ["tag"]],
    ["aliases", ["alias"]],
  ] as const) {
    if (doc.has(key)) continue;
    const variant = variants.find((v) => doc.has(v));
    if (variant) {
      const value = doc.get(variant, true);
      doc.set(key, isNode(value) ? value.clone() : value);
    }
  }
  if (!doc.has("source")) doc.set("source", "markdown");
  return `---\n${doc.toString()}---\n${words ? text.slice(words) : `\n${text}`}`;
}

/** Read once for conversion, then recheck original bytes whenever the shared apply path asks. */
export function readMarkdown(path: string): MarkdownRead {
  const warnings: ImportWarning[] = [];
  const g = gather(path, warnings);
  const spool = new Spool();
  const close = g.close;
  g.close = () => {
    close();
    spool.close();
  };
  try {
    return convert(path, g, warnings, spool);
  } catch (error) {
    g.close();
    throw error;
  }
}

function convert(
  path: string,
  g: ReturnType<typeof gather>,
  warnings: ImportWarning[],
  spool: Spool,
): MarkdownRead {
  const raw = new Map<string, Raw>();
  const keys = new Set<string>();
  for (const f of g.files) {
    const key = clashKey(f.path.normalize("NFC"));
    if (keys.has(key)) {
      warnings.push({ path: f.path, why: "Duplicate source name; first kept" });
      continue;
    }
    keys.add(key);
    if (f.size > (isNote(f.path) ? LIMITS.note : ENTRY_LIMIT)) {
      warnings.push({ path: f.path, why: "Too large to import" });
      continue;
    }
    raw.set(f.path, f);
    if (/\.(html?|jex|ulyz|bear2?bk)$/i.test(f.path))
      warnings.push({
        path: f.path,
        why: "Not a Markdown export; kept as an attachment, not converted to a note",
      });
  }
  const proposed = new Map<string, string>();
  const taken = new Set<string>();
  // Non-notes claim their names first, so changing .markdown to .md cannot hide an attachment.
  for (const f of [...raw.values()].sort(
    (a, b) => Number(isNote(a.path)) - Number(isNote(b.path)),
  )) {
    const bundle =
      /^(.*\/)?text\.(?:md|markdown)$/i.test(f.path) &&
      (/\.textbundle$/i.test(posix.dirname(f.path)) ||
        (/\.(textbundle|textpack)$/i.test(path) && posix.dirname(f.path) === "."));
    if (
      /\.textbundle\/info\.json$/i.test(f.path) ||
      (/\.(textbundle|textpack)$/i.test(path) && f.path === "info.json")
    ) {
      warnings.push({
        path: f.path,
        why: "TextBundle app metadata kept inert; not used as settings or followed",
      });
      continue;
    }
    let target = f.path.replace(/\.markdown$/i, ".md");
    if (bundle) {
      const name = basename(posix.dirname(f.path) === "." ? path : posix.dirname(f.path)).replace(
        /\.(textbundle|textpack)$/i,
        "",
      );
      target = posix.join(posix.dirname(f.path), `${name}.md`);
    }
    // Generated wikilinks, including Logseq block links, need names they can represent before
    // parsing. The shared planner still handles reserved names, privacy and destination clashes.
    target = target
      .split("/")
      .map((part, i, all) => {
        if (i < all.length - 1) return portableName(part) || "Folder";
        const dot = part.lastIndexOf(".");
        return dot > 0
          ? `${portableName(part.slice(0, dot)) || "Untitled"}${part.slice(dot)}`
          : portableName(part) || "Untitled";
      })
      .join("/");
    const wanted = target;
    for (let n = 2; taken.has(clashKey(target)); n++)
      target = wanted.replace(/(\.[^./]+)$/, ` ${n}$1`);
    taken.add(clashKey(target));
    proposed.set(f.path, target);
  }
  const texts = new SpoolTexts(spool);
  const hashes = new Map<string, string>();
  const asWritten = new Set<string>();
  for (const [p, target] of proposed) {
    if (!isNote(p)) continue;
    const bytes = (raw.get(p) as Raw).read();
    let text: string;
    try {
      const read = decode(bytes);
      text = read.replace(/\r\n?/g, "\n").normalize("NFC");
      // A note an older Pompom damaged is known by how its lines end: evened out, or given
      // properties above, its private tag would be ordinary words. Copied as it is.
      if (hidesProperties(read)) {
        text = read;
        asWritten.add(target);
        warnings.push({
          path: p,
          why: "Properties among its words; note and its links kept as written",
        });
      }
    } catch {
      warnings.push({ path: p, why: "Text is not UTF-8 or BOM-marked UTF-16; not imported" });
      proposed.delete(p);
      continue;
    }
    hashes.set(p, hashOf(bytes));
    texts.set(target, text);
  }
  const before = warnings.length;
  convertLogseq(texts, warnings, asWritten);
  // It knows the notes by the names they get here; the report names them as the export does.
  const named = new Map([...proposed].map(([p, target]) => [target, p]));
  for (const w of warnings.slice(before)) w.path = named.get(w.path) ?? w.path;
  for (const [p, target] of proposed) {
    if (!isNote(p)) continue;
    if (asWritten.has(target)) continue;
    const text = properties(p, texts.get(target) as string, warnings);
    if (text === null) {
      proposed.delete(p);
      texts.delete(target);
    } else texts.set(target, text);
  }
  const byPath = new Map([...proposed.keys()].map((p) => [clashKey(p), p]));
  const byName = new Map<string, string[]>();
  for (const p of proposed.keys()) {
    const key = clashKey(posix.basename(p).replace(/\.(md|markdown)$/i, ""));
    const paths = byName.get(key) ?? [];
    paths.push(p);
    byName.set(key, paths);
  }
  const resolve = (p: string, url: string, markdown: boolean) => {
    let decoded: string;
    try {
      decoded = markdown ? decodeURIComponent(url) : url;
    } catch {
      decoded = url;
    }
    if (/^[a-z][\w+.-]*:|^[/\\]/i.test(decoded)) return undefined;
    const joined = posix.normalize(posix.join(posix.dirname(p), decoded.replace(/\\/g, "/")));
    if (joined === ".." || joined.startsWith("../")) return undefined;
    const exact = byPath.get(clashKey(markdown ? joined : decoded));
    if (exact) return proposed.get(exact);
    if (markdown) return undefined;
    const local =
      byPath.get(clashKey(`${joined}.md`)) ?? byPath.get(clashKey(`${joined}.markdown`));
    const rooted =
      byPath.get(clashKey(`${decoded}.md`)) ?? byPath.get(clashKey(`${decoded}.markdown`));
    if (rooted ?? local) return proposed.get((rooted ?? local) as string);
    const matches = (
      byName.get(clashKey(posix.basename(decoded).replace(/\.(md|markdown)$/i, ""))) ?? []
    ).filter(
      (f) => !decoded.includes("/") || f.replace(/\.(md|markdown)$/i, "").endsWith(`/${decoded}`),
    );
    if (matches.length === 1) return proposed.get(matches[0] as string);
    if (matches.length > 1)
      warnings.push({ path: p, why: `Ambiguous wikilink ${url}; kept as written`, link: url });
    return undefined;
  };
  for (const [p, target] of proposed) {
    if (!isNote(p) || asWritten.has(target)) continue;
    let text = texts.get(target) as string;
    const at = propertiesAt(text);
    if (at.kind === "block") {
      const doc = parseDocument(text.slice(at.from, at.to));
      let changed = false;
      if (!doc.errors.length && isMap(doc.contents))
        for (const pair of doc.contents.items) {
          if (isScalar(pair.key) && /^(tags?|aliases|alias|id)$/.test(String(pair.key.value)))
            continue;
          visitYaml(pair.value, (key, node) => {
            if (key === "key" || !isScalar(node) || typeof node.value !== "string") return;
            node.value = node.value.replace(
              /(!?)\[\[([^[\]\n]+)\]\]/g,
              (whole, bang: string, raw: string) => {
                const link = splitLinkValue(raw);
                const to = resolve(p, link.target, false);
                if (!to || to === link.target || to.replace(/\.md$/i, "") === link.target)
                  return whole;
                changed = true;
                const display = link.display ?? (bang ? undefined : link.target);
                return `${bang}[[${to.replace(/\.md$/i, "")}${link.anchor ? `#${link.anchor}` : ""}${display !== undefined ? `|${display}` : ""}]]`;
              },
            );
          });
        }
      if (changed) text = `---\n${doc.toString()}---\n${text.slice(at.end)}`;
    }
    const edits: { start: number; end: number; text: string }[] = [];
    const parsed = parseNote(target, text);
    const rootHint = parsed.properties["typora-root-url"];
    let imageRoot: string | undefined;
    if (typeof rootHint === "string") {
      const root = posix.normalize(posix.join(posix.dirname(p), rootHint));
      if (/^[a-z][\w+.-]*:|^[/\\]/i.test(rootHint) || root === ".." || root.startsWith("../"))
        warnings.push({ path: p, why: "Typora image root leaves the selected source; ignored" });
      else imageRoot = rootHint;
    }
    const references = new Map<string, (LinkReference | ImageReference)[]>();
    const definitions = new Set<string>();
    visit(parsed.tree, (n) => {
      if (n.type === "linkReference" || n.type === "imageReference") {
        const refs = references.get(n.identifier) ?? [];
        refs.push(n);
        references.set(n.identifier, refs);
      }
    });
    visit(parsed.tree, (node: Nodes) => {
      const start = node.position?.start.offset;
      const end = node.position?.end.offset;
      if (start === undefined || end === undefined) return;
      if (node.type === "text" && /\[%[^\]]+\]/.test(node.value))
        warnings.push({
          path: p,
          why: "iA metadata variables kept as text; global app metadata is not in the export",
        });
      if (
        node.type === "paragraph" &&
        node.children.length === 1 &&
        node.children[0]?.type === "text"
      ) {
        const value = text.slice(start, end).trim();
        if (/^[^\n]+\.(?:md|markdown|png|jpe?g|gif|webp|svg|pdf|csv|txt)$/i.test(value)) {
          const to = resolve(p, value, true);
          if (to) edits.push({ start, end, text: `![[${to.replace(/\.md$/i, "")}]]` });
          else
            warnings.push({
              path: p,
              why: `iA Content Block outside the selected source or missing: ${value}; kept as text`,
            });
        }
      }
      if (node.type === "html") {
        const { dropped } = sanitiseHtml(node.value);
        if (dropped.length)
          warnings.push({
            path: p,
            why: `HTML kept as text; not shown by the sanitiser: ${dropped.join(", ")}`,
          });
      }
      if (
        node.type !== "definition" &&
        node.type !== "link" &&
        node.type !== "image" &&
        node.type !== "wikiLink"
      )
        return;
      if (node.type === "wikiLink") {
        const to = resolve(p, node.target, false);
        if (!to || to === node.target || to.replace(/\.md$/i, "") === node.target) return;
        const value = to.replace(/\.md$/i, "");
        const display = node.display ?? (node.embed ? undefined : node.target);
        const bar = /^\s*\|/.test(text.slice(text.lastIndexOf("\n", start) + 1, start))
          ? "\\|"
          : "|";
        edits.push({
          start,
          end,
          text: `${node.embed ? "!" : ""}[[${value}${node.anchor ? `#${node.anchor}` : ""}${display !== undefined ? `${bar}${display}` : ""}]]`,
        });
        return;
      }
      const n = node;
      if (n.type === "definition") {
        if (definitions.has(n.identifier)) {
          warnings.push({
            path: p,
            why: "Repeated Markdown link definition; first used, duplicate kept as written",
          });
          return;
        }
        definitions.add(n.identifier);
      }
      const [url = "", ...anchor] = n.url.split("#");
      const address = (image: boolean) => {
        const local = !/^[a-z][\w+.-]*:|^[/\\]/i.test(url);
        const to =
          (image && imageRoot && local
            ? resolve(p, posix.join(imageRoot, url), true)
            : undefined) ?? resolve(p, url, true);
        if (!to) {
          if (url && !/^https?:|^mailto:/i.test(url))
            warnings.push({
              path: p,
              why: `Reference outside the selected source or missing: ${n.url}; never followed`,
            });
          return undefined;
        }
        return (
          posix.relative(posix.dirname(target), to).split("/").map(encodeURIComponent).join("/") +
          (anchor.length ? `#${anchor.join("#")}` : "")
        );
      };
      if (n.type === "definition") {
        // Reference links become ordinary inline links, so the shared planner sees and remaps them.
        let keep = false;
        for (const ref of references.get(n.identifier) ?? []) {
          const href = address(ref.type === "imageReference");
          if (href === undefined) {
            keep = true;
            continue;
          }
          const a = ref.position?.start.offset;
          const b = ref.position?.end.offset;
          if (a === undefined || b === undefined) continue;
          const whole = text.slice(a, b);
          const shown = ref.referenceType === "shortcut" ? whole : whole.replace(/\[[^\]]*\]$/, "");
          edits.push({
            start: a,
            end: b,
            text: `${shown}(<${href}>${n.title ? ` ${JSON.stringify(n.title)}` : ""})`,
          });
        }
        if (!keep) edits.push({ start, end, text: "" });
      } else {
        const href = address(n.type === "image");
        if (href === undefined) return;
        const after =
          n.type === "link"
            ? (n.children.at(-1)?.position?.end.offset ?? start)
            : start + text.slice(start, end).lastIndexOf("](") + 2;
        const whole = text.slice(after, end);
        const at = whole.indexOf(n.url);
        if (at >= 0) edits.push({ start: after + at, end: after + at + n.url.length, text: href });
        else
          warnings.push({
            path: p,
            why: `Link could not be rewritten safely: ${n.url}; kept as written`,
          });
      }
    });
    const merged: typeof edits = [];
    for (const e of edits.sort((a, b) => b.start - a.start || a.end - b.end)) {
      const children: typeof edits = [];
      while (merged.length && (merged.at(-1)?.start ?? text.length) < e.end) {
        const child = merged.pop() as (typeof edits)[number];
        if (child.end > e.end)
          throw new SourceError(
            `${p} has links that could not be converted safely. The source is unchanged.`,
          );
        children.push(child);
      }
      // An image reference inside a link's label keeps its original position in that label.
      // Compose its replacement before applying the outer edit, never writing overlapping spans.
      for (const child of children.sort((a, b) => b.start - a.start)) {
        const at = child.start - e.start;
        const length = child.end - child.start;
        if (e.text.slice(at, at + length) !== text.slice(child.start, child.end))
          throw new SourceError(
            `${p} has links that could not be converted safely. The source is unchanged.`,
          );
        e.text = e.text.slice(0, at) + child.text + e.text.slice(at + length);
      }
      merged.push(e);
    }
    for (const e of merged) text = text.slice(0, e.start) + e.text + text.slice(e.end);
    texts.set(target, text);
  }
  const files: SourceFile[] = [];
  const reads = new Map<string, () => Buffer>();
  const origin = new Map<string, string>();
  let ino = 0;
  for (const [p, target] of proposed) {
    const f = raw.get(p) as Raw;
    const size = spool.files.get(target)?.size;
    files.push({
      path: target,
      size: size ?? f.size,
      mtimeMs: f.mtimeMs,
      ino: ++ino,
      dev: 0,
    });
    origin.set(target, p);
    reads.set(target, () => {
      const bytes = f.read();
      if (size === undefined) return bytes;
      if (hashOf(bytes) !== hashes.get(p)) throw new SourceError(`${p} changed since the report.`);
      return spool.get(target) as Buffer;
    });
  }
  checkOutput(files, true);
  return {
    listing: { ...g.listing, files },
    origin,
    refused: warnings,
    approval: [...hashes].map(([path, text]) => ({ path, text })),
    close: g.close,
    read: (f) => {
      const read = reads.get(f.path);
      if (!read) throw new SourceError(`${f.path} is not in the source.`);
      return read();
    },
  };
}
