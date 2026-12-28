import GithubSlugger from "github-slugger";
import { z } from "zod";
import { featuresAtStart } from "../features.ts";
import { findHeading } from "../links/heading-path.ts";
import { asParsed, parseNote } from "../markdown/parse.ts";
import { type PictureFiles, PictureShapes, type Shape } from "../markdown/picture-shape.ts";
import { privacyNow } from "../privacy/boundary.ts";
import { classifyNote, type Privacy, readPolicy } from "../privacy/classify.ts";
import { parserToEditor } from "../render/positions.ts";
import {
  fragmentFor,
  type RenderEnvironment,
  type RenderLink,
  renderNote,
} from "../render/render.ts";
import { folderOfPath, type SearchIndex } from "../search/store.ts";
import { dayLinkIn } from "../tasks/day-link.ts";
import { CHECKBOX, dayOfPath, isLinkBack, taskParse } from "../tasks/tasks.ts";
import type { Vault } from "../vault/vault.ts";
import { sha256 } from "../write/records.ts";
import type { Context } from "./context.ts";
import { findNoteOrFile } from "./links-command.ts";
import { CommandError, defineCommand, PlainError } from "./registry.ts";

/** Each path segment encoded, the `/` between them kept. */
const encodePath = (path: string) => path.split("/").map(encodeURIComponent).join("/");

/**
 * A note's address in the app, a place in it too. A daily note's is its day, as Today shows it, so
 * a link to one opens the day by a click, a new tab or a copied address alike (21 November
 * 2026: an echo's dated footer opened the day as a plain note titled with its date).
 */
function appNoteHref(p: string, anchor?: string): string {
  const day = dayOfPath(p);
  const query = anchor ? `?at=${encodeURIComponent(anchor)}` : "";
  return day ? `#/day/${day}${query}` : `#/note/${encodePath(p)}${query}`;
}

/**
 * Where links point. `export`: relative files, for a page saved at the vault root, with Mermaid left
 * as code. `app`: the browser view's routes, with attachments from the server and Mermaid drawn.
 */
const TARGETS: Record<
  "export" | "app" | "print",
  Pick<RenderEnvironment, "noteHref" | "fileHref" | "tagHref" | "mermaid" | "editable" | "asNote">
> = {
  export: {
    // A saved page links to the first heading with that name; the app finds the exact one.
    noteHref: (p, anchor) => {
      const fragment = fragmentFor(anchor);
      return `${encodePath(p.replace(/\.md$/i, ".html"))}${fragment ? `#${encodeURIComponent(fragment)}` : ""}`;
    },
    fileHref: (p) => encodePath(p),
    tagHref: (t) => `#tag-${encodeURIComponent(t)}`,
    mermaid: "code",
  },
  app: {
    noteHref: appNoteHref,
    fileHref: (p) => `/file/${encodePath(p)}`,
    tagHref: (t) => `#/search?q=${encodeURIComponent(`#${t}`)}`,
    mermaid: "browser",
    editable: true,
    asNote: true,
  },
  // The printout, made by the app as the note is set on screen (diagrams drawn), for paper.
  print: {
    noteHref: appNoteHref,
    fileHref: (p) => `/file/${encodePath(p)}`,
    tagHref: (t) => `#/search?q=${encodeURIComponent(`#${t}`)}`,
    mermaid: "browser",
    asNote: true,
  },
};

/**
 * Private by its saved file, or by the text about to be rendered, as the boundary judges it: a
 * saved answer by its sources too (docs/answer-privacy-plan.md, section 6).
 */
function privateNow(
  path: string,
  bytes: Buffer,
  vault: Vault,
  index: SearchIndex,
  saved: boolean,
): boolean {
  // Not known to be public counts as private: unreadable settings or properties fail closed.
  const priv = (b: Buffer) => privacyNow(vault, path, b.toString("utf8"), index) !== "public";
  if (priv(bytes)) return true;
  if (!saved) return false;
  try {
    return priv(vault.readBytes(path));
  } catch {
    // The saved file cannot be read: treated as private.
    return true;
  }
}

/** Who wrote the saved version, from Pompom's own records: an edit of another app has none. */
function writtenBy(
  ctx: Context,
  path: string,
  hash: string,
): { by: "you" | "agent" | "another app" | "unknown"; agent?: string } {
  let author: string | null;
  try {
    author = ctx.writer().records.authorOfSave(path, hash);
  } catch {
    return { by: "unknown" };
  }
  if (author === null) return { by: "unknown" };
  const a = author.toLowerCase();
  if (a === "you" || a === "pompom") return { by: "you" };
  if (a === "another app") return { by: "another app" };
  return { by: "agent", agent: author };
}

export const render = defineCommand({
  name: "render",
  summary: "Render a note as a typeset HTML page",
  input: z.object({
    note: z.string().min(1).describe("A note's title, alias or path"),
    html: z.boolean().default(true).describe("Print HTML (the only format in Phase 0)"),
    target: z
      .enum(["export", "app", "print"])
      .default("export")
      .describe(
        "Links for a saved page (export), the browser view (app), or the app's printout (print). An export or a printout of a note that is not private shows a private note it embeds as its name",
      ),
    parts: z
      .enum(["all", "text"])
      .default("all")
      .describe(
        "Everything (all), or for the app only the note's text, title and details, without rendering it (text), so the note opens before its render arrives",
      ),
    days: z
      .object({
        now: z.string().regex(/^\d{4}-\d{2}$/),
        open: z.array(z.string().regex(/^\d{4}-\d{2}$/)).max(1200),
      })
      .optional()
      .describe(
        "For the app: the months the editor keeps folded in an Echoes from your daily notes section, which are left out until opened (the current month, and those opened)",
      ),
    text: z
      .string()
      .max(10 * 1024 * 1024)
      .optional()
      .describe(
        "Render this text as the note, instead of the saved file: what the editor has not saved yet. Read-only: nothing is written",
      ),
  }),
  output: z.object({
    path: z.string(),
    title: z.string(),
    html: z.string(),
    /** The entries of folded months were left out (`days`): the html is not the whole note's. */
    partial: z.boolean().optional(),
    warnings: z.array(z.string()),
    meta: z.object({
      folder: z.string(),
      tags: z.array(z.string()),
      aliases: z.array(z.string()),
      modified: z.number(),
      /** In the Private folder or carrying a private tag. */
      private: z.boolean(),
      /** The note's icon, as the index holds it beside the title (emoji-plan section 6). */
      icon: z.string().nullable().optional(),
    }),
    /**
     * Read from its file because the index has not read it yet (a whole check under way): its
     * backlinks, search and Related do not know it until it is (docs/save-wait-step3-plan.md, Part D).
     */
    unread: z.boolean().optional(),
    /** For the app: the exact text that was rendered and its hash, so a block can be edited. */
    source: z
      .object({
        text: z.string(),
        hash: z.string(),
        /**
         * Who wrote this version, so the editor marks only an outside edit as one: you or Pompom
         * itself, an agent (named in `agent`), another app, or unknown when no record matches.
         */
        by: z.enum(["you", "agent", "another app", "unknown"]).optional(),
        agent: z.string().optional(),
      })
      .optional(),
    /**
     * For the app, with the piece `code-and-pictures`: the width and height of each picture the
     * note shows, so the editor holds its space before it loads.
     */
    pictures: z.record(z.string(), z.object({ width: z.number(), height: z.number() })).optional(),
    /** For the app: the render map, so the editor can draw blocks as Reading does. */
    blocks: z
      .array(
        z.object({
          kind: z.string(),
          from: z.number(),
          to: z.number(),
          depth: z.number().optional(),
          html: z.string().optional(),
          runs: z.array(z.object({ at: z.number(), text: z.string() })).optional(),
          id: z.string().optional(),
          text: z.string().optional(),
          headings: z
            .array(z.object({ depth: z.number(), text: z.string(), id: z.string().optional() }))
            .optional(),
        }),
      )
      .optional(),
    /** For the app: each link written in the note, as core resolved it; the editor opens only these. */
    links: z
      .array(
        z.object({
          from: z.number(),
          to: z.number(),
          kind: z.enum(["note", "file", "web", "new", "missing", "inert", "outside"]),
          path: z.string().optional(),
          /** An opened file's link out of what was opened: where it leads from the grant's place. */
          out: z.string().optional(),
          anchor: z.string().optional(),
          href: z.string().optional(),
          name: z.string().optional(),
          picture: z.boolean().optional(),
          reference: z.boolean().optional(),
          folder: z.string().optional(),
          /** In a task's line: the day it gives, or null when it looks like one and is none. */
          day: z.string().nullable().optional(),
        }),
      )
      .optional(),
  }),
  positional: ["note"],
  effects: { vault: "read", cache: "read" },
  forAgents: "use",
  clients: ["cli", "browser"],
  needsVault: true,
  run(ctx, { note: name, target, text: unsaved, parts, days }) {
    const idx = ctx.index();
    // A note the index has not read yet (a big vault's first build) opens from its file (Part D).
    const note = findNoteOrFile(ctx, name);
    const vault = ctx.vault();
    // Text the editor has not saved yet is rendered exactly as the saved note would be, through the
    // same renderer, sanitiser and Private rule; nothing is written.
    // A note moved or deleted a moment ago, before the index caught up, is no note, not an error.
    let bytes: Buffer;
    try {
      bytes = unsaved === undefined ? vault.readBytes(note.path) : Buffer.from(unsaved, "utf8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT")
        throw new CommandError("not_found", `No note called "${name}".`);
      throw error;
    }
    const text = bytes.toString("utf8");
    const policy = readPolicy(vault);
    // From the saved file: text not saved yet never makes a private note look public. Private if
    // either says so, so a private tag just typed counts too.
    const isPrivate = privateNow(note.path, bytes, vault, idx, unsaved !== undefined);
    // A page that leaves Pompom (an export, a printout) of a public note shows a private note it
    // embeds, at any depth, as its name (docs/one-page-plan.md, decision 10); of a private note,
    // everything, since that note was chosen. Only a note known to be private is exempt: one whose
    // privacy is unknown (its saved file unreadable, its properties or the settings broken) is not,
    // and an embed whose privacy is unknown is withheld (Codex review). Each embedded note is read
    // once, so what is judged is what is shown.
    const reads = new Map<string, string | null>();
    const readOnce = (p: string): string | null => {
      if (!reads.has(p)) {
        try {
          // Exact: what a link leads to is judged by its own place, which this path does not show,
          // so it reads as unknown and is withheld from a page that leaves.
          reads.set(p, vault.readExact(p).toString("utf8"));
        } catch {
          reads.set(p, null);
        }
      }
      return reads.get(p) ?? null;
    };
    let savedClass: Privacy = "public";
    if (unsaved !== undefined)
      try {
        savedClass = classifyNote(note.path, vault.read(note.path), policy);
      } catch {
        savedClass = "unknown";
      }
    const exempt = classifyNote(note.path, text, policy) === "private" || savedClass === "private";
    // Judged as the boundary judges: a saved answer by its sources too (docs/answer-privacy-plan.md).
    const publicNow = (p: string): boolean => {
      const t = readOnce(p);
      return t !== null && privacyNow(vault, p, t, idx) === "public";
    };
    const privateEmbed = (p: string) => !publicNow(p);
    // A saved page links to the heading the link finds, by the id the page of that note gives it
    // (its words slugged in order, a repeat numbered), so "Results | Discussion" reached by
    // [[Note#Results Discussion]] is found there. Only a public note's headings are read for it.
    const exportHref = (p: string, anchor: string | undefined) => {
      const base = TARGETS.export.noteHref(p, anchor);
      if (!anchor || anchor.startsWith("^")) return base;
      const linked = readOnce(p);
      if (linked === null || !publicNow(p)) return base;
      const heads = parseNote(p, linked).headings;
      const i = findHeading(heads, anchor);
      if (i === -1) return base;
      const slugger = new GithubSlugger();
      const ids = heads.map((h) => `h-${slugger.slug(h.text)}`);
      return `${base.split("#")[0]}#${encodeURIComponent(ids[i] as string)}`;
    };
    const withheld = target !== "app" && !exempt ? privateEmbed : undefined;
    // On Pompom's own screens they are shown, marked, so a copy carries their link only.
    const marksPrivate = target === "app" && !exempt ? privateEmbed : undefined;
    // The text alone: no render, so a long note's editor opens at once (docs/one-page-plan.md,
    // step 3); its blocks are drawn when the whole render follows.
    const quick = parts === "text" && target === "app" && unsaved === undefined;
    // Each picture's shape, read once per file version (rule 17: nothing jumps as pictures load).
    const stay = (ctx.options.features ?? featuresAtStart())["code-and-pictures"];
    const emoji = (ctx.options.features ?? featuresAtStart()).emoji;
    const shapes = stay ? shapesOf(vault) : undefined;
    const pictures =
      shapes && target === "app"
        ? shapes.of(
            // Only an embed (`![`) can be a picture: a note without one is not parsed for them, so
            // a long note's text comes back at once, not after a whole parse that finds none.
            !text.includes("![")
              ? []
              : parseNote(note.path, text)
                  .links.filter((l) => l.embed)
                  .map((l) => idx.resolver().resolve(l, note.path))
                  .flatMap((l) => (l.status === "ok" && l.to && PICTURE.test(l.to) ? [l.to] : [])),
          )
        : undefined;
    // The months the editor keeps folded, told how many entries were left out of this render.
    const asked = days && target === "app" ? { ...days, leftOut: 0 } : undefined;
    const r = quick
      ? { html: "", title: note.title, warnings: [] }
      : renderNote(note.path, text, {
          resolve: (link, from) => idx.resolver().resolve(link, from),
          // On Pompom's own screens only: a page that leaves says nothing of other notes. A private
          // namesake counts only in a private note, so a copy of public words never hints at one
          // (Codex review).
          ...(target === "app"
            ? {
                sharesName: (p: string) =>
                  idx.resolver().sharesName(p, exempt ? undefined : publicNow),
              }
            : {}),
          read: (p) => readOnce(p) ?? undefined,
          ...TARGETS[target],
          ...(target === "export" ? { noteHref: exportHref } : {}),
          codeAndPictures: stay,
          emoji,
          ...(shapes ? { pictureShape: (p: string) => shapes.of([p])[p] } : {}),
          ...(asked ? { days: asked } : {}),
          ...(withheld ? { withheld } : {}),
          ...(marksPrivate ? { marksPrivate } : {}),
        });
    const row = (idx.db
      .prepare("select folder, tags, aliases, mtime, icon from notes where id = ?")
      .get(note.id) as
      | { folder: string; tags: string; aliases: string; mtime: number; icon: string | null }
      | undefined) ?? {
      // Not read by the index yet: what its place and file say, the rest once it is read.
      folder: folderOfPath(note.path),
      tags: "[]",
      aliases: "[]",
      mtime: vault.stat(note.path)?.mtimeMs ?? 0,
      icon: null,
    };
    const meta = {
      folder: row.folder,
      tags: JSON.parse(row.tags),
      aliases: JSON.parse(row.aliases),
      modified: row.mtime,
      private: isPrivate,
      ...(row.icon ? { icon: row.icon } : {}),
    };
    return {
      path: note.path,
      ...r,
      ...(r.links && target === "app"
        ? { links: withDays(r.links, text, note.path, idx, unsaved === undefined) }
        : {}),
      // Entries of folded months left out: the html is not the whole note's (no formatted copy).
      ...(asked?.leftOut ? { partial: true } : {}),
      ...(note.unread ? { unread: true } : {}),
      meta,
      ...(pictures ? { pictures } : {}),
      ...(target === "app" && unsaved === undefined
        ? { source: { text, hash: sha256(bytes), ...writtenBy(ctx, note.path, sha256(bytes)) } }
        : {}),
    };
  },
  scoped({ scope }, { note, target, text }) {
    // A guest renders only what is saved, and only what it may see.
    if (text !== undefined)
      throw new PlainError("refused", "Rendering unsaved text is for Pompom's own screens.");
    const r = scope.render(note, {
      ...TARGETS[target],
      codeAndPictures: featuresAtStart()["code-and-pictures"],
      emoji: featuresAtStart().emoji,
    });
    return {
      path: r.note.path,
      ...r.rendered,
      meta: r.meta,
      ...(target === "app" ? { source: { text: r.text, hash: sha256(Buffer.from(r.text)) } } : {}),
    };
  },
  format: (o) => o.html,
});

/**
 * A note with a link in a task's line, told cheaply: most notes have none. Its spaces never step
 * over a line's end, which would cost the square of a run of blank lines.
 */
const TASK_WITH_LINK = /^[^\S\r\n]*(?:[-*+]|\d+[.)])[^\S\r\n]+\[[ xX]\].*\]/m;

/**
 * The links with the day core reads each as, for those in a task's line: the same parse and the same
 * reader as the lists and the reminders, so the editor's bell and offers never say otherwise. A link
 * the task reader does not take (an embed, a link back, a reference link) gives none.
 */
function withDays(
  links: RenderLink[],
  text: string,
  path: string,
  idx: SearchIndex,
  saved: boolean,
): RenderLink[] {
  if (!links.length || !TASK_WITH_LINK.test(text)) return links;
  // Only a saved note's parse is remembered, never one for each pause in the typing.
  const parsed = saved ? taskParse(path, text) : parseNote(path, text);
  const doc = asParsed(text);
  const at = parserToEditor(text);
  const dayIn = dayLinkIn(idx, path);
  const starts = [0];
  for (let i = doc.indexOf("\n"); i >= 0; i = doc.indexOf("\n", i + 1)) starts.push(i + 1);
  // Each task's line by its number, and where it is in the editor's positions, in order.
  const lines = new Map<number, string>();
  const ranges: { from: number; to: number }[] = [];
  for (const t of parsed.tasks) {
    const start = starts[t.line - 1];
    if (start === undefined || lines.has(t.line)) continue;
    const end = (starts[t.line] ?? doc.length + 1) - 1;
    const line = doc.slice(start, end);
    if (!CHECKBOX.test(line)) continue;
    lines.set(t.line, line);
    ranges.push({ from: at(start), to: at(end) });
  }
  ranges.sort((a, b) => a.from - b.from);
  // One day is often linked from many lines, under many labels.
  const read = new Map<string, string | null>();
  const days = new Map<number, string | null>();
  for (const l of parsed.links) {
    const line = lines.get(l.line);
    if (line === undefined || l.start === undefined || l.embed || isLinkBack(line, l)) continue;
    const key = `${l.source}\0${l.target}`;
    let day = read.get(key);
    if (day === undefined) {
      day = dayIn(l) ?? null;
      read.set(key, day);
    }
    days.set(at(l.start), day);
  }
  let k = 0;
  return links.map((l) => {
    while (k < ranges.length && (ranges[k] as { to: number }).to <= l.from) k++;
    const range = ranges[k];
    if (!range || l.from < range.from || l.kind === "web" || l.picture) return l;
    return { ...l, day: days.get(l.from) ?? null };
  });
}

const PICTURE = /\.(png|jpe?g|gif|webp|avif|svg|bmp|heic|heif)$/i;
const shapesByVault = new Map<string, PictureShapes>();
/** One shape cache for each vault this process opens; the vault object is made again per command. */
function shapesOf(vault: PictureFiles & { root: string }): PictureShapes {
  const s = shapesByVault.get(vault.root) ?? new PictureShapes(vault);
  shapesByVault.set(vault.root, s);
  s.vault = vault;
  return s;
}

export type { Shape };
