// `opened choose`: macOS's own open panel, shown by Open (docs/markdown-reader-step3-plan.md, "The
// open panel"). What the user chooses there is opened as a `panel` grant; the page never sends a path.
import { existsSync, lstatSync, readlinkSync, realpathSync, statSync } from "node:fs";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { z } from "zod";
import { featuresAtStart } from "../features.ts";
import { setUpAppForFinder } from "../macapp/set-up.ts";
import {
  droppedMessage,
  foundFolderMessage,
  foundGuardedMessage,
  OWN_MESSAGE,
  PanelBusy,
  TERMINAL_MESSAGE,
} from "../opened/choose.ts";
import { folderOfRow } from "../opened/find.ts";
import { listGrants } from "../opened/grants.ts";
import { grantFor, openPath, ownPlaces, reached, vaultIdOf } from "../opened/open.ts";
import { guardedName, isGuarded, within } from "../opened/places.ts";
import { mountTable } from "../opened/volumes.ts";
import { NO_FILE_DIALOG } from "../platform/markdown-dialog.ts";
import { platform } from "../platform/platform.ts";
import { NoDialog } from "../platform/types.ts";
import type { Context } from "./context.ts";
import { CommandError, defineCommand } from "./registry.ts";
import { setUpStep } from "./set-up-step.ts";

/**
 * Where the panel starts: inside a grant, at a link from it, as the server resolves them; and the
 * place asked about (the link's target, or a file grant's own file), to be shown once chosen.
 */
function startAt(
  ctx: Context,
  id: string | undefined,
  link: string | undefined,
): { at?: string; wanted?: string } {
  if (id === undefined) return {};
  const grant = grantFor(ctx, id);
  const base = grant.kind === "folder" ? grant.path : dirname(grant.path);
  // "Show pictures from this folder": the panel at the file's folder, the file shown once chosen.
  if (link === undefined)
    return { at: base, ...(grant.kind === "file" ? { wanted: grant.path } : {}) };
  // A link leading anywhere, outside the grant included: the panel only starts there, and nothing
  // is read until the user chooses.
  const target = resolve(base, link);
  // A link into the automounter's places (`/net/host/…`) would reach the network just by being
  // looked at: the panel starts at the grant's place instead (Claude review).
  if (!clearOfAutomounts(target)) return { at: base };
  if (existsSync(target)) return { at: target, wanted: target };
  const folder = dirname(target);
  return { at: existsSync(folder) && statSync(folder).isDirectory() ? folder : base };
}

/** The automounter's places: macOS's `/net`, `/Network` and `/home`; on Linux `/net` (autofs's
 * usual host map), `/home` being where people's own folders are, and besides wherever the kernel's
 * list shows autofs waiting (clearOfAutomounts). */
const AUTOMOUNTS = () =>
  platform().system === "darwin" ? /^\/(?:net|Network|home)(?:\/|$)/ : /^\/net(?:\/|$)/;

/**
 * Whether `path` stays clear of the automounter's places, its symbolic links followed one part at
 * a time without looking past any (lstat never follows the last part): a link through
 * `network -> /net/host` is caught before anything is looked at there (Codex review).
 */
export function clearOfAutomounts(path: string): boolean {
  // On Windows a share (`\\host\share`) would reach the network by being looked at; a drive's
  // path has no automounter.
  if (platform().system === "win32") return !/^[\\/]{2}/.test(path);
  const automounts = AUTOMOUNTS();
  // Linux: wherever autofs (or systemd's automount) waits, a place below it not yet mounted would
  // be mounted by being looked at, an autofs home map's other people's homes included (Codex
  // review); the kernel's list says, read once per walk, with no program.
  const linux = platform().system === "linux";
  const table = linux ? mountTable() : [];
  // A list that could not be read (a real one always has `/`): nothing is known, so nothing is
  // looked at (Codex recheck).
  if (linux && table.length === 0) return false;
  /** Below autofs and not yet mounted; or the automount point itself where the walk ends, since
   * the dialog would list it, which mounts a direct map (systemd's automount; Codex recheck). */
  const waiting = (next: string, last: boolean) => {
    let best: { point: string; type: string } | undefined;
    for (const m of table)
      if (
        (next === m.point || next.startsWith(m.point === "/" ? "/" : `${m.point}/`)) &&
        (!best || m.point.length >= best.point.length)
      )
        best = m;
    return best?.type === "autofs" && (best.point !== next || last);
  };
  // Each part taken as the system takes it: `..` after a link climbs from where the link led,
  // never from the words of the path (Codex recheck), since `at` is always a real folder.
  let parts = path.split("/").filter((p) => p !== "" && p !== ".");
  let at = "/";
  for (let hops = 0; parts.length; ) {
    if (parts[0] === "..") {
      at = dirname(at);
      parts = parts.slice(1);
      continue;
    }
    const next = join(at, parts[0] as string);
    if (automounts.test(next) || waiting(next, parts.length === 1)) return false;
    let st: ReturnType<typeof lstatSync>;
    try {
      st = lstatSync(next);
    } catch {
      // Nothing there: nothing further to follow.
      return true;
    }
    if (st.isSymbolicLink()) {
      if (++hops > 40) return false;
      let to: string;
      try {
        to = readlinkSync(next);
      } catch {
        return false;
      }
      parts = [...to.split("/").filter((p) => p !== "" && p !== "."), ...parts.slice(1)];
      if (to.startsWith("/")) at = "/";
      continue;
    }
    at = next;
    parts = parts.slice(1);
  }
  return true;
}

/** The name inside `grant` of the place asked about, when the grant chosen reaches it. */
function wantedIn(grant: { kind: "file" | "folder"; path: string }, wanted: string | undefined) {
  if (wanted === undefined) return undefined;
  let real: string;
  try {
    real = realpathSync.native(wanted);
  } catch {
    return undefined;
  }
  if (grant.kind === "file") return real === grant.path ? "" : undefined;
  if (!/\.(md|markdown|mdown|mkd)$/i.test(real)) return undefined;
  const rel = relative(grant.path, real);
  return rel && rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel)
    ? rel.split(sep).join("/")
    : undefined;
}

/** The row an id from the page names, for its session; a file row's folder with `folder`. */
function foundRow(
  ctx: Context,
  id: string,
  folder: boolean | undefined,
): { path: string; folder: boolean } {
  const session = ctx.options.pageSession;
  const row = session !== undefined ? ctx.options.onThisMac?.ids.get(session, id) : undefined;
  // An unknown, stale or other session's id shows nothing.
  if (!row) throw new CommandError("not_found", "That row has gone. Type the name again.");
  return folder ? { path: folderOfRow(row), folder: true } : row;
}

/**
 * A found row already inside a grant: that grant judged again as if made now, then opened, with
 * the file inside it named (markdown-reader-plan, Finding and choosing files, 1). A folder inside
 * an opened folder, not itself opened, goes through the panel as a new grant, and so does a file
 * the grant does not reach. The row's path is compared as text first (Spotlight's paths and the
 * grants' are both real paths): a row in a guarded folder with no grant is never looked at on disk,
 * so macOS asks the server nothing before the panel (Claude review).
 */
function insideGrant(
  ctx: Context,
  row: { path: string; folder: boolean },
): { opened: true; grant: string; file?: string } | undefined {
  for (const g of listGrants(vaultIdOf(ctx))) {
    const same = row.path === g.path && (g.kind === "folder") === row.folder;
    const fileIn =
      !row.folder && g.kind === "folder" && row.path !== g.path && within(row.path, g.path, false);
    if (!same && !fileIn) continue;
    const grant = grantFor(ctx, g.id);
    // The grant's own place is still there, as it was, with no link on the way to it: one gone or
    // replaced goes through the panel (Codex recheck).
    if (!plainGrant(grant.path, grant.kind)) return undefined;
    if (same)
      return { opened: true, grant: grant.id, ...(grant.kind === "file" ? { file: "" } : {}) };
    const rel = relative(grant.path, row.path).split(sep).join("/");
    // A link on the way could lead out of the grant: looked at part by part without following any
    // (lstat inside the grant only), and a link sends the row to the panel before its target is
    // touched (Codex review).
    if (!plainInside(grant.path, rel)) return undefined;
    try {
      // Reached as a read checks the real file: no link out, nothing ignored, not another vault's.
      reached(ctx, grant, rel, "read");
    } catch (error) {
      if (error instanceof CommandError && error.code === "refused") return undefined;
      throw error;
    }
    return { opened: true, grant: grant.id, file: rel };
  }
  return undefined;
}

/**
 * A file row outside the places macOS guards opens at once (26 November 2026, decision 7 "b"):
 * as a `cli` grant, the terminal's trust, which a guarded place never gets. Its path is judged as
 * text before the disk is asked anything, so a guarded row is never looked at; then each part is
 * looked at without following a link, and `openPath` judges the real path again (a guard found
 * there, as by a name's case, sends the row to the panel). Undefined: the panel decides instead.
 */
function openFoundAtOnce(
  ctx: Context,
  path: string,
): { opened: true; grant: string; file: string } | { opened: true; note: string } | undefined {
  if (isGuarded(path, ownPlaces(ctx).home)) return undefined;
  // A program running as the user could swap a folder for a link between this look and `openPath`'s real
  // path; then macOS may ask about the guarded place, but no grant is made there (`cli` is refused
  // in it), as for `insideGrant` (Claude review). Outside rule 8's promise either way.
  if (!plainGrant(path, "file")) return undefined;
  if (!(ctx.options.pageLimits?.takeOpen() ?? true))
    throw new CommandError("refused", "Not opened: too many files opened at once in a minute.");
  let r: ReturnType<typeof openPath>;
  try {
    r = openPath(ctx, path, "cli", linkFreeProbe);
  } catch (error) {
    if (error instanceof LinkMet) return undefined;
    if (
      error instanceof CommandError &&
      error.code === "refused" &&
      error.data?.reason === "guarded"
    )
      return undefined;
    throw error;
  }
  if ("note" in r) return { opened: true, note: r.note };
  return { opened: true, grant: r.grant.id, file: "" };
}

/** A link met while looking around a found file: the row goes to the panel instead. */
class LinkMet extends Error {}

/**
 * Looks at a place around a found file (a package's `Contents/Info.plist`, an `.obsidian` folder)
 * part by part without following a link: a link anywhere on the way stops the at-once open, so a
 * link to Documents is never followed before the panel (Codex review r1, 1).
 */
const linkFreeProbe = (p: string): { folder: boolean } | undefined => {
  let at = "/";
  let st: ReturnType<typeof lstatSync> | undefined;
  for (const part of p.split("/").filter((x) => x !== "")) {
    at = join(at, part);
    try {
      st = lstatSync(at);
    } catch {
      return undefined;
    }
    if (st.isSymbolicLink()) throw new LinkMet();
  }
  return st ? { folder: st.isDirectory() } : undefined;
};

/** Whether a grant's place is there as its kind, with no part of its path a symbolic link. */
function plainGrant(path: string, kind: "file" | "folder"): boolean {
  let at = "/";
  for (const part of path.split("/").filter((p) => p !== "")) {
    at = join(at, part);
    try {
      if (lstatSync(at).isSymbolicLink()) return false;
    } catch {
      return false;
    }
  }
  try {
    const st = lstatSync(path);
    return kind === "folder" ? st.isDirectory() : st.isFile();
  } catch {
    return false;
  }
}

/** Whether every part of `rel` below `root` is there and none is a symbolic link, never following one. */
function plainInside(root: string, rel: string): boolean {
  let at = root;
  for (const part of rel.split("/")) {
    if (part === "" || part === "." || part === "..") return false;
    at = join(at, part);
    try {
      if (lstatSync(at).isSymbolicLink()) return false;
    } catch {
      return false;
    }
  }
  return true;
}

/**
 * Where the panel starts for a found row: a folder at itself, a file at its folder, named once
 * chosen. Never looked at on disk first (above): a place gone by now leaves the panel where it was.
 */
function foundAt(row: { path: string; folder: boolean }): { at: string; wanted?: string } {
  return { at: folderOfRow(row), ...(row.folder ? {} : { wanted: row.path }) };
}

export const openedChoose = defineCommand({
  name: "opened choose",
  noNoteData: true,
  feature: "opened-files",
  summary: "On a Mac: choose a Markdown file or folder to open, in macOS's own window",
  input: z.object({
    grant: z.string().optional().describe("Start inside this opened file's or folder's place"),
    link: z.string().max(2000).optional().describe("Start at this link, from the grant's place"),
    dropped: z
      .string()
      .max(1000)
      .optional()
      .describe("The name of a file dropped on Pompom's page, which the panel asks for"),
    found: z
      .string()
      .max(100)
      .optional()
      .describe("A row found On this Mac, by the id the page was given"),
    foundFolder: z.boolean().optional().describe("With --found: the folder holding it instead"),
    kind: z
      .enum(["file", "folder"])
      .optional()
      .describe("Off a Mac, a file or a folder: the system's dialog picks one kind"),
  }),
  output: z.object({
    opened: z.boolean(),
    /** The grant made or found again. */
    grant: z.string().optional(),
    /** The page alone is told the note, when the file chosen is in the vault. */
    note: z.string().optional(),
    /**
     * The page alone: the name inside the grant of the place it asked about (a link's target, or
     * the file whose folder was asked for), when what was chosen reaches it; "" for the file itself.
     */
    file: z.string().optional(),
  }),
  effects: { vault: "none", cache: "read" },
  forAgents: "ask",
  clients: ["cli", "browser"],
  needsVault: true,
  async run(ctx, input) {
    if (!(ctx.options.features ?? featuresAtStart())["opened-files"])
      throw new CommandError("refused", "Opening files from outside the vault is switched off.");
    if (input.link !== undefined && input.grant === undefined)
      throw new CommandError("usage", "A link is followed from a grant: give --grant too.");
    // The user's own page asks with the user's words. The terminal is any program running as the user: its panel says
    // a program asked, starts at no link of its choosing, and keeps to the panel limits, as for
    // another program's request.
    const own = ctx.options.client === "browser";
    if (!own && (input.link !== undefined || input.dropped !== undefined))
      throw new CommandError("usage", "--link and --dropped are for Pompom's own page.");
    if (input.dropped !== undefined && input.grant !== undefined)
      throw new CommandError("usage", "A dropped file's panel starts where the panel was last.");
    if (
      input.found !== undefined &&
      (!own || input.grant !== undefined || input.dropped !== undefined)
    )
      throw new CommandError("usage", "--found is for Pompom's own page, on its own.");
    if (input.foundFolder && input.found === undefined)
      throw new CommandError("usage", "--found-folder goes with --found.");
    // Off a Mac nothing is guarded, so the terminal opens a path itself and a dialog is only ever
    // shown for the user's own act (docs/markdown-reader-step4-plan.md, part 2).
    const mac = platform().system === "darwin";
    if (!mac && !own)
      throw new CommandError(
        "refused",
        "On this computer, open a file from the terminal: pompom open <path>.",
      );
    // A row found On this Mac: the server works out what the id means, for this page's session.
    const found =
      input.found !== undefined ? foundRow(ctx, input.found, input.foundFolder) : undefined;
    if (found) {
      const inside = insideGrant(ctx, found);
      if (inside) return inside;
      // Folders keep the panel: a folder's grant reaches more than the name the user clicked.
      const atOnce = mac && !found.folder ? openFoundAtOnce(ctx, found.path) : undefined;
      if (atOnce) return atOnce;
    }
    const guardedRow =
      found && mac && !found.folder && isGuarded(found.path, ownPlaces(ctx).home)
        ? found
        : undefined;
    // Only a panel needs Open: a row inside a grant opens without it (Claude review).
    const chooser = ctx.options.chooser;
    if (!chooser)
      throw new CommandError(
        "refused",
        platform().system === "darwin"
          ? // Desk's press sets the app up itself (bug 3, 25 November 2026); the terminal is told how.
            `Pompom's app for Finder is not set up on this Mac yet, so its open window cannot be shown. ${own ? await setUpAppForFinder() : `${setUpStep(undefined, undefined, "terminal")} Until then, open a file from the terminal: pompom open <path>.`}`
          : "On this computer, open a file from the terminal: pompom open <path>.",
      );
    const { at, wanted } = found
      ? foundAt(found)
      : startAt(ctx, input.grant, own ? input.link : undefined);
    const LIMIT_KEY = "the terminal's panel";
    if (!own && !(ctx.options.panelLimits?.take(LIMIT_KEY) ?? false))
      throw new CommandError(
        "refused",
        "Not shown: past the limits on windows other programs ask for. Try again later.",
      );
    // Every panel the page raises shares one limit for all tabs: six a minute, none while one shows.
    const pageLimits = own ? ctx.options.pageLimits : undefined;
    if (pageLimits && !pageLimits.takePanel())
      throw new CommandError(
        "refused",
        "Not shown: an open window is showing already, or too many were asked for in a minute.",
      );
    let chosen: string | undefined;
    try {
      chosen = await chooser({
        ...(at !== undefined ? { at } : {}),
        message: !own
          ? TERMINAL_MESSAGE
          : guardedRow
            ? foundGuardedMessage(
                basename(guardedRow.path),
                guardedName(guardedRow.path, ownPlaces(ctx).home),
              )
            : found
              ? found.folder
                ? foundFolderMessage(basename(found.path))
                : droppedMessage(basename(found.path))
              : input.dropped !== undefined
                ? droppedMessage(input.dropped)
                : mac
                  ? OWN_MESSAGE
                  : input.kind === "folder"
                    ? "Open a folder"
                    : "Open a Markdown file",
        // Off a Mac the dialog picks one kind: a dropped file is a file; "Show pictures from this
        // folder" (a grant with no link) a folder, so its pictures can be reached (Codex review).
        ...(!mac
          ? {
              kind:
                input.dropped !== undefined
                  ? ("file" as const)
                  : (input.kind ??
                    (input.grant !== undefined && input.link === undefined ? "folder" : "file")),
            }
          : {}),
        // Refused, never queued, while any panel shows: the page's too (Claude review).
        ifFree: true,
        // A guarded file row: its folder, with the file picked where macOS allows; its name only.
        ...(guardedRow ? { pick: basename(guardedRow.path) } : {}),
        // A dropped file: Open looks for its name, so the panel can start beside it.
        ...(own && input.dropped !== undefined ? { find: input.dropped } : {}),
      });
    } catch (error) {
      if (error instanceof NoDialog)
        throw new CommandError("refused", NO_FILE_DIALOG, { reason: "no-dialog" });
      if (error instanceof CommandError) throw error;
      if (own && error instanceof PanelBusy) {
        pageLimits?.panelNotShown();
        throw new CommandError("refused", "An open window is showing already: choose in it first.");
      }
      throw new CommandError("failed", "The open window could not be shown.");
    } finally {
      pageLimits?.panelDone();
    }
    if (chosen === undefined) {
      if (!own) ctx.options.panelLimits?.cancelled(LIMIT_KEY);
      return { opened: false };
    }
    let r: ReturnType<typeof openPath>;
    try {
      r = openPath(ctx, chosen, "panel");
    } catch (error) {
      // The terminal never named what was chosen, so its error never names it either.
      if (own || !(error instanceof CommandError)) throw error;
      throw new CommandError(error.code, "What was chosen could not be opened.");
    }
    // The terminal is answered the grant's id, never the path chosen nor a note's.
    if ("note" in r)
      return ctx.options.client === "browser" ? { opened: true, note: r.note } : { opened: true };
    const file = own ? wantedIn(r.grant, wanted) : undefined;
    return { opened: true, grant: r.grant.id, ...(file !== undefined ? { file } : {}) };
  },
  format: (o) =>
    !o.opened
      ? "Nothing was chosen."
      : o.grant
        ? `Opened, id ${o.grant}.`
        : "That file is in your vault: open it as a note.",
});
