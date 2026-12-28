// The view of the Graph, as the screen shows it and `graph print` prints it: one description shared
// by both (graph print plan, section 5). The screen sends what it shows; the terminal gives it as
// flags or as --view <json>.
import { z } from "zod";
import { COLOUR_BY } from "../views.ts";
import { WAY_IDS } from "../ways.ts";

export const graphView = z.object({
  /** A topic opened, by its number. */
  topic: z.number().int().optional(),
  /** Which page of a topic shown a page at a time. */
  page: z.number().int().min(0).optional(),
  /** What is in the filter box, and the chips turned back to words. */
  filter: z.string().max(500).default(""),
  asWords: z.array(z.string().max(500)).max(50).default([]),
  /** A way in, lighting the notes it finds. */
  way: z.enum(WAY_IDS).optional(),
  /** Top-level topics unticked in the Graph tab. */
  hidden: z.array(z.number().int()).max(1000).default([]),
  colourBy: z.enum(COLOUR_BY).default("topic"),
  /** Links drawn as lines. */
  lines: z.boolean().default(true),
  /** The time slider at a past day, or Around this note: these have their own pictures. */
  past: z.string().max(40).optional(),
  around: z.string().max(1000).optional(),
});
export type GraphView = z.infer<typeof graphView>;

/** What the button says, greyed, while the screen shows something that does not print. */
export const NOT_PRINTABLE = "Back to today's graph to print it";
