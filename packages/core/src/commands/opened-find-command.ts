// `opened find`: On this Mac (docs/markdown-reader-plan.md, "Finding and choosing files from
// Pompom", 1). Markdown files and folders elsewhere in the home folder found by name through
// Spotlight, for the command bar. The page's alone: names found never reach the terminal, a guest, a
// model or a log, and the page is given ids, names and shortened folders, never a full path.
import { dirname } from "node:path";
import { z } from "zod";
import { featuresAtStart } from "../features.ts";
import { QUERY_MAX, rowsOf, shortFolder } from "../opened/find.ts";
import { GUARDED_FOLDERS } from "../opened/guarded-find.ts";
import { ownPlaces } from "../opened/open.ts";
import { platform } from "../platform/platform.ts";
import { CommandError, defineCommand } from "./registry.ts";

/** How long a find's rows wait for the guarded folders' answer when it is not kept already. */
export const GUARDED_WAIT_MS = 300;

/** The longest an unanswered macOS question holds the page's windows back. */
export const QUESTION_HOLD_MS = 10 * 60_000;

/** The promise's value, or undefined if it takes longer than `ms`. */
function atMost<T>(p: Promise<T>, ms: number): Promise<T | undefined> {
  return new Promise((resolve) => {
    const t = setTimeout(() => resolve(undefined), ms);
    t.unref?.();
    p.then(
      (v) => {
        clearTimeout(t);
        resolve(v);
      },
      () => {
        clearTimeout(t);
        resolve(undefined);
      },
    );
  });
}

export const openedFind = defineCommand({
  name: "opened find",
  noNoteData: true,
  feature: "opened-files",
  summary: "On a Mac: find Markdown files and folders outside the vault by name, for Pompom's page",
  input: z.object({
    words: z.string().max(QUERY_MAX).describe("Words in the name"),
  }),
  output: z.object({
    rows: z.array(
      z.object({
        /** Random, bound to the page's session, for 30 seconds: sent back to choose the row. */
        id: z.string(),
        name: z.string(),
        folder: z.boolean(),
        /** The folder holding it, shortened (`~/project/docs`, `iCloud Drive/Writing`). */
        where: z.string(),
      }),
    ),
    /** Spotlight found 300 or more: the bar asks for more of the name. */
    more: z.boolean(),
    /** Whether Spotlight answered: "off" and "slow" are said, never shown as no match. */
    spotlight: z.enum(["ok", "off", "slow"]),
    /** A newer find took this one's place: its answer is dropped. */
    stale: z.boolean().optional(),
    /**
     * Documents, Desktop and Downloads, those Spotlight leaves out because macOS has not let
     * Pompom read them (fixed names, never a path), and whether macOS was asked already.
     */
    leftOut: z.array(z.enum(GUARDED_FOLDERS)).optional(),
    asked: z.boolean().optional(),
    /** macOS's question from an earlier press is still open: the button waits. */
    waiting: z.boolean().optional(),
  }),
  effects: { vault: "none", cache: "none" },
  clients: ["browser"],
  needsVault: true,
  async run(ctx, input) {
    if (!(ctx.options.features ?? featuresAtStart())["opened-files"])
      throw new CommandError("refused", "Opening files from outside the vault is switched off.");
    if (platform().system !== "darwin")
      throw new CommandError("refused", "Finding files elsewhere works on a Mac only, for now.");
    const mac = ctx.options.onThisMac;
    const session = ctx.options.pageSession;
    // Only the server holds a finder, and gives it to Pompom's own signed-in page alone.
    if (ctx.options.client !== "browser" || !mac || session === undefined)
      throw new CommandError(
        "refused",
        "Only Pompom's own page finds files elsewhere on this Mac.",
      );
    if (!(ctx.options.pageLimits?.takeFind() ?? false))
      throw new CommandError("refused", "Too many finds at once. Try again in a moment.");
    const own = ownPlaces(ctx);
    // The find first: its Spotlight process is the query's own. The guarded folders' answer is
    // kept a minute; once the rows are in, it is waited for a moment at most, never holding them
    // back (it is then said with a later key's answer, Claude review).
    const found = mac.finder.find(input.words, own.home);
    const guarded = mac.guarded?.leftOut().catch(() => undefined);
    const r = await found;
    const g = guarded ? await atMost(guarded, GUARDED_WAIT_MS) : undefined;
    if (r === "stale") return { rows: [], more: false, spotlight: "ok" as const, stale: true };
    const rows = rowsOf(r.found, own).map((row) => ({
      id: mac.ids.add(session, { path: row.path, folder: row.folder }),
      name: row.name,
      folder: row.folder,
      where: shortFolder(dirname(row.path), own.home),
    }));
    return {
      rows,
      more: r.more,
      spotlight: r.spotlight,
      ...(g && g.leftOut.length > 0
        ? { leftOut: g.leftOut, asked: g.asked, ...(g.waiting ? { waiting: true } : {}) }
        : {}),
    };
  },
  format: (o) =>
    o.spotlight !== "ok"
      ? "Spotlight did not answer."
      : o.rows.map((r) => `${r.name}  ${r.where}`).join("\n") || "Nothing found.",
});

/**
 * `opened allow-folders`: On this Mac's button when Spotlight leaves out Documents, Desktop or
 * Downloads (docs/markdown-reader-plan.md, "When Spotlight leaves out Documents, Desktop and
 * Downloads"). The first press reads each folder left out, so macOS asks the user in Pompom's name; once
 * asked, macOS never asks again, so later presses open System Settings at Files and Folders.
 */
export const openedAllowFolders = defineCommand({
  name: "opened allow-folders",
  noNoteData: true,
  feature: "opened-files",
  summary: "Ask macOS to let Pompom search Documents, Desktop and Downloads, for Pompom's page",
  input: z.object({}),
  output: z.object({
    /** The folders macOS was asked about now. */
    asked: z.array(z.enum(GUARDED_FOLDERS)),
    /** System Settings was opened at Files and Folders instead (macOS asked already). */
    settings: z.boolean(),
    /** Those Spotlight still leaves out. */
    leftOut: z.array(z.enum(GUARDED_FOLDERS)),
  }),
  effects: { vault: "none", cache: "none" },
  clients: ["browser"],
  needsVault: true,
  async run(ctx) {
    if (!(ctx.options.features ?? featuresAtStart())["opened-files"])
      throw new CommandError("refused", "Opening files from outside the vault is switched off.");
    if (platform().system !== "darwin")
      throw new CommandError("refused", "Finding files elsewhere works on a Mac only, for now.");
    const guarded = ctx.options.onThisMac?.guarded;
    // Only Pompom's own page, through the server, which holds the guarded folders.
    if (ctx.options.client !== "browser" || !guarded)
      throw new CommandError("refused", "Only Pompom's own page asks macOS for these folders.");
    // A panel's limit: a page cannot raise macOS's questions or System Settings over and over.
    if (!(ctx.options.pageLimits?.takePanel() ?? false))
      throw new CommandError("refused", "Too many windows at once. Try again in a moment.");
    const limits = ctx.options.pageLimits;
    try {
      return await guarded.allow();
    } finally {
      // While macOS's question is still open past the press's time, no other window shows over
      // it: the limit is held until it is answered (Codex review).
      // A question left unanswered for ten minutes no longer holds the page's windows back.
      const waiting = guarded.waiting;
      if (waiting) void atMost(waiting, QUESTION_HOLD_MS).then(() => limits?.panelDone());
      else limits?.panelDone();
    }
  },
  format: (o) =>
    o.settings
      ? "System Settings opened at Files and Folders."
      : o.asked.length > 0
        ? `macOS asked about ${o.asked.join(", ")}.`
        : "Nothing left out.",
});
