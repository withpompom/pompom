// `graph print`: a view of the Graph as a printout, every name on the page (docs/graph-print-plan.md).
// One command for every caller (rule 3), and which map it prints is decided here from the caller,
// never by the route it came in by (section 5):
// - Pompom's own screen prints the kept map, with filing edges and the user's names for topics always
//   (22 November 2026); private notes only when included.
// - The terminal or a guest without the Private grant prints from its own scoped graph, laid out
//   afresh; private notes cannot be included.
// - The terminal or a guest with the grant prints from every note it may see, laid out afresh,
//   private notes only when included; never with filing edges or the user's names.
import { writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { z } from "zod";
import type { discover } from "../graph/compute.ts";
import { type Facts, scopedFacts } from "../graph/facts.ts";
import { Namer } from "../graph/names.ts";
import { Owner } from "../graph/owner.ts";
import { collect, type PModel, type Route } from "../graph/print/collect.ts";
import type { Printed, PrintOptions } from "../graph/print/render.ts";
import { inWorker } from "../graph/print/thread.ts";
import { type GraphView, graphView } from "../graph/print/view.ts";
import { ownerInput, scopedInput } from "../graph/source.ts";
import type { GInput, GNode } from "../graph/types.ts";
import { ScopedSource, topicRecord } from "../graph/view.ts";
import { readPolicy } from "../privacy/classify.ts";
import type { Scope } from "../privacy/scope.ts";
import type { Context } from "./context.ts";
import { ownerView } from "./graph-ask-commands.ts";
import { CommandError, defineCommand, PlainError } from "./registry.ts";

const READ = { vault: "read", cache: "read" } as const;

const input = graphView.extend({
  topicName: z
    .string()
    .max(500)
    .optional()
    .describe("A topic by its name, as the graph shows it, instead of its number"),
  view: z
    .string()
    .max(20_000)
    .optional()
    .describe("The whole view as JSON, as the Graph screen describes it"),
  list: z
    .boolean()
    .default(false)
    .describe("Print the list of names and links after the map (off unless asked)"),
  includePrivate: z
    .boolean()
    .default(false)
    .describe("Print private notes too, with their ring (Pompom's own screen, or with the grant)"),
});
type Input = z.infer<typeof input>;

const output = z.object({
  /** Numbered sheets of the map, and sheets of the list. */
  sheets: z.number(),
  /** Whether an overview sheet prints first (a map on more than one numbered sheet). */
  overview: z.boolean(),
  /** Lines leaving a numbered sheet with their reference at its edge, and those left off for room. */
  edge_refs: z.object({ placed: z.number(), left_off: z.number() }),
  list_sheets: z.number(),
  /** Sheets of the short key to names printed as numbers after a one-sheet map, when the list is left off. */
  key_sheets: z.number(),
  /** Notes the printout holds: its dots, or the notes its topics count. */
  notes: z.number(),
  /** Names printed as numbers beside their dots, and names shortened. */
  numbers: z.number(),
  shortened: z.number(),
  /** Private notes in the view, printed or left off. */
  private_notes: z.number(),
  /** Why the map cannot print readably, when it cannot. */
  refused: z.string().optional(),
  /** Each note's number in the list and the sheet its dot is on. */
  rows: z.array(z.object({ path: z.string(), number: z.number(), sheet: z.string() })),
  /** The printout, one HTML page; left out with --json and written by --out in the terminal. */
  html: z.string().optional(),
  /** The vault's state the printout was made from: a printout made from another is out of date. */
  state: z.number(),
  /** The kept map's arrangement it was made from (Rearrange moves it on); 0 for a map laid out afresh. */
  layout: z.number(),
  /** The file the terminal wrote it to. */
  out: z.string().optional(),
});
type Output = z.infer<typeof output>;

/** The view from its flags, or from --view (whose fields the flags may override). */
/** Where the names printed as numbers are listed: the overview's key, the list, or the key's sheet. */
function numbersWhere(o: { overview: boolean; list_sheets: number }): string {
  return o.overview
    ? "the first sheet lists"
    : o.list_sheets
      ? "the list of names gives"
      : "the last sheet lists";
}

function viewOf(i: Input): GraphView {
  let base: Record<string, unknown> = {};
  if (i.view !== undefined) {
    try {
      base = JSON.parse(i.view) as Record<string, unknown>;
    } catch {
      throw new CommandError("usage", "--view is not JSON a view can be read from.");
    }
    if (typeof base !== "object" || base === null || Array.isArray(base))
      throw new CommandError("usage", "--view is not JSON a view can be read from.");
  }
  const { topicName: _n, view: _v, list: _l, includePrivate: _p, ...flags } = i;
  const parsed = graphView.safeParse({ ...base, ...stripDefaults(flags, i.view !== undefined) });
  if (!parsed.success) throw new CommandError("usage", "--view is not a view of the Graph.");
  return parsed.data;
}

/** With --view, a flag left at its default does not override what the view says. */
function stripDefaults(flags: Record<string, unknown>, haveView: boolean) {
  if (!haveView) return flags;
  const defaults = graphView.parse({});
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(flags))
    if (
      v !== undefined &&
      JSON.stringify(v) !== JSON.stringify((defaults as Record<string, unknown>)[k])
    )
      out[k] = v;
  return out;
}

/** A topic named from the terminal, found among the topics this route sees. */
function topicByName(route: Route, name: string): number {
  const want = name.trim().toLowerCase();
  const found: number[] = [];
  const walk = (parent: number | null) => {
    for (const t of route.src.topics(parent)) {
      // As the printout heads it (collect's nameOf): the user's names on top-level topics only.
      const shown = route.kept ? topicRecord(route.src, t).name : t.name;
      if (shown.trim().toLowerCase() === want) found.push(t.id);
      walk(t.id);
    }
  };
  walk(null);
  if (found.length === 0)
    throw new CommandError("not_found", `No topic called "${name}" on the graph.`);
  if (found.length > 1)
    throw new CommandError(
      "usage",
      `More than one topic is called "${name}": give its number with --topic.`,
    );
  return found[0] as number;
}

/** The notes and links with private ones left out, and backlinks counted again from what is left. */
function withoutPrivate(input: GInput, hidden: Set<string>): GInput {
  const edges = input.edges.filter(([a, b]) => !hidden.has(a) && !hidden.has(b));
  const inbound = new Map<string, number>();
  for (const [, b] of edges) inbound.set(b, (inbound.get(b) ?? 0) + 1);
  const nodes = input.nodes
    .filter((n) => !hidden.has(n.path))
    .map((n) => ({ ...n, backlinks: inbound.get(n.path) ?? 0 }));
  return { nodes, edges };
}

/** A topic's name worked out again from the printed notes alone (graph print plan, section 1). */
function renamer(nodes: GNode[]): (members: string[]) => string {
  const byPath = new Map(nodes.map((n) => [n.path, n]));
  const namer = new Namer(nodes);
  return (members) =>
    namer.name(members.flatMap((p) => (byPath.has(p) ? [byPath.get(p) as GNode] : []))).name;
}

type Structure = ReturnType<typeof discover>;

/** A map laid out afresh from these notes, in the worker. */
async function afresh(
  input: GInput,
  signal?: AbortSignal,
): Promise<{ src: ScopedSource; structure: Structure }> {
  const answer = await inWorker({ pompomPrint: true, kind: "layout", input }, signal);
  if (!answer.ok || answer.kind !== "layout")
    throw new CommandError(
      "failed",
      answer.ok ? "The graph could not be laid out." : answer.message,
    );
  return {
    src: new ScopedSource(answer.structure, answer.places),
    structure: answer.structure,
  };
}

const dateWords = (now: number) =>
  new Date(now).toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric" });

async function make(
  route: Route,
  i: Input,
  now: number,
  at: { state: number; layout: number },
  signal?: AbortSignal,
): Promise<Output> {
  const view = viewOf(i);
  if (view.topic === undefined && i.topicName !== undefined)
    view.topic = topicByName(route, i.topicName);
  const model: PModel = collect(route, view);
  const options: PrintOptions = { list: i.list, date: dateWords(now) };
  const answer = await inWorker({ pompomPrint: true, kind: "page", model, options }, signal);
  if (!answer.ok || answer.kind !== "page")
    throw new CommandError(
      "failed",
      answer.ok ? "The printout could not be made." : answer.message,
    );
  return outputOf(answer.printed, model, at);
}

/** What a route read changed while its map was laid out: the printout is made again. */
class Changed extends Error {}

/**
 * Made and handed over at one state: what may print is read when the printout begins, and the
 * workers take time, so a note made private, a private tag, a save or a Rearrange meanwhile means
 * it is made again from the new state; never handed over from the old one (rule 8).
 */
async function atOneState(
  stampNow: () => string,
  /** Whether the index has classified its notes under the private tags in force now. */
  agrees: () => boolean,
  makeOnce: () => Promise<Output>,
  signal?: AbortSignal,
): Promise<Output> {
  const caughtUp = () => {
    if (!agrees())
      // Fixed words that say nothing of any note, so every route hears them as they are.
      throw new PlainError(
        "failed",
        "Pompom is catching up with a change to the private tags. Try again in a moment.",
      );
  };
  for (let attempt = 0; attempt < 3; attempt++) {
    caughtUp();
    const before = stampNow();
    let out: Output;
    try {
      out = await makeOnce();
    } catch (e) {
      // What it read changed under it before the page was made: made again from the new state.
      if (e instanceof Changed) continue;
      throw e;
    }
    caughtUp();
    if (stampNow() === before) return out;
    if (signal?.aborted) break;
  }
  throw new PlainError(
    "failed",
    "The notes kept changing while the printout was made. Try again in a moment.",
  );
}

function outputOf(p: Printed, model: PModel, at: { state: number; layout: number }): Output {
  return {
    sheets: p.sheets,
    overview: p.overview,
    edge_refs: { placed: p.edgeRefs, left_off: p.edgeRefsLeftOff },
    list_sheets: p.listSheets,
    key_sheets: p.keySheets,
    notes: p.notes,
    numbers: p.numbers,
    shortened: p.shortened,
    private_notes: model.privateInView,
    ...(p.refused ? { refused: p.refused } : {}),
    rows: p.rows,
    ...(p.html ? { html: p.html } : {}),
    state: at.state,
    layout: at.layout,
  };
}

/** Pompom's own screen: the kept map. */
function keptRoute(ctx: Context, i: Input, facts: Facts, o: Owner): Route {
  const src = o.source();
  const { input: all, hidden } = ownerInput(ctx.index());
  const isPrivate = (p: string) => hidden.has(p) || src.isPrivate(p);
  const pub = withoutPrivate(all, hidden);
  return {
    src,
    facts,
    kept: true,
    includePrivate: i.includePrivate,
    isPrivate,
    edges: i.includePrivate ? all.edges : pub.edges,
    // With private notes left off, every topic the user has not named is named again from its printing
    // notes, even with no private note left now: a kept name may come from one since deleted. The user's
    // own names print always, the kept names only with private notes included (collect).
    ...(!i.includePrivate ? { rename: renamer(pub.nodes) } : {}),
  };
}

/** The terminal or a guest with the grant: every note it may see, laid out afresh. */
async function grantedRoute(
  ctx: Context,
  i: Input,
  facts: Facts,
  signal?: AbortSignal,
): Promise<Route> {
  const { input: all, hidden } = ownerInput(ctx.index());
  const input = i.includePrivate ? all : withoutPrivate(all, hidden);
  const { src } = await afresh(input, signal);
  return {
    src,
    facts,
    kept: false,
    includePrivate: i.includePrivate,
    isPrivate: (p) => hidden.has(p),
    edges: input.edges,
  };
}

/** Without the grant: the scope's own graph, laid out afresh, as every scoped Graph command reads it. */
async function scopedRoute(scope: Scope, now: number, signal?: AbortSignal): Promise<Route> {
  // Filing edges are the kept map's alone: without them here, a passage filed from a daily note
  // is never drawn or listed as a link you made (graph print plan, section 5).
  const stamp = scope.stamp();
  const input = scopedInput(scope, { filing: false });
  const { src, structure } = await afresh(input, signal);
  // Changed meanwhile: made again, never worked out anew here on the main loop.
  if (scope.stamp() !== stamp) throw new Changed();
  return {
    src,
    // Worked out from the worker's map, never discovered again on the server's main loop.
    facts: scopedFacts(scope, now, { stamp, input, map: structure }),
    kept: false,
    includePrivate: false,
    isPrivate: () => false,
    edges: input.edges,
  };
}

const NO_PRIVATE =
  "Private notes print only from Pompom's own screen, or from the terminal with access to Private notes.";

export const graphPrint = defineCommand({
  name: "graph print",
  summary: "Print a view of the graph with every note's name, and a list of names and links",
  input,
  output,
  effects: READ,
  forAgents: "use",
  clients: ["cli", "browser"],
  guest: "read",
  guestScoped: true,
  needsVault: true,
  feature: "graph-print",
  cliOnly: z.object({
    out: z
      .string()
      .optional()
      .describe("Write the printout to this new file, to print from any browser"),
  }),
  async prepare(_cli, i) {
    return i;
  },
  deliver(cli, out, cwd) {
    const o = out as Output;
    const { html, ...rest } = o;
    if (typeof cli.out !== "string" || html === undefined) return rest;
    const path = resolve(cwd, cli.out);
    // A new file only, never one already there or a link.
    try {
      writeFileSync(path, html, { flag: "wx" });
    } catch (e) {
      const code = (e as NodeJS.ErrnoException).code;
      throw new CommandError(
        code === "EEXIST" ? "refused" : "failed",
        code === "EEXIST"
          ? `Something is already at ${cli.out}: name a new file.`
          : `The printout could not be written to ${cli.out}.`,
      );
    }
    return { ...rest, out: path };
  },
  async run(ctx, i) {
    const now = ctx.now ?? Date.now();
    const signal = ctx.options.signal;
    const index = ctx.index();
    const policyAgrees = () => index.policyRevision() === readPolicy(ctx.vault()).revision;
    // Only the screen's own session reaches the kept map; a granted terminal or guest comes here
    // too (privacy/egress.ts), and gets a map laid out afresh.
    if ((ctx.options.client ?? "cli") === "browser") {
      const o = new Owner(index, ctx.vault());
      try {
        const at = () => ({ state: index.changeCounter(), layout: o.store.layoutGen });
        return await atOneState(
          () =>
            `${JSON.stringify(at())}:${index.policyRevision()}:${readPolicy(ctx.vault()).revision}`,
          policyAgrees,
          async () => {
            let was = at();
            const route = await ownerView(ctx, (f) => {
              // The map as it prints, once its facts have brought it up to date.
              was = at();
              return keptRoute(ctx, i, f, o);
            });
            return make(route, i, now, was, signal);
          },
          signal,
        );
      } finally {
        o.close();
      }
    }
    return atOneState(
      () =>
        `${index.changeCounter()}:${index.policyRevision()}:${readPolicy(ctx.vault()).revision}`,
      policyAgrees,
      async () => {
        const state = index.changeCounter();
        const route = await ownerView(ctx, (f) => grantedRoute(ctx, i, f, signal));
        return make(route, i, now, { state, layout: 0 }, signal);
      },
      signal,
    );
  },
  async scoped({ scope, now, signal }, i) {
    if (i.includePrivate) throw new CommandError("refused", NO_PRIVATE);
    const at = now ?? Date.now();
    // What this scope may see, unchanged from reading it to handing the printout over.
    return atOneState(
      () => scope.stamp(),
      () => scope.policyAgrees(),
      async () => {
        const route = await scopedRoute(scope, at, signal);
        return make(route, i, at, { state: 0, layout: 0 }, signal);
      },
      signal,
    );
  },
  format: (o) => {
    const lines: string[] = [];
    if (o.refused) lines.push(o.refused);
    else
      lines.push(
        `${o.notes} notes on ${o.overview ? `${o.sheets} numbered sheets and an overview` : `${o.sheets} ${o.sheets === 1 ? "sheet" : "sheets"}`}${o.list_sheets ? `, with a list of names and links (${o.list_sheets} ${o.list_sheets === 1 ? "sheet" : "sheets"})` : ""}${o.key_sheets ? `, with a key to names printed as numbers (${o.key_sheets} ${o.key_sheets === 1 ? "sheet" : "sheets"})` : ""}.`,
      );
    if (o.numbers)
      lines.push(
        // The user's wording, 13 November 2026, as the card says it (GraphPrint.tsx).
        o.numbers === 1
          ? `1 name has no room beside its dot, so it prints as a number; ${numbersWhere(o)} it.`
          : `${o.numbers} names have no room beside their dots, so they print as numbers; ${numbersWhere(o)} which is which.`,
      );
    if (o.private_notes) lines.push(`${o.private_notes} private notes in this view.`);
    lines.push(
      o.out
        ? `Wrote the printout to ${o.out}. Print it in landscape.`
        : "Name a new file with --out to save the printout.",
    );
    return lines.join("\n");
  },
});
