// Importing from notebooks and Markdown folders (docs/migrate-plan.md): reads a source and reports
// what would happen, changing nothing anywhere. Owner-only: the terminal on this computer, never a
// browser (which could name any folder) or an outside client.
import { existsSync, readFileSync, realpathSync, statfsSync } from "node:fs";
import { basename, resolve } from "node:path";
import { z } from "zod";
import { backupFolder } from "../backup/backup.ts";
import { dailyTopicRun } from "../graph/service.ts";
import { readAppleNotes } from "../migrate/apple-notes.ts";
import { applyPlan, undoRun } from "../migrate/apply.ts";
import { readDocument } from "../migrate/documents.ts";
import { readEvernote } from "../migrate/evernote.ts";
import { readKeep } from "../migrate/keep.ts";
import { BROWSER_SOURCE_KINDS, SOURCE_KINDS, SOURCE_LABEL } from "../migrate/kinds.ts";
import { readMarkdown } from "../migrate/markdown.ts";
import { compileFormat } from "../migrate/moment.ts";
import { readNotion } from "../migrate/notion.ts";
import { readObsidianSettings } from "../migrate/obsidian.ts";
import { issuePick, pickedPath, usePick } from "../migrate/pick.ts";
import {
  type Choices,
  type Plan,
  planObsidian,
  SOURCE_NAME,
  type SourceKind,
  type VaultNow,
} from "../migrate/plan.ts";
import { movingIn } from "../migrate/progress.ts";
import {
  type ImportRead,
  listFolder,
  overlaps,
  readListed,
  SourceError,
  type SourceFile,
  type SourceListing,
} from "../migrate/source.ts";
import { ZipError } from "../migrate/zip.ts";
import { platform } from "../platform/platform.ts";
import type { SourceChoice } from "../platform/types.ts";
import { readSettings } from "../vault/settings.ts";
import type { Context } from "./context.ts";
import { CommandError, defineCommand } from "./registry.ts";

const choicesSchema = z.object({
  privateFolders: z.array(z.string()).optional(),
  privateTags: z.array(z.string()).optional(),
  remindFolders: z.array(z.string()).optional(),
  otherDays: z.boolean().optional(),
});

/** The user's choices given inline, as the screen gives them. */
const inline = {
  privateFolders: z.array(z.string()).optional().describe("Source folders to make private"),
  privateTags: z.array(z.string()).optional().describe("Tags to make private"),
  remindFolders: z.array(z.string()).optional().describe("Source folders whose tasks may remind"),
  otherDays: z
    .boolean()
    .optional()
    .describe(
      "Notes named by a day in another way than the daily notes' format become daily notes (the default; --no-other-days keeps them as they are)",
    ),
};

/**
 * The user's choices: from a JSON file named on the command line, with any given inline on top; none
 * means "decide for me". An inline choice never drops the file's others (Codex: --other-days with
 * --choices would have lost its private folders).
 */
function readChoices(o: {
  choices?: string | undefined;
  privateFolders?: string[] | undefined;
  privateTags?: string[] | undefined;
  remindFolders?: string[] | undefined;
  otherDays?: boolean | undefined;
}): Choices {
  const inline: Choices = {
    ...(o.privateFolders ? { privateFolders: o.privateFolders } : {}),
    ...(o.privateTags ? { privateTags: o.privateTags } : {}),
    ...(o.remindFolders ? { remindFolders: o.remindFolders } : {}),
    ...(o.otherDays !== undefined ? { otherDays: o.otherDays } : {}),
  };
  const file = o.choices;
  if (file === undefined) return inline;
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(resolve(file), "utf8"));
  } catch {
    throw new CommandError("usage", `${file} could not be read as JSON.`);
  }
  const parsed = choicesSchema.safeParse(raw);
  if (!parsed.success)
    throw new CommandError(
      "usage",
      `${file} is not a list of choices: privateFolders, privateTags and remindFolders, each a list of names, and otherDays, true or false.`,
    );
  return { ...parsed.data, ...inline };
}

/** The vault as it is, for planning: its names from the index, its notes read as they are now. */
function vaultNow(ctx: Context): VaultNow {
  const index = ctx.index();
  const { files, notes } = index.nameData();
  const vault = ctx.vault();
  return {
    files,
    notes,
    privateTags: readSettings(vault).settings.private_tags,
    linkSources: (keys) => index.linkSourcesMany(keys, []),
    read: (path) => {
      try {
        return vault.read(path);
      } catch {
        return null;
      }
    },
  };
}

/** Work out the whole plan for a source: shared by the report and, later, applying it. */
type PlanRequest = {
  path?: string | undefined;
  pick?: string | undefined;
  from: SourceKind;
  choices?: string | undefined;
  privateFolders?: string[] | undefined;
  privateTags?: string[] | undefined;
  remindFolders?: string[] | undefined;
  otherDays?: boolean | undefined;
};

/**
 * Where the source is: a path from the terminal, or from the screen only a token the server's own
 * dialog issued, so a browser can never name a folder to read.
 */
function sourceOf(ctx: Context, o: PlanRequest): string {
  if (!BROWSER_SOURCE_KINDS.some((kind) => kind === o.from) && ctx.options.client === "browser")
    throw new CommandError(
      "refused",
      `Import ${SOURCE_NAME[o.from]} from the terminal with --from ${o.from}.`,
    );
  if (ctx.options.client === "browser") {
    // Nothing the screen sends is read as a path: not the source, not a choices file.
    if (o.choices !== undefined)
      throw new CommandError("refused", "On the screen, choices are given as they are.");
    if (o.path !== undefined || !o.pick)
      throw new CommandError("refused", "Choose the notebook in the dialog Pompom opens.");
    const p = pickedPath(o.pick, { vault: ctx.vault().root, from: o.from });
    if (!p)
      throw new CommandError("refused", "That choice has expired. Choose the notebook again.");
    return p;
  }
  if (o.path === undefined)
    throw new CommandError("usage", "Give the source folder or export file.");
  return o.path;
}

export function planFor(
  ctx: Context,
  o: PlanRequest,
): {
  plan: Plan;
  listing: SourceListing;
  root: string;
  choices: Choices;
  label: string;
  read: (f: SourceFile) => Buffer;
  origin?: Map<string, string>;
  close: () => void;
} {
  const root = resolve(sourceOf(ctx, o));
  if (!existsSync(root)) throw new CommandError("not_found", `There is nothing at ${root}.`);
  const vault = ctx.vault().root;
  // Never a source inside the vault, its cache or its backups, nor one holding them.
  const own = [vault, ctx.cacheDir()];
  const id = readSettings(ctx.vault()).settings.id;
  if (id) own.push(backupFolder(vault, id));
  for (const p of own)
    if (existsSync(p) && overlaps(root, p))
      throw new CommandError(
        "refused",
        `${root} is inside this vault or Pompom's own folders, or holds them. Choose the notebook's own folder.`,
      );
  const day = new Date(ctx.now).toLocaleDateString("en-GB", {
    day: "numeric",
    month: "long",
    year: "numeric",
  });
  const choices = readChoices(o);
  if (o.from !== "obsidian") {
    const readers = {
      notion: readNotion,
      markdown: readMarkdown,
      evernote: readEvernote,
      keep: readKeep,
      "apple-notes": readAppleNotes,
      document: readDocument,
    };
    let source: ImportRead;
    try {
      source = readers[o.from](root);
    } catch (error) {
      if (error instanceof ZipError || error instanceof SourceError)
        throw new CommandError("refused", error.message);
      throw error;
    }
    try {
      const markdown =
        o.from === "markdown" ? (source as ReturnType<typeof readMarkdown>) : undefined;
      const label = `${SOURCE_LABEL[o.from]}, ${day}`;
      const plan = planObsidian({
        listing: source.listing,
        // No app settings here: date-named notes use the shared daily-note choice.
        settings: {
          dailyFolder: "",
          daily: compileFormat("[none]"),
          read: source.approval ?? [],
        },
        vault: vaultNow(ctx),
        choices:
          o.from === "apple-notes" || o.from === "document"
            ? { ...choices, otherDays: false }
            : choices,
        read: source.read,
        label,
        from: o.from,
        ...(source.derived ? { derived: source.derived } : {}),
        ...(source.above ? { above: source.above } : {}),
        ...(source.cells ? { cells: source.cells } : {}),
        ...(source.tableRows ? { tableRows: source.tableRows } : {}),
        ...(source.notion ? { notion: source.notion } : {}),
        ...(source.rewrittenLinks ? { rewrittenLinks: source.rewrittenLinks } : {}),
      });
      if (source.unresolved) plan.report.needs.missingLinks.push(...source.unresolved);
      // Each note once for a reason, however often it holds it: the paths are named, and counted.
      const why = new Map<string, Set<string>>();
      for (const r of source.refused) {
        const paths = why.get(r.why) ?? new Set();
        paths.add(r.path);
        why.set(r.why, paths);
      }
      for (const [w, paths] of why)
        plan.report.notCarried.push({
          why: `In the export, ${w}`,
          paths: [...paths],
          count: paths.size,
        });
      if (markdown) {
        const targets = new Map(plan.files.map((f) => [markdown.origin.get(f.source), f.target]));
        const renamed = new Set(plan.report.renamed.map((r) => r.from));
        const inert = new Set(plan.report.inert.map((r) => r.from));
        for (const r of [...plan.report.renamed, ...plan.report.inert])
          r.from = markdown.origin.get(r.from) ?? r.from;
        for (const f of plan.files) {
          const original = markdown.origin.get(f.source);
          if (original && original !== f.source && !renamed.has(f.source) && !inert.has(f.source))
            plan.report.renamed.push({ from: original, to: f.target, why: "Markdown export name" });
        }
        for (const w of markdown.refused)
          if (w.link)
            plan.report.needs.unclearLinks.push({
              note: targets.get(w.path) ?? w.path,
              link: w.link,
              why: w.why,
            });
      }
      return {
        plan,
        listing: source.listing,
        root,
        choices,
        label,
        read: source.read,
        origin: source.origin,
        close: () => {
          plan.close?.();
          source.close();
        },
      };
    } catch (error) {
      source.close();
      throw error;
    }
  }
  const listing = listFolder(root, { skipDir: () => false });
  const label = `Obsidian vault, ${day}`;
  const plan = planObsidian({
    listing,
    settings: readObsidianSettings(root),
    vault: vaultNow(ctx),
    choices,
    read: (f) => readListed(listing, f),
    label,
  });
  return {
    plan,
    listing,
    root,
    choices,
    label,
    read: (f) => readListed(listing, f),
    close: () => plan.close?.(),
  };
}

const listOf = <T extends z.ZodType>(t: T) => z.array(t);
const report = z.object({
  from: z.enum(SOURCE_KINDS),
  source: z.string(),
  notion: z.object({ rowsOnly: z.number(), pages: z.number(), notice: z.string() }).optional(),
  counts: z.object({
    notes: z.number(),
    daily: z.number(),
    files: z.number(),
    folders: z.number(),
    private: z.number(),
    linksRewritten: z.number(),
    tasksWithDates: z.number(),
  }),
  tree: listOf(z.object({ folder: z.string(), files: z.number() })),
  needs: z.object({
    dayClashes: listOf(
      z.object({ day: z.string(), kept: z.string(), first: z.string().optional() }),
    ),
    missingLinks: listOf(
      z.object({ note: z.string(), link: z.string(), now: z.string().optional() }),
    ),
    unclearLinks: listOf(z.object({ note: z.string(), link: z.string(), why: z.string() })),
    existingLinks: listOf(
      z.object({
        note: z.string(),
        link: z.string(),
        now: z.string().nullable(),
        after: z.string().nullable(),
      }),
    ),
    looksPrivate: z.object({
      folders: z.array(z.string()),
      tags: z.array(z.string()),
      wordMatches: z.number(),
    }),
    tooLarge: z.array(z.string()),
    otherDays: listOf(z.object({ note: z.string(), day: z.string() })),
    screenshotMarked: z.array(z.string()),
  }),
  notCarried: listOf(z.object({ why: z.string(), paths: z.array(z.string()), count: z.number() })),
  renamed: listOf(z.object({ from: z.string(), to: z.string(), why: z.string() })),
  inert: listOf(z.object({ from: z.string(), to: z.string() })),
  bytes: z.number(),
  token: z.string(),
  /** Free space where the vault is, and what moving in needs: the files, git's copy and the index. */
  space: z.object({ needed: z.number(), free: z.number() }),
});

const count = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const mb = (n: number) => `${Math.max(1, Math.round(n / 1024 / 1024)).toLocaleString("en-GB")} MB`;

export const migrate = defineCommand({
  name: "import",
  summary:
    "Read a notebook export, Markdown folder or document and report what would be copied; the original stays as it is",
  input: z.object({
    path: z.string().optional().describe("The source folder or export file"),
    pick: z.string().optional().describe("On the screen: what was chosen in Pompom's dialog"),
    from: z.enum(SOURCE_KINDS).describe(SOURCE_KINDS.join(", ")),
    choices: z
      .string()
      .optional()
      .describe("A JSON file of your choices: private folders and tags"),
    ...inline,
  }),
  output: report,
  positional: ["path"],
  effects: { vault: "read", cache: "read" },
  forAgents: "ask",
  clients: ["cli", "browser"],
  needsVault: true,
  async run(ctx, input) {
    const got = planFor(ctx, input);
    got.close();
    const { plan } = got;
    let free = 0;
    try {
      const s = statfsSync(realpathSync(ctx.vault().root));
      free = s.bavail * s.bsize;
    } catch {
      free = 0;
    }
    // The vault's copy, git's copy of what fits in history, and about half again for the index.
    const historyBytes = plan.files.reduce(
      (n, f) => n + (f.size <= 20 * 1024 * 1024 ? f.size : 0),
      0,
    );
    return {
      ...plan.report,
      space: { needed: plan.report.bytes + historyBytes + Math.round(plan.report.bytes / 2), free },
    };
  },
  format: (r) => {
    const c = r.counts;
    const lines = [
      `${r.source}: nothing has been changed.`,
      "This is a copy: the original stays as it is.",
      r.from === "keep"
        ? "Archived notes keep their Archive folder; trashed notes are skipped. Reminders stay as properties only."
        : "",
      "",
      r.from === "markdown"
        ? "Markdown properties and local references are normalised. App features that cannot carry over are listed below."
        : "",
      `Would copy in ${count(c.notes, "note")} (${count(c.daily, "daily note")}) and ${count(c.files, "other file")}, in ${count(c.folders, "folder")}, ${mb(r.bytes)}.`,
      c.private ? `${c.private} would go into Private.` : "",
      r.notion ? `${count(r.notion.rowsOnly, "row")} would come in as table rows only.` : "",
      r.notion?.pages
        ? r.notion.pages === 1
          ? "1 row with words of its own would keep its note."
          : `${r.notion.pages} rows with words of their own would keep their notes.`
        : "",
      r.notion?.notice ?? "",
      c.linksRewritten
        ? `${count(c.linksRewritten, "link")} would be written again to reach what ${c.linksRewritten === 1 ? "it" : "they"} reached in ${SOURCE_NAME[r.from]}.`
        : "",
      r.space.free && r.space.needed > r.space.free
        ? `Not enough space: it needs about ${mb(r.space.needed)}, and ${mb(r.space.free)} is free.`
        : "",
    ];
    const lp = r.needs.looksPrivate;
    if (lp.folders.length || lp.tags.length)
      lines.push(
        "",
        "These look private; choose which to make private:",
        ...lp.folders.map((f) => `  folder ${f}`),
        ...lp.tags.map((t) => `  tag #${t}`),
      );
    if (r.needs.dayClashes.length)
      lines.push(
        "",
        "Days that already have a note here (both kept):",
        ...r.needs.dayClashes.map((d) => `  ${d.day}: the arriving one as ${d.kept}`),
      );
    if (r.needs.missingLinks.length)
      lines.push(
        "",
        `${r.needs.missingLinks.length} links could not be resolved in ${SOURCE_NAME[r.from]}; kept as written.`,
      );
    if (r.needs.unclearLinks.length)
      lines.push(
        "",
        "Links to read before importing (--accept-links):",
        ...r.needs.unclearLinks.map((l) => `  ${l.note}: ${l.link} (${l.why})`),
      );
    if (r.needs.existingLinks.length)
      lines.push(
        "",
        "Links in your notes that would reach something else:",
        ...r.needs.existingLinks.map((e) => `  ${e.note}: [[${e.link}]]`),
      );
    if (r.inert.length)
      lines.push(
        "",
        "Files Pompom would read as instructions arrive as ordinary notes:",
        ...r.inert.map((i) => `  ${i.from} → ${i.to}`),
      );
    if (r.notCarried.length)
      lines.push(
        "",
        "Not carried over:",
        ...r.notCarried.flatMap((n) => [`  ${n.why}`, ...n.paths.map((p) => `    ${p}`)]),
      );
    if (r.needs.screenshotMarked.length)
      lines.push(
        "",
        `${count(r.needs.screenshotMarked.length, "note")} ${r.needs.screenshotMarked.length === 1 ? "has" : "have"} a screenshot property, so Claude will not read ${r.needs.screenshotMarked.length === 1 ? "it" : "them"} until you remove it:`,
        ...r.needs.screenshotMarked.slice(0, 10).map((n) => `  ${n}`),
        r.needs.screenshotMarked.length > 10
          ? `  and ${r.needs.screenshotMarked.length - 10} more`
          : "",
      );
    if (r.needs.otherDays.length)
      lines.push(
        "",
        r.from === "apple-notes"
          ? "Apple Notes named by a day stay as ordinary notes:"
          : `${count(r.needs.otherDays.length, "note")} named by a day outside your daily notes' format become daily notes too (--no-other-days keeps them as they are):`,
        ...r.needs.otherDays.slice(0, 10).map((d) => `  ${d.note} (${d.day})`),
        r.needs.otherDays.length > 10 ? `  and ${r.needs.otherDays.length - 10} more` : "",
      );
    const clash = r.renamed.filter((n) => n.why === "clash").length;
    const links = r.renamed.filter((n) => n.why === "existing link").length;
    const other = r.renamed.length - clash - links;
    if (clash)
      lines.push(
        "",
        `${count(clash, "note")} ${clash === 1 ? "has" : "have"} the same name as a note you already have in the same place; ${clash === 1 ? "it arrives" : "they arrive"} numbered ("… 2").`,
      );
    if (links)
      lines.push(
        "",
        `${count(links, "note")} ${links === 1 ? "has" : "have"} the same name as a note you already have elsewhere, which your links reach; ${links === 1 ? "it arrives" : "they arrive"} named "… (from ${SOURCE_NAME[r.from]})", so your links stay as they are.`,
      );
    if (other)
      lines.push(
        "",
        `${count(other, "other name")} ${other === 1 ? "changes" : "change"} on the way in (see --json).`,
      );
    return lines.filter((l, i, a) => l !== "" || (i > 0 && a[i - 1] !== "")).join("\n");
  },
});

export const migrateApply = defineCommand({
  name: "import apply",
  summary: "Copy in what a report showed, once you have read it; the original stays as it is",
  input: z.object({
    path: z.string().optional().describe("The source folder or file, as given to the report"),
    pick: z.string().optional().describe("On the screen: what was chosen in Pompom's dialog"),
    from: z.enum(SOURCE_KINDS).describe(SOURCE_KINDS.join(", ")),
    token: z.string().describe("The report's token: importing only what it showed"),
    acceptLinks: z
      .boolean()
      .optional()
      .describe("You have read the links the report says would reach something else"),
    choices: z.string().optional().describe("The same choices file as the report, if any"),
    ...inline,
  }),
  output: z.object({
    id: z.string(),
    files: z.number(),
    summary: z.string(),
    parts: z.number(),
    /** New topics the Graph found for what arrived, at once rather than at the next daily run. */
    topics: z.number().optional(),
  }),
  positional: ["path"],
  effects: { vault: "write", cache: "read" },
  forAgents: "ask",
  clients: ["cli", "browser"],
  needsVault: true,
  async run(ctx, input) {
    const got = planFor(ctx, input);
    try {
      // Bound to what was approved: the source, the choices and where each file goes.
      if (got.plan.report.token !== input.token)
        throw new CommandError(
          "conflict",
          "The source, your choices or your vault changed since that report. Run pompom import again and read the new one.",
        );
      const done = await applyPlan(ctx, got.plan, {
        ...got,
        from: input.from,
        acceptLinks: input.acceptLinks,
        // In the terminal on its own, that it is still going, with no counts: those could tell of
        // private files after a grant is taken back mid-run (Codex). The screen asks status.
        progress: (done, total) => {
          if (done > 0 && done < total) ctx.progress("Still copying…");
        },
      });
      if (input.pick) usePick(input.pick);
      // What arrived gets its own topics now, as the daily run would give them, rather than waiting
      // as loose notes for a tidy (22 October 2026). Only the arrived notes and their
      // neighbours move; the rest of the map stays put. Never in the way: a failure is no failure.
      let topics: number | undefined;
      try {
        if (ctx.options.settle) await ctx.options.settle();
        else ctx.index().sync();
        topics = dailyTopicRun(ctx.index()).created;
      } catch {
        topics = undefined;
      }
      return { ...done, ...(topics !== undefined ? { topics } : {}) };
    } finally {
      got.close();
    }
  },
  format: (o) =>
    [
      `Imported ${o.files} files${o.parts > 1 ? `, in ${o.parts} parts` : ""}. The original is as it was.`,
      o.topics
        ? `The Graph has ${o.topics} new ${o.topics === 1 ? "topic" : "topics"} for them.`
        : "",
      `What arrived and from where: ${o.summary}`,
      `To undo it: pompom import undo ${o.id}, or Undo beside it in Settings, Import`,
    ]
      .filter(Boolean)
      .join("\n"),
});

/** What each source asks the system's dialog for, in the words the dialog shows. */
const CHOICE: Record<SourceKind, SourceChoice> = {
  obsidian: {
    kind: "folder",
    prompt: "Choose the Obsidian vault to import: its own folder. It is copied, never changed.",
  },
  notion: { kind: "zip", prompt: "Choose the .zip Notion gave you when you exported." },
  markdown: {
    kind: "folder",
    prompt: "Choose the Markdown folder to import. It is copied, never changed.",
  },
  evernote: {
    kind: "file",
    prompt: "Choose the .enex file Evernote exported. It is copied, never changed.",
    label: "Evernote exports",
    extensions: ["enex"],
  },
  keep: { kind: "zip", prompt: "Choose the Google Takeout .zip containing Keep." },
  "apple-notes": {
    kind: "folder",
    prompt: "Choose the folder of notes exported from Apple Notes. It is copied, never changed.",
  },
  document: {
    kind: "file",
    prompt: "Choose a document to import: a web page, an EPUB book or a Word file.",
    label: "Documents",
    extensions: ["html", "htm", "epub", "docx"],
  },
};

/** An export a browser may have unzipped already (Safari does by default): its folder may be chosen. */
const UNZIPPED: Partial<Record<SourceKind, SourceChoice>> = {
  notion: {
    kind: "folder",
    prompt:
      "Choose the folder your browser unzipped the Notion export into. It is copied, never changed.",
  },
};

/** What the dialog asks for: the source's own kind, or the folder an export was unzipped into. */
export function choiceFor(from: SourceKind, folder = false): SourceChoice {
  if (!folder) return CHOICE[from];
  const unzipped = UNZIPPED[from];
  if (!unzipped)
    throw new CommandError(
      "usage",
      `Choose ${SOURCE_NAME[from]} as it is: only a Notion export may be chosen as its unzipped folder.`,
    );
  return unzipped;
}

export const migratePick = defineCommand({
  name: "import pick",
  summary: "Choose a notebook to import, in this computer's own dialog",
  input: z.object({
    from: z.enum(BROWSER_SOURCE_KINDS),
    folder: z
      .boolean()
      .optional()
      .describe("The folder a browser unzipped the export into (Notion), not the .zip"),
  }),
  output: z.object({ pick: z.string().nullable(), name: z.string() }),
  effects: { vault: "none", cache: "none" },
  clients: ["browser"],
  needsVault: true,
  noNoteData: true,
  async run(ctx, { from, folder }) {
    const path = await platform().chooseSource(choiceFor(from, folder));
    if (path === null) return { pick: null, name: "" };
    return {
      pick: issuePick({ path, from, vault: ctx.vault().root }),
      name: basename(path) || path,
    };
  },
  format: (o) => (o.pick ? `Chose ${o.name}.` : "Nothing was chosen."),
});

export const migrateUndo = defineCommand({
  name: "import undo",
  summary: "Undo an import: its files go to the trash, any you changed since stay",
  input: z.object({ id: z.string().describe("The import's id, from its note or import status") }),
  output: z.object({ trashed: z.number(), kept: z.array(z.string()) }),
  positional: ["id"],
  effects: { vault: "write", cache: "read" },
  forAgents: "ask",
  clients: ["cli", "browser"],
  needsVault: true,
  run(ctx, { id }) {
    return undoRun(ctx, id);
  },
  format: (o) =>
    [
      `Moved ${o.trashed} files to the trash, as one deletion you can put back.`,
      o.kept.length
        ? `Kept, since you changed them: ${o.kept.slice(0, 20).join(", ")}${o.kept.length > 20 ? ` and ${o.kept.length - 20} more` : ""}.`
        : "",
    ]
      .filter(Boolean)
      .join("\n"),
});

export const migrateStatus = defineCommand({
  name: "import status",
  summary: "Every import from another notebook, and whether it was undone",
  input: z.object({}),
  output: z.object({
    runs: z.array(
      z.object({
        id: z.string(),
        label: z.string(),
        at: z.number(),
        files: z.number(),
        undone: z.boolean(),
        /** Its note, saying what arrived and from where. */
        note: z.string().optional(),
      }),
    ),
    /** An import under way here now: how far it has got. */
    moving: z
      .object({
        id: z.string(),
        done: z.number(),
        total: z.number(),
        phase: z.enum(["writing", "undoing"]),
      })
      .optional(),
  }),
  effects: { vault: "read", cache: "none" },
  forAgents: "ask",
  clients: ["cli", "browser"],
  needsVault: true,

  run(ctx) {
    const moving = movingIn(ctx.vault().root);
    return {
      ...(moving ? { moving } : {}),
      runs: readSettings(ctx.vault()).settings.migrations.map((m) => ({
        id: m.id,
        label: m.label,
        at: m.at,
        files: m.files,
        undone: m.undone === true,
        ...(m.note ? { note: m.note } : {}),
      })),
    };
  },
  format: (o) =>
    [
      o.moving
        ? o.moving.phase === "undoing"
          ? "The import stopped; what arrived is being put in the trash."
          : `Importing now: ${o.moving.done} of ${o.moving.total} files.`
        : "",
      o.runs.length
        ? o.runs
            .map((r) => `${r.id}  ${r.label}, ${r.files} files${r.undone ? " (undone)" : ""}`)
            .join("\n")
        : o.moving
          ? ""
          : "Nothing has been imported.",
    ]
      .filter(Boolean)
      .join("\n"),
});

export const MIGRATE_COMMANDS = [migrate, migratePick, migrateApply, migrateUndo, migrateStatus];
