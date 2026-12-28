// One-time Apple Notes imports: native Markdown folders, or the MIT Apple Cloud Notes Parser's
// JSON export and files. No database access, Automation, downloading or exporter code runs here.
import { createHash } from "node:crypto";
import { lstatSync, realpathSync, rmSync } from "node:fs";
import { basename, join, posix, resolve } from "node:path";
import type { Definition, Nodes } from "mdast";
import { visit } from "unist-util-visit";
import { z } from "zod";
import { portableName } from "../files/names.ts";
import { parseNote } from "../markdown/parse.ts";
import { clashKey } from "../vault/paths.ts";
import { stringify } from "../yaml-quiet.ts";
import { appleHtml } from "./apple-notes-html.ts";
import { jsonRecords } from "./json.ts";
import {
  checkOutput,
  hashOf,
  type ImportRead,
  LIMITS,
  listedChunks,
  listFolder,
  readListed,
  SourceError,
} from "./source.ts";
import { Spool, SpoolTexts } from "./spool.ts";
import { Budget, badName, ENTRY_LIMIT, Zip } from "./zip.ts";

const record = z.record(z.string(), z.unknown());
const noteSchema = z.object({
  note_id: z.union([z.string(), z.number()]),
  account_key: z.union([z.string(), z.number()]),
  account: z.string(),
  folder_key: z.union([z.string(), z.number()]),
  title: z.string().nullable(),
  is_password_protected: z.boolean(),
  uuid: z.string().nullable().optional(),
  creation_time: z.string().optional(),
  modify_time: z.string().optional(),
  hashtags: z.array(z.string()).max(LIMITS.metadata).optional(),
  html: z.string().optional(),
  is_pinned: z.boolean().optional(),
});

interface Raw {
  path: string;
  size: number;
  stamp: () => string;
  read: (max: number) => Buffer;
  chunks: () => Iterable<Buffer>;
}

function stamp(path: string): string {
  const st = lstatSync(path, { bigint: true });
  if (!st.isFile()) throw new SourceError("An export file was replaced by a link or special file.");
  return `${realpathSync(path)}\0${st.dev}\0${st.ino}\0${st.size}\0${st.mtimeNs}\0${st.ctimeNs}`;
}

export interface AppleNotesRead extends ImportRead {}

const portable = (s: string) => portableName(s) || "Untitled";
const mdLabel = (s: string) => s.replace(/([\\[\]<>`*_])/g, "\\$1").replace(/\s+/g, " ");
const url = (s: string) => s.split("/").map(encodeURIComponent).join("/");
const decoder = new TextDecoder("utf-8", { fatal: true });

export function readAppleNotes(path: string): AppleNotesRead {
  const refused: AppleNotesRead["refused"] = [];
  const refuse = (path: string, why: string) => refused.push({ path, why });
  // The export itself may not be a link; folders above it may (a Mac's /var is /private/var).
  if (lstatSync(resolve(path)).isSymbolicLink())
    throw new SourceError("Choose the export itself, rather than a symbolic link.");
  const full = realpathSync(resolve(path));
  const spool = new Spool();
  let close = () => spool.close();
  try {
    let raw: Raw[];
    if (lstatSync(full).isDirectory()) {
      const listing = listFolder(full, { unlimited: true });
      for (const s of listing.skipped) refuse(s.path, `A ${s.why}, never followed`);
      for (const s of listing.notDownloaded)
        refuse(s, "Not downloaded; download it before importing");
      for (const s of listing.leftOut) refuse(s.path, "A hidden folder, left out");
      raw = listing.files.map((f) => ({
        path: f.path,
        size: f.size,
        stamp: () => stamp(join(listing.root, f.path)),
        read: (max) => readListed(listing, f, max),
        chunks: () => listedChunks(listing, f),
      }));
    } else {
      const opened = stamp(full);
      const zip = Zip.open(full, new Budget(Infinity, LIMITS.files));
      close = () => {
        zip.close();
        spool.close();
      };
      raw = [];
      for (const e of zip.entries) {
        if (e.refused) refuse(e.name, `An unsafe zip entry (${e.refused}), left out`);
        else if (!e.folder)
          raw.push({
            path: e.name,
            size: e.size,
            stamp: () => stamp(full),
            chunks: function* () {
              if (stamp(full) !== opened)
                throw new SourceError("The zip changed since it was opened.");
              const path = join(spool.root, `json-${e.offset}`);
              zip.extract(e, path);
              try {
                const st = lstatSync(path);
                yield* listedChunks(
                  { root: spool.root, files: [], skipped: [], notDownloaded: [], leftOut: [] },
                  {
                    path: basename(path),
                    size: st.size,
                    mtimeMs: st.mtimeMs,
                    ino: st.ino,
                    dev: st.dev,
                  },
                );
              } finally {
                rmSync(path, { force: true });
              }
            },
            read: (max) => {
              if (stamp(full) !== opened)
                throw new SourceError("The zip changed since it was opened.");
              return zip.read(e, max);
            },
          });
      }
      for (const p of zip.oddNames) refuse(p, "A zip name not written as UTF-8");
    }
    return convert(full, raw, refused, close, spool);
  } catch (error) {
    close();
    throw error;
  }
}

function convert(
  root: string,
  raw: Raw[],
  refused: AppleNotesRead["refused"],
  close: () => void,
  spool: Spool,
): AppleNotesRead {
  const losses = new Set(refused.map((r) => `${r.path}\0${r.why}`));
  const refuse = (path: string, why: string) => {
    const key = `${path}\0${why}`;
    if (!losses.has(key)) {
      losses.add(key);
      refused.push({ path, why });
    }
  };
  const byPath = new Map<string, Raw>();
  const seen = new Set<string>();
  for (const f of raw) {
    if (badName(f.path) || f.path.includes("\\") || f.path.split("/").length > LIMITS.depth) {
      refuse(f.path, "An unsafe export path, left out");
      continue;
    }
    const key = clashKey(f.path.normalize("NFC"));
    if (seen.has(key)) {
      refuse(f.path, "A duplicate export path, left out");
      continue;
    }
    seen.add(key);
    byPath.set(f.path, f);
  }
  const hashes = new Map<string, string>();
  const stamps = new Map<string, string>();
  const read = (f: Raw, max: number) => {
    if (f.size > max) throw new SourceError(`${f.path} is too large to import.`);
    const before = f.stamp();
    const bytes = f.read(max);
    if (f.stamp() !== before) throw new SourceError(`${f.path} changed while it was read.`);
    f.size = bytes.length;
    hashes.set(f.path, hashOf(bytes));
    stamps.set(f.path, before);
    return bytes;
  };
  const readText = (f: Raw, max: number) => {
    const bytes = read(f, max);
    try {
      return decoder.decode(bytes).replace(/\r\n?/g, "\n").normalize("NFC");
    } catch {
      throw new SourceError(`${f.path} is not UTF-8 text.`);
    }
  };
  const taken = new Set<string>();
  const nextNumber = new Map<string, number>();
  const claim = (p: string) => {
    if (taken.size >= LIMITS.files)
      throw new SourceError("The converted export has too many files.");
    let target = p;
    const dot = p.lastIndexOf(".") > p.lastIndexOf("/") ? p.lastIndexOf(".") : p.length;
    const key = clashKey(p);
    let next = nextNumber.get(key) ?? 2;
    while (taken.has(clashKey(target))) target = `${p.slice(0, dot)} ${next++}${p.slice(dot)}`;
    nextNumber.set(key, next);
    taken.add(clashKey(target));
    return target;
  };
  const output = new Map<string, { text?: boolean; raw: Raw; origin: string }>();
  const bodies = new SpoolTexts(spool);
  const notes: {
    path: string;
    origin: string;
    raw: Raw;
    html?: string;
    markdown?: string;
    props: Record<string, unknown>;
    base: string;
    ids: string[];
  }[] = [];
  const manifests = [...byPath.values()].filter((f) =>
    /(?:^|\/)json\/all_notes_\d+\.json$/i.test(f.path),
  );
  let records = 0;
  for (const f of manifests) {
    const recordsOnDisk = new Spool();
    const before = f.stamp();
    const digest = createHash("sha256");
    function* chunks() {
      for (const bytes of f.chunks()) {
        digest.update(bytes);
        yield bytes;
      }
    }
    const folders = new Map<string, string>();
    let count = 0;
    const walk = (entries: Record<string, unknown>, parent: string, depth: number) => {
      if (depth > LIMITS.depth) throw new SourceError("The exported folders nest too deeply.");
      for (const value of Object.values(entries)) {
        if (++count > LIMITS.files) throw new SourceError("The export has too many folders.");
        const folder = z
          .object({
            primary_key: z.union([z.string(), z.number()]),
            name: z.string(),
            account: z.string(),
            child_folders: record,
          })
          .safeParse(value);
        if (!folder.success) throw new SourceError(`${f.path} has an unsupported folder record.`);
        const d = folder.data;
        const p = `${parent || portable(d.account)}/${portable(d.name)}`;
        if (folders.has(String(d.primary_key)))
          throw new SourceError(`${f.path} repeats a folder id.`);
        folders.set(String(d.primary_key), p);
        walk(d.child_folders, p, depth + 1);
      }
    };

    try {
      for (const item of jsonRecords(chunks())) {
        if (item.section === "folders") walk({ [item.key]: item.value }, "", 0);
        if (item.section === "notes") {
          if (recordsOnDisk.size >= LIMITS.files)
            throw new SourceError("The export has too many notes.");
          recordsOnDisk.set(item.key, Buffer.from(JSON.stringify(item.value)));
        }
      }
      if (f.stamp() !== before) throw new SourceError(`${f.path} changed while it was read.`);
      hashes.set(f.path, digest.digest("hex"));
      stamps.set(f.path, before);
      for (const [id, bytes] of recordsOnDisk) {
        const value: unknown = JSON.parse(bytes.toString());
        if (++records > LIMITS.files) throw new SourceError("The export has too many notes.");
        const origin = `${f.path}#${id}`;
        // Protection wins even over malformed metadata or plaintext a forensic exporter decrypted.
        if (
          value &&
          typeof value === "object" &&
          "is_password_protected" in value &&
          value.is_password_protected !== false
        ) {
          refuse(origin, "A locked note, skipped even if its export contains plaintext");
          continue;
        }
        const parsed = noteSchema.safeParse(value);
        if (!parsed.success) {
          refuse(origin, "An unsupported note record, left out");
          continue;
        }
        const n = parsed.data;
        const folder = folders.get(String(n.folder_key));
        if (!folder || n.html === undefined || Buffer.byteLength(n.html) > LIMITS.note) {
          refuse(origin, "A note with a missing folder, missing body or oversized body, left out");
          continue;
        }
        const props: Record<string, unknown> = {
          source: "apple-notes",
          source_id: `${n.account_key}:${n.uuid || n.note_id}`,
          tags: (n.hashtags ?? []).map((t) => t.replace(/^#/, "")),
        };
        for (const [key, time] of [
          ["created", n.creation_time],
          ["modified", n.modify_time],
        ] as const) {
          const date = sourceDate(time);
          if (date) props[key] = date;
          else refuse(origin, `The source ${key} time is missing or has no unambiguous time zone`);
        }
        if (n.is_pinned) props.source_pinned = true;
        const p = claim(`${folder}/${portable(n.title ?? "Untitled")}.md`);
        bodies.set(p, n.html);
        notes.push({
          path: p,
          origin,
          raw: f,
          html: p,
          props,
          base: f.path,
          ids: [`note_${n.note_id}`, `note_${n.uuid}`],
        });
      }
    } finally {
      recordsOnDisk.close();
    }
  }
  if (!manifests.length) {
    for (const f of byPath.values()) {
      if (!/\.md$/i.test(f.path)) continue;
      if (f.size > LIMITS.note) {
        refuse(f.path, "A note over 16 MB, left out");
        continue;
      }
      const text = readText(f, LIMITS.note);
      const parsed = parseNote(f.path, text);
      if (parsed.propertyError || !parsed.tagsComplete) {
        refuse(f.path, "Unreadable note properties, left out");
        continue;
      }
      if (
        ("locked" in parsed.properties && parsed.properties.locked !== false) ||
        ("is_password_protected" in parsed.properties &&
          parsed.properties.is_password_protected !== false)
      ) {
        refuse(f.path, "A locked note, skipped");
        continue;
      }
      const tagValue = parsed.properties.tags ?? parsed.properties.tag;
      const tags = Array.isArray(tagValue)
        ? tagValue.map(String)
        : typeof tagValue === "string"
          ? tagValue.split(/[,\n]/)
          : [];
      const props: Record<string, unknown> = {
        source: "apple-notes",
        tags: [...new Set(tags.map((t) => t.replace(/^#/, "").trim()).filter(Boolean))],
      };
      if (
        Object.keys(parsed.properties).some(
          (k) => !["created", "modified", "tags", "tag", "source"].includes(k),
        )
      )
        refuse(
          f.path,
          "Other exported properties are left out; only source, dates and tags become properties",
        );
      for (const key of ["created", "modified"] as const) {
        const date = sourceDate(parsed.properties[key]);
        if (date) props[key] = date;
        else
          refuse(f.path, `The source ${key} time is unavailable; file times are not substituted`);
      }
      const p = claim(f.path.split("/").map(portable).join("/"));
      bodies.set(p, text);
      notes.push({ path: p, origin: f.path, raw: f, markdown: p, props, base: f.path, ids: [] });
    }
    refuse(
      "(native Markdown export)",
      "Native exports cannot list omitted or locked notes, or recover account identity, pins, sharing, source dates and tags not exported",
    );
  }
  if (!notes.length && !manifests.length)
    throw new SourceError(
      "Choose a folder of Apple Notes Markdown exports, or a parser export containing json/all_notes_1.json and its files.",
    );
  const ids = new Map(
    notes.flatMap((n) => n.ids.map((id) => [`${n.base}#${id}`, n.path] as const)),
  );
  const paths = new Map(notes.map((n) => [n.raw.path, n.path]));
  for (const n of notes) {
    const loss = (why: string) => refuse(n.origin, why);
    const assets = new Map<string, string>();
    const link = (href: string, image: boolean, label: string): string => {
      if (/^https?:\/\//i.test(href) && !image)
        return `[${label || "Link"}](<${encodeURI(href).replace(/>/g, "%3E")}>)`;
      const targetId = /^#(note_.+)$/.exec(href)?.[1];
      if (targetId) {
        const target = ids.get(`${n.base}#${targetId}`);
        if (target) return `[${label || "Note"}](${url(target)})`;
        loss("An unresolved or locked note link, kept as text");
        return label || "Unresolved note link";
      }
      let decoded: string;
      try {
        decoded = decodeURIComponent(href.split("#")[0] ?? "");
      } catch {
        loss("An unreadable attachment reference, left out");
        return label;
      }
      if (/^[a-z][a-z\d+.-]*:|^[/\\]|[\p{Cc}\\]/iu.test(decoded)) {
        loss("An external or unsafe reference, left out");
        return label || "Unavailable attachment";
      }
      // Parser JSON uses the same ../files links as html/all_notes_1.html.
      const candidate = posix.normalize(posix.join(posix.dirname(n.base), decoded));
      if (badName(candidate)) {
        loss("A reference outside the export, left out");
        return label || "Unavailable attachment";
      }
      const note = paths.get(candidate);
      if (note) return `[${label || "Note"}](${url(note)})`;
      const f = byPath.get(candidate);
      if (!f || /\.(md|html?|json|sqlite)$/i.test(f.path)) {
        loss(`A missing or unsupported attachment: ${href}`);
        return `Missing attachment: ${label || mdLabel(posix.basename(decoded))}`;
      }
      if (f.size > ENTRY_LIMIT) {
        loss(`An attachment over 2 GiB: ${href}`);
        return `Missing attachment: ${label || "file"}`;
      }
      let target = assets.get(candidate);
      if (!target) {
        target = claim(`${n.path.slice(0, -3)} attachments/${portable(posix.basename(candidate))}`);
        assets.set(candidate, target);
        output.set(target, { raw: f, origin: f.path });
      }
      return `${image ? "!" : ""}[${label}](${url(target)})`;
    };
    let body: string;
    if (n.html !== undefined) body = appleHtml(bodies.get(n.html) as string, true, link, loss);
    else {
      const text = bodies.get(n.markdown ?? "") ?? "";
      const tree = parseNote(n.origin, text).tree;
      const definitions = new Map<string, Definition>();
      visit(tree, "definition", (node) => {
        definitions.set(node.identifier, node);
      });
      const edits: { start: number; end: number; text: string }[] = [];
      visit(tree, (node: Nodes) => {
        const start = node.position?.start.offset;
        const end = node.position?.end.offset;
        if (start === undefined || end === undefined) return;
        if (node.type === "yaml") edits.push({ start, end, text: "" });
        if (node.type === "html")
          edits.push({ start, end, text: appleHtml(node.value, false, link, loss) });
        if (node.type === "definition") edits.push({ start, end, text: "" });
        if (
          node.type === "link" ||
          node.type === "image" ||
          node.type === "linkReference" ||
          node.type === "imageReference"
        ) {
          const image = node.type === "image" || node.type === "imageReference";
          const label =
            node.type === "image" || node.type === "imageReference"
              ? mdLabel(node.alt ?? "")
              : text.slice(
                  node.children[0]?.position?.start.offset ?? start + 1,
                  node.children.at(-1)?.position?.end.offset ?? start + 1,
                );
          const href = "url" in node ? node.url : definitions.get(node.identifier)?.url;
          if (!image && "children" in node) {
            const words = node.children.filter((c) => c.type !== "text" || c.value.trim());
            let pictures = 0;
            visit(node, (c: Nodes) => {
              if (c.type === "image" || c.type === "imageReference") pictures++;
            });
            const first = node.children[0]?.position?.start.offset;
            const last = node.children.at(-1)?.position?.end.offset;
            // A picture with words or another picture: only the link's own marks change, so all
            // it holds stays, each picture in it converted in its turn.
            if (
              pictures &&
              (words.length > 1 || words[0]?.type.startsWith("image") === false) &&
              first !== undefined &&
              last !== undefined
            ) {
              const held = "\u0000";
              const [open = "", close = ""] = href ? link(href, false, held).split(held) : [];
              edits.push({ start, end: first, text: open }, { start: last, end, text: close });
              return;
            }
            const picture = words[0];
            if (picture && (picture.type === "image" || picture.type === "imageReference")) {
              const src = "url" in picture ? picture.url : definitions.get(picture.identifier)?.url;
              if (src) {
                const shown = link(src, true, mdLabel(picture.alt ?? ""));
                edits.push({
                  start,
                  end,
                  text:
                    href && href !== src
                      ? `${shown}\n\n${link(href, false, "Original file")}`
                      : shown,
                });
                return "skip";
              }
            }
          }
          if (href) edits.push({ start, end, text: link(href, image, label) });
          return "skip";
        }
      });
      body = text;
      for (const e of edits.sort((a, b) => b.start - a.start))
        body = body.slice(0, e.start) + e.text + body.slice(e.end);
    }
    if (Buffer.byteLength(body) > LIMITS.note)
      throw new SourceError(`${n.origin} converts to more than 16 MB.`);
    const text = `---\n${stringify(n.props)}---\n\n${body.trim()}\n`;
    bodies.set(n.path, text);
    output.set(n.path, {
      text: true,
      raw: n.raw,
      origin: n.origin,
    });
  }
  for (const out of output.values()) {
    if (out.text !== undefined) continue;
    if (!hashes.has(out.raw.path)) read(out.raw, ENTRY_LIMIT);
  }
  if (output.size > LIMITS.files) throw new SourceError("The converted export has too many files.");
  for (const f of byPath.values())
    if (!hashes.has(f.path)) refuse(f.path, "An unreferenced export file, left out");
  const files = [...output].map(([path, o], ino) => ({
    path,
    size: o.text === undefined ? o.raw.size : (spool.files.get(path)?.size ?? 0),
    ino,
    dev: 0,
    mtimeMs: 0,
  }));
  checkOutput(files, true);
  const fingerprints = [...hashes].map(([path, text]) => ({ path, text }));
  refuse(
    "(export)",
    "Sharing permissions, smart folders, note order, handwriting, editable drawings and scan recognition are not recreated; only exported content and referenced files are copied",
  );
  return {
    listing: {
      root,
      files,
      skipped: [],
      notDownloaded: [],
      leftOut: [],
    },
    origin: new Map([...output].map(([p, o]) => [p, o.origin])),
    refused,
    approval: fingerprints,
    read: (file) => {
      const o = output.get(file.path);
      if (!o) throw new SourceError(`${file.path} is not in the export.`);
      // Many notes share one JSON file. Rehash it when its identity or nanosecond timestamps
      // change, rather than reading the whole store again for every converted note.
      const before = o.raw.stamp();
      if (o.text !== undefined && stamps.get(o.raw.path) === before)
        return spool.get(file.path) as Buffer;
      if (o.text === undefined) {
        const bytes = o.raw.read(ENTRY_LIMIT);
        if (o.raw.stamp() !== before || hashOf(bytes) !== hashes.get(o.raw.path))
          throw new SourceError(`${o.raw.path} changed since the report.`);
        return bytes;
      }
      const hash = createHash("sha256");
      for (const bytes of o.raw.chunks()) hash.update(bytes);
      if (o.raw.stamp() !== before || hash.digest("hex") !== hashes.get(o.raw.path))
        throw new SourceError(`${o.raw.path} changed since the report.`);
      stamps.set(o.raw.path, before);
      return spool.get(file.path) as Buffer;
    },
    close,
  };
}

function sourceDate(value: unknown): string | undefined {
  if (typeof value !== "string" || !/(?:Z|[+-]\d\d:?\d\d)$/.test(value.trim())) return undefined;
  const time = Date.parse(value);
  return Number.isFinite(time) ? new Date(time).toISOString() : undefined;
}
