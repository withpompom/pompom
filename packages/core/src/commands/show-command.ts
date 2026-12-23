// `show`: the server shows a place in Pompom's tab (docs/markdown-reader-step3-plan.md, "Showing").
// For the control socket only: the terminal's `pompom open` and Open from Finder ask through it.
import { basename } from "node:path";
import { z } from "zod";
import { grantById, isGrantId } from "../opened/grants.ts";
import { vaultIdOf } from "../opened/open.ts";
import type { Landing, Place } from "../opened/show.ts";
import { BROWSER_NAMES } from "../platform/browsers.ts";
import type { Context } from "./context.ts";
import { defineCommand, PlainError } from "./registry.ts";

/** A name inside a grant or the vault, as a route carries it: relative, with no empty part. */
const relative = z
  .string()
  .min(1)
  .max(2000)
  .refine((p) => !p.startsWith("/") && !p.includes("\0") && !p.split("/").includes(""), {
    message: "a path inside, with no empty part",
  });

export const showInput = z.object({
  grant: z.string().refine(isGrantId, { message: "not a grant's id" }).optional(),
  file: relative.optional(),
  note: relative.optional(),
  in: z.enum(BROWSER_NAMES).optional(),
  /** Today, or a new note made only once the user types (docs/dock-steps4-6-plan.md, 5.3). */
  today: z.literal(true).optional(),
  new: z.literal(true).optional(),
});

/** Where an input with no place asks to land; refused beside a place, or both at once. */
export function landingOf(input: {
  today?: boolean | undefined;
  new?: boolean | undefined;
}): Landing | undefined {
  if (input.today && input.new) throw new PlainError("usage", "Today or a new note, not both.");
  return input.today ? "today" : input.new ? "new" : undefined;
}

/** The place an input names, or none (Pompom itself). Both a grant and a note is refused. */
export function placeOf(input: z.infer<typeof showInput>): Place | undefined {
  if (input.grant !== undefined && input.note !== undefined)
    throw new PlainError("usage", "Name a grant or a note, not both.");
  if (input.file !== undefined && input.grant === undefined)
    throw new PlainError("usage", "A file is named inside a grant.");
  if (input.grant !== undefined)
    return { grant: input.grant, ...(input.file !== undefined ? { file: input.file } : {}) };
  if (input.note !== undefined) return { note: input.note };
  return undefined;
}

/** Show through the server's own showing; refused anywhere else. */
export async function showNow(
  ctx: Context,
  place: Place | undefined,
  o: { name?: string; browser?: string; land?: Landing } = {},
) {
  const show = ctx.options.show;
  if (!show) throw new PlainError("refused", "Only Pompom's server shows things in its tab.");
  return show(place, o);
}

/** A grant's own file or folder name, if it is there. */
function grantName(ctx: Context, id: string): string | undefined {
  try {
    const g = grantById(vaultIdOf(ctx), id);
    return g ? basename(g.path) : undefined;
  } catch {
    return undefined;
  }
}

export const show = defineCommand({
  name: "show",
  noNoteData: true,
  summary: "Show an opened file, a note or Pompom itself in Pompom's tab",
  input: showInput,
  output: z.object({
    shown: z.union([z.enum(["tab", "new tab"]), z.literal(false)]),
    reason: z.enum(["request", "busy", "screen", "failed"]).optional(),
    /** Pompom installed as an app: its window was brought forward. */
    app: z.literal(true).optional(),
    /** Pompom's window came forward, but without the place: its page had not connected (3.1). */
    placed: z.literal(false).optional(),
  }),
  effects: { vault: "none", cache: "read" },
  clients: ["control"],
  needsVault: true,
  async run(ctx, input) {
    const place = placeOf(input);
    const land = landingOf(input);
    if (place && land) throw new PlainError("usage", "Name a place, or Today or a new note.");
    // Nothing is looked up: whether a note or a grant exists is not told to the asker, and the page
    // says so itself if it does not.
    // The name is for the page's line alone, never for the asker.
    const name =
      place && "note" in place
        ? basename(place.note).replace(/\.md$/i, "")
        : place?.file !== undefined
          ? basename(place.file)
          : place
            ? grantName(ctx, place.grant)
            : undefined;
    const r = await showNow(ctx, place, {
      ...(name !== undefined ? { name } : {}),
      ...(input.in !== undefined ? { browser: input.in } : {}),
      ...(land ? { land } : {}),
    });
    return r.shown === false
      ? { shown: false as const, reason: r.reason }
      : {
          shown: r.shown,
          ...(r.app ? { app: true as const } : {}),
          ...(r.placed === false ? { placed: false as const } : {}),
        };
  },
  format: (o) =>
    o.shown === "tab"
      ? o.app
        ? o.placed === false
          ? "Brought Pompom's window forward, but it was not ready to show this: try again in a moment."
          : "Brought Pompom's window forward."
        : "Switched to Pompom's tab in your browser."
      : o.shown === "new tab"
        ? o.app
          ? "Opened Pompom's window."
          : "Opened Pompom in your browser."
        : "Not shown.",
});
