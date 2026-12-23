// Reading a Notion export, its "Markdown and CSV" kind (docs/migrate-plan.md, section 3), into the
// shape an Obsidian vault has: notes named by their titles in folders, links as wikilinks to them,
// a table of each database's rows, and row notes only for pages with words or files of their own.
// The planner then places it in the vault as it does a vault. Converted bytes use scratch disk.
//
// What Notion writes (checked against its exports' known shape; to be confirmed on the user's export at
// the gate): each page is `Title <32 hex id>.md`, its sub-pages and files in a folder of the same
// name; a database is `Name <id>.csv` (the saved view), `Name <id>_all.csv` (every row) and a folder
// of row pages; links are relative, URL-encoded paths to those files.
import { lstatSync, readdirSync, statSync } from "node:fs";
import { join, posix } from "node:path";
import { portableName } from "../files/names.ts";
import { parseCsv } from "./csv.ts";
import {
  checkOutput,
  LIMITS,
  listFolder,
  type NotionTables,
  readListed,
  type SourceFile,
  type SourceListing,
} from "./source.ts";
import { Spool, SpoolTexts } from "./spool.ts";
import { Budget, Zip, type ZipEntry, ZipError } from "./zip.ts";

/** The largest note taken in: larger ones are listed, never read whole into a note. */

/** What one export may hold (decision 5). */

/** A file of the export, before mapping: where it is in the export, and how to read it. */
interface Raw {
  path: string;
  size: number;
  read: () => Buffer;
}

export interface NotionSource {
  listing: SourceListing;
  read: (f: SourceFile) => Buffer;
  /** For the report: what could not be read, and why. */
  refused: { path: string; why: string }[];
  /** The export's own path for each file, for the private list of origins. */
  origin: Map<string, string>;
  /** Notes made from others (each database's table, from its rows). */
  derived: Map<string, string[]>;
  above: Map<string, string[]>;
  /** A database's rows whose cells may hold links: the table, the row in it, and the row's pages. */
  cells: { table: string; text: string; pages: string[][] }[];
  /** Pages retained for privacy and source checks, written only as rows in these tables. */
  tableRows: Map<string, string>;
  notion?: NotionTables;
  /** Converted wikilinks by proposed note path and text inside `[[ ]]`, with occurrence counts. */
  rewrittenLinks: Map<string, Map<string, number>>;
}

/** Stands in `derived` for a page that could not be read: no listing holds it, so it counts as private. */
const NOT_LISTED = "//unread";

/**
 * Every folder above a path, the top first, to the depth any file read may have: a refused name can
 * be as deep as a zip says, or start at the disk's root (`/a.md`).
 */
function foldersAbove(path: string): string[] {
  const out: string[] = [];
  for (
    let at = path.indexOf("/");
    at >= 0 && out.length <= LIMITS.depth;
    at = path.indexOf("/", at + 1)
  )
    out.push(path.slice(0, at));
  return out;
}

/** Two refusals that leave nothing unread: the file is in the listing, by its first copy or its name as read. */
const SECOND_COPY = "in two parts of the export; the first was kept";
const ODD_NAME = "a name not written as UTF-8, read as best it could be";

const ID = /^(.*?)\s+([0-9a-f]{32})$/i;
/**
 * Notion's text made Pompom's, line by line: links to the export's pages and files written again,
 * and `<aside>` callouts as callouts. Code is never touched: fenced blocks (indented up to three
 * spaces, closed or not), indented blocks, and inline code spans (Codex).
 */
export function convertLines(
  text: string,
  link: (href: string, bang: boolean, label: string) => string | null,
): string {
  const out: string[] = [];
  let fence: string | null = null;
  let aside = false;
  let blank = true;
  // Inside a list, an indented line after a blank one is the item going on, not code (Notion
  // indents a list item's children by four spaces).
  let inList = false;
  for (const line of text.split("\n")) {
    const body = line;
    const open = /^ {0,3}(`{3,}|~{3,})/.exec(body);
    let next = body;
    if (fence) {
      if (open && open[1]?.[0] === fence[0] && (open[1]?.length ?? 0) >= fence.length) fence = null;
    } else if (open) fence = open[1] as string;
    else if (blank && !inList && /^( {4}|\t)/.test(body)) {
      // An indented code block: left as it is.
    } else if (/^\s*<aside>\s*$/.test(body)) {
      aside = true;
      out.push("> [!note]");
      blank = false;
      continue;
    } else if (/^\s*<\/aside>\s*$/.test(body)) {
      aside = false;
      blank = true;
      continue;
    } else {
      // Inline code spans are kept; links outside them are written again.
      next = body
        .split(/(`[^`]*`)/)
        .map((part) =>
          part.startsWith("`")
            ? part
            : part.replace(
                /(!?)\[([^\]\n]*)\]\(([^)\s]+)\)/g,
                (whole, bang: string, label: string, href: string) =>
                  link(href, bang === "!", label) ?? whole,
              ),
        )
        .join("");
    }
    out.push(aside ? `> ${next}`.trimEnd() : next);
    blank = next.trim() === "";
    if (!fence && !blank)
      inList = /^\s*([-*+]|\d+[.)])\s/.test(body) || (inList && /^( {2,}|\t)/.test(body));
  }
  return out.join("\n");
}

/** A database's own CSV (`Name <id>.csv` or `…_all.csv`): any other CSV is a file a page holds. */
const DATABASE_CSV = /^(.*?)\s+([0-9a-f]{32})(_all)?\.csv$/i;
const databaseCsv = (p: string) => DATABASE_CSV.test(p);
/**
 * A view whose id Notion shortened to its first and last four characters where a path would be too
 * long (`Untitled 1965-cb04_all.csv`, migration gate, 26 November 2026). Taken as a database's view
 * only when exactly one database of the export has such an id; otherwise it is a file a page holds
 * (a person's `Budget 2023-2024_all.csv` stays theirs).
 */
const SHORT_VIEW = /^(.*?)\s+([0-9a-f]{4})-([0-9a-f]{4})_all\.csv$/i;

/** Add to a map of lists in place (never copying the list, so building one stays linear). */
function pushTo<K, V>(m: Map<K, V[]>, k: K, v: V): void {
  const list = m.get(k);
  if (list) list.push(v);
  else m.set(k, [v]);
}

/** A name without Notion's id: `Plan 1a2b….md` → `Plan`. */
function split(segment: string): { name: string; id?: string; ext: string } {
  const dot = segment.lastIndexOf(".");
  const ext = dot > 0 && !segment.endsWith("/") ? segment.slice(dot) : "";
  const base = ext ? segment.slice(0, dot) : segment;
  const m = ID.exec(base);
  return m
    ? { name: m[1] as string, id: (m[2] as string).toLowerCase(), ext }
    : { name: base, ext };
}

/**
 * A part left out would leave unknown which of the rest is private, as a page left in iCloud would
 * (gatherFolder): nothing is imported until every part reads (Codex, 13 December 2026).
 */
const unreadPart = (name: string) =>
  new ZipError(
    `${name}, a part of the export, could not be read. Download the export from Notion again and choose the new .zip.`,
  );

/** Every file in the export: from zips (and zips inside them, one level), or an unzipped folder. */
function gather(
  path: string,
  refused: NotionSource["refused"],
): { files: Raw[]; mtimeMs: number; close: () => void } {
  const st = statSync(path);
  const budget = new Budget(LIMITS.bytes, LIMITS.files);
  // A folder's zips, never one that is a link to somewhere else.
  const zips: string[] = st.isDirectory()
    ? readdirSync(path)
        .filter((n) => {
          if (!/\.zip$/i.test(n)) return false;
          const what = lstatSync(join(path, n));
          if (what.isFile() || what.isDirectory()) return what.isFile();
          throw unreadPart(n);
        })
        .sort()
        .map((n) => join(path, n))
    : [path];
  // A folder with no zips at its top is the export already unzipped (Safari unzips downloads by
  // default): read as a folder is, links refused; a file changed or swapped for a link after the
  // folder was listed stops the import, never read through (migration gate, 26 November).
  if (st.isDirectory() && zips.length === 0) return gatherFolder(path, st.mtimeMs, refused);
  const opened: Zip[] = [];
  const files: Raw[] = [];
  const seen = new Set<string>();
  const add = (zip: Zip, e: ZipEntry, prefix: string) => {
    const where = `${prefix}${e.name}`;
    // Only the download's own zips at its top are parts of the export; any other zip is a file a
    // page holds, carried as it is.
    const part = !e.folder && /\.zip$/i.test(e.name) && !prefix && !e.name.includes("/");
    if (part && e.refused) throw unreadPart(e.name);
    if (e.refused) {
      refused.push({
        path: where,
        why:
          e.refused === "link"
            ? "a link"
            : e.refused === "encrypted"
              ? "encrypted"
              : e.refused === "overlap"
                ? "sharing its bytes with another entry"
                : e.refused === "name"
                  ? "a name that leaves its folder"
                  : "packed in a way Pompom does not read",
      });
      return;
    }
    if (e.folder) return;
    if (part) {
      // A large export comes as parts, each a zip inside the download.
      let inner: Zip;
      try {
        inner = Zip.fromBytes(zip.read(e), budget);
      } catch (error) {
        if (error instanceof ZipError && /larger/.test(error.message)) throw error;
        throw unreadPart(e.name);
      }
      opened.push(inner);
      for (const ie of inner.entries) add(inner, ie, `${e.name}/`);
      return;
    }
    // Parts of one export hold the same top folder: their files merge; a file twice is kept once.
    if (seen.has(e.name)) {
      refused.push({ path: where, why: SECOND_COPY });
      return;
    }
    if (e.size > LIMITS.attachment || (/\.md$/i.test(e.name) && e.size > LIMITS.note)) {
      refused.push({ path: where, why: "too large to import" });
      return;
    }
    seen.add(e.name);
    // A note is read only up to the note limit, whatever size the zip says it is (Codex).
    const max = /\.md$/i.test(e.name) ? LIMITS.note : LIMITS.attachment;
    files.push({ path: e.name, size: e.size, read: () => zip.read(e, max) });
  };
  // Every archive opened is closed again if reading stops part way (Codex: handles were left open).
  try {
    for (const z of zips) {
      const zip = Zip.open(z, budget);
      opened.push(zip);
      for (const e of zip.entries) add(zip, e, "");
    }
  } catch (error) {
    for (const z of opened) z.close();
    throw error;
  }
  for (const z of opened)
    for (const name of z.oddNames) refused.push({ path: name, why: ODD_NAME });
  return {
    files,
    mtimeMs: st.mtimeMs,
    close: () => {
      for (const z of opened) z.close();
    },
  };
}

/** An unzipped export: its files read through the source's checked reads, never through a link. */
function gatherFolder(
  path: string,
  mtimeMs: number,
  refused: NotionSource["refused"],
): { files: Raw[]; mtimeMs: number; close: () => void } {
  const listing = listFolder(path);
  for (const s of listing.skipped)
    refused.push({ path: s.path, why: s.why === "link" ? "a link" : "not a plain file" });
  // A page or row left in iCloud would leave its table's privacy unknown (Codex): none is imported
  // until every file is on this Mac.
  if (listing.notDownloaded.length)
    throw new ZipError(
      `${listing.notDownloaded.length.toLocaleString("en-GB")} of its files are not downloaded from iCloud yet. Choose the .zip Notion gave you, or download its unzipped folder in Finder and choose that folder.`,
    );
  for (const l of listing.leftOut) refused.push({ path: l.path, why: "a hidden folder" });
  const files: Raw[] = [];
  for (const f of listing.files) {
    const note = /\.md$/i.test(f.path);
    if (f.size > LIMITS.attachment || (note && f.size > LIMITS.note)) {
      refused.push({ path: f.path, why: "too large to import" });
      continue;
    }
    // A note is read only up to the note limit, whatever size it had when listed.
    const max = note ? LIMITS.note : LIMITS.attachment;
    files.push({ path: f.path, size: f.size, read: () => readListed(listing, f, max) });
  }
  // Notion names every page and database with its id: a folder with none is not an export (a whole
  // Documents folder chosen by mistake is never converted).
  if (!files.some((f) => /\s[0-9a-f]{32}(_all)?\.(md|csv)$/i.test(f.path)))
    throw new ZipError(
      `There is no Notion export at ${path}: choose the .zip Notion gave you, or the folder it unzipped into.`,
    );
  return { files, mtimeMs, close: () => {} };
}

/** The folder every file shares at the top (Notion's `Export-…/`), dropped from every path. */
function commonTop(files: Raw[]): string {
  const tops = new Set(files.map((f) => (f.path.includes("/") ? f.path.split("/")[0] : "")));
  const [only] = [...tops];
  return tops.size === 1 && only && !split(only).id ? `${only}/` : "";
}

const decode = (s: string) => {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
};

export interface NotionRead extends NotionSource {
  close: () => void;
}

/**
 * Read a Notion export into a vault-shaped source: proposed paths by title, converted text, and a
 * listing the planner reads like an Obsidian vault's.
 */
export function readNotion(path: string): NotionRead {
  const refused: NotionSource["refused"] = [];
  const g = gather(path, refused);
  const raw = new Spool();
  const converted = new Spool();
  const pictures = new Spool();
  const close = g.close;
  g.close = () => {
    close();
    raw.close();
    converted.close();
    pictures.close();
  };
  try {
    return readGathered(path, g, refused, raw, converted, pictures);
  } catch (error) {
    g.close();
    throw error;
  }
}

function readGathered(
  path: string,
  g: ReturnType<typeof gather>,
  refused: NotionSource["refused"],
  rawStore: Spool,
  convertedStore: Spool,
  pictureStore: Spool,
): NotionRead {
  const top = commonTop(g.files);
  const files = g.files.map((f) => ({ ...f, path: f.path.slice(top.length) }));
  const byExport = new Map(files.map((f) => [f.path, f]));
  // Only the current database's CSVs are kept in memory, however many databases the export holds.
  let csv: { path: string; rows: string[][] } | undefined;
  const csvOf = (p: string | undefined): string[][] => {
    if (!p) return [];
    if (csv?.path !== p) {
      const bytes = byExport.get(p)?.read();
      csv = { path: p, rows: parseCsv(bytes?.toString("utf8").replace(/^\uFEFF/, "") ?? "") };
    }
    return csv.rows;
  };

  // 1. Pages and databases by id, with their titles.
  const texts = new SpoolTexts(rawStore);
  const titleOf = new Map<string, string>();
  // Pages whose text contains an inline picture address get a folder of their own. This also
  // includes examples in code and pictures later refused, so the folder may hold only the note.
  const pictured = new Set<string>();
  for (const f of files) {
    if (!/\.md$/i.test(f.path)) continue;
    const bytes = f.read();
    const text = bytes.toString("utf8");
    texts.set(f.path, text);
    if (/\]\(data:image\/(?:png|jpeg|gif|webp);base64,[A-Za-z0-9+/=]+\)/i.test(text))
      pictured.add(f.path);
    const heading = /^#\s+(.+?)\s*$/m.exec(text)?.[1];
    let title = heading ?? split(f.path.split("/").at(-1) as string).name;
    if (/^untitled$/i.test(title.trim())) {
      // An untitled page takes its first line of words.
      const first = text.split("\n").find((l) => l.trim() && !l.startsWith("#"));
      title = first
        ? first
            // A link shows its words, never its address (migration gate, 26 November 2026).
            .replace(/!?\[([^\]\n]*)\]\([^)\n]*\)/g, (_, label: string) =>
              label.startsWith("data:") ? "" : label,
            )
            .replace(/[#*_`>[\]]/g, "")
            .trim()
            .slice(0, 60)
        : "Untitled";
    }
    titleOf.set(f.path, title);
  }
  const databases = new Map<string, { csv?: string; all?: string; name: string }>();
  for (const f of files) {
    const m = DATABASE_CSV.exec(f.path);
    if (!m) continue;
    const key = `${m[1]} ${m[2]}`;
    const d = databases.get(key) ?? {
      name: split((m[1] as string).split("/").at(-1) as string).name,
    };
    if (m[3]) d.all = f.path;
    else d.csv = f.path;
    databases.set(key, d);
  }
  // A shortened id names a view of a database the export holds in full elsewhere: links to it go to
  // that database's note, and it is carried no further. With no such database, or more than one, it
  // is a file like any other.
  const viewOf = new Map<string, string>();
  const byShortId = new Map<string, string[]>();
  for (const k of databases.keys()) {
    const id = /\s([0-9a-f]{32})$/i.exec(k)?.[1]?.toLowerCase();
    if (id) {
      const short = `${id.slice(0, 4)}-${id.slice(-4)}`;
      pushTo(byShortId, short, k);
    }
  }
  for (const f of files) {
    const short = SHORT_VIEW.exec(f.path);
    if (!short) continue;
    const full = byShortId.get(`${short[2]}-${short[3]}`.toLowerCase()) ?? [];
    if (full.length === 1) viewOf.set(f.path, full[0] as string);
  }

  // Each page's and database's own folder, by its export path (no slash at the end): `Name <id>/`,
  // or in newer exports `Name/` with the id left off, taken only when one page or database of that
  // name sits beside it (migration gate F5, 26 November 2026: pages sat beside their folders).
  const folders = new Set<string>();
  for (const f of files) {
    const parts = f.path.split("/");
    for (let i = 1; i < parts.length; i++) folders.add(parts.slice(0, i).join("/"));
  }
  // Databases first: where a database and a page share a name and id (Notion writes a database's
  // page as .md beside its CSV), the rows' folder is the database's, so its rows pair and its table
  // note is private when a row is.
  const owners = [
    ...databases.keys(),
    ...files.filter((f) => /\.md$/i.test(f.path)).map((f) => f.path),
  ];
  const bare = (owner: string) => owner.replace(/\.md$/i, "");
  const withoutId = (owner: string): string | undefined => {
    const b = bare(owner);
    const m = ID.exec(b.split("/").at(-1) as string);
    if (!m) return undefined;
    const dir = posix.dirname(b) === "." ? "" : `${posix.dirname(b)}/`;
    return `${dir}${m[1]}`;
  };
  // A database and its page (one name, one id) count once.
  const sameName = new Map<string, number>();
  for (const o of new Set(owners.map(bare))) {
    const n = withoutId(o);
    if (n) sameName.set(n, (sameName.get(n) ?? 0) + 1);
  }
  const ownerSet = new Set(owners.map(bare));
  const folderOf = new Map<string, string>();
  const ownerOfFolder = new Map<string, string>();
  for (const o of owners) {
    const n = withoutId(o);
    const folder = folders.has(bare(o))
      ? bare(o)
      : n && sameName.get(n) === 1 && folders.has(n) && !ownerSet.has(n)
        ? n
        : undefined;
    if (folder && !ownerOfFolder.has(folder)) {
      folderOf.set(o, folder);
      ownerOfFolder.set(folder, o);
    }
  }
  /** The databases whose rows' folder holds a path, nearest first (a database inside another's rows). */
  const databasesAbove = (path: string): string[] => {
    const out: string[] = [];
    for (let dir = posix.dirname(path); dir !== "." && dir !== ""; dir = posix.dirname(dir)) {
      const owner = ownerOfFolder.get(dir);
      if (owner && databases.has(owner)) out.push(owner);
    }
    return out;
  };
  /** Every page and database whose folder holds a path, nearest first. */
  const ownersAbove = (path: string): string[] => {
    const out: string[] = [];
    for (let dir = posix.dirname(path); dir !== "." && dir !== ""; dir = posix.dirname(dir)) {
      const owner = ownerOfFolder.get(dir);
      if (owner) out.push(owner);
    }
    return out;
  };

  const hasChildren = (pagePath: string) => folderOf.has(pagePath) || pictured.has(pagePath);
  // Each database's rows paired with their pages, before anything is named, so a page that becomes a
  // table row only never takes a name a kept note or the table would have had.
  const notion: NotionTables = {
    rowsOnly: 0,
    pages: 0,
    notice:
      "Notion's export leaves out page icons: add an emoji at the start of a name to show it.",
  };
  /** Each database's rows, in order: the page paired with the row (if one is), and whether it is the row only. */
  const pairing = new Map<string, { page?: string; like?: string[][]; only: boolean }[]>();
  /** Row pages carried by their table row alone, each with its database. */
  const rowOnlyOf = new Map<string, string>();
  // Each folder's pages, for pairing a database's rows without a scan of every file per database.
  const pagesIn = new Map<string, Raw[]>();
  for (const f of files)
    if (/\.md$/i.test(f.path)) {
      const dir = posix.dirname(f.path);
      pushTo(pagesIn, dir, f);
    }
  // A refused file's path within the export: a split export's part (`Part-1.zip/`) and the top folder
  // dropped, as every file's path is.
  const refusedPaths = refused.flatMap((r) =>
    [r.path, r.path.replace(/^[^/]+\.zip\//i, "")]
      .filter((p) => p.startsWith(top))
      .map((p) => p.slice(top.length)),
  );
  const refusedFolders = new Set(refusedPaths.flatMap(foldersAbove));
  for (const [key, d] of databases) {
    if (!(d.all ?? d.csv)) continue;
    const rows = databaseRows(csvOf(d.csv), csvOf(d.all));
    const header = rows[0] ?? [];
    const rowsFolder = folderOf.get(key);
    const pages = rowsFolder === undefined ? [] : (pagesIn.get(rowsFolder) ?? []);
    notion.pages += pages.length;
    // Rows pair with their pages by title (the CSV has no page id), each page once.
    const used = new Set<string>();
    // A page's own values, from its `Key: Value` lines, to tell pages of one title apart.
    const valuesOf = (p: Raw) =>
      new Map(
        (texts.get(p.path) ?? "")
          .split("\n")
          .map((l) => /^([^:\n]{1,80}):\s(.*)$/.exec(l))
          .filter((m): m is RegExpExecArray => m !== null)
          .map((m) => [m[1] as string, m[2] as string]),
      );
    const pairs: { page?: string; like?: string[][]; only: boolean }[] = [];
    const byTitle = new Map<string, Raw[]>();
    for (const p of pages) {
      const t = titleOf.get(p.path) ?? "";
      pushTo(byTitle, t, p);
    }
    for (const row of rows.slice(1)) {
      const same = (byTitle.get(row[0] ?? "") ?? []).filter((p) => !used.has(p.path));
      // Two pages of one title: the one whose values match the row's; a tie is said, not guessed.
      const score = (p: Raw) => {
        const v = valuesOf(p);
        return header.slice(1).filter((h, i) => v.get(h) === row[i + 1]).length;
      };
      const ranked = same.map((p) => ({ p, n: score(p) })).sort((a, b) => b.n - a.n);
      const tie = ranked.length > 1 && ranked[0]?.n === ranked[1]?.n;
      const page = tie ? undefined : ranked[0]?.p;
      if (tie)
        refused.push({
          path: `${key}: ${row[0]}`,
          why: "a database row whose page could not be told from another of its title; listed without a link",
        });
      if (page) used.add(page.path);
      const only =
        !!page &&
        !hasChildren(page.path) &&
        // A file refused from its folder (with its id or without) keeps the page a note: safer kept.
        ![bare(page.path), withoutId(page.path)].some(
          (folder) => folder && refusedFolders.has(folder),
        ) &&
        isRowOnly(texts.get(page.path) ?? "", header, row);
      if (only && page) {
        rowOnlyOf.set(page.path, key);
        notion.pages--;
      }
      // A row with no page, or carried by its row alone (a tie's pages are kept as notes).
      if ((!page && !tie) || only) notion.rowsOnly++;
      pairs.push({ ...(page ? { page: page.path } : {}), only });
    }
    // A row whose page was not found: any page of its title, or one no row took (a row with no title,
    // a title with a space at its end), may be its own, and counts for what its cells link.
    // One list for all such rows, and one a title, never copied: an export can hold thousands of both.
    const free = pages.filter((p) => !used.has(p.path)).map((p) => p.path);
    const titled = new Map([...byTitle].map(([t, ps]) => [t, ps.map((p) => p.path)]));
    pairs.forEach((pair, i) => {
      if (!pair.page) pair.like = [titled.get(rows[i + 1]?.[0] ?? "") ?? [], free];
    });
    pairing.set(key, pairs);
  }

  const proposed = new Map<string, string>();
  // Names taken, and for each name asked for the next number to try, so many notes of one name
  // never retry from 2 each time.
  const claimer = () => {
    const taken = new Set<string>();
    const next = new Map<string, number>();
    return (p: string) => {
      let out = p;
      let n = next.get(p.toLowerCase()) ?? 2;
      while (taken.has(out.toLowerCase())) {
        const dot = p.lastIndexOf(".");
        out = dot > p.lastIndexOf("/") ? `${p.slice(0, dot)} ${n}${p.slice(dot)}` : `${p} ${n}`;
        n++;
      }
      next.set(p.toLowerCase(), n);
      taken.add(out.toLowerCase());
      return out;
    };
  };
  const claim = claimer();
  const claimFolder = claimer();
  // Each page's and database's own folder in the vault, claimed shallowest first, so two folders whose
  // pages show one title never merge (Codex: `Plan <id>` and `Plan 1 <id>`, both headed Plan).
  const folderNamed = new Map<string, string>();
  const outDir = (exportFolder: string): string => {
    if (exportFolder === "" || exportFolder === ".") return "";
    const owner = ownerOfFolder.get(exportFolder);
    const named = owner ? folderNamed.get(owner) : undefined;
    if (named !== undefined) return named;
    const parent = outDir(posix.dirname(exportFolder));
    const seg = exportFolder.split("/").at(-1) as string;
    const t = (owner && titleOf.get(owner)) ?? split(seg).name;
    return [parent, portableName(t) || "Untitled"].filter(Boolean).join("/");
  };
  const ownTitle = (owner: string) =>
    databases.has(owner)
      ? portableName(databases.get(owner)?.name ?? "") || "Database"
      : portableName(titleOf.get(owner) ?? "Untitled") || "Untitled";
  const withFolders = [...new Set([...folderOf.keys(), ...pictured])]
    .filter((o) => !rowOnlyOf.has(o))
    .sort((a, b) => bare(a).split("/").length - bare(b).split("/").length || a.localeCompare(b));
  for (const o of withFolders) {
    const dir = posix.dirname(bare(o));
    folderNamed.set(
      o,
      claimFolder([outDir(dir === "." ? "" : dir), ownTitle(o)].filter(Boolean).join("/")),
    );
  }
  const folderTitle = outDir;
  // Pages first, shallowest first, so a parent's folder is named before its children.
  const ordered = [...files].sort(
    (a, b) => a.path.split("/").length - b.path.split("/").length || a.path.localeCompare(b.path),
  );
  for (const f of ordered) {
    if (rowOnlyOf.has(f.path)) continue;
    const dir = posix.dirname(f.path) === "." ? "" : posix.dirname(f.path);
    const folder = folderTitle(dir);
    if (/\.md$/i.test(f.path)) {
      const name = portableName(titleOf.get(f.path) ?? "Untitled") || "Untitled";
      const own = folderNamed.get(f.path);
      proposed.set(
        f.path,
        // A page with its own folder is that folder's note, named as the folder (`Plan 2/Plan 2.md`).
        claim(
          own
            ? `${own}/${own.split("/").at(-1)}.md`
            : [folder, `${name}.md`].filter(Boolean).join("/"),
        ),
      );
    } else if (databaseCsv(f.path) || viewOf.has(f.path)) {
    } else {
      // A file stays in its page's folder (Notion names many `Untitled.png`, so never one shared folder).
      const s = split(f.path.split("/").at(-1) as string);
      const name = portableName(`${s.name}${s.ext}`) || `file${s.ext}`;
      proposed.set(f.path, claim([folder, name].filter(Boolean).join("/")));
    }
  }
  // Each database: a note with a table of its rows, beside its rows.
  for (const [key, d] of databases) {
    const dir = posix.dirname(key) === "." ? "" : posix.dirname(key);
    const name = portableName(d.name) || "Database";
    const own = folderNamed.get(key);
    proposed.set(
      `${key}.csv`,
      claim(
        own
          ? `${own}/${own.split("/").at(-1)}.md`
          : [folderTitle(dir), `${name}.md`].filter(Boolean).join("/"),
      ),
    );
  }
  // Pages carried by their table row alone, named last: never written, kept for the privacy checks.
  const rowOnly = new Map<string, string>();
  for (const [page, key] of rowOnlyOf) {
    const dir = posix.dirname(page) === "." ? "" : posix.dirname(page);
    const name = portableName(titleOf.get(page) ?? "Untitled") || "Untitled";
    proposed.set(page, claim([folderTitle(dir), `${name}.md`].filter(Boolean).join("/")));
    rowOnly.set(page, proposed.get(`${key}.csv`) as string);
  }

  // 3. Text: links to pages and files become wikilinks to their new places; row pages' properties.
  /** Each id's pages and databases, by their export paths, made once when the first link asks. */
  let ids: Map<string, string[]> | undefined;
  const idsOf = () => {
    if (ids) return ids;
    ids = new Map();
    for (const p of proposed.keys()) {
      const id = split(p.split("/").at(-1) as string).id;
      if (id) pushTo(ids, id, p);
    }
    return ids;
  };
  /** What a link reaches: its new place, and the row page it named if that page is a table row only. */
  const target = (fromExport: string, href: string): { to: string; row?: string } | undefined => {
    const clean = decode(href.split("#")[0] as string);
    const reach = (exportPath: string) => {
      // A link to a database's CSV (`…_all.csv` or the view's) reaches its table note.
      const csv = DATABASE_CSV.exec(exportPath);
      const view = viewOf.get(exportPath);
      const p = view ? `${view}.csv` : csv ? `${csv[1]} ${csv[2]}.csv` : exportPath;
      const table = rowOnly.get(p);
      if (table) return { to: table, row: p };
      const to = proposed.get(p);
      return to ? { to } : undefined;
    };
    const notion = /notion\.so\/.*?([0-9a-f]{32})/i.exec(href)?.[1];
    if (notion) {
      // The page or database whose own name carries the id, never one inside its folder.
      const first = idsOf().get(notion.toLowerCase())?.[0];
      return first ? reach(first) : undefined;
    }
    if (/^[a-z]+:/i.test(clean)) return undefined;
    const byPath = reach(posix.normalize(posix.join(posix.dirname(fromExport), clean)));
    if (byPath) return byPath;
    // Not where the link says, but in the export by the id in its name: a database linked as a CSV
    // that Notion wrote as a page, or a page in another folder (migration gate, 26 November 2026).
    const id = /\s([0-9a-f]{32})(?:_all)?\.(?:md|csv)$/i.exec(clean)?.[1]?.toLowerCase();
    if (!id) return undefined;
    const found = idsOf().get(id) ?? [];
    return found.length === 1 ? reach(found[0] as string) : undefined;
  };
  const strip = (p: string) => p.replace(/\.md$/i, "");
  const converted = new SpoolTexts(convertedStore);
  // Pictures Notion wrote into the text itself (`[data:image/png;base64,…](data:image/png;…)`): each
  // becomes a file beside its note, shown as a picture (22 October 2026: they showed as text).
  const pictures = new Map<string, { size: number; from: string }>();
  const PICTURE = /^data:image\/(png|jpeg|gif|webp);base64,([A-Za-z0-9+/=]+)$/i;
  const EXT: Record<string, string> = { png: ".png", jpeg: ".jpg", gif: ".gif", webp: ".webp" };
  const picture = (exportPath: string, href: string): string | null => {
    const m = PICTURE.exec(href);
    if (!m) return null;
    const bytes = Buffer.from(m[2] as string, "base64");
    if (bytes.length === 0 || bytes.length > LIMITS.resource) return null;
    const note = proposed.get(exportPath) ?? "Untitled.md";
    const dir = posix.dirname(note) === "." ? "" : posix.dirname(note);
    const name = strip(note.split("/").at(-1) as string);
    const at = claim(
      [dir, `${name} picture${EXT[(m[1] as string).toLowerCase()]}`].filter(Boolean).join("/"),
    );
    pictureStore.set(at, bytes);
    pictures.set(at, { size: bytes.length, from: exportPath });
    return `![[${at}]]`;
  };
  const cells: NotionSource["cells"] = [];
  // A list of pages by the names they get, worked out once for each list.
  const namedLists = new Map<string[], string[]>();
  const namedList = (list: string[]): string[] => {
    let named = namedLists.get(list);
    if (!named) {
      named = list.map((p) => proposed.get(p)).filter((p): p is string => p !== undefined);
      namedLists.set(list, named);
    }
    return named;
  };
  for (const [key, d] of databases) {
    const pairs = pairing.get(key);
    if (!pairs) continue;
    const table = proposed.get(`${key}.csv`);
    const rows = databaseRows(csvOf(d.csv), csvOf(d.all));
    const header = rows[0] ?? [];
    const cell = (s: string) => s.replace(/\|/g, "\\|").replace(/\r?\n|\r/g, " ");
    const lines = [
      `| ${header.map(cell).join(" | ")} |`,
      `| ${header.map(() => "---").join(" | ")} |`,
    ];
    rows.slice(1).forEach((row, i) => {
      const { page, only } = pairs[i] ?? { only: false };
      const first =
        page && !only
          ? `[[${strip(proposed.get(page) as string)}\\|${cell(row[0] ?? "")}]]`
          : cell(row[0] ?? "");
      const line = `| ${[first, ...row.slice(1).map(cell)].join(" | ")} |`;
      lines.push(line);
      // A link in a row's cell is its page's as much as the table's (Codex, 12 December 2026).
      const { page: own, like = [] } = pairs[i] ?? {};
      const pages = (own ? [[own]] : like).map(namedList).filter((l) => l.length > 0);
      if (table && pages.length && row.some((c) => /[[<]|:\/\//.test(c)))
        // Under an empty heading of the same width: a link in the heading is the table's alone.
        cells.push({
          table,
          text: `|${" |".repeat(header.length)}\n${lines[1]}\n${line}\n`,
          pages,
        });
    });
    converted.set(`${key}.csv`, `${lines.join("\n")}\n`);
  }

  const rewrittenLinks = new Map<string, Map<string, number>>();
  for (const [exportPath, text] of texts) {
    const links = new Map<string, number>();
    const counted = (link: string) => {
      const raw = link
        .replace(/^!?\[\[/, "")
        .slice(0, -2)
        .normalize("NFC");
      links.set(raw, (links.get(raw) ?? 0) + 1);
      return link;
    };
    let t = text.replace(/\r\n?/g, "\n");
    // The heading Notion writes repeats the title, which is the note's name now.
    t = t.replace(/^#\s+.+\n+/, "");
    t = convertLines(t, (href, bang, label) => {
      const shown = picture(exportPath, href);
      if (shown) return shown;
      const reached = target(exportPath, href);
      if (!reached) return null;
      const to = reached.to;
      // A row carried by its table: the table note has none of the page's headings. An empty label
      // shows the table's name, never the row's title, which may be a private page's words.
      if (reached.row)
        return counted(`[[${strip(to)}|${label || strip(to.split("/").at(-1) as string)}]]`);
      const anchor = href.includes("#") ? `#${decode(href.slice(href.indexOf("#") + 1))}` : "";
      if (!/\.md$/i.test(to))
        return counted(bang ? `![[${to}]]` : `[[${to}|${label || to.split("/").at(-1)}]]`);
      if (bang) return counted(`![[${strip(to)}${anchor}]]`);
      return counted(`[[${strip(to)}${anchor}|${label || strip(to.split("/").at(-1) as string)}]]`);
    });
    // A database row's page: its `Key: Value` lines become properties, by the database's columns.
    const db = databasesAbove(exportPath)[0];
    if (db) {
      const d = databases.get(db);
      t = rowProperties(t, csvOf(d?.all ?? d?.csv)[0] ?? []);
    }
    converted.set(exportPath, t);
    const at = proposed.get(exportPath);
    if (at && links.size) rewrittenLinks.set(at, links);
  }

  // Each database's table note is made from its rows: private if any row is.
  const derived = new Map<string, string[]>();
  const derive = (to: string | undefined, from: (string | undefined)[]) => {
    if (!to) return;
    const add = from.filter((p): p is string => p !== undefined && p !== to);
    if (add.length) derived.set(to, [...new Set([...(derived.get(to) ?? []), ...add])]);
  };
  // A table from its rows' pages, by pairing and by folder: a row page found either way makes it private.
  const rowsBelow = new Map<string, string[]>();
  for (const f of files)
    if (/\.md$/i.test(f.path)) for (const k of databasesAbove(f.path)) pushTo(rowsBelow, k, f.path);
  for (const key of databases.keys())
    derive(
      proposed.get(`${key}.csv`),
      // And from the database's own page (one name, one id), whose title the table carries (Codex).
      [
        `${key}.md`,
        ...(pairing.get(key) ?? []).map((r) => r.page),
        ...(rowsBelow.get(key) ?? []),
      ].map((p) => (p ? proposed.get(p) : undefined)),
    );
  // Whatever sits in a page's folder carries its title in its path: private when the page is
  // (Codex: a private page's title named its public child's folder).
  const above = new Map<string, string[]>();
  // A database Notion wrote a page for too, under the same name and id: what the page is, its table
  // and everything in its folder are (Codex, 12 December 2026).
  const pagesNamed = new Map<string, string[]>();
  for (const f of files) if (/\.md$/i.test(f.path)) pushTo(pagesNamed, bare(f.path), f.path);
  const pagesOf = new Map(
    [...databases.keys()].map((key) => [proposed.get(`${key}.csv`), pagesNamed.get(key) ?? []]),
  );
  for (const [exportPath, out] of proposed) {
    const owners = [
      ...(pagesOf.get(out) ?? []).filter((p) => p !== exportPath),
      ...ownersAbove(exportPath).flatMap((o) =>
        databases.has(o) ? [`${o}.csv`, ...(pagesNamed.get(o) ?? [])] : [o],
      ),
    ]
      .map((o) => proposed.get(o))
      .filter((p): p is string => p !== undefined && p !== out);
    if (owners.length) above.set(out, owners);
    derive(out, owners);
  }
  // A page refused unread (too large, a link, encrypted) may have been private, and its title stands
  // in its tables' rows and its folder's name: named by a path the listing never holds, it makes
  // those private (unknown is private, rule 8; Codex, 13 December 2026). Folders are looked up, so
  // the cost follows the files and not files times refusals.
  const unread = refused
    .filter((r) => r.why !== SECOND_COPY && r.why !== ODD_NAME)
    .flatMap((r) => [r, { ...r, path: r.path.replace(/^[^/]+\.zip\//i, "") }])
    .filter((r) => /\.md$/i.test(r.path) || r.why === "a link");
  if (unread.length) {
    // In `above` too, so a file such a note uses is private with it.
    const underUnread = (out: string | undefined) => {
      if (!out) return;
      derive(out, [NOT_LISTED]);
      pushTo(above, out, NOT_LISTED);
    };
    const names = (owner: string) =>
      [bare(owner), withoutId(owner)].filter((n): n is string => !!n);
    const unreadFolders = new Set(unread.flatMap((r) => names(r.path)));
    // A link may have stood in place of the rows' folder itself.
    const around = new Set(unread.flatMap((r) => [...foldersAbove(r.path), r.path]));
    for (const key of databases.keys()) {
      // Its exact folder always: with only refused pages in it, no file read shows it is there.
      const own = [bare(key), folderOf.get(key) ?? withoutId(key)];
      // Its rows' folder holds the page, or the page is the database's own (one name, one id).
      if (own.some((n) => n && around.has(top + n)) || unreadFolders.has(top + bare(key)))
        underUnread(proposed.get(`${key}.csv`));
    }
    for (const [exportPath, out] of proposed)
      if (foldersAbove(top + exportPath).some((d) => unreadFolders.has(d))) underUnread(out);
  }
  // A picture from a page's own text carries the page's title and its folders' in its path: private
  // when the page is, or anything above it.
  for (const [at, pic] of pictures) {
    const page = proposed.get(pic.from);
    derive(at, [page, ...(derived.get(page ?? "") ?? [])]);
  }

  // 4. The listing the planner reads: one file per proposed path.
  const listingFiles: SourceFile[] = [];
  const reads = new Map<string, () => Buffer>();
  const origin = new Map<string, string>();
  let ino = 1;
  for (const [exportPath, p] of proposed) {
    const convertedSize = convertedStore.files.get(exportPath)?.size;
    const raw = byExport.get(exportPath);
    const read =
      convertedSize !== undefined
        ? () => convertedStore.get(exportPath) as Buffer
        : () => (raw as Raw).read();
    const size = convertedSize ?? raw?.size ?? 0;
    listingFiles.push({ path: p, size, mtimeMs: g.mtimeMs, ino: ino++, dev: 0 });
    reads.set(p, read);
    origin.set(p, exportPath);
  }
  for (const [p, pic] of pictures) {
    listingFiles.push({ path: p, size: pic.size, mtimeMs: g.mtimeMs, ino: ino++, dev: 0 });
    reads.set(p, () => pictureStore.get(p) as Buffer);
    origin.set(p, pic.from);
  }
  rawStore.close();
  listingFiles.sort((a, b) => a.path.localeCompare(b.path));
  checkOutput(listingFiles);
  return {
    listing: { root: path, files: listingFiles, skipped: [], notDownloaded: [], leftOut: [] },
    read: (f) => {
      const r = reads.get(f.path);
      if (!r) throw new ZipError(`${f.path} is not in the export.`);
      return r();
    },
    refused,
    origin,
    derived,
    above,
    cells,
    tableRows: new Map([...rowOnly].map(([p, table]) => [proposed.get(p) as string, table])),
    ...(databases.size ? { notion } : {}),
    rewrittenLinks,
    close: g.close,
  };
}

/** Compare all cells by column, including repeated rows, before trusting the saved view's order. */
function databaseRows(view: string[][], all: string[][]): string[][] {
  if (!all.length) return view;
  if (!view.length) return all;
  const vh = view[0] as string[];
  const ah = all[0] as string[];
  // Ambiguous headings or irregular rows: keep every cell in the full export, even unheaded ones.
  if (
    new Set(vh).size !== vh.length ||
    new Set(ah).size !== ah.length ||
    all.some((r) => r.length !== ah.length) ||
    view.some((r) => r.length !== vh.length)
  )
    return all;
  // The title column (first in `_all.csv`, as Notion writes it) stays first: rows pair with their
  // pages by it, and the first cell links to the row's note.
  const title = ah[0] as string;
  const columns = [
    title,
    ...vh.filter((h) => h !== title),
    ...ah.filter((h) => h !== title && !vh.includes(h)),
  ];
  const reorder = (row: string[], from: string[]) => columns.map((h) => row[from.indexOf(h)] ?? "");
  const rows = all.slice(1).map((r) => reorder(r, ah));
  const counts = new Map<string, number>();
  for (const row of rows) {
    const key = JSON.stringify(row);
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  const complete =
    vh.length === ah.length &&
    vh.every((h) => ah.includes(h)) &&
    view.length === all.length &&
    view.slice(1).every((row) => {
      const key = JSON.stringify(reorder(row, vh));
      const count = counts.get(key) ?? 0;
      counts.set(key, count - 1);
      return count > 0;
    });
  return complete ? [columns, ...view.slice(1).map((r) => reorder(r, vh))] : [columns, ...rows];
}

/** Only discard words whose exact values are already in this row. Anything unclear stays. */
function isRowOnly(text: string, header: string[], row: string[]): boolean {
  if (new Set(header).size !== header.length) return false;
  const lines = text.replace(/\r\n?/g, "\n").split("\n");
  if (lines.shift() !== `# ${row[0]}`) return false;
  const seen = new Set<string>();
  for (const line of lines) {
    if (!line.trim()) continue;
    const m = /^([^:\n]{1,80}): (.*)$/.exec(line);
    if (!m || /!?\[[^\]]*\]\(|!\[\[|data:image\//i.test(line)) return false;
    const key = m[1] as string;
    const col = header.indexOf(key);
    if (col < 0 || seen.has(key) || m[2] !== row[col]) return false;
    seen.add(key);
  }
  return true;
}

/**
 * A row page's `Key: Value` lines at its top, for the database's own columns, as properties. Values
 * stay text, quoted for YAML; anything unclear is left in the note as it was.
 */
function rowProperties(text: string, columns: string[]): string {
  const lines = text.split("\n");
  const props: [string, string][] = [];
  let i = 0;
  while (i < lines.length && lines[i]?.trim() === "") i++;
  for (; i < lines.length; i++) {
    const m = /^([^:\n]{1,80}):\s(.*)$/.exec(lines[i] as string);
    if (!m || !columns.includes(m[1] as string)) break;
    props.push([m[1] as string, m[2] as string]);
  }
  if (props.length === 0) return text;
  const yaml = props.map(([k, v]) => `${JSON.stringify(k)}: ${JSON.stringify(v)}`).join("\n");
  return `---\n${yaml}\n---\n${lines.slice(i).join("\n").replace(/^\n+/, "\n")}`;
}
