// Saved views of the Graph as commands (rule 3): list, save and delete. Views are kept in
// Private/graph.yaml (graph/views.ts), so only Pompom's own screens and the terminal with access to
// Private notes may read or change them; every other route is refused, as for any private file.
import { z } from "zod";
import { COLOUR_BY, deleteView, readViews, saveView } from "../graph/views.ts";
import { WAY_IDS } from "../graph/ways.ts";
import { defineCommand } from "./registry.ts";

const AUTHOR = "you";

const viewOut = z.object({
  name: z.string(),
  text: z.string(),
  colour: z.enum(COLOUR_BY),
  way: z.string().optional(),
});
const viewsOut = z.object({ views: z.array(viewOut), file: z.string() });

const FILE = "Private/graph.yaml";

export const graphViews = defineCommand({
  name: "graph views",
  summary:
    "The Graph's saved views: the box's words, the colour and what is shown on the graph, by name",
  input: z.object({}),
  output: viewsOut,
  effects: { vault: "read", cache: "read" },
  forAgents: "use",
  clients: ["cli", "browser"],
  needsVault: true,
  run(ctx) {
    return { views: readViews(ctx.writer()), file: FILE };
  },
  format: (o) =>
    o.views.length
      ? o.views
          .map(
            (v) =>
              `${v.name}: ${v.text || "(no words)"}${v.way ? `, ${v.way}` : ""}, coloured by ${v.colour}`,
          )
          .join("\n")
      : "No saved views yet.",
});

export const graphViewSave = defineCommand({
  name: "graph view save",
  summary: "Save the Graph's view under a name, kept in Private/graph.yaml",
  input: z.object({
    name: z.string().min(1).describe("The view's name"),
    text: z.string().default("").describe("What is in the filter box"),
    colour: z.enum(COLOUR_BY).default("topic").describe("Colour by: topic, folder, age or tag"),
    way: z.enum(WAY_IDS).optional().describe("A way in, when the view is one"),
  }),
  output: viewsOut,
  positional: ["name"],
  effects: { vault: "write", cache: "read" },
  forAgents: "ask",
  clients: ["cli", "browser"],
  needsVault: true,
  run(ctx, { name, text, colour, way }) {
    return {
      views: saveView(ctx.writer(), { name, text, colour, ...(way ? { way } : {}) }, AUTHOR),
      file: FILE,
    };
  },
  format: (o) => `Saved. ${o.views.length} views in ${o.file}.`,
});

export const graphViewDelete = defineCommand({
  name: "graph view delete",
  summary: "Delete a saved view of the Graph",
  input: z.object({ name: z.string().min(1).describe("The view's name") }),
  output: viewsOut,
  positional: ["name"],
  effects: { vault: "write", cache: "read" },
  forAgents: "ask",
  clients: ["cli", "browser"],
  needsVault: true,
  run(ctx, { name }) {
    return { views: deleteView(ctx.writer(), name, AUTHOR), file: FILE };
  },
  format: (o) => `Deleted. ${o.views.length} views left.`,
});

export const GRAPH_VIEW_COMMANDS = [graphViews, graphViewSave, graphViewDelete];
