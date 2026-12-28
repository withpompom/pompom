// Finding and looking at what is in the trash (docs/trash-plan.md, step 2): `trash search` and
// `trash show`, read from the trash's own index (`files/trash-index.ts`) and from the saved copies.
// Pompom's own screens and the terminal only, never MCP or a guest; for the terminal without the
// Private grant, only what was public when deleted and is public now (trash plan 4.11).
import { z } from "zod";
import { tokenOf } from "../files/block-move.ts";
import { LIMITS } from "../files/folder.ts";
import {
  askable,
  type Deletion,
  entriesOf,
  listTrash,
  lookAt,
  readDeletion,
  removeEmptyFolders,
  removeOps,
  type TrashPick,
  trashReader,
} from "../files/trash.ts";
import { savedCopy, searchTrash, trashIndexAt } from "../files/trash-index.ts";
import type { LinkRef } from "../markdown/parse.ts";
import { parseNote } from "../markdown/parse.ts";
import { privacyNow } from "../privacy/boundary.ts";
import { type RenderEnvironment, renderNote } from "../render/render.ts";
import { pathKey } from "../vault/paths.ts";
import { WriteConflict } from "../write/writer.ts";
import type { Context } from "./context.ts";
import { AUTHOR, READ, trashChanged, WRITE } from "./file-commands.ts";
import { CommandError, defineCommand, PlainError } from "./registry.ts";

const words = {
  text: z.string(),
  highlights: z.array(z.tuple([z.number(), z.number()])),
};
const passage = z.object({
  ...words,
  /** How it is shown, where that differs from the note's own words. */
  shown: z.object(words).optional(),
  headingPath: z.array(z.string()),
  line: z.number(),
});

const hit = z.object({
  /** The deletion it is in, for `trash show` and `trash restore`. */
  id: z.string(),
  /** Where it was in the vault; for a folder trashed whole, the folder. */
  path: z.string(),
  kind: z.enum(["note", "file", "folder"]),
  title: z.string(),
  folder: z.string(),
  private: z.boolean(),
  deletedAt: z.number(),
  passage,
  why: z.enum(["title", "heading", "text", "typo", "day", "removed"]),
  /** Removed with a folder, or with other notes: that deletion's folder and how many files it holds. */
  group: z.object({ path: z.string(), picked: z.boolean(), files: z.number() }).optional(),
});

export const trashSearch = defineCommand({
  name: "trash search",
  summary:
    "Find what is in the trash by its words, title, folder (path:Folder), tag (#tag) or the day it went",
  input: z.object({
    words: z.string().min(1).describe("What to look for: words, path:Folder, #tag, or a day"),
    private: z.boolean().default(false).describe("Only what was private"),
    limit: z.number().int().min(1).max(200).default(50).describe("How many results at most"),
  }),
  output: z.object({ results: z.array(hit) }),
  positional: ["words"],
  effects: READ,
  forAgents: "use",
  clients: ["cli", "browser"],
  feature: "trash",
  needsVault: true,
  async run(ctx, { words, private: privateOnly, limit }) {
    const index = trashIndexAt(ctx.cacheDir());
    await index.ready(trashReader(ctx.vault().root));
    return { results: searchTrash(index, words, { limit, privateOnly, now: ctx.now }) };
  },
  async scoped({ scope, now }, { words, private: privateOnly, limit }) {
    // Nothing private is shown here, so the Private chip finds nothing.
    if (privateOnly) return { results: [] };
    return {
      results: await scope.trashSearch(words, { limit, ...(now !== undefined ? { now } : {}) }),
    };
  },
  format: (o) =>
    o.results.length === 0
      ? "Nothing in the trash matches."
      : o.results
          .map(
            (r) =>
              `${r.id}  ${r.kind === "folder" ? `${r.path}, folder` : r.path}${r.private ? "  (private)" : ""}${
                r.group && r.kind !== "folder"
                  ? r.group.picked
                    ? "  (removed with other notes)"
                    : `  (in ${r.group.path}, removed with the folder)`
                  : ""
              }${r.passage.text ? `\n    ${(r.passage.shown ?? r.passage).text}` : ""}`,
          )
          .join("\n"),
});

const shown = z.object({
  id: z.string(),
  /** The file shown; for a folder or notes removed together without one named, the deletion's folder. */
  path: z.string(),
  kind: z.enum(["note", "file", "folder", "picked"]),
  title: z.string(),
  deletedAt: z.number(),
  private: z.boolean(),
  /** The note's text, for the terminal. */
  text: z.string().optional(),
  /** The note drawn as at rest, through Pompom's renderer and sanitiser, for its own screens. */
  html: z.string().optional(),
  warnings: z.array(z.string()).optional(),
  /** A folder or notes removed together: what it holds (for the terminal without the grant, its public part). */
  entries: z.array(z.object({ path: z.string(), private: z.boolean() })).optional(),
});

/** Where links point in a preview: drawn as in the app, but the trash's screen does not follow them. */
const PREVIEW: Pick<
  RenderEnvironment,
  "noteHref" | "fileHref" | "tagHref" | "mermaid" | "newNotes"
> = {
  // Read only: a link to a note that does not exist never offers to make it.
  newNotes: false,
  noteHref: (p, anchor) =>
    `#/note/${p.split("/").map(encodeURIComponent).join("/")}${anchor ? `?at=${encodeURIComponent(anchor)}` : ""}`,
  fileHref: (p) => `/file/${p.split("/").map(encodeURIComponent).join("/")}`,
  tagHref: (t) => `#/search?q=${encodeURIComponent(`#${t}`)}`,
  mermaid: "browser",
};

/** A deletion's saved file, drawn or as text, or the list of what it holds. */
function showOf(
  d: Deletion,
  path: string | undefined,
  bytes: Buffer | undefined,
  o: { html: boolean; env: Pick<RenderEnvironment, "resolve" | "read"> },
): z.infer<typeof shown> {
  const base = { id: d.id, deletedAt: d.deletedAt };
  if (path === undefined || !bytes) {
    const entries = entriesOf(d).map((e) => ({ path: e.path, private: e.private }));
    return {
      ...base,
      path: d.path,
      kind: d.picked ? "picked" : "folder",
      title: d.picked ? `${entries.length} removed together` : (d.path.split("/").pop() ?? d.path),
      private: d.private,
      entries,
    };
  }
  const e = entriesOf(d).find((x) => x.path === path);
  const isPrivate = e?.private ?? d.private;
  if (!/\.md$/i.test(path))
    return {
      ...base,
      path,
      kind: "file",
      title: path.split("/").pop() ?? path,
      private: isPrivate,
    };
  const text = bytes.toString("utf8");
  if (!o.html)
    return {
      ...base,
      path,
      kind: "note",
      title: parseNote(path, text).title,
      private: isPrivate,
      text,
    };
  const r = renderNote(path, text, { ...o.env, ...PREVIEW });
  return {
    ...base,
    path,
    kind: "note",
    title: r.title,
    private: isPrivate,
    html: r.html,
    warnings: r.warnings,
  };
}

/** A link in a preview for the terminal without the grant: nothing it reaches is told. */
const unresolved = (link: LinkRef) => ({
  ...link,
  to: null,
  status: "broken" as const,
  reason: "no such note or file",
});

export const trashShow = defineCommand({
  name: "trash show",
  summary: "Look at something in the trash: a note's text, or what a folder held",
  input: z.object({
    id: z.string().min(1).describe("The deletion's id, from pompom trash list or trash search"),
    path: z
      .string()
      .min(1)
      .optional()
      .describe("One file of a folder or of notes removed together"),
    html: z
      .boolean()
      .default(false)
      .describe("Draw the note as HTML, as Pompom's own screens show it"),
  }),
  output: shown,
  positional: ["id"],
  effects: READ,
  forAgents: "use",
  clients: ["cli", "browser"],
  feature: "trash",
  needsVault: true,
  run(ctx, { id, path, html }) {
    const reader = trashReader(ctx.vault().root);
    const d = readDeletion(reader, id);
    if (!d) throw new CommandError("not_found", `Nothing in the trash is called ${id}.`);
    // A file named in any letter case or Unicode form, as the vault compares names.
    const pick =
      path === undefined
        ? d.entries
          ? undefined
          : d.path
        : entriesOf(d).find((e) => pathKey(e.path) === pathKey(path))?.path;
    if (path !== undefined && pick === undefined)
      throw new CommandError("not_found", `${path} is not among what was removed as ${id}.`);
    const bytes = pick === undefined ? undefined : savedCopy(reader, d, pick);
    if (pick !== undefined && !bytes)
      throw new CommandError(
        "refused",
        `${pick} in the trash is missing or is not what was saved, so it is not shown.`,
      );
    const vault = ctx.vault();
    const isPrivate =
      (pick === undefined ? undefined : entriesOf(d).find((e) => e.path === pick)?.private) ??
      d.private;
    return showOf(d, pick, bytes, {
      html,
      env: {
        // A private note inside a public one is shown, marked, so a copy carries its link only, as
        // on the note's own page (render-command.ts).
        ...(isPrivate
          ? {}
          : {
              marksPrivate: (p: string) => {
                try {
                  const now = vault.readExact(p).toString("utf8");
                  return privacyNow(vault, p, now, ctx.index()) !== "public";
                } catch {
                  return true;
                }
              },
            }),
        resolve: (link, from) => ctx.index().resolver().resolve(link, from),
        read: (p) => {
          try {
            return vault.read(p);
          } catch {
            return undefined;
          }
        },
      },
    });
  },
  scoped({ scope }, { id, path, html }) {
    const s = scope.trashShow(id, path);
    // Embeds and links reach nothing: a preview never tells of another note.
    const out = showOf(s.deletion, s.path, s.bytes, {
      html,
      env: { resolve: unresolved, read: () => undefined },
    });
    return {
      ...out,
      private: false,
      ...(out.entries ? { entries: out.entries.map((e) => ({ ...e, private: false })) } : {}),
    };
  },
  format: (o) =>
    o.entries
      ? [
          `${o.kind === "picked" ? `${o.entries.length} notes removed together` : `${o.path}, folder`}:`,
          ...o.entries.map((e) => `  ${e.path}${e.private ? "  (private)" : ""}`),
        ].join("\n")
      : (o.html ?? o.text ?? `${o.path} (not a note: put it back to open it)`),
});

const removed = z.object({
  /** Only looked: nothing was removed. */
  preview: z.boolean(),
  deletions: z.number(),
  files: z.number(),
  notes: z.number(),
  /** Files history does not hold: they cannot be put back after this. */
  notHeld: z.array(z.object({ id: z.string(), path: z.string() })),
  /** History could not be read, so every file is counted as one it may not hold. */
  historyUnread: z.boolean(),
  /** What the removal is bound to: pass it as --confirm, and it holds only if nothing changed. */
  token: z.string(),
  /** The change made, undone by pompom change undo: always one (none on a preview). */
  changes: z.array(z.number()),
});

const STAY =
  "They stay in history; to erase a note from history too, use pompom forget --path with --preview first.";

/**
 * Remove deletions, or chosen files of grouped ones, from the trash for good (trash plan 4.8):
 * first what it would remove and which files history does not hold, bound to a token; then, with
 * that token, one change, undone as any change is. Several deletions too large for one change
 * are refused, never split.
 */
async function removeFromTrash(
  ctx: Context,
  picks: TrashPick[],
  o: { preview: boolean; confirm: string | undefined; kind: "remove" | "empty" },
): Promise<z.infer<typeof removed>> {
  const w = ctx.writer();
  const { deletions, leaving, ops } = removeOps(w, picks);
  // Which files history holds byte for byte, so the question can name the rest.
  const looked = deletions.map((d) => ({ deletion: d, entries: lookAt(w, d) }));
  let held: Set<string> | null = null;
  try {
    await ctx.changesInHistory();
    held = await ctx.history().trashHeld(looked.map(askable));
  } catch {
    held = null;
  }
  const notHeld = looked.flatMap(({ deletion, entries }) =>
    entries
      .filter((e) => e.why !== "missing")
      .filter((e) => !e.blob || held === null || !held.has(`${deletion.id}\0${e.path}`))
      .map((e) => ({ id: deletion.id, path: e.path })),
  );
  const token = tokenOf({
    [o.kind]: leaving.map((l) => [l.id, l.entry.path, l.now]),
    records: deletions.map((d) => d.manifest),
  });
  const files = leaving.filter((l) => l.now !== null);
  const out = {
    deletions: deletions.length,
    files: files.length,
    notes: files.filter((l) => /\.md$/i.test(l.entry.path)).length,
    notHeld,
    historyUnread: held === null,
    token,
  };
  // One change (trash plan 4.8): a removal larger than one change may hold is refused before
  // anything goes, never split, so a crash can always finish or undo all of it. One deletion is
  // never refused: it was made as one change, so it leaves as one.
  if (deletions.length > 1) {
    let bytes = 0;
    for (const l of leaving)
      if (l.now !== null) bytes += w.sizeOf(`.trash/${l.id}/files/${l.entry.path}`) ?? 0;
    if (out.notes > LIMITS.notes || bytes > LIMITS.bytes)
      throw new PlainError(
        "refused",
        `That is more than one change may hold in this release (${out.notes > LIMITS.notes ? `${LIMITS.notes.toLocaleString("en-GB")} notes` : `${LIMITS.bytes / 1024 / 1024} MB`}), so nothing is removed. Remove some deletions first with pompom trash remove, then the rest.`,
      );
  }
  if (o.preview) return { preview: true, ...out, changes: [] };
  if (o.confirm !== undefined && o.confirm !== token)
    throw new PlainError("conflict", "The trash changed since you looked. Look again first.");
  // Always asked first, bound to what it removes (trash plan 4.8): the question names how many
  // cannot come back, never which (a message may reach a log).
  if (o.confirm === undefined)
    throw new PlainError(
      "refused",
      `${notHeld.length > 0 ? `${notHeld.length} file${notHeld.length === 1 ? "" : "s"} cannot be put back after this: history does not hold ${notHeld.length === 1 ? "it" : "them"}. ` : ""}Look first with --preview, then run it again with --confirm and the token it gives.`,
      { token, flag: `--confirm ${token}` },
    );
  if (deletions.length === 0) return { preview: false, ...out, changes: [] };
  let change: number;
  try {
    // The operations the token approved, built before history was asked: each holds the hash it
    // was looked at with, so a saved copy or record changed since is refused, never removed.
    change = w.change({
      kind: o.kind === "empty" ? "trash empty" : "trash remove",
      author: AUTHOR,
      reason:
        o.kind === "empty"
          ? "Emptied the trash"
          : `Removed ${deletions.length === 1 && !deletions[0]?.entries ? deletions[0]?.path : `${out.files} file${out.files === 1 ? "" : "s"}`} from the trash`,
      ops,
    }).id;
  } catch (error) {
    if (error instanceof WriteConflict)
      throw new PlainError("conflict", "The trash changed since you looked. Look again first.");
    throw error;
  } finally {
    for (const d of deletions)
      try {
        removeEmptyFolders(w, d.id);
      } catch {
        // An empty folder left behind costs nothing.
      }
    trashChanged(
      ctx,
      deletions.map((d) => d.id),
    );
  }
  return { preview: false, ...out, changes: [change] };
}

const formatRemoved = (o: z.infer<typeof removed>) => {
  const what = `${o.files} file${o.files === 1 ? "" : "s"}${o.deletions > 1 ? ` in ${o.deletions} deletions` : ""}`;
  if (o.deletions === 0) return "The trash is empty.";
  return [
    o.preview ? `This removes ${what} from the trash.` : `Removed ${what} from the trash.`,
    STAY,
    ...(o.historyUnread
      ? [
          "History cannot be read just now, so Pompom cannot tell which of them could be put back after this.",
        ]
      : o.notHeld.length
        ? [
            `${o.notHeld.length} cannot be put back after this, since history does not hold ${o.notHeld.length === 1 ? "it" : "them"}: ${o.notHeld
              .slice(0, 5)
              .map((n) => n.path)
              .join(", ")}${o.notHeld.length > 5 ? ` and ${o.notHeld.length - 5} more` : ""}.`,
          ]
        : []),
    ...(o.preview ? [`To go ahead: --confirm ${o.token}`] : []),
    ...(o.changes.length
      ? [`To undo: ${o.changes.map((c) => `pompom change undo ${c}`).join(", then ")}`]
      : []),
  ].join("\n");
};

const ask = {
  preview: z
    .boolean()
    .default(false)
    .describe("Only say what it would remove, and give the token to go ahead with"),
  confirm: z
    .string()
    .optional()
    .describe("The token the preview gave: it goes ahead only if nothing changed since"),
};

export const trashRemove = defineCommand({
  name: "trash remove",
  summary: "Remove something from the trash for good; history keeps what it holds",
  input: z.object({
    id: z.string().min(1).describe("The deletion's id, from pompom trash list"),
    also: z
      .array(z.string().min(1))
      .optional()
      .describe('Other deletions removed in the same change, as JSON (["id", "id"])'),
    path: z
      .string()
      .min(1)
      .optional()
      .describe("One file of a folder or of notes removed together; the rest stay in the trash"),
    ...ask,
  }),
  output: removed,
  positional: ["id"],
  effects: WRITE,
  forAgents: "ask",
  clients: ["cli", "browser"],
  feature: "trash",
  needsVault: true,
  run(ctx, { id, also, path, preview, confirm }) {
    if (path !== undefined && also?.length)
      throw new CommandError("usage", "Name a file with --path only when removing one deletion.");
    const picks: TrashPick[] = [
      { id, ...(path !== undefined ? { only: [path] } : {}) },
      ...(also ?? []).map((other) => ({ id: other })),
    ];
    return removeFromTrash(ctx, picks, { preview, confirm, kind: "remove" });
  },
  format: formatRemoved,
});

export const trashEmpty = defineCommand({
  name: "trash empty",
  summary: "Empty the trash for good; history keeps what it holds",
  input: z.object(ask),
  output: removed,
  effects: WRITE,
  forAgents: "ask",
  clients: ["cli", "browser"],
  feature: "trash",
  needsVault: true,
  run(ctx, { preview, confirm }) {
    const picks = listTrash(ctx.writer()).map((d) => ({ id: d.id }));
    return removeFromTrash(ctx, picks, { preview, confirm, kind: "empty" });
  },
  format: formatRemoved,
});

export const TRASH_COMMANDS = [trashSearch, trashShow, trashRemove, trashEmpty];
