// ENEX exports become the same vault-shaped source as Notion: all names and identities allocated
// before links are converted, then the shared planner, safe writer and undo do the rest.
import { createHash, randomBytes } from "node:crypto";
import { lstatSync, realpathSync, type Stats } from "node:fs";
import { basename, dirname, join, sep } from "node:path";
import type { Element, Root, RootContent } from "hast";
import { clashKey } from "../vault/paths.ts";
import { enexNotes } from "./enex.ts";
import { codeFence, markdownTable, sanitiseImportHtml } from "./html.ts";
import { shortName } from "./names.ts";
import {
  checkOutput,
  hashOf,
  type ImportRead,
  LIMITS,
  listedChunks,
  listFolder,
  SourceError,
  type SourceFile,
  type SourceListing,
} from "./source.ts";
import { Spool } from "./spool.ts";
import { children, escapeHtml, field, parseXml, value, type Xml, xmlText } from "./xml.ts";
import { Budget, badName, Zip } from "./zip.ts";

interface Warning {
  path: string;
  why: string;
}
export interface EvernoteRead extends ImportRead {
  unresolved: { note: string; link: string }[];
}

const component = (text: string) => shortName(text, 150) || "Untitled";
const literal = (s: string) =>
  s
    .replace(/([\\`*_[\]<>#!|~])/g, "\\$1")
    .replace(/^(\s*\d+)\./gm, "$1\\.")
    .replace(/^(\s*)([-+>]) /gm, "$1\\$2 ");
const fenced = (s: string) => {
  const fence = codeFence(s, 3);
  return `\n\n${fence}text\n${s}\n${fence}\n\n`;
};
const GUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi;
const guid = (s: string) =>
  /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(s) ? s.toLowerCase() : "";
const internal = (href: string) =>
  /^evernote:/i.test(href) || /^https?:\/\/(?:www\.)?evernote\.com\//i.test(href);
function date(s: string): string | undefined {
  if (!s) return undefined;
  const m = /^(\d{4})(\d\d)(\d\d)T(\d\d)(\d\d)(\d\d)Z$/.exec(s);
  if (!m) return undefined;
  const iso = `${m[1]}-${m[2]}-${m[3]}T${m[4]}:${m[5]}:${m[6]}.000Z`;
  const d = new Date(iso);
  return Number.isFinite(d.getTime()) && d.toISOString() === iso ? iso : undefined;
}

/** Only selected, local regular files; no HTML parser or XML declaration can read another file. */
export function readEvernote(path: string): EvernoteRead {
  const output = new Spool();
  const scratch = new Spool();
  try {
    return convert(path, output, scratch);
  } catch (error) {
    output.close();
    scratch.close();
    throw error;
  }
}

function convert(path: string, output: Spool, scratch: Spool): EvernoteRead {
  const refused: Warning[] = [];
  const unresolved: EvernoteRead["unresolved"] = [];
  const origins = new Map<string, string>();
  const taken = new Set<string>();
  const fingerprints: string[] = [];
  const checks: (() => void)[] = [];
  const claim = (p: string) => {
    let result = p;
    const dot = p.lastIndexOf(".");
    for (let n = 2; taken.has(clashKey(result)); n++)
      result = `${p.slice(0, dot)} ${n}${p.slice(dot)}`;
    taken.add(clashKey(result));
    return result;
  };
  const add = (p: string, bytes: Buffer, origin: string) => {
    if (output.size >= LIMITS.files)
      throw new SourceError("The Evernote export holds too many notes and resources.");
    output.set(p, bytes);
    origins.set(p, origin);
  };
  const warn = (path: string, why: string) => refused.push({ path, why });
  const st = lstatSync(path);
  if (st.isSymbolicLink()) throw new SourceError("Choose the export itself, never a link.");
  if (sep !== "\\" && st.size > 0 && st.isFile() && st.blocks === 0)
    throw new SourceError("Download the Evernote export first, then import it.");
  path = realpathSync(path);
  const listing: SourceListing = st.isDirectory()
    ? listFolder(path, { unlimited: true })
    : {
        root: realpathSync(dirname(path)),
        files: [
          { path: basename(path), size: st.size, mtimeMs: st.mtimeMs, ino: st.ino, dev: st.dev },
        ],
        skipped: [],
        notDownloaded: [],
        leftOut: [],
      };
  const notes: {
    key: string;
    path: string;
    origin: string;
    encrypted: boolean;
    budget: { left: number };
  }[] = [];
  const parts: { name: string; chunks: () => Iterable<Buffer> }[] = [];
  const signature = (s: Stats) => `${s.ino}:${s.dev}:${s.size}:${s.mtimeMs}:${s.ctimeMs}`;
  for (const file of listing.files) {
    if (!/\.(enex|zip)$/i.test(file.path)) {
      warn(file.path, "not an ENEX export; left out");
      continue;
    }
    const full = join(listing.root, file.path);
    if (realpathSync(full) !== full) throw new SourceError("An export is reached through a link.");
    const before = lstatSync(full);
    checks.push(() => {
      if (realpathSync(full) !== full || signature(lstatSync(full)) !== signature(before))
        throw new SourceError("The Evernote source changed since it was read.");
    });
    if (/\.zip$/i.test(file.path)) {
      const fingerprint = createHash("sha256");
      for (const bytes of listedChunks(listing, file)) fingerprint.update(bytes);
      fingerprints.push(`${file.path}:${fingerprint.digest("hex")}`);
      const zip = Zip.open(full, new Budget(Infinity, LIMITS.files));
      try {
        for (const entry of zip.entries) {
          if (entry.refused)
            warn(`${file.path}/${entry.name}`, `unsafe zip entry (${entry.refused}); left out`);
          else if (!entry.folder && /\.enex$/i.test(entry.name)) {
            const target = join(scratch.root, `export-${parts.length}`);
            zip.extract(entry, target);
            const st = lstatSync(target);
            const source = { ...listing, root: scratch.root };
            const f = {
              path: basename(target),
              size: st.size,
              mtimeMs: st.mtimeMs,
              ino: st.ino,
              dev: st.dev,
            };
            parts.push({
              name: `${file.path}/${entry.name}`,
              chunks: () => listedChunks(source, f),
            });
          } else if (!entry.folder) warn(entry.name, "not an ENEX export; left out");
        }
      } finally {
        zip.close();
      }
    } else parts.push({ name: file.path, chunks: () => listedChunks(listing, file) });
  }
  if (!parts.length)
    throw new SourceError("Choose an Evernote .enex file, a folder holding them, or their .zip.");
  const identities = new Map<string, string | null>();
  for (const part of parts) {
    const fingerprint = createHash("sha256");
    function* chunks() {
      for (const bytes of part.chunks()) {
        fingerprint.update(bytes);
        yield bytes;
      }
    }
    let i = 0;
    for (const { xml: note, attrs, budget } of enexNotes(chunks(), scratch)) {
      const notebook = attrs.notebook || basename(part.name).replace(/\.enex$/i, "");
      const stack = attrs.stack || "";
      if (!i && !attrs.notebook)
        warn(
          part.name,
          "notebook folder inferred from the export filename; stack metadata absent unless supplied",
        );
      const origin = `${part.name}#note-${++i}`;
      const attributes = children(note, "note-attributes")[0];
      const book =
        (attributes && field(attributes, "notebook")) || field(note, "notebook") || notebook;
      const group = (attributes && field(attributes, "stack")) || field(note, "stack") || stack;
      for (const folder of [book, group])
        if (folder && (badName(folder) || /[/\\]/.test(folder)))
          throw new SourceError(`${origin} has an unsafe notebook or stack folder.`);
      const enml = field(note, "content") || "<en-note/>";
      if (Buffer.byteLength(enml) > LIMITS.note)
        throw new SourceError(`${origin} is too large to convert.`);
      const encrypted = /<en-crypt[\s/>]/.test(enml);
      const folder = [encrypted ? "Private" : "", group && component(group), component(book)]
        .filter(Boolean)
        .join("/");
      const target = claim(`${folder}/${component(field(note, "title") || "Untitled")}.md`);
      const key = `note-${notes.length}`;
      scratch.set(key, Buffer.from(JSON.stringify(note)));
      notes.push({ key, path: target, origin, encrypted, budget });
      if (notes.length > LIMITS.files)
        throw new SourceError("The Evernote export holds too many notes.");
      const id = guid(field(note, "guid"));
      if (id) identities.set(id, identities.has(id) ? null : target);
    }
    fingerprints.push(`${part.name}:${fingerprint.digest("hex")}`);
  }
  for (const meta of notes) {
    const xml = JSON.parse((scratch.get(meta.key) as Buffer).toString()) as Xml;
    const content = parseXml(field(xml, "content") || "<en-note/>", true, meta.budget);
    if (content.name !== "en-note") throw new SourceError(`${meta.origin} has no ENML note.`);
    const note = { ...meta, xml, content };
    const resources = new Map<string, { path: string; image: boolean } | null>();
    for (const [i, resource] of children(note.xml, "resource").entries()) {
      const origin = `${note.origin}/resource-${i + 1}`;
      const data = children(resource, "data")[0];
      const encoded = data ? value(data).replace(/\s/g, "") : "";
      if (encoded.length > Math.ceil(LIMITS.attachment / 3) * 4)
        throw new SourceError(`${origin} is too large.`);
      if (
        data?.attrs.encoding !== "base64" ||
        (!scratch.has(encoded) &&
          !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(encoded)) ||
        !encoded
      ) {
        warn(origin, "invalid base64 resource; left out");
        continue;
      }
      const bytes = scratch.get(encoded) ?? Buffer.from(encoded, "base64");
      if (bytes.length > LIMITS.attachment) throw new SourceError(`${origin} is too large.`);
      const md5 = createHash("md5").update(bytes).digest("hex");
      const mime = field(resource, "mime").toLowerCase();
      const attributes = children(resource, "resource-attributes")[0];
      const supplied = attributes ? field(attributes, "file-name") : "";
      if (supplied && (badName(supplied) || /[/\\]/.test(supplied))) {
        warn(origin, "unsafe resource name; left out");
        continue;
      }
      const extensions: Record<string, string> = {
        "image/png": ".png",
        "image/jpeg": ".jpg",
        "image/gif": ".gif",
        "image/webp": ".webp",
        "application/pdf": ".pdf",
        "audio/mpeg": ".mp3",
        "text/plain": ".txt",
      };
      const original = supplied || `${md5}${extensions[mime] ?? ".bin"}`;
      const ext = /\.[a-z0-9]{1,10}$/i.exec(original)?.[0] ?? "";
      let filename = component(ext ? original.slice(0, -ext.length) : original) + ext;
      const image = /^image\/(png|jpeg|gif|webp)$/.test(mime);
      if (image && !/\.(png|jpe?g|gif|webp)$/i.test(filename)) filename += extensions[mime];
      // Resource data cannot become a note or an active vault setting, regardless of its filename.
      const inert = /\.(?:md|markdown|html?|svg|ya?ml)$/i.test(filename)
        ? `${filename}.bin`
        : filename;
      const target = claim(`${note.path.slice(0, -3)} files/${inert}`);
      add(target, bytes, `${origin}${supplied ? `/${supplied}` : ""}`);
      const prior = resources.get(md5);
      if (prior && !output.get(prior.path)?.equals(bytes)) resources.set(md5, null);
      else if (!resources.has(md5)) resources.set(md5, { path: target, image });
      if (resources.get(md5) === null)
        warn(origin, "resources share an MD5 but differ in bytes; references left unresolved");
    }
    const slots = new Map<string, string>();
    const prefix = `POMPOMENEX${randomBytes(16).toString("hex")}SLOT`;
    const slot = (text: string) => {
      const key = `${prefix}${slots.size}END`;
      slots.set(key, text);
      return key;
    };
    const html = (node: Xml | string): string => {
      if (typeof node === "string") return escapeHtml(node);
      if (node.name === "en-note") return node.children.map(html).join("");
      if (node.name === "pre") return slot(fenced(value(node)));
      if (node.name === "code") {
        const s = value(node);
        const fence = codeFence(s, 1);
        return slot(`${fence} ${s} ${fence}`);
      }
      if (node.name === "en-todo") return slot(node.attrs.checked === "true" ? "- [x] " : "- [ ] ");
      if (node.name === "en-media") {
        const resource = resources.get((node.attrs.hash ?? "").toLowerCase());
        if (!resource) {
          warn(note.origin, "missing or ambiguous resource; placeholder kept");
          return slot("[Missing Evernote resource]");
        }
        const width =
          /^\d{1,4}$/.test(node.attrs.width ?? "") && Number(node.attrs.width) > 0
            ? `|${node.attrs.width}`
            : "";
        return slot(resource.image ? `![[${resource.path}${width}]]` : `[[${resource.path}]]`);
      }
      if (node.name === "en-crypt")
        return slot(fenced(`Encrypted Evernote text (not decrypted)\n${xmlText(node)}`));
      if (node.name.startsWith("en-")) {
        warn(note.origin, "unsupported Evernote Task or ENML element; kept as plain XML");
        return slot(fenced(xmlText(node)));
      }
      if (node.name === "a" && internal(node.attrs.href ?? "")) {
        const href = node.attrs.href as string;
        const ids = [...new Set((href.match(GUID) ?? []).map((s) => s.toLowerCase()))];
        const target = ids.length === 1 ? identities.get(ids[0] as string) : undefined;
        const label = value(node).replace(/\n/g, " ");
        if (target) return slot(`[[${target.slice(0, -3)}|${label.replace(/[|[\]]/g, "")}]]`);
        unresolved.push({ note: note.path, link: href });
        return slot(
          `[${literal(label)}](<${href.replace(/[<>\s]/g, (c) => encodeURIComponent(c))}>)`,
        );
      }
      const attrs = Object.entries(node.attrs)
        .map(([k, v]) => ` ${k}="${escapeHtml(v)}"`)
        .join("");
      return `<${node.name}${attrs}>${node.children.map(html).join("")}</${node.name}>`;
    };
    const safe = sanitiseImportHtml(html(note.content));
    if (safe.dropped.length) warn(note.origin, `HTML sanitised: ${safe.dropped.join(", ")}`);
    let body = markdown(safe.tree)
      .trim()
      .replace(/\n{3,}/g, "\n\n");
    body = body.replace(
      new RegExp(`^(\\s*)- (${prefix}\\d+END)`, "gm"),
      (whole, indent: string, key: string) =>
        slots.get(key)?.startsWith("- [") ? `${indent}${key}` : whole,
    );
    body = body.replace(new RegExp(`\\n*(${prefix}\\d+END)\\n*`, "g"), (whole, key: string) =>
      slots.get(key)?.startsWith("\n\n") ? key : whole,
    );
    body = body
      .split("\n")
      .map((line) =>
        line.replace(new RegExp(`${prefix}\\d+END`, "g"), (key) => {
          const replacement = slots.get(key) ?? key;
          return line.startsWith("|")
            ? replacement.replace(/\|/g, "\\|").replace(/\n/g, " ")
            : replacement;
        }),
      )
      .join("\n")
      .trim();
    const known = new Set([
      "title",
      "content",
      "created",
      "updated",
      "tag",
      "note-attributes",
      "resource",
      "guid",
      "notebook",
      "stack",
    ]);
    const extra = note.xml.children.filter(
      (c): c is Xml => typeof c !== "string" && !known.has(c.name),
    );
    if (extra.length) {
      body += fenced(extra.map(xmlText).join("\n"));
      warn(note.origin, "unsupported Evernote note or Task metadata; kept as plain XML");
    }
    const props: Record<string, unknown> = {};
    for (const [key, source] of [
      ["created", "created"],
      ["modified", "updated"],
    ]) {
      const raw = field(note.xml, source as string);
      if (raw) {
        props[key as string] = date(raw) ?? raw;
        if (!date(raw)) warn(note.origin, `unrecognised ${source} time; kept as written`);
      }
    }
    props.tags = children(note.xml, "tag").map(value);
    props.source = "evernote";
    props.source_path = note.origin;
    const attrs = children(note.xml, "note-attributes")[0];
    if (attrs)
      props.evernote_attributes = Object.fromEntries(
        attrs.children
          .filter((c): c is Xml => typeof c !== "string")
          .map((c) => [c.name, value(c)]),
      );
    const heading = Object.entries(props)
      .map(([k, v]) => `${k}: ${JSON.stringify(v)}`)
      .join("\n");
    add(note.path, Buffer.from(`---\n${heading}\n---\n\n${body}\n`), note.origin);
    if (note.encrypted)
      warn(
        note.origin,
        "encrypted text kept as a plain marked block, never decrypted; note defaults to Private",
      );
  }
  const files: SourceFile[] = [...output.files]
    .map(([path, bytes], i) => ({
      path,
      size: bytes.size,
      ino: i + 1,
      dev: 0,
      mtimeMs: st.mtimeMs,
    }))
    .sort((a, b) => a.path.localeCompare(b.path));
  checkOutput(files, true);
  for (const check of checks) check();
  scratch.close();
  return {
    listing: { ...listing, root: path, files },
    origin: origins,
    refused,
    unresolved,
    approval: [{ path: "(export)", text: hashOf(Buffer.from(fingerprints.join("\n"))) }],
    read: (file) => {
      for (const check of checks) check();
      const bytes = output.get(file.path);
      if (!bytes) throw new SourceError("That file is not in the Evernote export.");
      return bytes;
    },
    close: () => output.close(),
  };
}

function markdown(root: Root | RootContent): string {
  if (root.type === "text") return literal(root.value.replace(/\s+/g, " "));
  if (root.type !== "element" && root.type !== "root") return "";
  const content = () => root.children.map((c) => markdown(c)).join("");
  if (root.type === "root") return content();
  const name = root.tagName;
  if (/^h[1-6]$/.test(name)) return `\n\n${"#".repeat(Number(name[1]))} ${content().trim()}\n\n`;
  if (["div", "p", "section"].includes(name)) return `\n\n${content().trim()}\n\n`;
  if (name === "br") return "\n";
  if (name === "hr") return "\n\n---\n\n";
  if (name === "strong" || name === "b") return `**${content()}**`;
  if (name === "em" || name === "i") return `*${content()}*`;
  if (name === "del" || name === "s") return `~~${content()}~~`;
  if (name === "pre") return fenced(plain(root));
  if (name === "code") {
    const s = plain(root);
    const fence = codeFence(s, 1);
    return `${fence} ${s} ${fence}`;
  }
  if (name === "blockquote")
    return `\n\n${content()
      .trim()
      .split("\n")
      .map((l) => `> ${l}`)
      .join("\n")}\n\n`;
  if (name === "ul" || name === "ol") {
    const items = root.children.filter(
      (c): c is Element => c.type === "element" && c.tagName === "li",
    );
    return `\n${items
      .map((item, i) => {
        const marker = name === "ol" ? `${i + 1}. ` : "- ";
        const body = item.children
          .map((c) => markdown(c))
          .join("")
          .trim()
          .replace(/\n{3,}/g, "\n\n");
        return `${marker}${body.split("\n").join(`\n${" ".repeat(marker.length)}`)}`;
      })
      .join("\n")}\n`;
  }
  if (name === "table") {
    const rows: string[][] = [];
    const collect = (el: Element) => {
      if (el.tagName === "tr")
        rows.push(
          el.children
            .filter((c): c is Element => c.type === "element" && ["th", "td"].includes(c.tagName))
            .map((c) => markdown(c).trim().replace(/\n+/g, " ")),
        );
      else for (const c of el.children) if (c.type === "element") collect(c);
    };
    collect(root);
    return markdownTable(rows);
  }
  if (name === "a" && typeof root.properties.href === "string")
    return `[${content()}](<${root.properties.href.replace(/[<>\s]/g, (c) => encodeURIComponent(c))}>)`;
  // ENML resources are the only pictures: an HTML image never reads a relative or remote file.
  if (name === "img") return root.properties.alt ? literal(String(root.properties.alt)) : "";
  return content();
}
function plain(node: RootContent): string {
  return node.type === "text"
    ? node.value
    : node.type === "element"
      ? node.children.map(plain).join("")
      : "";
}
