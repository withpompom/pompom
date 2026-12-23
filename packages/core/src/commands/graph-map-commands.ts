// The Graph's map as commands (rule 3): topics first, a topic's notes on demand, a note's
// neighbourhood, and the user's names for topics. The screen, the terminal and agents all use these.
// Pompom's own screens read the kept map and the user's names; every other route reads a map worked out
// again from its own scoped graph, named from those notes alone, so no topic, count or name can
// give away a private note (rule 8).
import { z } from "zod";
import { discover } from "../graph/compute.ts";
import { type Facts, scopedFacts } from "../graph/facts.ts";
import { MOVED_NOTICE, Owner, renameTopic } from "../graph/owner.ts";
import { tidy, undoTidy } from "../graph/service.ts";
import { scopedInput } from "../graph/source.ts";
import { NOTE_LIMIT } from "../graph/types.ts";
import {
  aroundOut,
  aroundView,
  everythingView,
  type MapSource,
  mapOut,
  mapView,
  NAMED_BY,
  type NoteDating,
  ScopedSource,
  topicsOut,
  topicsView,
} from "../graph/view.ts";
import type { Scope } from "../privacy/scope.ts";
import type { Context } from "./context.ts";
import { ownerView } from "./graph-ask-commands.ts";
import { findNote } from "./links-command.ts";
import { CommandError, defineCommand } from "./registry.ts";

const AUTHOR = "you";
// The commands read the index; the map they keep is a cache file of their own (graph.sqlite), which
// SQLite itself keeps safe when the server and the terminal both use it.
const READ = { vault: "read", cache: "read" } as const;

/** The scoped map, worked out from what the scope may see and nothing else. */
const scopedSource = (scope: Scope) =>
  new ScopedSource(scope.memo("graph", () => discover(scopedInput(scope))));

/** An outside client: it reads the map and never changes it or the user's files. */
const isGuest = (ctx: Context) => ctx.options.client === "guest";

function owner(ctx: Context): Owner {
  const o = new Owner(ctx.index(), ctx.vault());
  if (!isGuest(ctx)) o.reconcile(ctx.writer());
  return o;
}

/** The facts colour by needs, from the Graph's facts for the route. */
const datingOf = (f: Facts) => (path: string) => {
  const n = f.notes.get(path);
  return n ? { tags: n.tags, made: n.made, edited: n.edited, private: n.private } : undefined;
};

/** A topic's notes with what the screen colours and rings them by, as every note has with --all. */
function withFacts<N extends { path: string }>(
  src: MapSource,
  notes: N[],
  topic: number | undefined,
  facts: (path: string) => NoteDating | undefined,
) {
  let top = topic ?? -1;
  for (let t = src.topic(top); t && t.parent !== null; t = src.topic(t.parent)) top = t.parent;
  return notes.map((n) => {
    const f = facts(n.path);
    return {
      ...n,
      top,
      topic: topic ?? top,
      private: src.isPrivate(n.path) || (f?.private ?? false),
      tags: f?.tags ?? [],
      made: f?.made ?? 0,
      edited: f?.edited ?? 0,
    };
  });
}

const NO_TIDY =
  "Only Pompom's own screens, or the terminal with access to Private notes, can rearrange the graph.";

export const graphMap = defineCommand({
  name: "graph map",
  summary: "The graph of your notes: topics first, then a topic's notes with their places",
  input: z.object({
    topic: z.number().int().optional().describe("A topic's number: its sub-topics, or its notes"),
    page: z
      .number()
      .int()
      .min(0)
      .optional()
      .describe("Which page of a topic's notes (3,000 to a page)"),
    tidy: z
      .boolean()
      .default(false)
      .describe("Rearrange the graph: find the topics again and lay every note out afresh"),
    undoTidy: z
      .boolean()
      .default(false)
      .describe("Go back to the graph before it was last rearranged"),
    all: z
      .boolean()
      .default(false)
      .describe("Every note and link with its place, when the graph holds 3,000 notes or fewer"),
  }),
  output: mapOut,
  effects: READ,
  forAgents: "use",
  clients: ["cli", "browser"],
  guest: "read",
  guestScoped: true,
  needsVault: true,
  async run(ctx, input) {
    if (input.tidy && input.undoTidy)
      throw new CommandError("usage", "Give --tidy or --undo-tidy, not both.");
    if ((input.tidy || input.undoTidy) && isGuest(ctx)) throw new CommandError("refused", NO_TIDY);
    const o = owner(ctx);
    try {
      let tidied: { moved: number } | undefined;
      let undone: boolean | undefined;
      if (input.tidy)
        tidied = {
          moved: tidy({ index: ctx.index(), store: o.store }, { keepPrevious: true }).moved,
        };
      if (input.undoTidy) {
        if (!undoTidy({ index: ctx.index(), store: o.store }))
          throw new CommandError("refused", "There is no earlier graph to go back to.");
        undone = true;
      }
      const src = o.source();
      const view = mapView(src, { topic: input.topic, page: input.page });
      const everything =
        input.all && input.topic === undefined && src.total <= NOTE_LIMIT
          ? await ownerView(ctx, (f) => everythingView(src, datingOf(f)))
          : undefined;
      if (view.shown) {
        const shown = view.shown;
        shown.notes = await ownerView(ctx, (f) =>
          withFacts(src, shown.notes, input.topic, datingOf(f)),
        );
      }
      return {
        ...view,
        ...(everything ? { everything } : {}),
        ...(tidied ? { tidied } : {}),
        ...(undone ? { undone } : {}),
        can_undo_tidy: o.store.hasPrevious(),
      };
    } finally {
      o.close();
    }
  },
  scoped({ scope, now }, input) {
    if (input.tidy || input.undoTidy) throw new CommandError("refused", NO_TIDY);
    const src = scopedSource(scope);
    const everything =
      input.all && input.topic === undefined
        ? everythingView(src, datingOf(scopedFacts(scope, now ?? Date.now())))
        : undefined;
    const view = mapView(src, { topic: input.topic, page: input.page });
    if (view.shown)
      view.shown.notes = withFacts(
        src,
        view.shown.notes,
        input.topic,
        datingOf(scopedFacts(scope, now ?? Date.now())),
      );
    return {
      ...view,
      ...(everything ? { everything } : {}),
      can_undo_tidy: false,
    };
  },
  format: (o) => {
    const lines: string[] = [];
    if (o.tidied)
      lines.push(`Rearranged the graph: ${o.tidied.moved} notes moved to another topic.`);
    if (o.undone) lines.push("Went back to the graph as it was.");
    lines.push(`${o.notes} notes${o.topic ? "" : `, ${o.topics.length} topics`}.`);
    for (const t of o.topics)
      lines.push(
        `  ${String(t.id).padStart(3)}  ${String(t.notes).padStart(6)}  ${t.name}${t.named_by === "you" ? "" : "  (named from its notes)"}`,
      );
    if (o.topic) {
      lines.push(`${o.topic.name}: ${o.topic.notes} notes.`);
      for (const n of o.shown?.notes.slice(0, 20) ?? []) lines.push(`  ${n.backlinks}  ${n.title}`);
      if (o.shown && o.shown.pages > 1) lines.push(`Page ${o.shown.page + 1} of ${o.shown.pages}.`);
    }
    return lines.join("\n");
  },
});

export const graphTopics = defineCommand({
  name: "graph topics",
  summary: "The topics of your notes with their names and key notes",
  input: z.object({}),
  output: topicsOut,
  effects: READ,
  forAgents: "use",
  clients: ["cli", "browser"],
  guest: "read",
  guestScoped: true,
  needsVault: true,
  run(ctx) {
    const o = new Owner(ctx.index(), ctx.vault());
    try {
      const moved = isGuest(ctx) ? [] : o.reconcile(ctx.writer());
      const out = topicsView(o.source());
      return moved.length > 0 ? { ...out, notice: MOVED_NOTICE(moved) } : out;
    } finally {
      o.close();
    }
  },
  scoped({ scope }) {
    return topicsView(scopedSource(scope));
  },
  format: (o) =>
    [
      ...o.topics.map(
        (t) =>
          `${String(t.id).padStart(3)}  ${String(t.notes).padStart(6)}  ${t.name}${t.named_by === "you" ? "" : "  (named from its notes)"}\n       ${t.key_notes.map((n) => n.title).join(", ")}`,
      ),
      ...(o.notice ? ["", o.notice] : []),
    ].join("\n") || "No topics yet.",
});

export const graphAround = defineCommand({
  name: "graph around",
  summary: "A note and its neighbours, one link out or two",
  input: z.object({
    note: z.string().min(1).describe("A note's title, alias or path"),
    depth: z.number().int().min(1).max(2).default(1).describe("How many links out: 1 or 2"),
  }),
  output: aroundOut,
  positional: ["note"],
  effects: READ,
  forAgents: "use",
  clients: ["cli", "browser"],
  guest: "read",
  guestScoped: true,
  needsVault: true,
  run(ctx, { note, depth }) {
    const found = findNote(ctx, note);
    // With no map made yet, its neighbours by links alone, unplaced: the note never waits for one.
    const o = new Owner(ctx.index(), ctx.vault(), { build: false });
    try {
      const src = o.source();
      // A note just made is not on the map until it is next read: it has no neighbours there yet.
      if (!src.info([found.path]).has(found.path))
        return {
          note: { path: found.path, title: found.title, topic: null, x: null, y: null },
          notes: [],
          links: [],
          more: 0,
        };
      return aroundView(src, found.path, depth as 1 | 2);
    } finally {
      o.close();
    }
  },
  scoped({ scope }, { note, depth }) {
    const src = scopedSource(scope);
    // A note is found among what may be seen: by path or by title. A private or unknown one is
    // exactly as missing as one that does not exist.
    const wanted = note.trim();
    const hits = [...src.info(src.allPaths()).values()].filter(
      (n) =>
        n.path === wanted ||
        n.path === `${wanted}.md` ||
        n.title.toLowerCase() === wanted.toLowerCase(),
    );
    const hit = hits.sort((a, b) => (a.path < b.path ? -1 : 1))[0];
    if (!hit) throw new CommandError("not_found", `No note called "${note}".`);
    return aroundView(src, hit.path, depth as 1 | 2);
  },
  format: (o) =>
    [
      `${o.note.path}: ${o.notes.length} neighbours${o.more > 0 ? `, and ${o.more} more` : ""}.`,
      ...o.notes.map((n) => `  ${n.depth}  ${n.title}`),
    ].join("\n"),
});

export const graphTopicRename = defineCommand({
  name: "graph topic rename",
  summary: "Give a topic your own name (an empty name takes it back)",
  input: z.object({
    topic: z.number().int().describe("A topic's number, from 'graph topics'"),
    name: z.string().describe("The name; empty to go back to the one Pompom worked out"),
  }),
  output: z.object({
    topic: z.number(),
    name: z.string(),
    named_by: NAMED_BY,
    /** Where the name is kept: always Private/graph.yaml, so it can never reach a public file. */
    file: z.string(),
    anchors: z.array(z.string()),
    notice: z.string().optional(),
  }),
  positional: ["topic", "name"],
  effects: { vault: "write", cache: "read" },
  forAgents: "ask",
  clients: ["cli", "browser"],
  needsVault: true,
  run(ctx, { topic, name }) {
    const o = new Owner(ctx.index(), ctx.vault());
    try {
      const r = renameTopic(ctx.writer(), o.store, { topic, name, author: AUTHOR });
      const t = o.store.topic(topic);
      return {
        topic,
        name: r.name,
        named_by: r.named ? ("you" as const) : (t?.nameSource ?? "words"),
        file: r.file,
        anchors: r.anchors,
        ...(r.notice ? { notice: r.notice } : {}),
      };
    } finally {
      o.close();
    }
  },
  format: (o) =>
    [
      `Topic ${o.topic} is called "${o.name}"${o.named_by === "you" ? ` (kept in ${o.file})` : ""}.`,
      ...(o.notice ? [o.notice] : []),
    ].join("\n"),
});

export const GRAPH_MAP_COMMANDS = [graphMap, graphTopics, graphAround, graphTopicRename];
