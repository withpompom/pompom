// The plan for moving a notebook in (docs/migrate-plan.md, sections 1, 2, 4 and 5b): every source
// file mapped to its place in the vault, every link that would reach something else rewritten to
// reach what it reached in the source, and the report the user approves. Nothing is written here; the
// plan is worked out whole, against the vault as it will be, before anything is.
import { createHash } from "node:crypto";
import { portableName } from "../files/names.ts";
import { LinkResolver, type NoteNames } from "../links/resolve.ts";
import { hidesProperties, type LinkRef, parseNote, privacyTags } from "../markdown/parse.ts";
import { propertiesAt } from "../markdown/properties-at.ts";
import { noteMarkedAsScreenshot } from "../privacy/classify.ts";
import { defuseRepeats } from "../tasks/repeat.ts";
import { clashKey } from "../vault/paths.ts";
import { isBlankNote } from "../vault/settings.ts";
import { SOURCE_NAME, type SourceKind } from "./kinds.ts";
import { dateFromPath, dayFromName } from "./moment.ts";
import type { ObsidianSettings } from "./obsidian.ts";
import {
  checkOutput,
  hashOf,
  type ImportRead,
  type NotionTables,
  SourceError,
  type SourceFile,
  type SourceListing,
} from "./source.ts";
import { Spool } from "./spool.ts";

/** The user's answers on the report; "decide for me" leaves each at its safe default. */
export interface Choices {
  /** Source folders (`/`-separated) whose notes become private. */
  privateFolders?: string[] | undefined;
  /** Tags (without `#`) whose notes become private. */
  privateTags?: string[] | undefined;
  /** Source folders whose tasks may remind (decision 1); none by default. */
  remindFolders?: string[] | undefined;
  /**
   * Notes named by a day in another way than the daily notes' format (an older format, or by
   * hand): daily notes too. On unless the user says no (22 October 2026: that is the most case);
   * the report lists each, so a note about a day rather than its note can be left out.
   */
  otherDays?: boolean | undefined;
}

/** The vault as it is: its files and notes' names, and a way to read a note of it. */
export interface VaultNow {
  files: string[];
  notes: NoteNames[];
  /** Existing notes with a link whose target name is one of these keys. */
  linkSources: (keys: string[]) => string[];
  read: (path: string) => string | null;
  /** The vault's own private tags: a note arriving with one is private here too. */
  privateTags?: string[];
}

export interface PlannedFile {
  source: string;
  target: string;
  kind: "note" | "file";
  private: boolean;
  size: number;
  /** The hash of the source's bytes when read: checked again as it is copied. */
  hash: string;
  /** For a note whose repeat markers become plain words as it is written (apply.ts, arriving): the hash it then has. */
  plainHash?: string;
  /** The day it is the daily note of. */
  day?: string;
  /** It goes in the place of the day's own note here, which has no words yet: that note's hash. */
  fills?: string;
  /** For a note whose text changes on the way in (links rewritten): the new text. */
  text?: string;
  /** Whether the note has open tasks: they stay quiet unless its folder may remind. */
  tasks?: boolean;
  /** Why its name differs from the source's, when it does. */
  renamed?: "portable" | "clash" | "daily" | "inert" | "folder" | "private" | "existing link";
}

export interface Rewrite {
  note: string;
  from: string;
  to: string;
}

export interface Report {
  from: SourceKind;
  notion?: NotionTables;
  source: string;
  counts: {
    notes: number;
    daily: number;
    files: number;
    folders: number;
    private: number;
    linksRewritten: number;
    tasksWithDates: number;
  };
  /** The folders it will make, each with how many files go in. */
  tree: { folder: string; files: number }[];
  needs: {
    /** A day that has a note already, or two in the source: both kept, the arriving as `… 2`. */
    dayClashes: { day: string; kept: string; first?: string }[];
    /** Links that reach nothing in the source: kept as written; `now`, what they would reach here. */
    missingLinks: { note: string; link: string; now?: string }[];
    /** Links that could not be written again safely, or in properties: kept as written. */
    unclearLinks: { note: string; link: string; why: string }[];
    /** A link in one of the user's notes that would reach something else once these arrive. */
    existingLinks: { note: string; link: string; now: string | null; after: string | null }[];
    /** Suggestions for privacy, each the user's to accept. */
    looksPrivate: { folders: string[]; tags: string[]; wordMatches: number };
    /** Over history's 20 MB limit: arrive, but kept out of history. */
    tooLarge: string[];
    /** Notes named by a day outside the daily notes' format: daily notes unless the user says no. */
    otherDays: { note: string; day: string }[];
    /**
     * Notes whose own properties carry the screenshot mark (`screenshot` with any value but
     * false, or `captured: screenshot`): kept from Pompom's cloud model until the user removes it.
     */
    screenshotMarked: string[];
  };
  /** What does not carry over, and why. */
  notCarried: { why: string; paths: string[]; count: number }[];
  /** Names that changed, and why. */
  renamed: { from: string; to: string; why: string }[];
  /** Files whose names Pompom gives meaning to, made inert. */
  inert: { from: string; to: string }[];
  bytes: number;
  token: string;
}

export interface Plan {
  close?: () => void;
  files: PlannedFile[];
  report: Report;
  /** The choices in force: the user's, or for what the user left, "decide for me". */
  choices: Choices;
  /** A fingerprint of the user's notes whose links the arriving names touch: checked between batches. */
  watch: () => string;
}

const HISTORY_LIMIT = 20 * 1024 * 1024;
/** Folder and tag names that suggest privacy (section 4). */
const PRIVATE_NAMES =
  /^(private|diary|journal|journals|health|personal|日记|健康|私人|私密|隐私)$/i;
/** Words that only suggest it: counted, never ticked. */
const PRIVATE_WORDS =
  /\b(diary|journal|health|medical|password|salary|therapy)\b|日记|健康|密码|工资/i;
/** Names Pompom gives meaning to: never arrive as themselves (section 5b). */
const RESERVED = new Set(["agents.md", "pompom.yaml", ".pompom"]);
const RESERVED_PRIVATE = new Set([
  "private/pins.yaml",
  "private/graph.yaml",
  "private/folder-icons.yaml",
]);
/** Pompom's own top-level folders: a source folder of that name is placed beside, never into it. */
const OWN_FOLDERS = ["Daily", "Inbox", "Attachments", "Agents", "Private"];

const stripMd = (p: string) => p.replace(/\.md$/i, "");
const dirOf = (p: string) => (p.includes("/") ? p.slice(0, p.lastIndexOf("/")) : "");
const nameOf = (p: string) => p.slice(p.lastIndexOf("/") + 1);
const isNote = (p: string) => /\.md$/i.test(p);
const under = (folder: string, path: string) =>
  folder === "" || path === folder || path.startsWith(`${folder}/`);
const key = (p: string) => clashKey(p.normalize("NFC"));

/** A path's parts made portable; the extension kept as it was. */
function portablePath(path: string): string {
  return path
    .split("/")
    .map((part, i, all) => {
      if (i < all.length - 1) return portableName(part) || "Folder";
      const dot = part.lastIndexOf(".");
      const ext = dot > 0 ? part.slice(dot) : "";
      const base = dot > 0 ? part.slice(0, dot) : part;
      return `${portableName(base) || "Untitled"}${ext}`;
    })
    .join("/");
}

/** `name 2`, `name 3`… for the first free one. */
function numbered(path: string, taken: (p: string) => boolean): string {
  const dot = path.lastIndexOf(".");
  const slash = path.lastIndexOf("/");
  const base = dot > slash ? path.slice(0, dot) : path;
  const ext = dot > slash ? path.slice(dot) : "";
  for (let n = 2; ; n++) {
    const p = `${base} ${n}${ext}`;
    if (!taken(p)) return p;
  }
}

export { SOURCE_NAME, type SourceKind } from "./kinds.ts";

export interface PlanInput {
  from?: SourceKind;
  listing: SourceListing;
  settings: ObsidianSettings;
  vault: VaultNow;
  choices: Choices;
  read: (file: SourceFile) => Buffer;
  /** A neutral label for the report and the run's record ("Obsidian vault, 18 October 2026"). */
  label: string;
  /**
   * Notes made from other files (a Notion database's table): private if any of those is, or is not
   * in the listing, so what could not be read counts as private.
   */
  derived?: Map<string, string[]>;
  /** The pages each note is kept under, among `derived`, and never a table's rows. */
  above?: Map<string, string[]>;
  /** A table's rows whose cells may hold links, each with the pages it is the row of. */
  cells?: { table: string; text: string; pages: string[][] }[];
  tableRows?: Map<string, string>;
  notion?: NotionTables;
  rewrittenLinks?: ImportRead["rewrittenLinks"];
}

export function planObsidian(input: PlanInput): Plan {
  const spool = new Spool();
  try {
    return buildPlan(input, spool);
  } catch (error) {
    spool.close();
    throw error;
  }
}

type Summary = Pick<
  ReturnType<typeof parseNote>,
  | "path"
  | "aliases"
  | "headings"
  | "blockIds"
  | "links"
  | "tags"
  | "held"
  | "tagsComplete"
  | "propertyError"
> & { tasks: { done: boolean }[] };

/**
 * The words after an escaped `\#`: only text to the parser, but an importer escapes a page's own
 * `#private` so, and what meant to be private stays private (rule 8).
 */
const escapedTags = (text: string): string[] =>
  [...text.matchAll(/\\#([\p{L}\p{N}_/-]+)/gu)].map((m) => m[1] as string);

function buildPlan(input: PlanInput, spool: Spool): Plan {
  const { listing, settings, vault, choices } = input;
  checkOutput(
    listing.files,
    input.from !== undefined && input.from !== "notion" && input.from !== "obsidian",
  );
  const from = input.from ?? "obsidian";
  const name = SOURCE_NAME[from];

  // 1. Read every note once: its text, links, tags and aliases.
  const notes = new Map<string, { text: string; parsed: Summary; hash: string }>();
  const hashes = new Map<string, string>();
  const plainHashes = new Map<string, string>();
  const suggestFolders = new Set<string>();
  const suggestTags = new Set<string>();
  let wordMatches = 0;
  let tasksWithDates = 0;
  const marked = new Set<string>();
  for (const f of listing.files) {
    for (const part of dirOf(f.path)
      .split("/")
      .filter(Boolean)
      .map((_, i, a) => a.slice(0, i + 1).join("/")))
      if (PRIVATE_NAMES.test(nameOf(part))) suggestFolders.add(part);
    if (!isNote(f.path)) continue;
    const bytes = input.read(f);
    const hash = hashOf(bytes);
    hashes.set(f.path, hash);
    const text = bytes.toString("utf8");
    const plain = text.includes("🔁") ? defuseRepeats(text) : text;
    if (plain !== text) plainHashes.set(f.path, hashOf(Buffer.from(plain, "utf8")));
    const parsed = parseNote(f.path, text);
    if (noteMarkedAsScreenshot(parsed)) marked.add(f.path);
    const summary: Summary = {
      path: parsed.path,
      aliases: parsed.aliases,
      headings: parsed.headings,
      blockIds: parsed.blockIds,
      links: parsed.links,
      tags: parsed.tags,
      held: parsed.held,
      tagsComplete: parsed.tagsComplete,
      ...(parsed.propertyError ? { propertyError: parsed.propertyError } : {}),
      tasks: parsed.tasks.map((t) => ({ done: t.done })),
    };
    notes.set(f.path, {
      get text() {
        const bytes = input.read(f);
        if (hashOf(bytes) !== hash) throw new SourceError(`${f.path} changed since the report.`);
        return bytes.toString("utf8");
      },
      parsed: summary,
      hash,
    });
    for (const t of [...privacyTags(parsed), ...escapedTags(text)])
      if (PRIVATE_NAMES.test(t.split("/").at(-1) ?? "")) suggestTags.add(t);
    if (PRIVATE_WORDS.test(text)) wordMatches++;
    tasksWithDates += parsed.tasks.filter((t) => /\d{4}-\d{2}-\d{2}|📅|⏳|🛫/.test(t.text)).length;
  }
  for (const f of listing.files) if (!hashes.has(f.path)) hashes.set(f.path, hashOf(input.read(f)));

  // The daily notes' folder, and any holding it, is where the days are written: never suggested
  // private wholesale (a journal folder of daily notes is the usual Obsidian vault).
  if (settings.dailyFolder)
    for (const f of [...suggestFolders])
      if (under(f, settings.dailyFolder)) suggestFolders.delete(f);
  // What the user chose; what the user left unchosen is "decide for me": the suggested folders and tags private.
  const effective: Choices = {
    privateFolders: choices.privateFolders ?? [...suggestFolders].sort(),
    privateTags: choices.privateTags ?? [...suggestTags].sort(),
    ...(choices.remindFolders ? { remindFolders: choices.remindFolders } : {}),
    otherDays: choices.otherDays ?? true,
  };
  const privateFolders = (effective.privateFolders ?? []).map((f) => f.replace(/^\/+|\/+$/g, ""));
  const privateTags = new Set(
    [...(effective.privateTags ?? []), ...(vault.privateTags ?? [])].map((t) =>
      t.replace(/^#/, "").toLowerCase(),
    ),
  );

  // Links as Obsidian reads them (aliases never resolve there), and who points at each file.
  const source = new LinkResolver(
    listing.files.map((f) => f.path),
    [...notes.values()].map((n) => ({ ...namesOfParsed(n.parsed), aliases: [] })),
  );
  const referrers = new Map<string, string[]>();
  for (const [path, n] of notes)
    for (const l of n.parsed.links) {
      const to = source.resolveTarget(l.target, path, l.source === "markdown").to;
      if (to && !isNote(to)) referrers.set(to, [...(referrers.get(to) ?? []), path]);
    }
  const judged = new Map<string, boolean>();
  const noteIsPrivate = (path: string): boolean => {
    const known = judged.get(path);
    if (known !== undefined) return known;
    const is = judgeNote(path);
    judged.set(path, is);
    return is;
  };
  const judgeNote = (path: string): boolean => {
    if (privateFolders.some((f) => under(f, path))) return true;
    const n = notes.get(path);
    if (!n) return false;
    // Tags that may not all have been read count as private: unknown is private (rule 8, Codex).
    if (!n.parsed.tagsComplete || n.parsed.propertyError) return true;
    // Every `#` word, those read as no tag too (#3d): what was private stays so (rule 8).
    const tags = [...privacyTags(n.parsed), ...escapedTags(n.text)];
    return tags.some((t) =>
      [...privateTags].some((p) => t.toLowerCase() === p || t.toLowerCase().startsWith(`${p}/`)),
    );
  };
  // A note made from others (a database's table), or kept under one (a page below a page), is private
  // if any of them is.
  // A source named there that is not in the listing could not be read: unknown is private (rule 8).
  const listed = new Set(listing.files.map((f) => f.path));
  const sourceIsPrivate = (p: string) => !listed.has(p) || noteIsPrivate(p);
  // Each answer remembered: a table of many rows may use many files, each asking about all its rows.
  const remembered = (ask: (path: string) => boolean) => {
    const known = new Map<string, boolean>();
    return (path: string): boolean => {
      const was = known.get(path);
      if (was !== undefined) return was;
      const is = ask(path);
      known.set(path, is);
      return is;
    };
  };
  const pageIsPrivate = remembered(
    (path) => noteIsPrivate(path) || (input.derived?.get(path) ?? []).some(sourceIsPrivate),
  );
  // A file is private if a note that uses it is, so no private page's file names it in public (Codex),
  // whether that page is private by itself or by the page above it. A database's table is private for
  // any one of its rows, so that alone never makes every row's file private: a private row's own page
  // uses its files too.
  const useIsPrivate = remembered(
    (note) => noteIsPrivate(note) || (input.above?.get(note) ?? []).some(sourceIsPrivate),
  );
  // A private row's file may be linked from its cell alone, which stands in the table.
  const inPrivateCells = new Set<string>();
  const listsJudged = new Map<string[], boolean>();
  const anyPrivate = (pages: string[]): boolean => {
    let is = listsJudged.get(pages);
    if (is === undefined) {
      is = pages.some(useIsPrivate);
      listsJudged.set(pages, is);
    }
    return is;
  };
  for (const c of input.cells ?? [])
    if (c.pages.some(anyPrivate))
      for (const l of parseNote(c.table, c.text).links) {
        const to = source.resolveTarget(l.target, c.table, l.source === "markdown").to;
        if (to && !isNote(to)) inPrivateCells.add(to);
      }
  const isPrivate = (path: string) =>
    pageIsPrivate(path) ||
    (!isNote(path) && (inPrivateCells.has(path) || (referrers.get(path) ?? []).some(useIsPrivate)));

  // 2. Where each file goes.
  const existing = new Set(vault.files.map(key));
  const existingFolders = new Set(vault.files.map((f) => key(f.split("/")[0] as string)));
  const planned = new Set<string>();
  const taken = (p: string) => existing.has(key(p)) || planned.has(key(p));
  // A source folder named like one already at the vault's top, or like Pompom's own, goes beside it.
  const topRename = new Map<string, string>();
  const tops = new Set(
    listing.files.filter((f) => f.path.includes("/")).map((f) => f.path.split("/")[0] as string),
  );
  for (const top of tops) {
    const portable = portablePath(top);
    if (
      OWN_FOLDERS.some((o) => o.toLowerCase() === portable.toLowerCase()) ||
      existingFolders.has(key(portable))
    )
      topRename.set(top, `${portable} (${name})`);
  }
  const files: PlannedFile[] = [];
  const renamed: Report["renamed"] = [];
  const inert: Report["inert"] = [];
  const dayClashes: Report["needs"]["dayClashes"] = [];
  const otherDays: Report["needs"]["otherDays"] = [];
  const days = new Map<string, string>();
  // Daily notes first, so a day's first note gets the plain name.
  const order = [...listing.files].sort((a, b) => a.path.localeCompare(b.path));
  for (const f of order) {
    // All pages have already been read and classified; their tables inherit that privacy.
    if (input.tableRows?.has(f.path)) continue;
    const priv = isPrivate(f.path);
    const lower = f.path.toLowerCase();
    let target: string;
    let why: PlannedFile["renamed"];
    let day: string | undefined;
    const rel = settings.dailyFolder ? f.path.slice(settings.dailyFolder.length + 1) : f.path;
    if (isNote(f.path) && !priv && under(settings.dailyFolder, f.path))
      day = dateFromPath(settings.daily, rel) ?? undefined;
    if (!day && isNote(f.path) && !priv && !RESERVED.has(nameOf(lower))) {
      const other = dayFromName(stripMd(nameOf(f.path)));
      if (other) {
        otherDays.push({ note: f.path, day: other });
        if (effective.otherDays) day = other;
      }
    }
    if (
      RESERVED.has(nameOf(lower)) ||
      lower.split("/").includes(".pompom") ||
      RESERVED_PRIVATE.has(lower)
    ) {
      const dot = nameOf(f.path).lastIndexOf(".");
      const base = dot > 0 ? nameOf(f.path).slice(0, dot) : nameOf(f.path);
      const ext = dot > 0 ? nameOf(f.path).slice(dot) : "";
      target = portablePath(
        [dirOf(f.path), `${base} (from ${name})${ext}`].filter(Boolean).join("/"),
      );
      why = "inert";
    } else if (day) {
      target = `Daily/${day}.md`;
      why = "daily";
    } else {
      target = portablePath(f.path);
      if (target !== f.path) why = "portable";
      const top = f.path.split("/")[0] as string;
      if (!priv && f.path.includes("/") && topRename.has(top)) {
        target = `${topRename.get(top)}/${target.slice(target.indexOf("/") + 1)}`;
        why = "folder";
      }
    }
    if (priv) {
      // Into Private/, keeping its folders; a source's own Private folder is not doubled.
      const inside = /^private\//i.test(target) ? target.replace(/^[^/]+\//, "") : target;
      target = `Private/${inside}`;
      why ??= "private";
    }
    // Judged again by the name it will have (Codex: " AGENTS.md" cleaned up is AGENTS.md).
    if (why !== "inert") {
      const final = target.toLowerCase();
      if (
        RESERVED.has(nameOf(final)) ||
        final.split("/").includes(".pompom") ||
        RESERVED_PRIVATE.has(final)
      ) {
        const dot = nameOf(target).lastIndexOf(".");
        const base = dot > 0 ? nameOf(target).slice(0, dot) : nameOf(target);
        const ext = dot > 0 ? nameOf(target).slice(dot) : "";
        target = [dirOf(target), `${base} (from ${name})${ext}`].filter(Boolean).join("/");
        why = "inert";
      }
    }
    // A day opened and nothing written in it: the arriving note is the day's, not a second one.
    const there =
      day !== undefined &&
      target === `Daily/${day}.md` &&
      !planned.has(key(target)) &&
      existing.has(key(target)) &&
      vault.files.includes(target)
        ? vault.read(target)
        : undefined;
    const fills =
      typeof there === "string" && isBlankNote(there)
        ? hashOf(Buffer.from(there, "utf8"))
        : undefined;
    if (taken(target) && !fills) {
      const free = numbered(target, taken);
      if (day) dayClashes.push({ day, kept: free, first: target });
      target = free;
      why = day ? "daily" : "clash";
    }
    if (day) days.set(day, target);
    planned.add(key(target));
    const file: PlannedFile = {
      source: f.path,
      target,
      kind: isNote(f.path) ? "note" : "file",
      private: priv,
      size: f.size,
      hash: hashes.get(f.path) as string,
      ...(plainHashes.has(f.path) ? { plainHash: plainHashes.get(f.path) as string } : {}),
      ...(day ? { day } : {}),
      ...(fills ? { fills } : {}),
      ...(why ? { renamed: why } : {}),
      ...(notes.get(f.path)?.parsed.tasks.some((t) => !t.done) ? { tasks: true } : {}),
    };
    Object.defineProperty(file, "text", {
      enumerable: true,
      get: () => spool.get(file.source)?.toString("utf8"),
      set: (text: string) => spool.set(file.source, Buffer.from(text)),
    });
    files.push(file);
    if (why === "inert") inert.push({ from: f.path, to: target });
    else if (target !== f.path) renamed.push({ from: f.path, to: target, why: why ?? "portable" });
  }

  // Nothing disappears: a source is a file to write or a page carried in a table we will write.
  const kept = new Set(files.map((f) => f.source));
  for (const f of listing.files) {
    const table = input.tableRows?.get(f.path);
    if (
      !kept.has(f.path) &&
      !(table && kept.has(table) && input.derived?.get(table)?.includes(f.path))
    )
      throw new SourceError(`${f.path} is not accounted for in the import.`);
  }

  // 3. The user's existing links: a name arriving that would take a link one of the user's notes has now, by
  // being found first or catching one that reached nothing, is renamed so none does.
  const before = new LinkResolver(vault.files, vault.notes);
  // The names an arriving note can be found by: its file's name, and its aliases.
  const arrivingNames = (fs: PlannedFile[]) =>
    fs.flatMap((f) => [
      LinkResolver.keyOf(nameOf(f.target)),
      ...(notes.get(f.source)?.parsed.aliases ?? []).map((a) => LinkResolver.keyOf(a)),
    ]);
  // The vault as it will be: a blank day's note gives its place to the one arriving.
  const resolverAfter = () => {
    const filled = new Set(files.filter((f) => f.fills).map((f) => f.target));
    return new LinkResolver(
      [...vault.files.filter((p) => !filled.has(p)), ...files.map((f) => f.target)],
      [
        ...vault.notes.filter((n) => !filled.has(n.path)),
        ...files.filter((f) => f.kind === "note").map((f) => namesOf(f, notes)),
      ],
    );
  };
  const byName = new Set<string>();
  const checkExisting = () => {
    const after = resolverAfter();
    const found: Report["needs"]["existingLinks"] = [];
    byName.clear();
    for (const path of vault.linkSources([...new Set(arrivingNames(files))])) {
      const text = vault.read(path);
      if (text === null) continue;
      for (const l of parseNote(path, text).links) {
        const a = before.resolveTarget(l.target, path, l.source === "markdown").to;
        const b = after.resolveTarget(l.target, path, l.source === "markdown").to;
        if (a !== b) {
          found.push({ note: path, link: l.raw, now: a, after: b });
          // Taken by its file's name: a new name stops that. By an alias, no name can.
          if (b && LinkResolver.keyOf(nameOf(b)) === LinkResolver.keyOf(l.target)) byName.add(b);
        }
      }
    }
    return found;
  };
  let existingLinks = checkExisting();
  if (existingLinks.length > 0) {
    const caught = new Set(byName);

    for (const f of files)
      if (caught.has(f.target)) {
        planned.delete(key(f.target));
        const dot =
          f.target.lastIndexOf(".") > f.target.lastIndexOf("/")
            ? f.target.lastIndexOf(".")
            : f.target.length;
        const wanted = `${f.target.slice(0, dot)} (from ${name})${f.target.slice(dot)}`;
        f.target = taken(wanted) ? numbered(wanted, taken) : wanted;
        planned.add(key(f.target));
        f.renamed = "existing link";
        delete f.fills;
        renamed.push({ from: f.source, to: f.target, why: "existing link" });
      }
    existingLinks = checkExisting();
  }

  // 4. Every link, resolved in the source as Obsidian reads it (aliases never resolve there) and in
  // the vault as it will be; where they differ, rewritten to reach what it reached.
  const bySource = new Map(files.map((f) => [f.source, f]));
  const vaultAfter = resolverAfter();
  const missingLinks: Report["needs"]["missingLinks"] = [];
  const unclearLinks: Report["needs"]["unclearLinks"] = [];
  let linksRewritten = 0;
  for (const f of files) {
    if (f.kind !== "note") continue;
    const note = notes.get(f.source);
    if (!note) continue;
    // Count only notes the plan keeps. A converter-made link may need another rewrite here,
    // but it is still one link; identical links already in the source count separately.
    const converted = new Map(input.rewrittenLinks?.get(f.source));
    for (const count of converted.values()) linksRewritten += count;
    // The parser's offsets are into the text as parsed: no byte-order mark, line endings made
    // `\n`, composed Unicode. The edits are made on that text, and the mark put back.
    const original = note.text;
    const bom = original.startsWith("\uFEFF") ? "\uFEFF" : "";
    const parsedText = original.slice(bom.length).replace(/\r\n?/g, "\n").normalize("NFC");
    const edits: { start: number; end: number; text: string; goal: string; link: LinkRef }[] = [];
    const propertyEdits: { from: string; to: string; goal: string; link: LinkRef }[] = [];
    for (const found of note.parsed.links) {
      const was = source.resolveTarget(found.target, f.source, found.source === "markdown").to;
      // A page carried by its table row alone (a Notion row): the link goes to the table, without
      // the page's heading, which the table note does not have.
      const row = was ? input.tableRows?.get(was) : undefined;
      const { anchor: _heading, ...bare } = found;
      const l: LinkRef = row ? bare : found;
      const now = vaultAfter.resolveTarget(l.target, f.target, l.source === "markdown").to;
      if (!was) {
        missingLinks.push({ note: f.target, link: l.raw, ...(now ? { now } : {}) });
        continue;
      }
      const goal = bySource.get(row ?? was)?.target;
      if (!goal || now === goal) continue;
      if (l.source === "property") {
        // In the properties, as Obsidian writes it, `"[[Plan]]"`: the same text, written again.
        propertyEdits.push({
          from: `[[${l.raw}]]`,
          to: `[[${isNote(goal) ? stripMd(goal) : goal}${l.anchor ? `#${l.anchor}` : ""}|${l.display ?? l.target}]]`,
          goal,
          link: l,
        });
        continue;
      }
      if (l.start === undefined || l.end === undefined) {
        unclearLinks.push({
          note: f.target,
          link: l.raw,
          why: "written in a way Pompom cannot rewrite",
        });
        continue;
      }
      // In a table row, a `|` in the link would end the cell.
      const lineStart = parsedText.lastIndexOf("\n", l.start) + 1;
      const inTable = /^\s*\|/.test(parsedText.slice(lineStart, l.start + 1));
      const text = rewritten(l, goal, parsedText, inTable);
      if (text === null) {
        unclearLinks.push({
          note: f.target,
          link: l.raw,
          why: "written in a way Pompom cannot rewrite",
        });
        continue;
      }
      edits.push({ start: l.start, end: l.end, text, goal, link: l });
    }
    if (edits.length === 0 && propertyEdits.length === 0) continue;
    // Written again with its line ends evened out, properties left among its words would read as
    // words, a private tag with them: kept as it is, its links told of.
    if (hidesProperties(original)) {
      for (const e of [...edits, ...propertyEdits])
        unclearLinks.push({
          note: f.target,
          link: e.link.raw,
          why: "in a note kept as written, with properties among its words",
        });
      continue;
    }
    let text = parsedText;
    for (const e of [...edits].sort((a, b) => b.start - a.start))
      text = text.slice(0, e.start) + e.text + text.slice(e.end);
    // The properties block: only its own text, never the body below it.
    const at = propertiesAt(text);
    const head = at.kind === "block" ? text.slice(0, at.end) : undefined;
    if (propertyEdits.length && head) {
      let block = head;
      for (const e of propertyEdits) block = block.split(e.from).join(e.to);
      text = block + text.slice(head.length);
    }
    // Checked: read again, every rewritten link must reach its goal, or the note is kept as it was.
    const again = parseNote(f.target, text).links.filter((l) => l.source !== "property");
    const reached = edits.every((e) =>
      again.some(
        (l) =>
          l.start !== undefined &&
          text.slice(l.start, l.end) === e.text &&
          vaultAfter.resolveTarget(l.target, f.target, l.source === "markdown").to === e.goal,
      ),
    );
    const props = parseNote(f.target, text).links.filter((l) => l.source === "property");
    const propsReached = propertyEdits.every((e) =>
      props.some(
        (l) =>
          `[[${l.raw}]]` === e.to &&
          vaultAfter.resolveTarget(l.target, f.target, false).to === e.goal,
      ),
    );
    if (!reached || !propsReached) {
      for (const e of [...edits, ...propertyEdits])
        unclearLinks.push({
          note: f.target,
          link: e.link.raw,
          why: "could not be written again safely",
        });
      continue;
    }
    f.text = bom + text;
    for (const e of [...edits, ...propertyEdits]) {
      const count = e.link.source === "markdown" ? 0 : (converted.get(e.link.raw) ?? 0);
      if (count > 0) converted.set(e.link.raw, count - 1);
      else linksRewritten++;
    }
  }
  // The second note of a day says where the first is (section 2).
  for (const c of dayClashes) {
    const f = files.find((x) => x.target === c.kept);
    const first = c.first ? stripMd(c.first) : `Daily/${c.day}`;
    if (!f) continue;
    const base = f.text ?? notes.get(f.source)?.text ?? "";
    f.text = `${base.replace(/\n*$/, "\n")}\nThe note already here for this day: [[${first}]]\n`;
  }

  // 5. The report.
  const folders = new Map<string, number>();
  for (const f of files) {
    const d = dirOf(f.target);
    folders.set(d, (folders.get(d) ?? 0) + 1);
  }
  const notCarried: Report["notCarried"] = [];
  const add = (why: string, paths: string[]) => {
    if (paths.length) notCarried.push({ why, paths, count: paths.length });
  };
  add(
    "Links to elsewhere, never followed",
    listing.skipped.filter((s) => s.why === "link").map((s) => s.path),
  );
  add(
    "Not ordinary files",
    listing.skipped.filter((s) => s.why === "special").map((s) => s.path),
  );
  add(
    "In iCloud, not on this Mac yet: download them in Finder, then read again",
    listing.notDownloaded,
  );
  for (const l of listing.leftOut)
    add(
      l.path === ".trash" || l.path.endsWith("/.trash")
        ? `Obsidian's trash (${l.files} ${l.files === 1 ? "file" : "files"})`
        : l.path === ".git" || l.path.endsWith("/.git")
          ? "Its own git history (Pompom starts its own)"
          : l.path.startsWith(".obsidian") || l.path.endsWith("/.obsidian")
            ? "Obsidian's settings and plugins (read, never copied)"
            : `A hidden folder, ${l.path} (${l.files} ${l.files === 1 ? "file" : "files"})`,
      [l.path],
    );
  const plugin = files
    .filter((f) => /\.(canvas|excalidraw)$|\.excalidraw\.md$/i.test(f.source))
    .map((f) => f.target);
  add("Canvas and Excalidraw files: kept as files, shown as they are", plugin);
  const bytes = files.reduce(
    (n, f) => n + (f.text !== undefined ? Buffer.byteLength(f.text) : f.size),
    0,
  );
  const report: Report = {
    from,
    ...(input.notion ? { notion: input.notion } : {}),
    source: input.label,
    counts: {
      notes: files.filter((f) => f.kind === "note").length,
      daily: files.filter((f) => f.day).length,
      files: files.filter((f) => f.kind === "file").length,
      folders: new Set(files.flatMap((f) => ancestors(f.target))).size,
      private: files.filter((f) => f.private).length,
      linksRewritten,
      tasksWithDates,
    },
    tree: [...folders]
      .map(([folder, n]) => ({ folder, files: n }))
      .sort((a, b) => a.folder.localeCompare(b.folder)),
    needs: {
      dayClashes,
      missingLinks,
      unclearLinks,
      existingLinks,
      looksPrivate: {
        folders: [...suggestFolders].sort(),
        tags: [...suggestTags].sort(),
        wordMatches,
      },
      tooLarge: files.filter((f) => f.size > HISTORY_LIMIT).map((f) => f.target),
      otherDays,
      screenshotMarked: files.filter((f) => marked.has(f.source)).map((f) => f.target),
    },
    notCarried,
    renamed,
    inert,
    bytes,
    token: "",
  };
  report.token = tokenOf(listing, input.settings, effective, files);
  const touched = [...new Set(arrivingNames(files))];
  const watch = () => {
    const h = createHash("sha256");
    // Only the user's notes: the run's own arriving notes are not watched (Codex).
    const own = new Set(files.map((f) => f.target));
    for (const p of vault.linkSources(touched).sort())
      if (!own.has(p)) h.update(`${p}\0${vault.read(p) ?? ""}\n`);
    return h.digest("hex");
  };
  return { files, report, choices: effective, watch, close: () => spool.close() };
}

const ancestors = (p: string) =>
  dirOf(p)
    .split("/")
    .filter(Boolean)
    .map((_, i, a) => a.slice(0, i + 1).join("/"));

function namesOfParsed(p: Summary): NoteNames {
  return { path: p.path, aliases: p.aliases, headings: p.headings, blockIds: p.blockIds };
}

/** A planned note's names, as the vault's resolver will know it. */
function namesOf(f: PlannedFile, notes: Map<string, { parsed: Summary }>): NoteNames {
  const p = notes.get(f.source)?.parsed;
  return {
    path: f.target,
    aliases: p?.aliases ?? [],
    headings: p?.headings ?? [],
    blockIds: p?.blockIds ?? [],
  };
}

/**
 * A link written again to reach `goal` by its whole vault path, showing what it showed; null when
 * it is written in a way this cannot rewrite safely. `text` is the note as parsed.
 */
function rewritten(l: LinkRef, goal: string, text: string, inTable: boolean): string | null {
  const anchor = l.anchor ? `#${l.anchor}` : "";
  const name = isNote(goal) ? stripMd(goal) : goal;
  if (l.source === "markdown") {
    const whole = text.slice(l.start, l.end);
    const at = (l.destFrom ?? l.start ?? 0) - (l.start ?? 0);
    const dest = goal.split("/").map(encodeURIComponent).join("/");
    const tail = whole.slice(at);
    const raw = tail.indexOf(l.raw);
    if (raw < 0) return null;
    return whole.slice(0, at) + tail.slice(0, raw) + dest + anchor + tail.slice(raw + l.raw.length);
  }
  // The text shown stays what Obsidian showed: the display text, or the target as it shows it.
  const display =
    l.display ?? (l.embed ? undefined : `${l.target}${l.anchor ? ` > ${l.anchor}` : ""}`);
  const bar = inTable ? "\\|" : "|";
  return `${l.embed ? "!" : ""}[[${name}${anchor}${display !== undefined ? `${bar}${display}` : ""}]]`;
}

/**
 * The approval's token: the source's files by path, size, time and inode, the settings read, the user's
 * choices and where each file goes. Obsidian's workspace files are never part of it.
 */
function tokenOf(
  listing: SourceListing,
  settings: ObsidianSettings,
  choices: Choices,
  files: PlannedFile[],
) {
  const h = createHash("sha256");
  for (const f of listing.files) h.update(`${f.path}\0${f.size}\0${f.mtimeMs}\0${f.ino}\n`);
  for (const s of settings.read) h.update(`${s.path}\0${s.text}\n`);
  h.update(JSON.stringify(choices));
  for (const f of files)
    h.update(`${f.source}\0${f.target}\0${f.hash}${f.fills ? `\0${f.fills}` : ""}\n`);
  return h.digest("hex").slice(0, 32);
}
