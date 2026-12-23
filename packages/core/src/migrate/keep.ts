// Google Keep Takeout: one note per JSON/HTML pair, converted into the same virtual source as
// Notion. Reading and conversion only; the shared planner and writer own applying and undo.
import { existsSync, lstatSync, realpathSync } from "node:fs";
import { join, posix, resolve } from "node:path";
import { z } from "zod";
import { portableName } from "../files/names.ts";
import { clashKey } from "../vault/paths.ts";
import { stringify } from "../yaml-quiet.ts";
import { ImportHtmlError } from "./html.ts";
import { keepHtml, keepText } from "./keep-html.ts";
import { shortName } from "./names.ts";
import {
  checkOutput,
  hashOf,
  type ImportRead,
  LIMITS,
  listFolder,
  readListed,
  SourceError,
  type SourceListing,
} from "./source.ts";
import { Spool } from "./spool.ts";
import { Budget, badName, ENTRY_LIMIT, Zip, ZipError } from "./zip.ts";

const timestamp = z.union([z.number().int().nonnegative().safe(), z.string().regex(/^\d{1,20}$/)]);
const noteSchema = z
  .object({
    title: z.string().optional(),
    textContent: z.string().optional(),
    textContentHtml: z.string().optional(),
    listContent: z
      .array(z.object({ text: z.string(), isChecked: z.boolean() }).passthrough())
      .max(LIMITS.nodes)
      .optional(),
    labels: z
      .array(z.object({ name: z.string() }))
      .max(LIMITS.metadata)
      .optional(),
    attachments: z
      .array(z.object({ filePath: z.string(), mimetype: z.string().optional() }).passthrough())
      .max(LIMITS.metadata)
      .optional(),
    color: z.string().optional(),
    isPinned: z.boolean().optional(),
    isArchived: z.boolean().optional(),
    isTrashed: z.boolean().optional(),
    createdTimestampUsec: timestamp.optional(),
    userEditedTimestampUsec: timestamp.optional(),
    sharees: z.array(z.record(z.string(), z.unknown())).max(LIMITS.metadata).optional(),
  })
  .passthrough()
  .refine((note) =>
    ["title", "textContent", "textContentHtml", "listContent", "attachments"].some(
      (key) => key in note,
    ),
  );

interface Raw {
  path: string;
  size: number;
  mtimeMs: number;
  read: (max: number) => Buffer;
}

export interface KeepSource extends ImportRead {}

function gather(
  path: string,
  refused: KeepSource["refused"],
): {
  files: Raw[];
  listing: SourceListing;
  close: () => void;
} {
  if (lstatSync(resolve(path)).isSymbolicLink())
    throw new SourceError("Choose the Keep export itself, not a link.");
  const root = realpathSync(resolve(path));
  const st = lstatSync(root);
  if (st.isDirectory()) {
    // Select Keep before walking, so unrelated Takeout products are not read or listed.
    let keep = root;
    for (const relative of ["Keep", "Takeout/Keep"]) {
      const candidate = join(root, relative);
      if (!existsSync(candidate)) continue;
      if (realpathSync(candidate) !== candidate || !lstatSync(candidate).isDirectory())
        throw new SourceError("The Keep folder must be an ordinary folder, not a link.");
      keep = candidate;
      break;
    }
    const listing = listFolder(keep, { unlimited: true });
    return {
      listing,
      files: listing.files.map((f) => ({ ...f, read: (max) => readListed(listing, f, max) })),
      close: () => {},
    };
  }
  if (!st.isFile()) throw new SourceError("Choose an ordinary Keep folder or Takeout zip.");
  const zip = Zip.open(root, new Budget(Infinity, LIMITS.files));
  try {
    const files: Raw[] = [];
    for (const e of zip.entries) {
      if (e.refused === "duplicate")
        throw new SourceError(
          "The Keep zip repeats a path, or has names differing only by case or Unicode form.",
        );
      if (e.refused) {
        refused.push({ path: e.name, why: `an unsafe zip entry (${e.refused}); not read` });
        continue;
      }
      if (e.folder) continue;
      const prefix = e.name.startsWith("Takeout/Keep/")
        ? "Takeout/Keep/"
        : e.name.startsWith("Keep/")
          ? "Keep/"
          : null;
      if (!prefix) continue;
      const path = e.name.slice(prefix.length);
      if (path.split("/").length > LIMITS.depth)
        throw new SourceError("The Keep export's folders nest too deeply.");
      files.push({
        path,
        size: e.size,
        mtimeMs: st.mtimeMs,
        read: (max) => zip.read(e, max),
      });
    }
    for (const name of zip.oddNames)
      refused.push({ path: name, why: "a name not written as UTF-8, read as best it could be" });
    return {
      files,
      listing: { root, files: [], skipped: [], notDownloaded: [], leftOut: [] },
      close: () => zip.close(),
    };
  } catch (error) {
    zip.close();
    throw error;
  }
}

function dateOf(value: z.infer<typeof timestamp> | undefined): string | undefined {
  if (value === undefined) return undefined;
  const ms = Number(BigInt(value) / 1000n);
  if (!Number.isSafeInteger(ms) || ms > 8_640_000_000_000_000) return undefined;
  return new Date(ms).toISOString();
}

/** Read a selected Keep folder, a Takeout folder, or its zip, without extracting anything. */
export function readKeep(path: string): KeepSource {
  const refused: KeepSource["refused"] = [];
  const g = gather(path, refused);
  const spool = new Spool();
  const close = g.close;
  g.close = () => {
    close();
    spool.close();
  };
  try {
    return convert(g, refused, spool);
  } catch (error) {
    g.close();
    throw error;
  }
}

function convert(
  g: ReturnType<typeof gather>,
  refused: KeepSource["refused"],
  spool: Spool,
): KeepSource {
  const raw = new Map(g.files.map((f) => [f.path, f]));
  const inputs = new Map<string, string>();
  const readText = (f: Raw): string => {
    if (f.size > LIMITS.note) throw new SourceError(`${f.path} is too large to import.`);
    const bytes = f.read(LIMITS.note);
    inputs.set(f.path, hashOf(bytes));
    return bytes.toString("utf8").replace(/^\uFEFF/, "");
  };
  const listing: SourceListing = { ...g.listing, files: [] };
  const reads = new Map<string, () => Buffer>();
  const origin = new Map<string, string>();
  const taken = new Set<string>();
  const claim = (path: string) => {
    let out = path;
    const dot = path.lastIndexOf(".");
    for (let n = 2; taken.has(clashKey(out)); n++)
      out = `${path.slice(0, dot)} ${n}${path.slice(dot)}`;
    taken.add(clashKey(out));
    return out;
  };
  const add = (target: string, file: Raw, size: number, read: () => Buffer) => {
    listing.files.push({
      path: target,
      size,
      mtimeMs: file.mtimeMs,
      ino: listing.files.length + 1,
      dev: 0,
    });
    reads.set(target, read);
    origin.set(target, file.path);
  };
  const companions = new Set<string>();
  const assets = new Map<string, string>();
  const used = new Set<string>();
  const json = g.files.filter((f) => /\.json$/i.test(f.path) && !f.path.includes("/"));
  for (const f of json) {
    const companion = f.path.replace(/\.json$/i, ".html");
    companions.add(companion);
    if (f.size > LIMITS.note) {
      refused.push({ path: f.path, why: "a Keep JSON note over 16 MB; not imported" });
      continue;
    }
    const start = listing.files.length;
    const claimed: string[] = [];
    try {
      const parsed = noteSchema.safeParse(JSON.parse(readText(f)));
      if (!parsed.success) throw new Error("invalid note fields");
      const note = parsed.data;
      const paired = raw.get(companion);
      if (paired) readText(paired);
      if (note.isTrashed) {
        refused.push({ path: f.path, why: "a trashed Keep note; skipped by default" });
        for (const a of note.attachments ?? []) used.add(a.filePath);
        continue;
      }
      const title = shortName(note.title?.trim() || "Untitled", 160);
      const collaborators = Array.isArray(note.sharees) && note.sharees.length > 0;
      const folder = `${collaborators ? "Private/" : ""}${note.isArchived ? "Archive/" : ""}`;
      const target = claim(`${folder}${title}.md`);
      claimed.push(target);
      const deps = [f, ...(paired ? [paired] : [])];
      const picture = (path: string, label: string, image = true): string => {
        // Keep's file paths are relative to Keep, never a URL or a path outside it.
        let decoded: string;
        try {
          decoded = decodeURIComponent(path);
        } catch {
          decoded = path;
        }
        if (!decoded || badName(decoded) || decoded.includes("\\") || /^[a-z]+:/i.test(decoded)) {
          refused.push({
            path: `${f.path}: ${path}`,
            why: "an unsafe or external attachment reference; not followed",
          });
          return keepText(label || "Attachment not imported");
        }
        const file = raw.get(decoded);
        if (!file || /\.(json|html?)$/i.test(decoded)) {
          refused.push({
            path: `${f.path}: ${path}`,
            why: "an attachment missing from the Keep export or another note's representation",
          });
          return keepText(label || "Attachment not imported");
        }
        used.add(decoded);
        if (file.size > ENTRY_LIMIT) {
          refused.push({ path: decoded, why: "an attachment over 2 GiB; not imported" });
          return keepText(label || "Attachment too large to import");
        }
        let asset = assets.get(decoded);
        if (!asset) {
          const name = portableName(posix.basename(decoded)) || "attachment";
          const ext = posix.extname(name);
          const suffix = Buffer.byteLength(ext) > 20 ? ".bin" : ext.replace(/^\.md$/i, ".txt");
          const base = ext ? name.slice(0, -ext.length) : name;
          asset = claim(`${folder}${shortName(title, 80)} ${shortName(base, 120)}${suffix}`);
          claimed.push(asset);
          assets.set(decoded, asset);
          add(asset, file, file.size, () => file.read(ENTRY_LIMIT));
        }
        const href = asset.split("/").map(encodeURIComponent).join("/");
        return `${image ? "!" : ""}[${keepText(label)}](${href})`;
      };
      const body: string[] = [];
      if (note.textContentHtml) {
        const rich = keepHtml(note.textContentHtml, picture);
        body.push(rich.text);
        if (rich.dropped.length)
          refused.push({ path: f.path, why: `unsafe HTML removed: ${rich.dropped.join(", ")}` });
      } else if (note.textContent) body.push(keepText(note.textContent));
      if (note.listContent?.length)
        body.push(
          note.listContent
            .map(
              (item) =>
                `- [${item.isChecked ? "x" : " "}] ${keepText(item.text).replace(/\n/g, "\n  ")}`,
            )
            .join("\n"),
        );
      const pictures = (note.attachments ?? []).map((a) =>
        picture(
          a.filePath,
          posix.basename(a.filePath),
          /^image\//i.test(a.mimetype ?? "") ||
            /\.(png|jpe?g|gif|webp|svg|avif|heic)$/i.test(a.filePath),
        ),
      );
      if (pictures.length) body.push([...new Set(pictures)].join("\n\n"));
      const tags = (note.labels ?? [])
        .map((l) =>
          l.name
            .normalize("NFC")
            .replace(/^#/, "")
            .trim()
            .replace(/[\s#]+/g, "-"),
        )
        .filter(Boolean);
      const {
        title: _title,
        textContent: _text,
        textContentHtml: _html,
        listContent: _list,
        attachments: _attachments,
        ...metadata
      } = note;
      const props = {
        source: "keep",
        ...(note.title !== undefined ? { title: note.title } : {}),
        ...(dateOf(note.createdTimestampUsec)
          ? { created: dateOf(note.createdTimestampUsec) }
          : {}),
        ...(dateOf(note.userEditedTimestampUsec)
          ? { modified: dateOf(note.userEditedTimestampUsec) }
          : {}),
        tags,
        ...(note.color !== undefined ? { color: note.color } : {}),
        ...(note.isPinned !== undefined ? { pinned: note.isPinned } : {}),
        archived: note.isArchived ?? false,
        keep: metadata,
      };
      const bytes = Buffer.from(
        `---\n${stringify(props, { lineWidth: 0 })}---\n\n${body.filter(Boolean).join("\n\n")}\n`,
      );
      if (bytes.length > LIMITS.note) throw new Error("converted note is over 16 MB");
      spool.set(target, bytes);
      add(target, f, bytes.length, () => {
        for (const dep of deps)
          if (hashOf(dep.read(LIMITS.note)) !== inputs.get(dep.path))
            throw new SourceError(`${dep.path} changed since the report.`);
        return spool.get(target) as Buffer;
      });
    } catch (error) {
      if (
        (error instanceof SourceError && !(error instanceof ImportHtmlError)) ||
        error instanceof ZipError
      )
        throw error;
      for (const file of listing.files.splice(start)) {
        reads.delete(file.path);
        const original = origin.get(file.path);
        if (original && assets.get(original) === file.path) assets.delete(original);
        origin.delete(file.path);
      }
      for (const path of claimed) taken.delete(clashKey(path));
      refused.push({
        path: f.path,
        why: "a Keep JSON note that could not be converted; its HTML companion was not substituted",
      });
    }
  }
  for (const f of g.files) {
    if (/\.html?$/i.test(f.path) && !companions.has(f.path))
      refused.push({ path: f.path, why: "HTML without its Keep JSON; not imported" });
    else if (!/\.(json|html?)$/i.test(f.path) && !used.has(f.path))
      refused.push({ path: f.path, why: "an attachment not used by an imported note" });
  }
  if (!json.length)
    throw new SourceError(
      "No Keep JSON notes were found. Choose the Keep folder, its Takeout folder, or the Takeout zip.",
    );
  checkOutput(listing.files, true);
  const fingerprint = hashOf(
    Buffer.from(JSON.stringify([g.files.map((f) => [f.path, f.size, f.mtimeMs]), [...inputs]])),
  );
  return {
    listing,
    read: (f) => {
      const read = reads.get(f.path);
      if (!read) throw new SourceError(`${f.path} is not in the Keep export.`);
      return read();
    },
    origin,
    refused,
    approval: [{ path: "(export)", text: fingerprint }],
    close: g.close,
  };
}
