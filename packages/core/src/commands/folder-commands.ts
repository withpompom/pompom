// Folder commands: new, rename, move and trash. Each plans the whole change first (`--preview`
// shows it and changes nothing), asks about privacy once for every note, and then makes it as one
// journalled change that one undo reverses.

import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, statSync } from "node:fs";
import { z } from "zod";
import {
  type FolderChangeKind,
  type FolderPlan,
  LIMITS,
  planFolder,
  pompomFolder,
} from "../files/folder.ts";
import { folderIconsBefore, followFolderIcons } from "../files/folder-icons.ts";
import { type GroupPlan, groupName, planGroup } from "../files/group.ts";
import { checkFolder, checkName, folderOf, nameOf } from "../files/names.ts";
import {
  emptyFolderBlocker,
  emptyFolderOnDisk,
  folderState,
  removeEmptyFolder,
} from "../files/tree.ts";
import { followMapRename } from "../graph/service.ts";
import { noteLink } from "../links/file-link.ts";
import { platform, platformFor } from "../platform/platform.ts";
import type { SystemName } from "../platform/types.ts";
import { readPolicy } from "../privacy/classify.ts";
import { GUIDELINES_TRASH } from "../vault/guidelines.ts";
import { PathError, pathKey, toVaultPath } from "../vault/paths.ts";
import { withNoteId } from "../vault/settings.ts";
import { guardOf, WriteConflict } from "../write/writer.ts";
import type { Context } from "./context.ts";
import {
  AUTHOR,
  accepted,
  DAILY_OUT,
  folderAsOnDisk,
  newFolderPath,
  report,
  trashChanged,
  WRITE,
  written,
} from "./file-commands.ts";
import { CommandError, defineCommand, PlainError } from "./registry.ts";

const flags = {
  preview: z
    .boolean()
    .default(false)
    .describe("Show what would change, every note, link and pin, and change nothing"),
  privacy: z
    .enum(["accept"])
    .optional()
    .describe("accept: go ahead when this changes whether notes are private"),
  confirm: z
    .string()
    .optional()
    .describe("The token the preview gave: the acceptance holds only if nothing changed"),
};

const change = z.object({
  /** True when nothing was changed: this is what would happen. */
  preview: z.boolean(),
  kind: z.enum(["rename", "move", "trash"]),
  from: z.string(),
  /** Where the folder goes; null for the trash. */
  to: z.string().nullable(),
  notes: z.number(),
  files: z.number(),
  bytes: z.number(),
  /** Links rewritten, and in how many notes. */
  links: z.number(),
  updated: z.array(z.object({ path: z.string(), links: z.number() })),
  pins: z.array(z.object({ from: z.string(), to: z.string().nullable() })),
  /** Notes whose privacy would change: asked about once, bound to `token`. */
  becomesPublic: z.array(z.string()),
  becomesPrivate: z.array(z.string()),
  /** Why it cannot be done, such as a limit; null when it can. */
  blocked: z.string().nullable(),
  token: z.string(),
  /** The change's number: pompom change undo <number> reverses it all (not in a preview). */
  change: z.number().optional(),
  durable: z.boolean().optional(),
  /** For a folder trashed: the deletion's id, for pompom trash restore. */
  id: z.string().optional(),
});
type Change = z.infer<typeof change>;

const summary = (plan: FolderPlan): Omit<Change, "preview"> => ({
  kind: plan.kind,
  from: plan.from,
  to: plan.to,
  notes: plan.notes,
  files: plan.files,
  bytes: plan.bytes,
  links: plan.updated.reduce((n, u) => n + u.links, 0),
  updated: plan.updated,
  pins: plan.pins,
  becomesPublic: plan.becomesPublic,
  becomesPrivate: plan.becomesPrivate,
  blocked: plan.blocked,
  token: plan.token,
  ...(plan.id ? { id: plan.id } : {}),
});

const many = (n: number, one: string, more = `${one}s`) => `${n} ${n === 1 ? one : more}`;

/** A folder Pompom's features look in cannot be renamed, moved or trashed. */
function refuseOwn(path: string, what: string) {
  const own = !path.includes("/") ? pompomFolder(path) : undefined;
  if (own)
    throw new CommandError(
      "refused",
      `${own} is made by Pompom, which looks for it by name, so it cannot be ${what}. Notes and folders inside it can be.`,
    );
}

/** A folder at the top of the vault cannot be given the name of one of Pompom's own. */
function refuseOwnName(path: string) {
  const own = pompomFolder(path);
  if (own)
    throw new CommandError(
      "refused",
      `${own} is a name Pompom keeps for its own folder, so no other folder can have it.`,
    );
}

/** A folder that exists, by the folder a person named. */
function existingFolder(ctx: Context, folder: string): string {
  // A folder already there may carry a name Pompom would not make (from another app, D7): taken
  // as it is, so it can be renamed to one that works everywhere (names fix), moved or trashed.
  const f = thereAsItIs(ctx, folder) ?? checkFolder(folder);
  if (f === "") throw new CommandError("usage", "Say which folder.");
  try {
    ctx.vault().resolve(f);
  } catch (error) {
    if (error instanceof PathError) throw new CommandError("refused", error.message);
    throw error;
  }
  return f;
}

/** The folder as named, when exactly that folder is in the vault; else undefined. */
function thereAsItIs(ctx: Context, folder: string): string | undefined {
  const f = folder.replace(/^\/+|\/+$/g, "");
  if (
    f === "" ||
    f.split("/").some((p) => p === "" || p === "." || p === ".." || p.startsWith("."))
  )
    return undefined;
  try {
    const full = ctx.vault().resolve(f);
    return statSync(full).isDirectory() && toVaultPath(ctx.vault().root, full) === f
      ? f
      : undefined;
  } catch {
    return undefined;
  }
}

/** What is in `parent` that a folder called `name` would be mistaken for: the same name by any case. */
function inTheWay(ctx: Context, parent: string, name: string, except?: string): string | undefined {
  try {
    const dir = parent ? ctx.vault().resolve(parent) : ctx.vault().root;
    return readdirSync(dir).find((n) => pathKey(n) === pathKey(name) && n !== except);
  } catch {
    return undefined; // the parent is not there yet
  }
}

function toFolderName(ctx: Context, parent: string, name: string, from?: string): string {
  const clash = inTheWay(ctx, parent, name, from === undefined ? undefined : nameOf(from));
  if (clash) {
    let free = "";
    for (let n = 2; n < 1000 && !free; n++)
      if (!inTheWay(ctx, parent, `${name} ${n}`)) free = `${name} ${n}`;
    throw new CommandError(
      "name_taken",
      `There is already ${clash === name ? "a folder or file" : `"${clash}"`} called ${name} in ${parent || "the top of the vault"}.${free ? ` The next free name is ${free}.` : ""}`,
      free ? { name: free, flag: `--name "${free}"` } : undefined,
    );
  }
  return parent ? `${parent}/${name}` : name;
}

/** "3 notes and 2 files": notes and other files counted apart. */
const countOf = (paths: string[]) => {
  const notes = paths.filter((p) => /\.md$/i.test(p)).length;
  return [
    notes ? many(notes, "note") : "",
    paths.length - notes ? many(paths.length - notes, "file") : "",
  ]
    .filter(Boolean)
    .join(" and ");
};
const PRIVACY_OUT = (paths: string[], from: string) =>
  `Moved out of Private, ${countOf(paths)} in ${from} ${paths.length === 1 ? "is" : "are"} no longer private: ${paths.length === 1 ? "its" : "their"} words may then be sent to Claude by Ask Pompom, and shown in notifications.`;
/** A trash that takes away the only private notes showing files left behind (finding 5). */
const TRASH_OUT = (paths: string[], from: string) =>
  `With ${from} in the trash, ${countOf(paths)} left outside it ${paths.length === 1 ? "is" : "are"} no longer private, as the private notes that showed ${paths.length === 1 ? "it" : "them"} go too: ${paths.length === 1 ? "its" : "their"} words may then be sent to Claude by Ask Pompom, and shown in notifications.`;
const PRIVACY_IN = (paths: string[], from: string) =>
  `Moved into Private, ${countOf(paths)} in ${from} become${paths.length === 1 ? "s" : ""} private: ${paths.length === 1 ? "it" : "they"} will be kept out of Ask Pompom and notifications.`;

/** Plan, show or make a change to a whole folder. */
async function changeFolder(
  ctx: Context,
  kind: FolderChangeKind,
  from: string,
  to: string | null,
  i: { preview: boolean; privacy?: "accept" | undefined; confirm?: string | undefined },
  reason: string,
): Promise<Change> {
  // The index must have every change so far, or a link written a moment ago would be missed.
  await ctx.options.settle?.();
  const w = ctx.writer();
  const make = () =>
    planFolder(
      { index: ctx.index(), writer: w, vault: ctx.vault(), now: ctx.now, author: AUTHOR },
      kind,
      from,
      to,
    );
  const plan = make();
  if (i.preview) return { ...summary(plan), preview: true };
  if (plan.blocked) throw new CommandError("refused", plan.blocked);

  // Asked only when something would no longer be private; a move that only makes files private
  // goes at once, with Undo (23 November 2026).
  const asks = plan.becomesPublic.length > 0;
  // What was confirmed is the preview that was shown, whatever the privacy question: a note added
  // since changes the token, and the old confirmation then refuses. A browser always confirms.
  if (i.confirm !== undefined && i.confirm !== plan.token)
    throw new CommandError(
      "conflict",
      `${from} changed since it was shown; nothing was changed. Try again.`,
    );
  if (i.confirm === undefined && !asks && (ctx.options.client ?? "cli") === "browser")
    throw new CommandError(
      "refused",
      "Show what would change first, then confirm it; nothing was changed.",
    );
  if (asks && !accepted(ctx, i.privacy, i.confirm, plan.token)) {
    const out = plan.becomesPublic.length > 0;
    const both = out && plan.becomesPrivate.length > 0;
    throw new PlainError(
      "privacy_change",
      [
        out
          ? to === null
            ? TRASH_OUT(plan.becomesPublic, from)
            : PRIVACY_OUT(plan.becomesPublic, from)
          : "",
        plan.becomesPrivate.length ? PRIVACY_IN(plan.becomesPrivate, from) : "",
      ]
        .filter(Boolean)
        .join(" "),
      {
        becomes: both ? "both" : out ? "public" : "private",
        flag: "--privacy accept",
        token: plan.token,
      },
    );
  }
  // Everything is looked at again just before writing: the words and hashes of every note, the
  // links that reach them, the pins and the privacy settings. Anything new or changed refuses.
  if (asks || plan.becomesPrivate.length > 0 || i.confirm !== undefined) {
    const again = make();
    if (again.token !== plan.token || again.policy !== plan.policy)
      throw new CommandError(
        "conflict",
        `${from} changed just now; nothing was changed. Try again.`,
      );
  }
  if (JSON.stringify(readPolicy(ctx.vault())) !== plan.policy)
    throw new CommandError("conflict", `${from} changed just now; nothing was changed. Try again.`);

  // Who made each note goes with it, put in place before the move so the index catching up first
  // cannot lose it; taken back if the move does not happen.
  const carried: string[] = [];
  if (to !== null)
    for (const op of plan.ops) {
      const [a, b] = op.op === "move" ? [op.from, op.to] : [null, null];
      if (a && b && /\.md$/i.test(a) && ctx.index().carryOrigin(a, b)) carried.push(b);
    }
  // The icons file as it was, so the step after the move never replaces a newer choice.
  const iconsBefore = to !== null ? folderIconsBefore(w) : null;
  let made: { id: number; durable: boolean };
  try {
    made = w.change({
      kind: `folder ${kind}`,
      author: AUTHOR,
      reason,
      ops: plan.ops,
      ...(to !== null ? { folderMove: { from, to } } : {}),
      // After a crash the change is finished only while the privacy settings, and the outside
      // notes a picture's privacy was judged from, are as judged (Codex, 18 November 2026).
      // Bound to the settings the plan judged, not read again here (Codex, 23 November 2026).
      guard: guardOf(JSON.parse(plan.policy), plan.deps ?? []),
    });
  } catch (error) {
    for (const b of carried) ctx.index().dropOrigin(b);
    throw error;
  }
  // The folders the files left, now empty, go with them: git keeps no empty folder.
  if (to === null || pathKey(from) !== pathKey(to))
    w.tidyFolders(
      plan.ops.flatMap((op) => (op.op === "move" ? [op.from] : [])),
      [from],
    );
  // The Graph's map keeps each note's topic and place at its new path, id or no id.
  if (to !== null) followMapRename(ctx.index(), { from, to });
  // Folder icons follow in a step of their own, after the move, which never fails it
  // (docs/icons-plan.md, section 3). It runs with the emoji switch off too, so entries stay right.
  if (to !== null) followFolderIcons(w, { from, to, author: AUTHOR, before: iconsBefore });
  return { ...summary(plan), preview: false, change: made.id, durable: made.durable };
}

/** Said after a move that made files private, which no longer asks first (Codex xhigh, 23 November 2026). */
const madePrivateLine = (n: number) =>
  n
    ? ` ${n === 1 ? "1 file is" : `${n} files are`} now private: kept out of Ask Pompom and notifications.`
    : "";

const formatChange = (o: Change) => {
  const what = [many(o.notes, "note"), o.files > o.notes ? many(o.files - o.notes, "file") : ""]
    .filter(Boolean)
    .join(" and ");
  if (o.preview) {
    const privacy = [
      o.becomesPublic.length ? `${countOf(o.becomesPublic)} would no longer be private` : "",
      o.becomesPrivate.length ? `${countOf(o.becomesPrivate)} would become private` : "",
    ].filter(Boolean);
    return [
      o.kind === "trash"
        ? `Would move ${o.from} (${what}) to the trash.`
        : `Would ${o.kind === "rename" ? "rename" : "move"} ${o.from} (${what}) to ${o.to}.`,
      o.links ? `Would update ${many(o.links, "link")} in ${many(o.updated.length, "note")}.` : "",
      ...o.pins.map((p) =>
        p.to ? `Pin ${p.from} would follow to ${p.to}.` : `Pin ${p.from} would go.`,
      ),
      ...privacy,
      o.blocked ?? "",
    ]
      .filter(Boolean)
      .join("\n");
  }
  if (o.kind === "trash" && o.files === 0)
    return o.preview
      ? `Would remove ${o.from}, an empty folder.`
      : `Removed ${o.from}, an empty folder.`;
  return o.kind === "trash"
    ? `Moved ${o.from} (${what}) to the trash. pompom trash restore ${o.id} puts all of it back.`
    : `Moved ${o.from} to ${o.to} (${what})${o.links ? `, and updated ${many(o.links, "link")} in ${many(o.updated.length, "note")}` : ""}.${madePrivateLine(o.becomesPrivate.length)} pompom change undo ${o.change} undoes it.`;
};

export const folderRename = defineCommand({
  name: "folder rename",
  summary: "Rename a folder, keeping every link to the notes in it",
  input: z.object({
    folder: z.string().min(1).describe("The folder's path"),
    name: z.string().min(1).describe("Its new name"),
    ...flags,
  }),
  output: change,
  positional: ["folder", "name"],
  effects: WRITE,
  forAgents: "ask",
  clients: ["cli", "browser"],
  needsVault: true,
  run(ctx, { folder, name, ...i }) {
    const from = existingFolder(ctx, folder);
    refuseOwn(from, "renamed");
    const n = checkName(name, "A folder's name");
    if (n === nameOf(from)) throw new CommandError("usage", "That is already its name.");
    const parent = folderOf(from);
    const to = toFolderName(ctx, parent, n, from);
    if (!parent) refuseOwnName(to);
    return changeFolder(ctx, "rename", from, to, i, `Renamed folder ${nameOf(from)} to ${n}`);
  },
  format: formatChange,
});

export const folderMove = defineCommand({
  name: "folder move",
  summary: "Move a folder into another folder, keeping every link to the notes in it",
  input: z.object({
    folder: z.string().min(1).describe("The folder's path"),
    to: z.string().describe("The folder to move it into; empty for the vault's top"),
    name: z.string().min(1).optional().describe("A new name for it there, if its own is taken"),
    ...flags,
  }),
  output: change,
  positional: ["folder", "to"],
  effects: WRITE,
  forAgents: "ask",
  clients: ["cli", "browser"],
  needsVault: true,
  run(ctx, { folder, to: into, name, ...i }) {
    const from = existingFolder(ctx, folder);
    refuseOwn(from, "moved");
    const dest = newFolderPath(ctx, checkFolder(into));
    if (pathKey(dest) === pathKey(from) || pathKey(dest).startsWith(`${pathKey(from)}/`))
      throw new CommandError("usage", "A folder cannot be moved into itself.");
    const base = name === undefined ? nameOf(from) : checkName(name, "A folder's name");
    if (dest === folderOf(from) && base === nameOf(from))
      throw new CommandError("usage", "It is already there.");
    const to = toFolderName(ctx, dest, base);
    if (!dest) refuseOwnName(to);
    return changeFolder(
      ctx,
      "move",
      from,
      to,
      i,
      `Moved folder ${nameOf(from)} to ${dest || "the top of the vault"}`,
    );
  },
  format: formatChange,
});

export const folderTrash = defineCommand({
  name: "folder trash",
  summary: "Move a folder and everything in it to the trash as one deletion, for 30 days",
  input: z.object({
    folder: z.string().min(1).describe("The folder's path"),
    ...flags,
  }),
  output: change,
  positional: ["folder"],
  effects: WRITE,
  forAgents: "ask",
  clients: ["cli", "browser"],
  needsVault: true,
  async run(ctx, { folder, ...i }) {
    const from = existingFolder(ctx, folder);
    refuseOwn(from, "trashed");
    // A folder with nothing in it (its last note trashed, or made outside Pompom) has nothing to
    // keep in the trash: it is simply removed, empty folders inside it too (a friend's report, 6 November
    // 2026). Previewed and confirmed as any trash is; the token only says a preview was shown, since
    // the run looks at the disk and the index again. Anything hidden in it blocks it, in the preview
    // as in the run, and nothing is removed. A pin of it is left as it is (known, Claude review).
    if (folderState(ctx.index(), from, "full") === "none" && emptyFolderOnDisk(ctx.vault(), from)) {
      const token = `empty:${createHash("sha256").update(from).digest("hex").slice(0, 32)}`;
      const hidden = emptyFolderBlocker(ctx.vault(), from);
      const blocked = hidden
        ? `${from} holds a hidden file (${hidden}), which Pompom does not remove. Take it out first.`
        : null;
      const out: Change = {
        preview: i.preview,
        kind: "trash",
        from,
        to: null,
        notes: 0,
        files: 0,
        bytes: 0,
        links: 0,
        updated: [],
        pins: [],
        becomesPublic: [],
        becomesPrivate: [],
        blocked,
        token,
      };
      if (i.preview) return out;
      if (i.confirm !== undefined && i.confirm !== token)
        throw new CommandError(
          "conflict",
          `${from} changed since it was shown; nothing was changed. Try again.`,
        );
      if (i.confirm === undefined && (ctx.options.client ?? "cli") === "browser")
        throw new CommandError(
          "refused",
          "Show what would change first, then confirm it; nothing was changed.",
        );
      if (blocked) throw new CommandError("refused", blocked);
      let left: string | undefined;
      try {
        left = removeEmptyFolder(ctx.vault(), from);
      } catch {
        // Something appeared in it meanwhile, or it cannot be changed: what is left stays.
        throw new CommandError(
          "conflict",
          `${from} changed since it was shown; nothing in it was removed. Try again.`,
        );
      }
      if (left)
        throw new CommandError(
          "refused",
          `${from} holds a hidden file (${left}), which Pompom does not remove. Take it out first.`,
        );
      return { ...out, preview: false };
    }
    // History is not waited for: the change records each file's last version and its author,
    // and history commits those, then the removal, after the move (trash plan 4.12).
    const r = await changeFolder(ctx, "trash", from, null, i, `Moved folder ${from} to the trash`);
    if (r.id) trashChanged(ctx, [r.id]);
    return r;
  },
  format: formatChange,
});

export const folderNew = defineCommand({
  name: "folder new",
  summary: "Make a folder, with its first note (git keeps no empty folder)",
  input: z.object({
    folder: z.string().min(1).describe("The new folder's path"),
    name: z.string().min(1).default("Untitled").describe("Its first note's name"),
    text: z.string().default("").describe("What the first note says"),
    preview: z.boolean().default(false).describe("Show what would be made, and make nothing"),
  }),
  output: written.extend({ id: z.string(), folder: z.string(), preview: z.boolean() }),
  positional: ["folder", "name"],
  effects: WRITE,
  forAgents: "ask",
  clients: ["cli", "browser"],
  needsVault: true,
  run(ctx, { folder, name, text, preview }) {
    const f = checkFolder(folder);
    if (f === "") throw new CommandError("usage", "Say what to call the folder.");
    const clash = inTheWay(ctx, folderOf(f), nameOf(f));
    if (clash)
      throw new CommandError(
        "refused",
        `There is already a ${clash === nameOf(f) ? "folder or file" : `"${clash}"`} called ${nameOf(f)} here.`,
      );
    newFolderPath(ctx, f);
    const note = checkName(name.replace(/\.md$/i, ""), "A note's name");
    const path = `${f}/${note}.md`;
    ctx.vault().resolve(path);
    if (preview)
      return { path, hash: "", changedAfter: false, durable: true, id: "", folder: f, preview };
    const { text: content, id } = withNoteId(text);
    let r: ReturnType<ReturnType<Context["writer"]>["write"]>;
    try {
      r = ctx
        .writer()
        .write({ path, content, expected: null, author: AUTHOR, reason: "New folder" });
    } catch (error) {
      if (error instanceof WriteConflict)
        throw new CommandError("conflict", `There is already a note called "${note}" there.`);
      throw error;
    }
    return { ...report(path, r), id, folder: f, preview };
  },
  format: (o) =>
    o.preview ? `Would make ${o.folder}, with ${o.path}.` : `Made ${o.folder}, with ${o.path}.`,
});

/** What opens a file on disk in the system's file manager, per system. */
export function revealCommand(os: SystemName, real: string, isDir: boolean): [string, string[]] {
  return platformFor(os).reveal(real, isDir);
}

export const fileReveal = defineCommand({
  name: "file reveal",
  summary: "Show a file or folder of the vault in Finder (File Explorer or the file manager)",
  input: z.object({
    path: z.string().describe("The file or folder's path in the vault; empty for the vault itself"),
    preview: z.boolean().default(false).describe("Say what would open, and open nothing"),
  }),
  output: z.object({ path: z.string(), command: z.string(), opened: z.boolean() }),
  positional: ["path"],
  effects: { vault: "read", cache: "none" },
  forAgents: "use",
  clients: ["cli", "browser"],
  needsVault: true,
  run(ctx, { path, preview }) {
    const clean = path.replace(/^\/+|\/+$/g, "");
    // The path policy: inside the vault, nothing hidden, no `.git`, no trash.
    const real = clean === "" ? ctx.vault().root : ctx.vault().resolve(clean);
    let isDir: boolean;
    try {
      isDir = statSync(real).isDirectory();
    } catch {
      throw new CommandError("not_found", `There is nothing at ${clean || "the vault's top"}.`);
    }
    const [cmd, args] = platform().reveal(real, isDir);
    if (!preview) execFile(cmd, args, () => {}).unref();
    return { path: clean, command: [cmd, ...args].join(" "), opened: !preview };
  },
  format: (o) =>
    o.opened ? `Showing ${o.path || "the vault"} on disk.` : `Would run ${o.command}`,
});

/**
 * Copy path (25 November 2026): a file or folder's full path on this computer, for the user's
 * own clipboard, as Finder's Opt-Cmd-C copies it. The same path rules as `file reveal`; for the
 * terminal and Pompom's own page only, never an outside client.
 */
export const filePath = defineCommand({
  name: "file path",
  summary: "Print a file or folder of the vault's full path on this computer, and a note's link",
  input: z.object({
    path: z.string().describe("The file or folder's path in the vault; empty for the vault itself"),
  }),
  output: z.object({
    path: z.string(),
    onDisk: z.string(),
    link: z.string().optional().describe("For a note: the Markdown that links to it"),
  }),
  positional: ["path"],
  effects: { vault: "read", cache: "none" },
  forAgents: "use",
  clients: ["cli", "browser"],
  needsVault: true,
  run(ctx, { path }) {
    const clean = path.replace(/^\/+|\/+$/g, "");
    // The path policy: inside the vault, nothing hidden, no `.git`, no trash.
    const real = clean === "" ? ctx.vault().root : ctx.vault().resolve(clean);
    if (!existsSync(real))
      throw new CommandError("not_found", `There is nothing at ${clean || "the vault's top"}.`);
    if (!/\.md$/i.test(clean)) return { path: clean, onDisk: real };
    // A note's link names as much of its path as its namesakes make needed (links/file-link.ts).
    let namesakes: string[] = [];
    try {
      namesakes = ctx.index().resolver().namesakes(clean);
    } catch {
      // No index to ask: the name alone.
    }
    return { path: clean, onDisk: real, link: noteLink(clean, namesakes) };
  },
  format: (o) => o.onDisk,
});

const groupChange = change.omit({ kind: true, from: true }).extend({
  kind: z.enum(["move", "trash"]),
  /** What moves or goes, each once, as it was given. */
  roots: z.array(z.object({ path: z.string(), folder: z.boolean(), to: z.string().nullable() })),
  /** "3 notes and 2 folders": what moves or goes, in words. */
  name: z.string(),
  /** Given, but already in the folder they would move to: left where they are. */
  there: z.array(z.string()),
  /** Given, but inside another folder given: they go with it, counted once. */
  inside: z.array(z.string()),
  /** The empty folders among them, made again where they go or removed. */
  empty: z.array(z.string()),
  /** Day notes the move takes out of Daily: asked first. */
  dailyOut: z.array(z.string()),
  /** The AGENTS note is among a trash: asked first. */
  guidelines: z.boolean(),
  /** Empty folders that something arrived in meanwhile, left where they were. */
  left: z.array(z.string()).optional(),
});
type GroupChange = z.infer<typeof groupChange>;

const groupSummary = (plan: GroupPlan): Omit<GroupChange, "preview"> => ({
  kind: plan.to === null ? "trash" : "move",
  to: plan.to,
  roots: plan.roots,
  name: groupName(plan.roots),
  there: plan.there,
  inside: plan.inside,
  empty: plan.empty.map((e) => e.from),
  notes: plan.notes,
  files: plan.files,
  bytes: plan.bytes,
  links: plan.updated.reduce((n, u) => n + u.links, 0),
  updated: plan.updated,
  pins: plan.pins,
  becomesPublic: plan.becomesPublic,
  becomesPrivate: plan.becomesPrivate,
  dailyOut: plan.dailyOut,
  guidelines: plan.guidelines,
  blocked: plan.blocked,
  token: plan.token,
  ...(plan.id ? { id: plan.id } : {}),
});

const GROUP_OUT = (n: number, name: string) =>
  `Moved out of Private, ${many(n, "note or file", "notes and files")} among ${name} ${n === 1 ? "is" : "are"} no longer private: ${n === 1 ? "its" : "their"} words may then be sent to Claude by Ask Pompom, and shown in notifications.`;
const GROUP_TRASH_OUT = (n: number, name: string) =>
  `With ${name} in the trash, ${many(n, "file")} left behind ${n === 1 ? "is" : "are"} no longer private, as the private notes that showed ${n === 1 ? "it" : "them"} go too: ${n === 1 ? "its" : "their"} words may then be sent to Claude by Ask Pompom, and shown in notifications.`;
const GROUP_IN = (n: number, name: string) =>
  `Moved into Private, ${many(n, "note or file", "notes and files")} among ${name} become${n === 1 ? "s" : ""} private: ${n === 1 ? "it" : "they"} will be kept out of Ask Pompom and notifications.`;
const GROUP_DAILY = (n: number) =>
  n === 1
    ? DAILY_OUT
    : `${n} of these are daily notes. Moved out of Daily, they are no longer their days' notes, and their tasks lose their days.`;

/** Make an empty folder and its empty folders below, each checked inside the vault. */
function makeEmpty(ctx: Context, folder: string, below: string[]) {
  for (const f of [folder, ...below.map((b) => `${folder}/${b}`)])
    mkdirSync(ctx.vault().resolve(f), { recursive: true, mode: 0o755 });
}

/**
 * Plan, show or make the group's change: several notes, files and folders moved into one folder or
 * to the trash as one journalled change with one undo (docs/files-many-plan.md).
 */
async function changeGroup(
  ctx: Context,
  from: string[],
  to: string | null,
  i: {
    preview: boolean;
    privacy?: "accept" | undefined;
    daily?: "accept" | undefined;
    guidelines?: "accept" | undefined;
    confirm?: string | undefined;
  },
): Promise<GroupChange> {
  // The index must have every change so far, or a link written a moment ago would be missed.
  await ctx.options.settle?.();
  const w = ctx.writer();
  const make = () =>
    planGroup(
      { index: ctx.index(), writer: w, vault: ctx.vault(), now: ctx.now, author: AUTHOR },
      from,
      to,
    );
  const plan = make();
  const name = groupName(plan.roots);
  if (i.preview) return { ...groupSummary(plan), preview: true };
  if (plan.blocked) throw new CommandError("refused", plan.blocked);
  if (i.confirm !== undefined && i.confirm !== plan.token)
    throw new CommandError(
      "conflict",
      `${name} changed since they were shown; nothing was changed. Try again.`,
    );
  const browser = (ctx.options.client ?? "cli") === "browser";
  if (i.confirm === undefined && browser)
    throw new CommandError(
      "refused",
      "Show what would change first, then confirm it; nothing was changed.",
    );
  // The AGENTS note and day notes leaving Daily ask first, as for one note; bound to the token.
  if (plan.guidelines && !accepted(ctx, i.guidelines, i.confirm, plan.token))
    throw new PlainError("guidelines_trash", GUIDELINES_TRASH, {
      flag: "--guidelines accept",
      token: plan.token,
    });
  if (plan.dailyOut.length > 0 && !accepted(ctx, i.daily, i.confirm, plan.token))
    throw new PlainError("daily_change", GROUP_DAILY(plan.dailyOut.length), {
      flag: "--daily accept",
      token: plan.token,
    });
  // Asked only when something would no longer be private; a move that only makes files private
  // goes at once, with Undo (23 November 2026).
  const asks = plan.becomesPublic.length > 0;
  if (asks && !accepted(ctx, i.privacy, i.confirm, plan.token)) {
    const out = plan.becomesPublic.length > 0;
    const both = out && plan.becomesPrivate.length > 0;
    throw new PlainError(
      "privacy_change",
      [
        out
          ? to === null
            ? GROUP_TRASH_OUT(plan.becomesPublic.length, name)
            : GROUP_OUT(plan.becomesPublic.length, name)
          : "",
        plan.becomesPrivate.length ? GROUP_IN(plan.becomesPrivate.length, name) : "",
      ]
        .filter(Boolean)
        .join(" "),
      {
        becomes: both ? "both" : out ? "public" : "private",
        flag: "--privacy accept",
        token: plan.token,
      },
    );
  }
  // Everything is looked at again just before writing: anything new or changed refuses.
  const again = make();
  if (again.token !== plan.token || again.policy !== plan.policy)
    throw new CommandError("conflict", `${name} changed just now; nothing was changed. Try again.`);
  if (JSON.stringify(readPolicy(ctx.vault())) !== plan.policy)
    throw new CommandError("conflict", `${name} changed just now; nothing was changed. Try again.`);

  const folders = plan.roots.filter((r) => r.folder);
  let made: { id: number; durable: boolean } | undefined;
  const iconsBefore = to !== null ? folderIconsBefore(w) : null;
  if (plan.ops.length > 0) {
    // Who made each note goes with it, put in place before the move so the index catching up
    // first cannot lose it; taken back if the move does not happen.
    const carried: string[] = [];
    if (to !== null)
      for (const op of plan.ops) {
        const [a, b] = op.op === "move" ? [op.from, op.to] : [null, null];
        if (a && b && /\.md$/i.test(a) && ctx.index().carryOrigin(a, b)) carried.push(b);
      }
    try {
      made = w.change({
        kind: to === null ? "files trash" : "files move",
        author: AUTHOR,
        reason:
          to === null
            ? `Moved ${name} to the trash`
            : `Moved ${name} to ${to || "the top of the vault"}`,
        ops: plan.ops,
        folderGroup: {
          folders: folders.map((f) => ({ from: f.path, to: f.to })),
          empty: plan.empty,
        },
        // After a crash the change is finished only while the privacy settings, and the outside
        // notes a picture's privacy was judged from, are as judged (Codex, 18 November 2026).
        // Bound to the settings the plan judged (Codex, 23 November 2026).
        guard: guardOf(JSON.parse(plan.policy), plan.deps),
      });
    } catch (error) {
      for (const b of carried) ctx.index().dropOrigin(b);
      throw error;
    }
  }
  // Empty folders hold no file to journal: made at their new place and removed from the old here.
  // Making an empty folder writes no one's words; one that is no longer empty is left as it is.
  // These steps come after the change is made, so none of them may fail it: an empty folder that
  // could not be made or removed is named in the answer, and the steps after still run.
  const left: string[] = [];
  for (const e of plan.empty) {
    // Something arrived in it meanwhile: it stays where it is, and nothing is made for it.
    if (!emptyFolderOnDisk(ctx.vault(), e.from)) {
      left.push(e.from);
      continue;
    }
    const made = e.to !== null && !emptyFolderOnDisk(ctx.vault(), e.to);
    try {
      if (e.to !== null) makeEmpty(ctx, e.to, e.below);
      if (
        removeEmptyFolder(ctx.vault(), e.from) === undefined &&
        !existsSync(ctx.vault().resolve(e.from))
      )
        continue;
    } catch {
      // Left below.
    }
    left.push(e.from);
    // The copy made for it is taken away again, so it is in one place only.
    if (made && e.to !== null)
      try {
        removeEmptyFolder(ctx.vault(), e.to);
      } catch {
        // Then it is in both places, both empty: no words anywhere.
      }
  }
  // The folders the files left, now empty, go with them: git keeps no empty folder.
  w.tidyFolders(
    plan.ops.flatMap((op) => (op.op === "move" ? [op.from] : [])),
    folders.filter((f) => !plan.empty.some((e) => e.from === f.path)).map((f) => f.path),
  );
  if (to !== null)
    for (const r of plan.roots) {
      // The Graph's map keeps each note's topic and place at its new path.
      followMapRename(ctx.index(), { from: r.path, to: r.to as string });
      // Folder icons follow in a step of their own, after the move, which never fails it. Only with
      // a change made: a group of only empty folders has no Undo to bring its icons back.
      if (r.folder && made)
        followFolderIcons(w, {
          from: r.path,
          to: r.to as string,
          author: AUTHOR,
          before: iconsBefore,
        });
    }
  if (to === null && plan.id) trashChanged(ctx, [plan.id]);
  return {
    ...groupSummary(plan),
    preview: false,
    ...(made ? { change: made.id, durable: made.durable } : {}),
    ...(left.length ? { left } : {}),
  };
}

const formatGroup = (o: GroupChange) => {
  const where = o.to === null ? "the trash" : o.to || "the top of the vault";
  if (o.preview)
    return [
      `Would move ${o.name} to ${where} (${many(o.notes, "note")}${o.files > o.notes ? ` and ${many(o.files - o.notes, "file")}` : ""}).`,
      o.links ? `Would update ${many(o.links, "link")} in ${many(o.updated.length, "note")}.` : "",
      ...o.pins.map((p) =>
        p.to ? `Pin ${p.from} would follow to ${p.to}.` : `Pin ${p.from} would go.`,
      ),
      o.becomesPublic.length
        ? `${many(o.becomesPublic.length, "file")} would no longer be private.`
        : "",
      o.becomesPrivate.length
        ? `${many(o.becomesPrivate.length, "file")} would become private.`
        : "",
      o.there.length ? `Already in ${where}: ${o.there.join(", ")}.` : "",
      o.blocked ?? "",
    ]
      .filter(Boolean)
      .join("\n");
  return `Moved ${o.name} to ${where}${o.there.length ? `; ${o.there.length} already there` : ""}.${madePrivateLine(o.becomesPrivate.length)}${o.left?.length ? ` ${o.left.join(", ")} stayed: something is in ${o.left.length === 1 ? "it" : "them"} now.` : ""}${
    o.change !== undefined
      ? ` pompom change undo ${o.change} undoes it.`
      : o.id
        ? ` pompom trash restore ${o.id} puts it back.`
        : ""
  }`;
};

export const filesMove = defineCommand({
  name: "files move",
  summary:
    "Move several notes and folders into one folder, or to the trash, as one change with one undo",
  input: z.object({
    from: z
      .array(z.string().min(1))
      .min(1)
      .max(LIMITS.notes)
      .describe('The notes, files and folders, by their exact paths, as JSON (["A.md", "B"])'),
    to: z.string().optional().describe("The folder they go into; empty for the vault's top"),
    trash: z.boolean().default(false).describe("Move them to the trash instead, as one deletion"),
    daily: z
      .enum(["accept"])
      .optional()
      .describe("accept: go ahead when the move takes daily notes out of Daily"),
    guidelines: z
      .enum(["accept"])
      .optional()
      .describe("accept: go ahead when the AGENTS note, which agents read first, is among them"),
    ...flags,
  }),
  output: groupChange,
  effects: WRITE,
  forAgents: "ask",
  // Its preview reads private notes' paths, privacy lists and backlinks: the terminal and
  // Pompom's own screens only, never an MCP tool or a guest (Codex, 18 November 2026).
  clients: ["cli", "browser"],
  needsVault: true,
  async run(ctx, { from, to: into, trash, ...i }) {
    if (trash === (into !== undefined))
      throw new CommandError("usage", "Say where they go: --to a folder, or --trash.");
    // A folder typed in another case or form goes into the one on disk (3 November 2026).
    const to = trash ? null : newFolderPath(ctx, folderAsOnDisk(ctx, checkFolder(into as string)));
    return changeGroup(ctx, from, to, i);
  },
  format: formatGroup,
});

export const FOLDER_COMMANDS = [
  folderNew,
  folderRename,
  folderMove,
  folderTrash,
  filesMove,
  fileReveal,
  filePath,
];
